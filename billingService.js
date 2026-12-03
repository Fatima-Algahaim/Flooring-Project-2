const db = require('./dbService');
const { WorkflowError, id, searchId, text, date, listQuery, transaction } = require('./workflowUtils');
const { hundredths, decimal, types: quoteTypes } = require('./private/admin/quoteMath');
const billMath = require('./private/admin/billMath');
const { unpackQuoteNotes } = require('./quoteSnapshots');
const records = require('./billingRecords');
const { disputeCases, activeStatuses, anchorLegacy } = require('./disputeState');

const billJoin = 'FROM bills b JOIN orders o ON o.order_id = b.order_id JOIN clients c ON c.client_id = o.client_id';
const versionFields = `${records.billFields}, b.order_id AS orderId,
    (${records.currentVersion}) AS isCurrent, ${records.historicalPaid} AS amountPaid,
    EXISTS (SELECT 1 FROM payments receipt WHERE receipt.bill_id = b.bill_id) AS hasVersionPayment`;
const chargeTypes = { materialCost: 'material', laborCost: 'labor', otherCharges: 'other', discount: 'discount' };

function cents(value) {
    return hundredths(value ?? '0', 'Amount');
}

function balance(total, paid) {
    const remaining = cents(total) - cents(paid);
    return remaining > 0n ? remaining : 0n;
}

function paidCents(payments) {
    return payments.reduce((sum, payment) => sum + cents(payment.amount), 0n);
}

function presentBill(row) {
    const { storedNotes, isCurrent, hasVersionPayment, ...fields } = row;
    const metadata = records.billMetadata(storedNotes);
    return { ...fields, dueDate: metadata.dueDate, notes: metadata.notes, isCurrent: Boolean(isCurrent), hasVersionPayment: Boolean(hasVersionPayment),
        remainingBalance: decimal(balance(row.totalAmount, row.amountPaid)),
        partiallyPaid: cents(row.amountPaid) > 0n && balance(row.totalAmount, row.amountPaid) > 0n };
}

async function billingCounts() {
    const [[counts]] = await db.execute(`
        SELECT COUNT(*) AS total,
            COUNT(CASE WHEN invoices.isCurrent AND invoices.status <> 'superseded' AND invoices.totalAmount > invoices.amountPaid THEN 1 END) AS outstanding,
            COUNT(CASE WHEN invoices.isCurrent AND invoices.status <> 'superseded' AND invoices.amountPaid > 0 AND invoices.totalAmount > invoices.amountPaid THEN 1 END) AS partial,
            COUNT(CASE WHEN invoices.isCurrent AND invoices.status = 'paid' THEN 1 END) AS paid,
            (SELECT COALESCE(SUM(amount), 0.00) FROM payments) AS totalPayments
        FROM (SELECT (${records.currentVersion}) AS isCurrent, COALESCE(b.status, 'unpaid') AS status,
            b.total_amount AS totalAmount, ${records.historicalPaid} AS amountPaid FROM bills b) invoices
    `);
    return counts;
}

async function listBills(query) {
    const { term, status, page, pageSize } = listQuery(query, records.billStatuses);
    const conditions = [];
    const params = [];
    if (term) {
        conditions.push(`(b.bill_id = ? OR o.order_id = ? OR LOCATE(?, CONCAT(c.first_name, ' ', c.last_name)) > 0 OR LOCATE(?, o.service_address) > 0)`);
        params.push(searchId(term), searchId(term), term, term);
    }
    if (status !== 'all') {
        conditions.push('b.status = ?');
        params.push(status);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const [[rows], [[count]], counts] = await Promise.all([
        db.execute(`
            SELECT ${versionFields}, CONCAT(c.first_name, ' ', c.last_name) AS customerName, o.service_address AS serviceAddress
            ${billJoin} ${where} ORDER BY b.bill_date DESC, b.bill_id DESC LIMIT ? OFFSET ?
        `, [...params, pageSize, (page - 1) * pageSize]),
        db.execute(`SELECT COUNT(*) AS matched ${billJoin} ${where}`, params),
        billingCounts()
    ]);
    return { bills: rows.map(presentBill), counts, matched: count.matched, page, pageSize };
}

async function eligibleOrders() {
    const [orders] = await db.execute(`
        SELECT ${records.orderFields}
        FROM orders o JOIN clients c ON c.client_id = o.client_id
        JOIN quotes q ON q.quote_id = o.quote_id AND q.status = 'accepted'
        WHERE o.status = 'completed' AND NOT EXISTS (SELECT 1 FROM bills b WHERE b.order_id = o.order_id)
        ORDER BY o.completion_date DESC, o.order_id DESC
    `);
    return { orders };
}

function checkEligibility(order) {
    if (order.orderStatus !== 'completed') throw new WorkflowError(409, 'Only completed installations can be billed.');
}

function calculate(items) {
    try {
        return billMath.calculate(items);
    } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        throw new WorkflowError(400, error.message);
    }
}

