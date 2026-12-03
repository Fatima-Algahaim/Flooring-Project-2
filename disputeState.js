const { billingEvent, appendEvent } = require('./billingRecords');

const disputeStatuses = ['open', 'under_review', 'resolved', 'rejected'];
const activeStatuses = ['open', 'under_review'];
const transitions = {
    'dispute-review': 'under_review',
    'dispute-resolved': 'resolved',
    'dispute-rejected': 'rejected'
};

function historyEntry(row, message, action) {
    return { responseId: row.responseId, sender: row.sender, message, action, createdAt: row.createdAt };
}

function shape(bill, disputeId, reason, disputeDate, history, legacy, anchored) {
    const { billId, versionNumber, orderId, customerName, serviceAddress } = bill;
    return { disputeId, billId, versionNumber, orderId, customerName, serviceAddress, disputeDate,
        reason, status: 'open', history, legacy, anchored };
}

function legacyCase(bill, rows, anchored) {
    const plain = rows.filter((row) => !row.event && row.responseId != null);
    const explanation = plain.find((row) => row.sender === 'client');
    return shape(bill, `legacy-${bill.billId}`, explanation?.message ?? null, explanation?.createdAt ?? null,
        plain.map((row) => historyEntry(row, row.message, row === explanation ? 'opened' : 'reply')), true, anchored);
}

async function disputeCases(connection, { orderId, clientId } = {}) {
    const conditions = ["(b.status = 'disputed' OR r.response_id IS NOT NULL)"];
    const params = [];
    if (orderId != null) {
        conditions.push('b.order_id = ?');
        params.push(orderId);
    }
    if (clientId != null) {
        conditions.push('o.client_id = ?');
        params.push(clientId);
    }
    const [rows] = await connection.execute(`
        SELECT b.bill_id AS billId, b.version_number AS versionNumber, b.order_id AS orderId, b.status AS billStatus,
            CONCAT(c.first_name, ' ', c.last_name) AS customerName, o.service_address AS serviceAddress,
            r.response_id AS responseId, r.sender, r.message, DATE_FORMAT(r.created_at, '%Y-%m-%dT%H:%i:%s') AS createdAt
        FROM bills b JOIN orders o ON o.order_id = b.order_id JOIN clients c ON c.client_id = o.client_id
        LEFT JOIN bill_responses r ON r.bill_id = b.bill_id
        WHERE ${conditions.join(' AND ')}
        ORDER BY b.version_number DESC, b.bill_id DESC, r.response_id
    `, params);
    const bills = new Map();
    const cases = new Map();
    for (const row of rows) {
        row.event = billingEvent(row.message);
        if (!bills.has(row.billId)) bills.set(row.billId, []);
        bills.get(row.billId).push(row);
        if (row.event?.type === 'dispute-opened' && row.sender === 'client') {
            cases.set(row.responseId, shape(row, row.responseId, row.event.text, row.createdAt,
                [historyEntry(row, row.event.text, 'opened')], false, true));
        }
    }
    for (const billRows of bills.values()) {
        if (billRows.some((row) => row.event?.type === 'dispute-legacy' && row.sender === 'anna')) {
            const legacy = legacyCase(billRows[0], billRows, true);
            cases.set(legacy.disputeId, legacy);
        }
    }

    for (const row of rows) {
        const event = row.event;
        const linked = cases.get(event?.disputeId);
        if (!linked || linked.billId !== row.billId) continue;
        const status = transitions[event.type];
        if (status && row.sender === 'anna') {
            linked.status = status;
            linked.history.push(historyEntry(row, event.text, status));
        } else if (event.type === 'dispute-reply' || event.type === 'dispute-clarification') {
            linked.history.push(historyEntry(row, event.text, event.type === 'dispute-clarification' ? 'clarification' : 'reply'));
        }
    }
    // A pre-existing disputed bill may have plain responses or no saved explanation.
    const activeOrders = new Set([...cases.values()].filter((item) => activeStatuses.includes(item.status)).map((item) => item.orderId));
    for (const billRows of bills.values()) {
        const bill = billRows[0];
        if (bill.billStatus !== 'disputed' || activeOrders.has(bill.orderId)) continue;
        const legacy = legacyCase(bill, billRows, false);
        if (!cases.has(legacy.disputeId)) {
            cases.set(legacy.disputeId, legacy);
            activeOrders.add(bill.orderId);
        }
    }
    return [...cases.values()]
        .map((item) => {
            item.history.sort((first, second) => (first.createdAt || '').localeCompare(second.createdAt || '') ||
                first.responseId - second.responseId);
            return { ...item, lastResponse: item.history.filter((entry) => entry.action !== 'opened').at(-1) ?? null };
        })
        .sort((first, second) => (second.disputeDate || '').localeCompare(first.disputeDate || '') ||
            (second.history[0]?.responseId ?? second.billId) - (first.history[0]?.responseId ?? first.billId));
}

async function anchorLegacy(connection, dispute) {
    if (dispute?.legacy && !dispute.anchored) {
        await appendEvent(connection, dispute.billId, 'anna', { type: 'dispute-legacy' });
    }
}

module.exports = { disputeStatuses, activeStatuses, disputeCases, anchorLegacy };
