const db = require('./dbService');
const math = require('./private/admin/quoteMath');
const { WorkflowError, id, searchId, text, dateRange, amount, listQuery, transaction } = require('./workflowUtils');
const { packQuoteNotes, unpackQuoteNotes } = require('./quoteSnapshots');
const { createOrderFromAcceptedQuote } = require('./orderService');

const quoteStatuses = ['pending', 'accepted', 'rejected', 'superseded', 'canceled'];
const openRequests = ['pending', 'quoted', 'negotiating'];
const offeredRequests = ['quoted', 'negotiating'];
const quoteFields = `
    q.quote_id AS quoteId, q.request_id AS requestId, q.version_number AS versionNumber, q.status,
    q.material_cost AS materialCost, q.labor_cost AS laborCost, q.other_charges AS otherCharges,
    q.discount, q.total_price AS totalPrice, q.notes,
    DATE_FORMAT(q.quote_date, '%Y-%m-%dT%H:%i:%s') AS quoteDate,
    DATE_FORMAT(q.accepted_at, '%Y-%m-%dT%H:%i:%s') AS acceptedAt,
    DATE_FORMAT(q.installation_date, '%Y-%m-%d') AS installationDate,
    DATE_FORMAT(q.installation_end_date, '%Y-%m-%d') AS installationEndDate
`;
const quoteJoin = 'FROM quotes q JOIN requests r ON r.request_id = q.request_id JOIN clients c ON c.client_id = r.client_id';
const newest = 'ORDER BY q.quote_date DESC, q.quote_id DESC';

function readableQuote(row) {
    return { ...row, notes: unpackQuoteNotes(row.notes).notes };
}

