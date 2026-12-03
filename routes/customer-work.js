const express = require('express');
const db = require('../dbService');

const router = express.Router();
const openRequests = ['pending', 'quoted', 'negotiating'];

function fail(status, message) {
    throw Object.assign(new Error(message), { status });
}

async function rows(connection, sql, values) {
    const [result] = await connection.execute({ sql, dateStrings: true }, values);
    return result;
}

async function transaction(work) {
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const result = await work(connection);
        await connection.commit();
        return result;
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

router.use((req, res, next) => {
    if (!req.session.client_id) {
        return res.status(401).json({ message: 'Please log in first.' });
    }
    res.set('Cache-Control', 'private, no-store');
    next();
});

function id(value) {
    if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 2147483647) {
        fail(400, 'Invalid record number.');
    }
    return Number(value);
}

function message(value, required) {
    const note = typeof value === 'string' ? value.trim() : '';
    if ((required && !note) || note.length > 2000) {
        fail(400, 'Enter a message of up to 2,000 characters.');
    }
    return note;
}

router.get('/quotes', async (req, res) => {
    const clientId = req.session.client_id;
    const [projects, quotes, items, negotiations] = await Promise.all([
        rows(db, `SELECT request_id, service_address, status FROM requests
            WHERE client_id = ? ORDER BY request_id DESC`, [clientId]),
        rows(db, `SELECT q.* FROM quotes q JOIN requests r USING (request_id)
            WHERE r.client_id = ? ORDER BY q.version_number DESC`, [clientId]),
        rows(db, `SELECT i.*, rm.room_name FROM quote_items i JOIN quotes q USING (quote_id)
            JOIN requests r USING (request_id) LEFT JOIN rooms rm ON rm.room_id = i.room_id
            WHERE r.client_id = ? ORDER BY i.quote_item_id`, [clientId]),
        rows(db, `SELECT n.*, q.version_number FROM negotiations n JOIN requests r USING (request_id)
            LEFT JOIN quotes q ON q.quote_id = n.quote_id AND q.request_id = n.request_id
            WHERE r.client_id = ? ORDER BY n.created_at, n.negotiation_id`, [clientId])
    ]);
    res.json({ projects, quotes, items, negotiations });
});

