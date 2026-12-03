// Fictional fixtures for the before/after reports demonstration. Requires local MySQL.
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const db = require('../dbService');
const { transaction } = require('../workflowUtils');

const demoSuffix = () => 'Analytics-' + crypto.randomBytes(4).toString('hex');
const address = '100 Fictional Analytics Lane';

async function execute(connection, statement, params = []) {
    const [result] = await connection.execute(statement, params);
    return result;
}

async function seed(manifestPath) {
    const tag = demoSuffix();
    const password = crypto.randomBytes(12).toString('hex');
    const hash = await bcrypt.hash(password, 10);
    const file = await fs.open(manifestPath, 'wx', 0o600);
    try {
        await transaction(async (connection) => {
            const run = (sql, params) => execute(connection, sql, params);
            const [calendar] = await run("SELECT DATE_FORMAT(CURRENT_TIMESTAMP, '%Y-%m-%dT%H:%i:%s') AS stamp");
            const now = new Date(calendar.stamp + 'Z').getTime();
            const stamp = (hours = 0) => new Date(now + hours * 3600000).toISOString().slice(0, 19).replace('T', ' ');
            const day = (hours = 0) => stamp(hours).slice(0, 10);
            const manifest = {
                tag, password, month: Number(day().slice(5, 7)), year: Number(day().slice(0, 4)),
                customers: {}, products: {}, actions: {}, checks: {}
            };

            async function customer(first) {
                const email = `${first.toLowerCase()}.${tag.toLowerCase()}@example.test`;
                const row = await run(`
                    INSERT INTO clients (first_name, last_name, address, phone, email, password_hash, card_last_four)
                    VALUES (?, ?, ?, '313-555-0100', ?, ?, '4242')
                `, [first, tag, address, email, hash]);
                manifest.customers[first] = { clientId: row.insertId, email, name: first + ' ' + tag };
                return row.insertId;
            }

            async function product(key, category, material, active) {
                const name = `${key} ${tag}`;
                const row = await run(`
                    INSERT INTO products (product_name, category, material, unit_price, pricing_unit, description, active)
                    VALUES (?, ?, ?, 9.99, 'sqft', ?, ?)
                `, [name, category, material, tag, active]);
                const item = { productId: row.insertId, name };
                manifest.products[key] = item;
                return item;
            }

            async function request(clientId, status = 'pending', price = 300) {
                const row = await run(`
                    INSERT INTO requests (client_id, service_address, budget, notes, status) VALUES (?, ?, ?, ?, ?)
                `, [clientId, address, price, tag, status]);
                return row.insertId;
            }

            async function room(requestId, item) {
                const row = await run(`
                    INSERT INTO rooms (request_id, product_id, room_name, square_footage)
                    VALUES (?, ?, ?, ?)
                `, [requestId, item.product.productId, item.room, item.estimated]);
                return row.insertId;
            }

            async function quote(requestId, price, status, area = 0) {
                const row = await run(`
                    INSERT INTO quotes (request_id, material_cost, labor_cost, total_price, installation_date,
                        installation_end_date, status, accepted_at, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                `, [requestId, area * 4, price - area * 4, price, day(24), day(48),
                    status, status === 'accepted' ? stamp() : null, tag]);
                return row.insertId;
            }

            async function order(clientId, price, items = [], status = 'completed') {
                const requestId = await request(clientId, 'accepted', price);
                const quoteId = await quote(requestId, price, 'accepted');
                const row = await run(`
                    INSERT INTO orders (request_id, quote_id, client_id, service_address, agreed_price,
                        scheduled_date, scheduled_end_date, actual_installation_date, completion_date, status)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                `, [requestId, quoteId, clientId, address, price, day(24), day(48),
                    status === 'completed' ? day(-24) : null, status === 'completed' ? day(-24) : null, status]);
                const orderId = row.insertId;
                for (const item of items) {
                    const roomId = await room(requestId, item);
                    await run(`
                        INSERT INTO order_items (order_id, product_id, room_id, room_name, product_name, planned_sqft,
                            installed_sqft, estimated_quantity, actual_quantity, pricing_unit, unit_price)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'sqft', ?)
                    `, [orderId, item.product.productId, roomId, item.room, item.product.name, item.estimated,
                        item.installed, item.estimated, item.actual, item.unitPrice]);
                }
                return orderId;
            }

            async function bill(orderId, total, issued, status, version = 1) {
                const row = await run(`
                    INSERT INTO bills (order_id, version_number, bill_date, material_cost, labor_cost, total_amount, notes, status)
                    VALUES (?, ?, ?, 0, ?, ?, ?, ?)
                `, [orderId, version, stamp(issued), total, total, tag, status]);
                await run(`
                    INSERT INTO bill_items (bill_id, description, quantity, unit_price, subtotal)
                    VALUES (?, 'Fictional report demonstration', 1, ?, ?)
                `, [row.insertId, total, total]);
                return row.insertId;
            }

            async function payment(billId, amount, paidAt) {
                await run("INSERT INTO payments (bill_id, amount, payment_date, payment_method) VALUES (?, ?, ?, 'Check')",
                    [billId, amount, stamp(paidAt)]);
            }

            async function invoice(clientId, { price = 300, issued, status = 'unpaid', paid = [], revision = null }) {
                const orderId = await order(clientId, price);
                const original = await bill(orderId, price, issued, revision ? 'superseded' : status);
                const current = revision ? await bill(orderId, revision.amount ?? price, revision.issued, status, 2) : original;
                for (const [amount, when, version = 1] of paid) await payment(version === 1 ? original : current, amount, when);
                return { orderId, originalBillId: original, billId: current };
            }

            const oak = await product('Oak', 'Hardwood', 'Solid oak', true);
            const maple = await product('Maple', 'Hardwood', 'Maple', true);
            const birch = await product('Birch', 'Engineered', 'Birch veneer', false);
            await product('Unused', 'Laminate', null, true);
            const leader = await customer('Leader');
            const leaderOrder = await order(leader, 1600, [
                { product: oak, room: 'Main room', estimated: 500, actual: 500, installed: 500, unitPrice: 3.50 },
                { product: oak, room: 'Side room', estimated: 300, actual: 300, installed: 300, unitPrice: 4 }
            ]);
            await payment(await bill(leaderOrder, 1600, -48, 'paid'), 1600, -15);
            manifest.checks.leaderOrder = leaderOrder;

            const challenger = await customer('Challenger');
            manifest.actions.challenger = await invoice(challenger, {
                price: 2200, issued: -72, revision: { issued: -48 }, paid: [[500, -70]]
            });

            const casey = await customer('Casey');
            const caseyRequest = await request(casey, 'quoted', 4200);
            const caseyRoom = await room(caseyRequest, { product: maple, room: 'Casey living room', estimated: 1000 });
            const caseyQuote = await quote(caseyRequest, 4200, 'pending', 1000);
            await run(`
                INSERT INTO quote_items (quote_id, product_id, room_id, item_type, description, quantity,
                    estimated_sqft, pricing_unit, unit_price, subtotal)
                VALUES (?, ?, ?, 'material', 'Maple flooring', 1000, 1000, 'sqft', 4, 4000),
                       (?, NULL, NULL, 'installation', 'Installation labor', 1, NULL, NULL, 200, 200)
            `, [caseyQuote, maple.productId, caseyRoom, caseyQuote]);
            await request(casey);
            await request(casey);
            manifest.actions.casey = { requestId: caseyRequest, quoteId: caseyQuote };

            const avery = await customer('Avery');
            for (let index = 0; index < 3; index++) await request(avery);
            await customer('Morgan');
            await customer('Pat');

            const measured = await customer('Measured');
            manifest.checks.measuredOrder = await order(measured, 500, [
                { product: oak, room: 'Office', estimated: 100, actual: 110, installed: 80, unitPrice: 3 },
                { product: birch, room: 'Hall', estimated: 80, actual: 60, installed: 55, unitPrice: 2 },
                { product: birch, room: 'Legacy room', estimated: 40, actual: null, installed: null, unitPrice: 2 }
            ]);
            await order(measured, 500, [
                { product: maple, room: 'Scheduled room', estimated: 100, actual: 500, installed: 900, unitPrice: 3 }
            ], 'scheduled');

            const slow = await customer('Slow');
            manifest.actions.slow = await invoice(slow, {
                issued: -216, paid: [[100, -192]], revision: { issued: -24 }
            });
            manifest.actions.slow.paymentDate = day(-24);
            manifest.actions.slow.paymentTime = stamp(-24).slice(11);
            manifest.checks.disputed = await invoice(slow, { issued: -408, status: 'disputed' });
            await run("INSERT INTO bill_responses (bill_id, sender, message) VALUES (?, 'client', 'Fictional delivery concern')",
                [manifest.checks.disputed.billId]);

            const late = await customer('Late');
            await invoice(late, { issued: -480, status: 'paid', paid: [[300, -72]] });
            await invoice(late, { issued: -432 });

            const grace = await customer('Grace');
            await invoice(grace, { issued: -480, status: 'paid', paid: [[300, -288]] });
            await invoice(grace, { issued: -384, status: 'paid', paid: [[300, -24]] });

            manifest.checks.oneOverdue = await invoice(await customer('OneOverdue'), { issued: -216 });
            manifest.checks.fresh = await invoice(await customer('Fresh'), { issued: -72 });
            const prompt = await customer('Prompt');
            await invoice(prompt, { issued: -20, status: 'paid', paid: [[300, -1]] });
            await invoice(prompt, { issued: -48, status: 'paid', paid: [[300, -24]] });
            manifest.actions.credited = await invoice(await customer('Credited'), {
                issued: -4, paid: [[100, -3]], revision: { issued: -2 }
            });
            const mixed = await customer('Mixed');
            await invoice(mixed, { issued: -48, status: 'paid', paid: [[300, -46]] });
            await invoice(mixed, { issued: -2 });
            await invoice(await customer('TwentyFive'), { issued: -49, status: 'paid', paid: [[300, -24]] });
            await invoice(await customer('Repriced'), {
                issued: -50, status: 'paid', paid: [[200, -49]], revision: { amount: 200, issued: -20 }
            });
            await invoice(await customer('SameTerms'), {
                issued: -50, status: 'paid', paid: [[300, -49]], revision: { issued: -20 }
            });

            await file.writeFile(JSON.stringify(manifest, null, 2) + '\n');
        });
    } catch (error) {
        await fs.unlink(manifestPath);
        throw error;
    } finally {
        await file.close();
    }
    console.log(`Fictional analytics fixtures created. Demo identifiers and temporary password are in ${manifestPath}.`);
}

