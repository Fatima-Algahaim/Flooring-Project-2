const db = require('./dbService');
const { WorkflowError, id, text, listQuery, transaction } = require('./workflowUtils');
const { hundredths } = require('./private/admin/quoteMath');
const { getBill } = require('./billingService');
const records = require('./billingRecords');
const { disputeStatuses, activeStatuses, disputeCases, anchorLegacy } = require('./disputeState');

function disputeKey(value) {
    return typeof value === 'string' && /^legacy-\d+$/.test(value)
        ? `legacy-${id(value.slice(7), 'dispute ID')}`
        : id(value, 'dispute ID');
}

async function locate(key, owner = null) {
    const legacy = typeof key === 'string';
    const values = [legacy ? Number(key.slice(7)) : key];
    if (owner != null) values.push(owner);
    const [[row]] = await db.execute(`
        SELECT b.order_id AS orderId FROM bills b JOIN orders o ON o.order_id = b.order_id
        ${legacy ? '' : 'JOIN bill_responses r ON r.bill_id = b.bill_id'}
        WHERE ${legacy ? 'b.bill_id' : 'r.response_id'} = ? ${owner == null ? '' : 'AND o.client_id = ?'}
    `, values);
    if (!row) throw new WorkflowError(404, 'Dispute not found.');
    return row.orderId;
}

async function findCase(connection, orderId, key) {
    const match = (await disputeCases(connection, { orderId })).find((item) => item.disputeId === key);
    if (!match) throw new WorkflowError(404, 'Dispute not found.');
    return match;
}

function publicCase(item, includeHistory = false) {
    const { legacy, anchored, history, ...details } = item;
    return includeHistory ? { ...details, history } : details;
}

async function listDisputes(query) {
    const { term, status, page, pageSize } = listQuery(query, disputeStatuses);
    const cases = await disputeCases(db);
    const counts = { total: cases.length, open: 0, under_review: 0, resolved: 0, rejected: 0 };
    for (const item of cases) counts[item.status]++;
    const needle = term.toLowerCase();
    const number = needle.replace(/^#\s*/, '');
    const filtered = cases.filter((item) => (status === 'all' || item.status === status) && (!needle ||
        [item.billId, item.disputeId, item.orderId].some((value) => String(value) === number) ||
        [item.customerName, item.serviceAddress, item.reason].some((value) => value?.toLowerCase().includes(needle))));
    return { disputes: filtered.slice((page - 1) * pageSize, page * pageSize).map((item) => publicCase(item)),
        counts, matched: filtered.length, page, pageSize };
}

async function getDispute(disputeId, owner = null) {
    const key = disputeKey(disputeId);
    const orderId = await locate(key, owner);
    const item = await findCase(db, orderId, key);
    const bill = await getBill(item.billId, owner);
    const latest = bill.versions.find((version) => version.isCurrent);
    const currentBill = bill.isCurrent || !latest ? bill : await getBill(latest.billId, owner);
    return { ...publicCase(item, true), bill, currentBill };
}

async function openCustomerDispute({ clientId, billId, reason }) {
    const owner = records.ownedClientId(clientId);
    const key = id(billId, 'bill ID');
    const explanation = text(reason, 'Dispute reason', 4000, true);
    const orderId = await records.billOrderId(key, owner);
    return transaction(async (connection) => {
        await records.lockOrder(connection, orderId, owner);
        const latest = await records.latestBill(connection, orderId);
        if (!latest || latest.billId !== key || !['unpaid', 'paid'].includes(latest.status)) {
            throw new WorkflowError(409, 'Only the current bill without an active dispute can be disputed.');
        }
        const disputeId = await records.appendEvent(connection, key, 'client', { type: 'dispute-opened', text: explanation });
        await connection.execute("UPDATE bills SET status = 'disputed' WHERE bill_id = ?", [key]);
        return { disputeId, billId: key, status: 'open' };
    });
}

async function writeDispute(disputeId, { type, message, owner = null }) {
    const key = disputeKey(disputeId);
    const orderId = await locate(key, owner);
    return transaction(async (connection) => {
        await records.lockOrder(connection, orderId, owner);
        const latest = await records.latestBill(connection, orderId);
        const item = await findCase(connection, orderId, key);
        if (!latest || latest.status !== 'disputed' || !activeStatuses.includes(item.status)) {
            throw new WorkflowError(409, 'This dispute is closed or no longer active.');
        }
        if (type === 'review' && item.status !== 'open') throw new WorkflowError(409, 'This dispute is already under review.');
        await anchorLegacy(connection, item);
        const responseId = await records.appendEvent(connection, item.billId, owner == null ? 'anna' : 'client',
            { type: `dispute-${type}`, disputeId: key, text: message });
        let status = item.status;
        if (type === 'review') status = 'under_review';
        if (type === 'resolved' || type === 'rejected') {
            const [payments] = await records.paymentHistory(connection, orderId);
            const paid = payments.reduce((sum, payment) => sum + hundredths(payment.amount, 'Payment amount'), 0n);
            const restored = paid >= hundredths(latest.totalAmount, 'Bill total') ? 'paid' : 'unpaid';
            await connection.execute('UPDATE bills SET status = ? WHERE bill_id = ?', [restored, latest.billId]);
            status = type;
        }
        return { disputeId: key, responseId, status };
    });
}

function respond(disputeId, body) {
    const kind = body?.kind ?? 'reply';
    if (!['reply', 'clarification'].includes(kind)) throw new WorkflowError(400, 'Choose a reply or clarification request.');
    return writeDispute(disputeId, { type: kind, message: text(body?.message, 'Response', 4000, true) });
}

function updateStatus(disputeId, body) {
    const type = { under_review: 'review', resolved: 'resolved', rejected: 'rejected' }[body?.status];
    if (!['review', 'resolved', 'rejected'].includes(type)) throw new WorkflowError(400, 'Choose Under Review, Resolved or Rejected.');
    const message = text(body?.message, 'Explanation', 4000, type === 'rejected') ??
        (type === 'review' ? 'Review started.' : 'Dispute resolved.');
    return writeDispute(disputeId, { type, message });
}

async function getCustomerDisputes({ clientId }) {
    const cases = await disputeCases(db, { clientId: records.ownedClientId(clientId) });
    return { disputes: cases.map((item) => publicCase(item)) };
}

function getCustomerDispute({ clientId, disputeId }) {
    return getDispute(disputeId, records.ownedClientId(clientId));
}

function replyAsCustomer({ clientId, disputeId, message }) {
    return writeDispute(disputeId, { type: 'reply', owner: records.ownedClientId(clientId),
        message: text(message, 'Response', 4000, true) });
}

module.exports = { listDisputes, getDispute, respond, updateStatus,
    openCustomerDispute, getCustomerDisputes, getCustomerDispute, replyAsCustomer };
