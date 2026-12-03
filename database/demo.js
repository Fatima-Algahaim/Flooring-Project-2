// Development fixture for the five reports. Run from the project root.
const { randomBytes } = require('node:crypto');
const bcrypt = require('bcryptjs');
const db = require('../dbService');

async function seedDemo() {
    const suffix = Date.now().toString(36);
    const password = randomBytes(12).toString('hex');
    const passwordHash = await bcrypt.hash(password, 10);
    const address = '100 Fictional Demo Lane';
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        async function run(sql, values = []) {
            const [result] = await connection.execute(sql, values);
            return result;
        }

        const products = await run('SELECT product_id FROM products WHERE active = TRUE ORDER BY product_id LIMIT 1');
        if (!products.length) throw new Error('Load the sample flooring products first.');
        const productId = products[0].product_id;
        // Make the fixture visible even if the development database has existing results.
        const [totals] = await run(`SELECT COALESCE(MAX(total), 0) AS top_paid FROM (
            SELECT SUM(p.amount) AS total FROM orders o JOIN bills b USING (order_id)
            JOIN payments p USING (bill_id)
            WHERE o.status = 'completed' AND b.status = 'paid' GROUP BY o.client_id
        ) customer_totals`);
        const [areas] = await run(`SELECT COALESCE(MAX(area), 0) AS top_area FROM (
            SELECT SUM(i.installed_sqft) AS area FROM orders o JOIN order_items i USING (order_id)
            WHERE o.status = 'completed' GROUP BY o.order_id
        ) project_areas`);
        const total = Number(totals.top_paid) + 1200;
        const area = Number(areas.top_area) + 200;
        if (total > 9999999999.99 || area + 200 > 99999999.99) {
            throw new Error('Report totals are too large to create a leading fixture within the existing schema.');
        }

        async function client(first) {
            const last = 'Demo-' + suffix;
            const email = first.toLowerCase() + '.' + suffix + '@example.test';
            const result = await run(`INSERT INTO clients
                (first_name, last_name, address, phone, email, password_hash, card_last_four)
                VALUES (?, ?, ?, '313-555-0100', ?, ?, '4242')`, [first, last, address, email, passwordHash]);
            return { id: result.insertId, email, name: first + ' ' + last };
        }

        async function project(clientId, sqft, status, quoteStatus, price) {
            const request = await run(`INSERT INTO requests (client_id, service_address, budget, status)
                VALUES (?, ?, ?, ?)`, [clientId, address, price, status]);
            const requestId = request.insertId;
            const room = await run(`INSERT INTO rooms (request_id, product_id, room_name, square_footage)
                VALUES (?, ?, 'Demo Room', ?)`, [requestId, productId, sqft]);
            if (!quoteStatus) return { requestId };

            const quote = await run(`INSERT INTO quotes
                (request_id, material_cost, labor_cost, total_price, installation_date, status, accepted_at)
                VALUES (?, 700, ?, ?, DATE_ADD(CURDATE(), INTERVAL 7 DAY), ?,
                    CASE WHEN ? = 'accepted' THEN NOW() ELSE NULL END)`,
            [requestId, price - 700, price, quoteStatus, quoteStatus]);
            return { requestId, quoteId: quote.insertId, roomId: room.insertId };
        }

        const shopper = await client('Casey');
        const inactive = await client('Morgan');
        const buyer = await client('Jordan');
        const awaitingQuote = await project(shopper.id, area + 200, 'quoted', 'pending', 2200);
        await project(shopper.id, 90, 'pending', null, 900);
        await project(shopper.id, 120, 'pending', null, 900);

        const completed = await project(buyer.id, area, 'accepted', 'accepted', total);
        const order = await run(`INSERT INTO orders
            (request_id, quote_id, client_id, service_address, agreed_price, status, completion_date)
            VALUES (?, ?, ?, ?, ?, 'completed', CURDATE())`,
        [completed.requestId, completed.quoteId, buyer.id, address, total]);
        await run(`INSERT INTO order_items
            (order_id, room_id, product_id, room_name, product_name, planned_sqft, installed_sqft,
             estimated_quantity, actual_quantity, pricing_unit, unit_price)
            SELECT ?, ?, product_id, 'Demo Room', product_name, ?, ?, ?, ?, pricing_unit, unit_price
            FROM products WHERE product_id = ?`,
        [order.insertId, completed.roomId, area, area, area, area, productId]);
        const bill = await run(`INSERT INTO bills
            (order_id, material_cost, labor_cost, total_amount, notes)
            VALUES (?, 700, ?, ?, 'Demo bill')`, [order.insertId, total - 700, total]);

        await connection.commit();
        return {
            password, shopper, inactive, buyer, awaitingQuote, completed,
            completedOrderId: order.insertId, billId: bill.insertId,
            plannedArea: area + 200, productId
        };
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

if (require.main === module) {
    seedDemo().then(result => console.log(JSON.stringify(result, null, 2)))
        .catch(error => {
            console.error(error.code || error.message);
            process.exitCode = 1;
        })
        .finally(() => db.end());
}

module.exports = seedDemo;