async function cleanup(manifestPath) {
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    if (!/^Analytics-[\da-f]{8}$/.test(manifest.tag)) throw new Error('Invalid analytics fixture manifest.');
    const clients = Object.values(manifest.customers);
    const products = Object.values(manifest.products);
    const clientIds = clients.map((row) => row.clientId);
    const productIds = products.map((row) => row.productId);
    for (const list of [clientIds, productIds]) {
        if (!list.length || !list.every((value) => Number.isInteger(value) && value > 0)) throw new Error('Invalid fixture identifiers.');
    }
    const marks = (list) => list.map(() => '?').join(', ');
    await transaction(async (connection) => {
        const run = (statement, params) => execute(connection, statement, params);
        const found = await run(`
            SELECT client_id AS clientId, email FROM clients WHERE client_id IN (${marks(clientIds)}) AND last_name = ? FOR UPDATE
        `, [...clientIds, manifest.tag]);
        if (found.length !== clients.length || found.some((row) => !clients.some((client) =>
            client.clientId === row.clientId && client.email === row.email))) {
            throw new Error('Fixture customers no longer match the manifest. Cleanup stopped.');
        }
        const foundProducts = await run(`
            SELECT product_id AS productId, product_name AS name FROM products
            WHERE product_id IN (${marks(productIds)}) AND description = ? FOR UPDATE
        `, [...productIds, manifest.tag]);
        if (foundProducts.length !== products.length || foundProducts.some((row) => !products.some((product) =>
            product.productId === row.productId && product.name === row.name))) {
            throw new Error('Fixture products no longer match the manifest. Cleanup stopped.');
        }
        const requests = await run(`SELECT request_id AS requestId FROM requests WHERE client_id IN (${marks(clientIds)}) FOR UPDATE`, clientIds);
        const requestIds = requests.map((row) => row.requestId);
        if (requestIds.length) {
            const requestMarks = marks(requestIds);
            const orders = await run(`SELECT order_id AS orderId FROM orders WHERE request_id IN (${requestMarks}) FOR UPDATE`, requestIds);
            const orderIds = orders.map((row) => row.orderId);
            if (orderIds.length) {
                const orderMarks = marks(orderIds);
                for (const table of ['payments', 'bill_responses', 'bill_items']) {
                    await run(`DELETE child FROM ${table} child JOIN bills b ON b.bill_id = child.bill_id WHERE b.order_id IN (${orderMarks})`, orderIds);
                }
                await run(`DELETE FROM bills WHERE order_id IN (${orderMarks})`, orderIds);
                await run(`DELETE FROM order_items WHERE order_id IN (${orderMarks})`, orderIds);
                await run(`DELETE FROM orders WHERE order_id IN (${orderMarks})`, orderIds);
            }
            await run(`DELETE FROM negotiations WHERE request_id IN (${requestMarks})`, requestIds);
            await run(`DELETE child FROM quote_items child JOIN quotes q ON q.quote_id = child.quote_id WHERE q.request_id IN (${requestMarks})`, requestIds);
            await run(`DELETE FROM quotes WHERE request_id IN (${requestMarks})`, requestIds);
            await run(`DELETE FROM photos WHERE request_id IN (${requestMarks})`, requestIds);
            await run(`DELETE FROM rooms WHERE request_id IN (${requestMarks})`, requestIds);
            await run(`DELETE FROM requests WHERE request_id IN (${requestMarks})`, requestIds);
        }
        await run(`DELETE FROM products WHERE product_id IN (${marks(productIds)}) AND description = ?`, [...productIds, manifest.tag]);
        await run(`DELETE FROM clients WHERE client_id IN (${marks(clientIds)}) AND last_name = ?`, [...clientIds, manifest.tag]);
    });
    await fs.unlink(manifestPath);
    console.log(`Removed the marked ${manifest.tag} figures and their report demonstration records.`);
}

(async () => {
    const [command, manifestPath] = process.argv.slice(2);
    if (!['seed', 'cleanup'].includes(command) || !manifestPath) throw new Error('Usage: node database/analytics-demo.js seed|cleanup <manifest.json>');
    if (!['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST)) {
        throw new Error('The demonstration script requires a local MySQL connection.');
    }
    await (command === 'seed' ? seed : cleanup)(manifestPath);
})().catch((error) => {
    console.error(error.code || error.message);
    process.exitCode = 1;
}).finally(() => db.end());
