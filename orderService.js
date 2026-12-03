const db = require('./dbService');
const { WorkflowError, id, searchId, text, date, dateRange, amount, listQuery, transaction } = require('./workflowUtils');
const { unpackQuoteNotes } = require('./quoteSnapshots');

const orderStatuses = ['scheduled', 'in_progress', 'completed', 'canceled'];
const editableStatuses = ['scheduled', 'in_progress'];
const orderFields = `
    o.order_id AS orderId, o.request_id AS requestId, o.quote_id AS quoteId, o.client_id AS clientId,
    CONCAT(c.first_name, ' ', c.last_name) AS customerName, o.service_address AS serviceAddress,
    o.agreed_price AS agreedPrice, o.status,
    DATE_FORMAT(o.scheduled_date, '%Y-%m-%d') AS scheduledDate,
    DATE_FORMAT(o.scheduled_end_date, '%Y-%m-%d') AS scheduledEndDate
`;
const orderJoin = 'FROM orders o JOIN clients c ON c.client_id = o.client_id';

async function listOrders(query) {
    const { term, status, page, pageSize } = listQuery(query, orderStatuses);
    const conditions = [];
    const values = [];
    if (term) {
        conditions.push("(o.order_id = ? OR LOCATE(?, CONCAT(c.first_name, ' ', c.last_name)) > 0 OR LOCATE(?, o.service_address) > 0)");
        values.push(searchId(term), term, term);
    }
    if (status !== 'all') {
        conditions.push('o.status = ?');
        values.push(status);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const [[orders], [[matches]], [[counts]]] = await Promise.all([
        db.execute(`
            SELECT ${orderFields} ${orderJoin} ${where}
            ORDER BY o.scheduled_date IS NULL, o.scheduled_date, o.order_id
            LIMIT ? OFFSET ?
        `, [...values, pageSize, (page - 1) * pageSize]),
        db.execute(`SELECT COUNT(*) AS matched ${orderJoin} ${where}`, values),
        db.execute(`
            SELECT COUNT(*) AS total, COUNT(CASE WHEN status = 'scheduled' THEN 1 END) AS scheduled,
                COUNT(CASE WHEN status = 'in_progress' THEN 1 END) AS inProgress,
                COUNT(CASE WHEN status = 'completed' THEN 1 END) AS completed,
                COUNT(CASE WHEN status = 'canceled' THEN 1 END) AS canceled
            FROM orders
        `)
    ]);
    return { orders, counts, matched: matches.matched, page, pageSize };
}

async function getOrder(orderId) {
    const key = id(orderId, 'order ID');
    const [[[order]], [items]] = await Promise.all([
        db.execute(`
            SELECT ${orderFields}, c.email, c.phone, q.version_number AS quoteVersion,
                DATE_FORMAT(o.actual_installation_date, '%Y-%m-%d') AS actualInstallationDate,
                DATE_FORMAT(o.completion_date, '%Y-%m-%d') AS completionDate,
                DATE_FORMAT(o.created_at, '%Y-%m-%dT%H:%i:%s') AS createdAt, o.completion_notes AS completionNotes
            ${orderJoin} JOIN quotes q ON q.quote_id = o.quote_id WHERE o.order_id = ?
        `, [key]),
        db.execute(`
            SELECT i.order_item_id AS orderItemId, i.room_id AS roomId, i.product_id AS productId,
                i.room_name AS roomName, i.product_name AS productName, p.category,
                i.planned_sqft AS plannedSqft, i.estimated_quantity AS estimatedQuantity,
                i.pricing_unit AS pricingUnit, i.unit_price AS unitPrice,
                i.installed_sqft AS installedSqft, i.actual_quantity AS actualQuantity
            FROM order_items i LEFT JOIN products p ON p.product_id = i.product_id
            WHERE i.order_id = ? ORDER BY i.order_item_id
        `, [key])
    ]);
    if (!order) throw new WorkflowError(404, 'Installation order not found.');
    return { ...order, items };
}

// Called only inside quote acceptance, after the accepted status has been written on the same connection.
async function createOrderFromAcceptedQuote(connection, requestId, quoteId) {
    const [created] = await connection.execute(`
        INSERT INTO orders (request_id, quote_id, client_id, service_address, agreed_price, scheduled_date, scheduled_end_date, status)
        SELECT r.request_id, q.quote_id, r.client_id, r.service_address, q.total_price, q.installation_date, q.installation_end_date, 'scheduled'
        FROM requests r JOIN quotes q ON q.request_id = r.request_id
        WHERE r.request_id = ? AND q.quote_id = ? AND r.status = 'accepted' AND q.status = 'accepted'
    `, [requestId, quoteId]);
    if (created.affectedRows !== 1) throw new WorkflowError(409, 'An accepted quote is required to create an order.');

    const [[quote]] = await connection.execute('SELECT notes FROM quotes WHERE quote_id = ?', [quoteId]);
    const { labels } = unpackQuoteNotes(quote.notes);
    const [items] = await connection.execute(`
        SELECT qi.product_id AS productId, qi.room_id AS roomId, rm.room_name AS roomName, p.product_name AS productName,
            COALESCE(qi.estimated_sqft, rm.square_footage) AS plannedSqft, qi.quantity,
            NULLIF(qi.pricing_unit, '') AS pricingUnit, qi.unit_price AS unitPrice
        FROM quote_items qi JOIN rooms rm ON rm.room_id = qi.room_id AND rm.request_id = ?
        JOIN products p ON p.product_id = qi.product_id
        WHERE qi.quote_id = ? AND qi.item_type = 'material' ORDER BY qi.quote_item_id
    `, [requestId, quoteId]);
    const [rooms] = await connection.execute('SELECT room_id AS roomId FROM rooms WHERE request_id = ?', [requestId]);
    const coveredRooms = new Set(items.map(item => item.roomId));
    if (!rooms.length || rooms.some(room => !coveredRooms.has(room.roomId)) ||
        items.some(item => !item.pricingUnit || Number(item.quantity) <= 0 || Number(item.plannedSqft) <= 0)) {
        throw new WorkflowError(409, 'Anna needs to issue an itemized quote with saved material quantities for every room.');
    }
    for (const item of items) {
        const snapshot = labels[`${item.roomId}:${item.productId}`];
        await connection.execute(`
            INSERT INTO order_items (order_id, product_id, room_id, room_name, product_name, planned_sqft,
                estimated_quantity, pricing_unit, unit_price) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [created.insertId, item.productId, item.roomId, snapshot?.roomName ?? item.roomName,
            snapshot?.productName ?? item.productName, item.plannedSqft, item.quantity, item.pricingUnit, item.unitPrice]);
    }
    return created.insertId;
}

async function lockOrder(connection, orderId) {
    const [[order]] = await connection.execute('SELECT status FROM orders WHERE order_id = ? FOR UPDATE', [orderId]);
    if (!order) throw new WorkflowError(404, 'Installation order not found.');
    return order;
}

async function updateSchedule(orderId, body) {
    const key = id(orderId, 'order ID');
    const [start, end] = dateRange(body?.scheduledDate, body?.scheduledEndDate, 'scheduled start date', 'scheduled end date');
    return transaction(async (connection) => {
        const order = await lockOrder(connection, key);
        if (!editableStatuses.includes(order.status)) throw new WorkflowError(409, 'This order can no longer be rescheduled.');
        await connection.execute('UPDATE orders SET scheduled_date = ?, scheduled_end_date = ? WHERE order_id = ?', [start, end, key]);
        return { orderId: key, scheduledDate: start, scheduledEndDate: end };
    });
}

async function updateOrderStatus(orderId, body) {
    const key = id(orderId, 'order ID');
    const status = body?.status;
    if (!['in_progress', 'canceled'].includes(status)) {
        throw new WorkflowError(400, 'Choose In Progress or Canceled. Use the completion form to complete an order.');
    }
    const actualDate = status === 'in_progress' ? date(body.actualInstallationDate, 'actual installation date') : null;
    return transaction(async (connection) => {
        const order = await lockOrder(connection, key);
        const canChange = status === 'in_progress' ? order.status === 'scheduled' : editableStatuses.includes(order.status);
        if (!canChange) throw new WorkflowError(409, 'This order cannot make that status transition.');
        if (status === 'in_progress') {
            await connection.execute("UPDATE orders SET status = 'in_progress', actual_installation_date = ? WHERE order_id = ?", [actualDate, key]);
        } else {
            await connection.execute("UPDATE orders SET status = 'canceled' WHERE order_id = ?", [key]);
        }
        return { orderId: key, status };
    });
}

async function completeOrder(orderId, body) {
    const key = id(orderId, 'order ID');
    const [actualDate, completionDate] = dateRange(body?.actualInstallationDate, body?.completionDate, 'actual installation date', 'completion date');
    const notes = text(body?.completionNotes, 'Completion notes', 4000);
    if (!Array.isArray(body?.items)) throw new WorkflowError(400, 'Enter measurements for each flooring order item.');
    const measurements = new Map();
    for (const entry of body.items) {
        const itemId = id(entry?.orderItemId, 'order item ID');
        if (measurements.has(itemId)) throw new WorkflowError(400, 'Each flooring item must appear only once.');
        measurements.set(itemId, [amount(entry.installedSqft, 'Installed square footage'), amount(entry.actualQuantity, 'Actual material quantity')]);
    }

    return transaction(async (connection) => {
        const order = await lockOrder(connection, key);
        if (order.status !== 'in_progress') throw new WorkflowError(409, 'Only in-progress orders can be completed.');
        const [items] = await connection.execute('SELECT order_item_id AS itemId FROM order_items WHERE order_id = ? FOR UPDATE', [key]);
        if (items.length !== measurements.size || items.some(item => !measurements.has(item.itemId))) {
            throw new WorkflowError(400, 'Provide both measurements for every flooring item on this order.');
        }
        for (const item of items) {
            await connection.execute('UPDATE order_items SET installed_sqft = ?, actual_quantity = ? WHERE order_item_id = ? AND order_id = ?',
                [...measurements.get(item.itemId), item.itemId, key]);
        }
        await connection.execute(`
            UPDATE orders SET status = 'completed', actual_installation_date = ?, completion_date = ?, completion_notes = ?
            WHERE order_id = ?
        `, [actualDate, completionDate, notes, key]);
        return { orderId: key, status: 'completed' };
    });
}

async function listCustomerOrders(clientId) {
    const owner = id(clientId, 'client ID');
    const [orders, items] = await Promise.all([
        db.execute({ sql: `SELECT o.*, q.version_number FROM orders o JOIN quotes q USING (quote_id)
            WHERE o.client_id = ? ORDER BY o.order_id DESC`, dateStrings: true }, [owner]),
        db.execute(`SELECT i.* FROM order_items i JOIN orders o USING (order_id)
            WHERE o.client_id = ? ORDER BY i.order_item_id`, [owner])
    ]);
    return { orders: orders[0], items: items[0] };
}

module.exports = { listOrders, getOrder, listCustomerOrders, createOrderFromAcceptedQuote, updateSchedule, updateOrderStatus, completeOrder };
