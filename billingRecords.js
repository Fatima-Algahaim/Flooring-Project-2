const db = require('./dbService');
const { WorkflowError, id } = require('./workflowUtils');

const billPrefix = 'Flooring Co. bill details v1\n';
const eventPrefix = 'Flooring Co. billing event v1\n';
const billStatuses = ['unpaid', 'disputed', 'paid', 'superseded'];

function readEnvelope(value, prefix) {
    if (typeof value !== 'string' || !value.startsWith(prefix)) return null;
    try {
        const record = JSON.parse(value.slice(prefix.length));
        return record && typeof record === 'object' && !Array.isArray(record) ? record : null;
    } catch {
        return null;
    }
}

function billMetadata(notes) {
    const record = readEnvelope(notes, billPrefix);
    return record && Array.isArray(record.itemTypes)
        ? record
        : { notes, dueDate: null, itemTypes: [] };
}

function packBillNotes(notes, dueDate, items) {
    return billPrefix + JSON.stringify({ notes, dueDate, itemTypes: items.map((item) => item.type) });
}

function billingEvent(message) {
    const value = readEnvelope(message, eventPrefix);
    return typeof value?.type === 'string' ? value : null;
}

async function appendEvent(connection, billId, sender, event) {
    const [result] = await connection.execute(
        'INSERT INTO bill_responses (bill_id, sender, message) VALUES (?, ?, ?)',
        [billId, sender, eventPrefix + JSON.stringify(event)]
    );
    return result.insertId;
}

const orderFields = `
    o.order_id AS orderId, o.request_id AS requestId, o.client_id AS clientId, o.service_address AS serviceAddress, o.agreed_price AS agreedPrice,
    o.status AS orderStatus, o.quote_id AS quoteId, CONCAT(c.first_name, ' ', c.last_name) AS customerName,
    c.email AS email, c.phone AS phone, DATE_FORMAT(o.completion_date, '%Y-%m-%d') AS completionDate
`;

const billFields = `
    b.bill_id AS billId, b.version_number AS versionNumber, DATE_FORMAT(b.bill_date, '%Y-%m-%dT%H:%i:%s') AS billDate,
    b.material_cost AS materialCost, b.labor_cost AS laborCost, b.other_charges AS otherCharges,
    b.discount AS discount, b.total_amount AS totalAmount, b.notes AS storedNotes, b.status
`;

const currentVersion = 'b.version_number = (SELECT MAX(v.version_number) FROM bills v WHERE v.order_id = b.order_id)';
const historicalPaid = `
    COALESCE((SELECT SUM(p.amount) FROM payments p JOIN bills v ON v.bill_id = p.bill_id
        WHERE v.order_id = b.order_id AND v.version_number <= b.version_number), 0.00)
`;

function ownedClientId(value) {
    return id(value, 'client ID');
}

async function billOrderId(billId, clientId) {
    const [[row]] = await db.execute(`
        SELECT o.order_id AS orderId FROM bills b JOIN orders o ON o.order_id = b.order_id WHERE b.bill_id = ?
        ${clientId == null ? '' : 'AND o.client_id = ?'}
    `, clientId == null ? [billId] : [billId, clientId]);
    if (!row) throw new WorkflowError(404, 'Bill not found.');
    return row.orderId;
}

async function lockOrder(connection, orderId, clientId) {
    const [[row]] = await connection.execute(`
        SELECT ${orderFields}
        FROM orders o JOIN clients c ON c.client_id = o.client_id WHERE o.order_id = ?
        ${clientId == null ? '' : 'AND o.client_id = ?'} FOR UPDATE
    `, clientId == null ? [orderId] : [orderId, clientId]);
    if (!row) throw new WorkflowError(404, 'Installation order not found.');
    return row;
}

// Financial writes acquire the order lock before reading or changing its bill versions.
async function latestBill(connection, orderId) {
    const [[bill]] = await connection.execute(`
        SELECT ${billFields} FROM bills b WHERE b.order_id = ? ORDER BY b.version_number DESC LIMIT 1 FOR UPDATE
    `, [orderId]);
    return bill;
}

function paymentHistory(connection, orderId, versionNumber = null) {
    const selected = versionNumber != null;
    return connection.execute(`
        SELECT p.payment_id AS paymentId, p.bill_id AS billId, b.version_number AS billVersion,
            p.amount, DATE_FORMAT(p.payment_date, '%Y-%m-%dT%H:%i:%s') AS paymentDate, p.payment_method AS paymentMethod
        FROM payments p JOIN bills b ON b.bill_id = p.bill_id
        WHERE b.order_id = ? ${selected ? 'AND b.version_number <= ?' : ''}
        ORDER BY p.payment_date, p.payment_id
    `, selected ? [orderId, versionNumber] : [orderId]);
}

function responseHistory(connection, orderId) {
    return connection.execute(`
        SELECT r.response_id AS responseId, r.bill_id AS billId, r.sender, r.message,
            DATE_FORMAT(r.created_at, '%Y-%m-%dT%H:%i:%s') AS createdAt
        FROM bill_responses r JOIN bills b ON b.bill_id = r.bill_id
        WHERE b.order_id = ? ORDER BY r.response_id
    `, [orderId]);
}

module.exports = { billStatuses, billMetadata, packBillNotes, billingEvent, appendEvent, eventPrefix,
    orderFields, billFields, currentVersion, historicalPaid, ownedClientId, billOrderId, lockOrder, latestBill,
    paymentHistory, responseHistory };