router.post('/quotes/:requestId/:action', async (req, res) => {
    const requestId = id(req.params.requestId);
    const clientId = req.session.client_id;
    const action = req.params.action;
    if (!['accept', 'reject', 'negotiate', 'cancel'].includes(action)) {
        fail(400, 'Unknown quote action.');
    }
    const body = req.body || {};

    await transaction(async connection => {
        // Anna's quote writers should take this same request lock first.
        const [project] = await rows(connection, `SELECT * FROM requests
            WHERE request_id = ? AND client_id = ? FOR UPDATE`, [requestId, clientId]);
        if (!project) fail(404, 'Project not found.');
        if (!openRequests.includes(project.status)) fail(409, 'This request is closed.');

        if (action === 'cancel') {
            await rows(connection, "UPDATE quotes SET status = 'canceled' WHERE request_id = ? AND status = 'pending'", [requestId]);
            await rows(connection, "UPDATE requests SET status = 'canceled' WHERE request_id = ?", [requestId]);
            return;
        }

        const [quote] = await rows(connection, `SELECT * FROM quotes
            WHERE request_id = ? ORDER BY version_number DESC LIMIT 1 FOR UPDATE`, [requestId]);

        if (!quote || quote.quote_id !== id(body.quote_id) || quote.status !== 'pending') {
            fail(409, 'This quote is no longer available. Reload the page to see the latest version.');
        }

        if (action === 'accept') {
            const [roomCount] = await rows(connection,
                'SELECT COUNT(*) AS total FROM rooms WHERE request_id = ?', [requestId]);
            if (!roomCount.total) fail(409, 'The project has no rooms to install.');

            const order = await rows(connection, `INSERT INTO orders
                (request_id, quote_id, client_id, service_address, agreed_price, scheduled_date, scheduled_end_date)
                SELECT r.request_id, q.quote_id, r.client_id, r.service_address, q.total_price,
                    q.installation_date, q.installation_end_date
                FROM requests r JOIN quotes q USING (request_id) WHERE q.quote_id = ?`, [quote.quote_id]);

            const items = await rows(connection, `INSERT INTO order_items
                (order_id, room_id, product_id, room_name, product_name, planned_sqft,
                 estimated_quantity, pricing_unit, unit_price)
                SELECT ?, rm.room_id, rm.product_id, rm.room_name, p.product_name, rm.square_footage,
                    COALESCE(i.quantity, CASE
                        WHEN p.pricing_unit = 'box' THEN CEIL(rm.square_footage / p.coverage_per_box)
                        ELSE rm.square_footage END),
                    COALESCE(i.pricing_unit, p.pricing_unit), COALESCE(i.unit_price, p.unit_price)
                FROM rooms rm JOIN products p USING (product_id)
                LEFT JOIN quote_items i ON i.quote_id = ? AND i.room_id = rm.room_id
                    AND i.product_id = rm.product_id
                    AND i.quote_item_id = (
                        SELECT material.quote_item_id FROM quote_items material
                        WHERE material.quote_id = i.quote_id AND material.room_id = rm.room_id
                            AND material.product_id = rm.product_id AND LOWER(material.item_type) = 'material'
                        ORDER BY material.quote_item_id
                        LIMIT 1
                    )
                WHERE rm.request_id = ? AND (i.quote_item_id IS NOT NULL
                    OR p.pricing_unit = 'sqft' OR (p.pricing_unit = 'box' AND p.coverage_per_box > 0))`,
            [order.insertId, quote.quote_id, requestId]);
            if (items.affectedRows !== roomCount.total) {
                fail(409, 'Anna needs to add a material quantity for every room before this quote can be accepted.');
            }

            await rows(connection, "UPDATE quotes SET status = 'accepted', accepted_at = NOW() WHERE quote_id = ?", [quote.quote_id]);
            await rows(connection, "UPDATE requests SET status = 'accepted' WHERE request_id = ?", [requestId]);
            return;
        }

        const offeredPrice = body.proposed_price;
        const hasPrice = offeredPrice != null && offeredPrice !== '';
        if (action === 'negotiate' && hasPrice &&
            ((typeof offeredPrice !== 'number' && typeof offeredPrice !== 'string') ||
                !/^\d{1,10}(\.\d{1,2})?$/.test(String(offeredPrice)))) {
            fail(400, 'Enter a valid proposed price with up to two decimal places.');
        }
        const note = message(body.message, action === 'negotiate' && !hasPrice);
        if (action === 'negotiate' || note) {
            await rows(connection, `INSERT INTO negotiations (request_id, quote_id, sender, message, proposed_price)
                VALUES (?, ?, 'client', ?, ?)`,
            [requestId, quote.quote_id, note || 'Counterproposal', action === 'negotiate' && hasPrice ? offeredPrice : null]);
        }
        if (action === 'reject') {
            await rows(connection, "UPDATE quotes SET status = 'rejected' WHERE quote_id = ?", [quote.quote_id]);
        }
        await rows(connection, 'UPDATE requests SET status = ? WHERE request_id = ?',
            [action === 'reject' ? 'rejected' : 'negotiating', requestId]);
    });

    const messages = {
        accept: 'Quote accepted and installation order created.',
        reject: 'Quote rejected.',
        negotiate: 'Counterproposal or note sent.',
        cancel: 'Project request canceled.'
    };
    res.json({ message: messages[action] });
});

router.get('/orders', async (req, res) => {
    const clientId = req.session.client_id;
    const [orders, items] = await Promise.all([
        rows(db, `SELECT o.*, q.version_number FROM orders o JOIN quotes q USING (quote_id)
            WHERE o.client_id = ? ORDER BY o.order_id DESC`, [clientId]),
        rows(db, `SELECT i.* FROM order_items i JOIN orders o USING (order_id)
            WHERE o.client_id = ? ORDER BY i.order_item_id`, [clientId])
    ]);
    res.json({ orders, items });
});