async function agreedCharges(connection, order) {
    const [[quote]] = await connection.execute(
        "SELECT status, total_price AS totalPrice, notes FROM quotes WHERE quote_id = ? AND request_id = (SELECT request_id FROM orders WHERE order_id = ?)",
        [order.quoteId, order.orderId]
    );
    if (!quote || quote.status !== 'accepted' || cents(quote.totalPrice) !== cents(order.agreedPrice)) {
        throw new WorkflowError(409, 'The completed order needs matching accepted quote pricing before it can be billed.');
    }
    const [lines] = await connection.execute(`
        SELECT room_id AS roomId, product_id AS productId, item_type AS itemType, description, quantity,
            unit_price AS unitPrice, subtotal FROM quote_items WHERE quote_id = ? ORDER BY quote_item_id
    `, [order.quoteId]);
    if (!lines.length || lines.some((line) => !Object.hasOwn(quoteTypes, line.itemType))) {
        throw new WorkflowError(409, 'The accepted quote needs a valid itemized breakdown before billing.');
    }
    const { labels } = unpackQuoteNotes(quote.notes);
    const charges = calculate(lines.map((line) => {
        const saved = labels[`${line.roomId}:${line.productId}`];
        const product = saved?.productName && !line.description.includes(saved.productName) ? ` · ${saved.productName}` : '';
        const description = line.description.length + product.length <= 255 ? line.description + product : line.description;
        return { ...line, description, type: chargeTypes[quoteTypes[line.itemType].group] };
    }));
    if (cents(charges.totalAmount) !== cents(order.agreedPrice) ||
        charges.items.some((item, index) => cents(item.subtotal) !== cents(lines[index].subtotal))) {
        throw new WorkflowError(409, 'The accepted quote items do not match the agreed price.');
    }
    return charges;
}

async function billDraft(orderId) {
    const key = id(orderId, 'order ID');
    const [[order]] = await db.execute(`
        SELECT ${records.orderFields},
            (SELECT bill_id FROM bills WHERE order_id = o.order_id ORDER BY version_number DESC LIMIT 1) AS existingBillId
        FROM orders o JOIN clients c ON c.client_id = o.client_id WHERE o.order_id = ?
    `, [key]);
    if (!order) throw new WorkflowError(404, 'Installation order not found.');
    checkEligibility(order);
    if (order.existingBillId) throw new WorkflowError(409, 'This order already has a bill. Open it to create a revision.');
    return { order, ...await agreedCharges(db, order) };
}

function dateAndNotes(body, previous = {}) {
    const notes = Object.hasOwn(body ?? {}, 'notes') ? text(body.notes, 'Bill notes', 4000) : previous.notes ?? null;
    const submitted = Object.hasOwn(body ?? {}, 'dueDate') ? body.dueDate : previous.dueDate;
    const dueDate = submitted == null || submitted === '' ? null : date(submitted, 'due date');
    return { notes, dueDate };
}