async function listQuotes(query) {
    const { term, status, page, pageSize } = listQuery(query, quoteStatuses);
    const conditions = [];
    const values = [];
    if (term) {
        conditions.push("(q.quote_id = ? OR q.request_id = ? OR LOCATE(?, CONCAT(c.first_name, ' ', c.last_name)) > 0)");
        values.push(searchId(term), searchId(term), term);
    }
    if (status !== 'all') {
        conditions.push('q.status = ?');
        values.push(status);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const [[rows], [[matches]], [[counts]]] = await Promise.all([
        db.execute(`
            SELECT ${quoteFields}, CONCAT(c.first_name, ' ', c.last_name) AS customerName, r.service_address AS serviceAddress
            ${quoteJoin} ${where} ${newest} LIMIT ? OFFSET ?
        `, [...values, pageSize, (page - 1) * pageSize]),
        db.execute(`SELECT COUNT(*) AS matched ${quoteJoin} ${where}`, values),
        db.execute(`
            SELECT COUNT(*) AS total, COUNT(CASE WHEN status = 'pending' THEN 1 END) AS pending,
                COUNT(CASE WHEN status = 'accepted' THEN 1 END) AS accepted,
                COUNT(CASE WHEN status = 'rejected' THEN 1 END) AS rejected,
                (SELECT COUNT(*) FROM requests WHERE status = 'negotiating') AS negotiating
            FROM quotes
        `)
    ]);
    return { quotes: rows.map(readableQuote), counts, matched: matches.matched, page, pageSize };
}

async function getRequest(connection, requestId, clientId, lock = false) {
    const [[request]] = await connection.execute(`
        SELECT request_id AS requestId, client_id AS clientId, status FROM requests
        WHERE request_id = ? ${clientId == null ? '' : 'AND client_id = ?'} ${lock ? 'FOR UPDATE' : ''}
    `, clientId == null ? [requestId] : [requestId, clientId]);
    if (!request) throw new WorkflowError(404, 'Project request not found.');
    return request;
}

async function listRequestQuotes(requestId, owner) {
    const key = id(requestId, 'request ID');
    await getRequest(db, key, owner);
    const [rows] = await db.execute(`
        SELECT ${quoteFields} FROM quotes q WHERE q.request_id = ? ORDER BY q.version_number DESC
    `, [key]);
    return { quotes: rows.map(readableQuote) };
}

async function getQuote(quoteId, requestId, owner) {
    const key = id(quoteId, 'quote ID');
    const criteria = requestId == null ? '' : 'AND q.request_id = ? AND r.client_id = ?';
    const params = requestId == null ? [key] : [key, requestId, owner];
    const [[quote]] = await db.execute(`
        SELECT ${quoteFields}, CONCAT(c.first_name, ' ', c.last_name) AS customerName, r.service_address AS serviceAddress,
            r.status AS requestStatus, (q.version_number = (
                SELECT MAX(q2.version_number) FROM quotes q2 WHERE q2.request_id = q.request_id
            )) AS isCurrent
        ${quoteJoin} WHERE q.quote_id = ? ${criteria}
    `, params);
    if (!quote) throw new WorkflowError(404, 'Quote not found.');
    const [items] = await db.execute(`
        SELECT qi.quote_item_id AS quoteItemId, qi.room_id AS roomId, qi.product_id AS productId, qi.item_type AS itemType,
            qi.description, qi.quantity, qi.waste_percentage AS wastePercentage, qi.estimated_sqft AS estimatedSqft,
            qi.pricing_unit AS pricingUnit, qi.unit_price AS unitPrice, qi.subtotal, rm.room_name AS roomName, p.product_name AS productName
        FROM quote_items qi LEFT JOIN rooms rm ON rm.room_id = qi.room_id
        LEFT JOIN products p ON p.product_id = qi.product_id
        WHERE qi.quote_id = ? ORDER BY qi.quote_item_id
    `, [key]);
    const { notes, labels } = unpackQuoteNotes(quote.notes);
    return { ...quote, notes, isCurrent: Boolean(quote.isCurrent), items: items.map(item => ({
        ...item, ...labels[`${item.roomId}:${item.productId}`]
    })) };
}

async function latestQuote(connection, requestId) {
    const [[latest]] = await connection.execute(`
        SELECT quote_id AS quoteId, version_number AS versionNumber, status
        FROM quotes WHERE request_id = ? ORDER BY version_number DESC LIMIT 1 FOR UPDATE
    `, [requestId]);
    return latest;
}

function readNegotiation(body) {
    text(body?.message, 'Message', 4000, true);
    if (body.message.length > 4000) throw new WorkflowError(400, 'Message must be at most 4,000 characters.');
    const proposedPrice = body.proposedPrice == null || body.proposedPrice === '' ? null : amount(body.proposedPrice, 'Proposed price');
    return { message: body.message, proposedPrice };
}

async function addNegotiation(connection, requestId, quoteId, sender, { message, proposedPrice }) {
    const [inserted] = await connection.execute(`
        INSERT INTO negotiations (request_id, quote_id, sender, message, proposed_price, created_at)
        VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    `, [requestId, quoteId, sender, message, proposedPrice]);
    return inserted.insertId;
}

async function calculateLines(connection, requestId, items) {
    const [roomRows] = await connection.execute(`
        SELECT room_id AS roomId, product_id AS productId, room_name AS roomName, square_footage AS squareFootage
        FROM rooms WHERE request_id = ?
    `, [requestId]);
    const rooms = new Map(roomRows.map(room => [room.roomId, room]));
    const inputs = items.map((item, index) => {
        if (!item || !Object.hasOwn(math.types, item.itemType)) throw new WorkflowError(400, `Line ${index + 1} needs a valid item type.`);
        const roomId = item.roomId == null || item.roomId === '' ? null : id(item.roomId, 'room ID');
        const room = rooms.get(roomId);
        if (roomId && !room) throw new WorkflowError(400, `Line ${index + 1} refers to a room outside this request.`);
        let productId = item.productId == null || item.productId === '' ? null : id(item.productId, 'product ID');
        if (item.itemType === 'material') productId ??= room?.productId;
        return { item, room, roomId, productId };
    });
    const productIds = [...new Set(inputs.map(input => input.productId).filter(Boolean))];
    const [productRows] = productIds.length ? await connection.execute(`
        SELECT product_id AS productId, product_name AS productName, unit_price AS unitPrice, pricing_unit AS pricingUnit,
            coverage_per_box AS coveragePerBox, (active <=> TRUE) AS active
        FROM products WHERE product_id IN (${productIds.map(() => '?').join(', ')})
    `, productIds) : [[]];
    const products = new Map(productRows.map(product => [product.productId, product]));

    return inputs.map(({ item, room, roomId, productId }, index) => {
        const product = products.get(productId);
        if (productId && !product) throw new WorkflowError(400, `Line ${index + 1} refers to a missing product.`);
        if (item.itemType === 'material' && product && !product.active && productId !== room?.productId) {
            throw new WorkflowError(400, `Line ${index + 1} uses an inactive product that was not requested for that room.`);
        }
        try {
            const calculated = math.calculateItem({
                ...item, pricingUnit: text(item.pricingUnit, `Line ${index + 1} pricing unit`, 30)
            }, room, product);
            return {
                ...calculated, itemType: item.itemType, roomId, productId: productId ?? null,
                description: text(item.description, `Line ${index + 1} description`, 255, true),
                roomName: room?.roomName, productName: product?.productName
            };
        } catch (error) {
            if (!(error instanceof RangeError)) throw error;
            throw new WorkflowError(400, `Line ${index + 1}. ${error.message}`);
        }
    });
}

async function createQuote(requestId, body) {
    const key = id(requestId, 'request ID');
    const [start, end] = dateRange(body?.installationDate, body?.installationEndDate, 'proposed start date', 'proposed end date');
    const notes = text(body?.notes, 'Quote notes', 4000);
    const baseQuoteId = body?.baseQuoteId == null ? null : id(body.baseQuoteId, 'base quote ID');
    const response = body?.response == null ? null : readNegotiation(body.response);
    if (!Array.isArray(body?.items) || body.items.length < 1 || body.items.length > 100) {
        throw new WorkflowError(400, 'Add between 1 and 100 line items.');
    }

    return transaction(async (connection) => {
        const request = await getRequest(connection, key, null, true);
        if (!openRequests.includes(request.status)) throw new WorkflowError(409, 'This request can no longer be quoted.');
        const previous = await latestQuote(connection, key);
        if ((previous?.quoteId ?? null) !== baseQuoteId || previous?.status === 'accepted') {
            throw new WorkflowError(409, 'The current quote changed. Reopen the request before saving a new version.');
        }
        const lines = await calculateLines(connection, key, body.items);
        let totals;
        try {
            totals = math.totals(lines);
        } catch (error) {
            if (!(error instanceof RangeError)) throw error;
            throw new WorkflowError(400, error.message);
        }
        const storedNotes = packQuoteNotes(notes, lines.filter(line => line.itemType === 'material'));
        if (storedNotes && Buffer.byteLength(storedNotes) > 65535) throw new WorkflowError(400, 'Quote notes and material references are too long.');
        const versionNumber = (previous?.versionNumber || 0) + 1;

        await connection.execute("UPDATE quotes SET status = 'superseded' WHERE request_id = ? AND status = 'pending'", [key]);
        const [inserted] = await connection.execute(`
            INSERT INTO quotes (request_id, version_number, material_cost, labor_cost, other_charges, discount, total_price,
                installation_date, installation_end_date, notes, status)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
        `, [key, versionNumber, totals.materialCost, totals.laborCost, totals.otherCharges, totals.discount, totals.totalPrice, start, end, storedNotes]);
        for (const line of lines) {
            await connection.execute(`
                INSERT INTO quote_items (quote_id, product_id, room_id, item_type, description, quantity,
                    waste_percentage, estimated_sqft, pricing_unit, unit_price, subtotal)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `, [inserted.insertId, line.productId, line.roomId, line.itemType, line.description, line.quantity,
                line.wastePercentage, line.estimatedSqft, line.pricingUnit, line.unitPrice, line.subtotal]);
        }
        const status = previous && request.status === 'negotiating' ? 'negotiating' : 'quoted';
        await connection.execute('UPDATE requests SET status = ? WHERE request_id = ?', [status, key]);
        if (response) await addNegotiation(connection, key, inserted.insertId, 'anna', response);
        return { quoteId: inserted.insertId, requestId: key, versionNumber, status: 'pending', ...totals };
    });
}

async function listNegotiations(requestId, owner) {
    const key = id(requestId, 'request ID');
    await getRequest(db, key, owner);
    const [messages] = await db.execute(`
        SELECT n.negotiation_id AS negotiationId, n.quote_id AS quoteId, q.version_number AS versionNumber,
            n.sender, n.message, n.proposed_price AS proposedPrice, DATE_FORMAT(n.created_at, '%Y-%m-%dT%H:%i:%s') AS createdAt
        FROM negotiations n LEFT JOIN quotes q ON q.quote_id = n.quote_id AND q.request_id = n.request_id
        WHERE n.request_id = ? ORDER BY n.created_at, n.negotiation_id
    `, [key]);
    return { messages };
}

async function respondAsAnna(requestId, body) {
    const key = id(requestId, 'request ID');
    const response = readNegotiation(body);
    const quoteId = body.quoteId == null || body.quoteId === '' ? null : id(body.quoteId, 'quote ID');
    return transaction(async (connection) => {
        const request = await getRequest(connection, key, null, true);
        if (!openRequests.includes(request.status)) throw new WorkflowError(409, 'This request no longer accepts negotiation messages.');
        if (quoteId) {
            const [[quote]] = await connection.execute('SELECT quote_id FROM quotes WHERE quote_id = ? AND request_id = ?', [quoteId, key]);
            if (!quote) throw new WorkflowError(404, 'Quote not found for this request.');
        }
        const negotiationId = await addNegotiation(connection, key, quoteId, 'anna', response);
        return { negotiationId, requestId: key, quoteId, sender: 'anna' };
    });
}

function getCustomerQuotes({ clientId, requestId }) {
    return listRequestQuotes(requestId, id(clientId, 'client ID'));
}

function getCustomerQuote({ clientId, requestId, quoteId }) {
    return getQuote(quoteId, id(requestId, 'request ID'), id(clientId, 'client ID'));
}

function getCustomerNegotiations({ clientId, requestId }) {
    return listNegotiations(requestId, id(clientId, 'client ID'));
}

function customerIds(input) {
    return { owner: id(input.clientId, 'client ID'), requestId: id(input.requestId, 'request ID'), quoteId: id(input.quoteId, 'quote ID') };
}

async function requireCurrentPending(connection, request, quoteId) {
    const [[target]] = await connection.execute('SELECT quote_id FROM quotes WHERE quote_id = ? AND request_id = ?', [quoteId, request.requestId]);
    if (!target) throw new WorkflowError(404, 'Quote not found for this request.');
    const current = await latestQuote(connection, request.requestId);
    if (!offeredRequests.includes(request.status) || current?.quoteId !== quoteId || current.status !== 'pending') {
        throw new WorkflowError(409, 'Only the current pending quote can be acted on.');
    }
}

async function submitCounterproposal(input) {
    const { owner, requestId, quoteId } = customerIds(input);
    const response = readNegotiation(input);
    return transaction(async (connection) => {
        const request = await getRequest(connection, requestId, owner, true);
        await requireCurrentPending(connection, request, quoteId);
        const negotiationId = await addNegotiation(connection, requestId, quoteId, 'client', response);
        await connection.execute("UPDATE requests SET status = 'negotiating' WHERE request_id = ?", [requestId]);
        return { negotiationId, requestId, quoteId, sender: 'client' };
    });
}

async function acceptQuote(input) {
    const { owner, requestId, quoteId } = customerIds(input);
    return transaction(async (connection) => {
        const request = await getRequest(connection, requestId, owner, true);
        const [[order]] = await connection.execute('SELECT order_id AS orderId, quote_id AS quoteId FROM orders WHERE request_id = ?', [requestId]);
        if (order?.quoteId === quoteId && request.status === 'accepted') {
            return { requestId, quoteId, orderId: order.orderId, status: 'accepted', idempotent: true };
        }
        if (order) throw new WorkflowError(409, 'An order already exists for this request.');

        await requireCurrentPending(connection, request, quoteId);
        await connection.execute("UPDATE quotes SET status = 'accepted', accepted_at = CURRENT_TIMESTAMP WHERE quote_id = ?", [quoteId]);
        await connection.execute("UPDATE quotes SET status = 'superseded' WHERE request_id = ? AND quote_id <> ? AND status = 'pending'", [requestId, quoteId]);
        await connection.execute("UPDATE requests SET status = 'accepted' WHERE request_id = ?", [requestId]);
        const orderId = await createOrderFromAcceptedQuote(connection, requestId, quoteId);
        return { requestId, quoteId, orderId, status: 'accepted', idempotent: false };
    });
}

async function declineQuote(input) {
    const { owner, requestId, quoteId } = customerIds(input);
    const note = text(input.message, 'Rejection note', 4000);
    if (!['rejected', 'canceled'].includes(input.status)) throw new WorkflowError(400, 'Choose rejected or canceled.');
    return transaction(async (connection) => {
        const request = await getRequest(connection, requestId, owner, true);
        await requireCurrentPending(connection, request, quoteId);
        if (note) await addNegotiation(connection, requestId, quoteId, 'client', { message: note, proposedPrice: null });
        await connection.execute('UPDATE quotes SET status = ? WHERE quote_id = ?', [input.status, quoteId]);
        await connection.execute("UPDATE requests SET status = 'negotiating' WHERE request_id = ?", [requestId]);
        return { requestId, quoteId, status: input.status };
    });
}

async function cancelRequest({ clientId, requestId }) {
    const owner = id(clientId, 'client ID');
    const key = id(requestId, 'request ID');
    return transaction(async (connection) => {
        const request = await getRequest(connection, key, owner, true);
        if (request.status === 'canceled') return { requestId: key, status: 'canceled' };
        if (!openRequests.includes(request.status)) throw new WorkflowError(409, 'This request can no longer be canceled.');
        await connection.execute("UPDATE quotes SET status = 'canceled' WHERE request_id = ? AND status = 'pending'", [key]);
        await connection.execute("UPDATE requests SET status = 'canceled' WHERE request_id = ?", [key]);
        return { requestId: key, status: 'canceled' };
    });
}

module.exports = { listQuotes, getQuote, listRequestQuotes, createQuote, listNegotiations, respondAsAnna,
    getCustomerQuotes, getCustomerQuote, getCustomerNegotiations, submitCounterproposal, acceptQuote, declineQuote, cancelRequest };