router.get('/bills', async (req, res) => {
    const clientId = req.session.client_id;
    const [bills, items, responses, clients] = await Promise.all([
        rows(db, `SELECT b.*, o.request_id, p.payment_date, p.amount AS paid_amount
            FROM bills b JOIN orders o USING (order_id) LEFT JOIN payments p USING (bill_id)
            WHERE o.client_id = ? ORDER BY b.order_id DESC, b.version_number DESC`, [clientId]),
        rows(db, `SELECT i.* FROM bill_items i JOIN bills b USING (bill_id) JOIN orders o USING (order_id)
            WHERE o.client_id = ? ORDER BY i.bill_item_id`, [clientId]),
        rows(db, `SELECT r.* FROM bill_responses r JOIN bills b USING (bill_id) JOIN orders o USING (order_id)
            WHERE o.client_id = ? ORDER BY r.created_at, r.response_id`, [clientId]),
        rows(db, 'SELECT card_last_four FROM clients WHERE client_id = ?', [clientId])
    ]);
    res.json({ bills, items, responses, cardLastFour: clients[0]?.card_last_four });
});

router.post('/bills/:orderId/:action', async (req, res) => {
    const orderId = id(req.params.orderId);
    const action = req.params.action;
    const clientId = req.session.client_id;
    if (!['pay', 'dispute'].includes(action)) fail(400, 'Unknown bill action.');
    const body = req.body || {};

    await transaction(async connection => {
        // Anna's billing writers should take this same order lock first.
        const [order] = await rows(connection, `SELECT order_id FROM orders
            WHERE order_id = ? AND client_id = ? FOR UPDATE`, [orderId, clientId]);
        if (!order) fail(404, 'Order not found.');

        const [bill] = await rows(connection, `SELECT * FROM bills
            WHERE order_id = ? ORDER BY version_number DESC LIMIT 1 FOR UPDATE`, [orderId]);
        if (!bill || bill.bill_id !== id(body.bill_id) || bill.status !== 'unpaid') {
            fail(409, 'This bill is no longer available for payment or dispute. Reload to see its status.');
        }

        const [paid] = await rows(connection, `SELECT p.payment_id FROM payments p
            JOIN bills b USING (bill_id) WHERE b.order_id = ? LIMIT 1 FOR UPDATE`, [orderId]);
        if (paid) fail(409, 'This order has already been paid.');

        if (action === 'pay') {
            const [client] = await rows(connection, 'SELECT card_last_four FROM clients WHERE client_id = ?', [clientId]);
            if (!/^\d{4}$/.test(client?.card_last_four || '')) fail(409, 'No demo card is registered.');
            await rows(connection, `INSERT INTO payments (bill_id, amount, payment_method)
                VALUES (?, ?, 'Demo Credit Card')`, [bill.bill_id, bill.total_amount]);
            await rows(connection, "UPDATE bills SET status = 'paid' WHERE bill_id = ?", [bill.bill_id]);
        } else {
            await rows(connection, `INSERT INTO bill_responses (bill_id, sender, message)
                VALUES (?, 'client', ?)`, [bill.bill_id, message(body.message, true)]);
            await rows(connection, "UPDATE bills SET status = 'disputed' WHERE bill_id = ?", [bill.bill_id]);
        }
    });
    res.json({ message: action === 'pay' ? 'Demo payment recorded.' : 'Bill dispute sent.' });
});

router.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.status) return res.status(error.status).json({ message: error.message });
    if (error.code === 'ER_DUP_ENTRY') {
        return res.status(409).json({ message: 'This action has already been recorded.' });
    }
    console.error(error.code || error.name);
    res.status(500).json({ message: 'Unable to complete the request.' });
});

module.exports = router;