async function insertBill(connection, orderId, versionNumber, charges, info, status) {
    const [result] = await connection.execute(`
        INSERT INTO bills (order_id, version_number, material_cost, labor_cost, other_charges, discount, total_amount, notes, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [orderId, versionNumber, charges.materialCost, charges.laborCost, charges.otherCharges, charges.discount,
        charges.totalAmount, records.packBillNotes(info.notes, info.dueDate, charges.items), status]);
    for (const item of charges.items) {
        await connection.execute(
            'INSERT INTO bill_items (bill_id, description, quantity, unit_price, subtotal) VALUES (?, ?, ?, ?, ?)',
            [result.insertId, item.description, item.quantity, item.unitPrice, item.subtotal]
        );
    }
    return { billId: result.insertId, orderId, versionNumber, status, totalAmount: charges.totalAmount };
}

async function createBill(body) {
    const orderId = id(body?.orderId, 'order ID');
    const info = dateAndNotes(body);
    return transaction(async (connection) => {
        const order = await records.lockOrder(connection, orderId);
        checkEligibility(order);
        if (await records.latestBill(connection, orderId)) throw new WorkflowError(409, 'This order already has a bill.');
        const charges = await agreedCharges(connection, order);
        return insertBill(connection, orderId, 1, charges, info, cents(charges.totalAmount) ? 'unpaid' : 'paid');
    });
}

async function versionsFor(connection, orderId) {
    const [rows] = await connection.execute(`
        SELECT ${versionFields} FROM bills b WHERE b.order_id = ? ORDER BY b.version_number DESC
    `, [orderId]);
    return rows.map(presentBill);
}

async function listBillVersions(billId) {
    const orderId = await records.billOrderId(id(billId, 'bill ID'));
    return { bills: await versionsFor(db, orderId) };
}

async function getBill(billId, clientId = null) {
    const key = id(billId, 'bill ID');
    return transaction(async (connection) => {
        const [[row]] = await connection.execute(`
            SELECT ${versionFields}, ${records.orderFields} ${billJoin}
            WHERE b.bill_id = ? ${clientId == null ? '' : 'AND o.client_id = ?'}
        `, clientId == null ? [key] : [key, clientId]);
        if (!row) throw new WorkflowError(404, 'Bill not found.');
        const [items] = await connection.execute(`
            SELECT bill_item_id AS billItemId, description, quantity, unit_price AS unitPrice, subtotal
            FROM bill_items WHERE bill_id = ? ORDER BY bill_item_id
        `, [key]);
        const [payments] = await records.paymentHistory(connection, row.orderId, row.versionNumber);
        const { itemTypes } = records.billMetadata(row.storedNotes);
        return { ...presentBill(row), items: items.map((item, index) => ({ ...item, type: itemTypes[index] ?? null })),
            payments, versions: await versionsFor(connection, row.orderId) };
    });
}

async function listPayments(billId) {
    const key = id(billId, 'bill ID');
    const [[row]] = await db.execute('SELECT order_id AS orderId, version_number AS versionNumber FROM bills WHERE bill_id = ?', [key]);
    if (!row) throw new WorkflowError(404, 'Bill not found.');
    const [payments] = await records.paymentHistory(db, row.orderId, row.versionNumber);
    return { payments };
}

async function reviseBill(billId, body) {
    const key = id(billId, 'bill ID');
    const charges = calculate(body?.items);
    const orderId = await records.billOrderId(key);
    return transaction(async (connection) => {
        await records.lockOrder(connection, orderId);
        const latest = await records.latestBill(connection, orderId);
        if (!latest || latest.billId !== key || latest.status === 'superseded') {
            throw new WorkflowError(409, 'Only the current bill can be revised. Reload the bill.');
        }
        const [payments] = await records.paymentHistory(connection, orderId);
        const paid = paidCents(payments);
        if (latest.status === 'paid' || paid >= cents(latest.totalAmount)) {
            throw new WorkflowError(409, 'This bill is settled and closed to revisions.');
        }
        const total = cents(charges.totalAmount);
        if (total < paid) throw new WorkflowError(409, 'The revised total cannot be lower than payments already received.');
        const info = dateAndNotes(body, records.billMetadata(latest.storedNotes));
        const status = latest.status === 'disputed' ? 'disputed' : paid === total ? 'paid' : 'unpaid';
        if (latest.status === 'disputed') {
            const cases = await disputeCases(connection, { orderId });
            await anchorLegacy(connection, cases.find((item) => activeStatuses.includes(item.status)));
        }
        await connection.execute("UPDATE bills SET status = 'superseded' WHERE bill_id = ?", [key]);
        return insertBill(connection, orderId, latest.versionNumber + 1, charges, info, status);
    });
}

function submittedPaymentTime(body) {
    const paymentDate = date(body?.paymentDate, 'payment date');
    const paymentTime = body?.paymentTime ?? '00:00:00';
    if (typeof paymentTime !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(paymentTime)) {
        throw new WorkflowError(400, 'Enter a valid payment time.');
    }
    return paymentDate + 'T' + (paymentTime.length === 5 ? paymentTime + ':00' : paymentTime);
}

async function paymentClock(connection = db) {
    const [[clock]] = await connection.query(`
        SELECT DATE_FORMAT(CURRENT_TIMESTAMP, '%Y-%m-%dT%H:%i:%s') AS stamp,
            TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(), CURRENT_TIMESTAMP) AS offsetMinutes
    `);
    return clock;
}

async function writePayment(billId, body, clientId = null) {
    const key = id(billId, 'bill ID');
    let amount;
    try {
        amount = hundredths(body?.amount, 'Payment amount', { min: 1n });
    } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        throw new WorkflowError(400, error.message);
    }
    const demo = clientId !== null;
    const proposedTime = demo ? null : submittedPaymentTime(body);
    const paymentMethod = demo ? 'Demo Credit Card' : text(body?.paymentMethod, 'Payment method', 50, true);
    const sender = demo ? 'client' : 'anna';
    const token = body?.idempotencyKey;
    if (typeof token !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,99}$/.test(token)) {
        throw new WorkflowError(400, 'Provide a valid payment submission key.');
    }
    const orderId = await records.billOrderId(key, clientId);
    return transaction(async (connection) => {
        await records.lockOrder(connection, orderId, clientId);
        // Payments and the reports use MySQL DATETIME values in the database session's time zone.
        const { stamp } = await paymentClock(connection);
        if (proposedTime && proposedTime > stamp) {
            throw new WorkflowError(400, 'Payment date and time cannot be in the future.');
        }
        const latest = await records.latestBill(connection, orderId);
        const [payments] = await records.paymentHistory(connection, orderId);
        const [responses] = await records.responseHistory(connection, orderId);
        const processed = responses.filter((row) => row.sender === sender).map((row) => records.billingEvent(row.message))
            .find((event) => event?.type === 'payment-recorded' && event.key === token);
        if (processed) {
            const existing = payments.find((payment) => payment.paymentId === processed.paymentId);
            if (!existing || existing.billId !== key || cents(existing.amount) !== amount ||
                (!demo && existing.paymentDate !== proposedTime) || existing.paymentMethod !== paymentMethod) {
                throw new WorkflowError(409, 'This submission key is already associated with a different payment.');
            }
            return { ...existing, idempotent: true };
        }

        if (!latest || latest.billId !== key || !['unpaid', 'disputed'].includes(latest.status)) {
            throw new WorkflowError(409, 'Payments can only be recorded against the current bill with a balance.');
        }
        if (payments.some(payment => payment.billId === key)) {
            throw new WorkflowError(409, 'This bill version already has a payment. Anna must issue a revision for any remaining balance.');
        }
        const remaining = cents(latest.totalAmount) - paidCents(payments);
        if (amount !== remaining) throw new WorkflowError(409, 'Payment must cover the full outstanding balance.');

        if (demo) {
            const [[customer]] = await connection.execute('SELECT card_last_four AS cardLastFour FROM clients WHERE client_id = ?', [clientId]);
            if (!/^\d{4}$/.test(customer?.cardLastFour || '')) throw new WorkflowError(409, 'No demo card is registered.');
        }
        const timestamp = proposedTime || stamp;
        let inserted;
        try {
            [inserted] = await connection.execute(
                'INSERT INTO payments (bill_id, amount, payment_date, payment_method) VALUES (?, ?, ?, ?)',
                [key, decimal(amount), timestamp.replace('T', ' '), paymentMethod]
            );
        } catch (error) {
            if (error.code !== 'ER_DUP_ENTRY') throw error;
            throw new WorkflowError(409, 'This bill version already has a payment. Reload the bill to review its history.');
        }
        await records.appendEvent(connection, key, sender, { type: 'payment-recorded', key: token, paymentId: inserted.insertId });
        const status = latest.status === 'disputed' ? 'disputed' : 'paid';
        await connection.execute('UPDATE bills SET status = ? WHERE bill_id = ?', [status, key]);
        return { paymentId: inserted.insertId, billId: key, billVersion: latest.versionNumber, amount: decimal(amount),
            paymentDate: timestamp, paymentMethod, idempotent: false };
    });
}

function recordPayment(billId, body) {
    return writePayment(billId, body);
}

function recordCustomerPayment({ clientId, billId, amount, idempotencyKey }) {
    return writePayment(billId, { amount, idempotencyKey }, records.ownedClientId(clientId));
}

async function getCustomerBills({ clientId }) {
    const [rows] = await db.execute(`
        SELECT ${versionFields}, o.service_address AS serviceAddress ${billJoin}
        WHERE o.client_id = ? ORDER BY b.bill_date DESC, b.bill_id DESC
    `, [records.ownedClientId(clientId)]);
    return { bills: rows.map(presentBill) };
}

function getCustomerBill({ clientId, billId }) {
    return getBill(billId, records.ownedClientId(clientId));
}

module.exports = { listBills, billingCounts, eligibleOrders, billDraft, createBill, reviseBill, listBillVersions,
    getBill, listPayments, paymentClock, recordPayment, recordCustomerPayment, getCustomerBills, getCustomerBill };
