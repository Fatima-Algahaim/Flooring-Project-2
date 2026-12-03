// Run only against a disposable integration database seeded by database/analytics-demo.js.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const bcrypt = require('bcryptjs');
require('dotenv').config({ quiet: true });
const db = require('../dbService');

const base = new URL(process.env.INTEGRATION_URL || 'http://localhost:5077');
const fixture = JSON.parse(readFileSync(process.env.ANALYTICS_MANIFEST, 'utf8'));
const annaCredentials = JSON.parse(readFileSync(process.env.INTEGRATION_AUTH_FILE, 'utf8'));
const { actions, customers, products, checks } = fixture;
assert.ok(['localhost', '127.0.0.1'].includes(base.hostname) && /^flooring_integration_[a-f\d]+$/.test(process.env.DB_NAME));
assert.match(fixture.tag, /^Analytics-[a-f\d]{8}$/i);

function visit() {
    let cookie = '';
    return async function request(method, path, expected, body, options = {}) {
        const headers = { ...options.headers };
        if (cookie) headers.Cookie = cookie;
        if (!['GET', 'HEAD'].includes(method) && !options.omitOrigin) headers.Origin ??= base.origin;
        if (body && !(body instanceof FormData)) {
            headers['Content-Type'] = 'application/json';
            body = JSON.stringify(body);
        }
        const result = await fetch(new URL(path, base), { method, headers, redirect: 'manual', body });
        if (result.headers.get('set-cookie')) cookie = result.headers.get('set-cookie').split(';')[0];
        const isJSON = result.headers.get('content-type')?.startsWith('application/json');
        const data = isJSON ? await result.json() : Buffer.from(await result.arrayBuffer());
        const statuses = Array.isArray(expected) ? expected : [expected];
        assert.ok(statuses.includes(result.status), method + ' ' + path + ' returned ' + result.status +
            ' (expected ' + expected + ')' + (isJSON ? ' ' + JSON.stringify(data) : ''));
        return { status: result.status, data, cookie, headers: result.headers };
    };
}

function registration(label, password = randomUUID()) {
    const user = { email: label + '.' + randomUUID() + '@example.test', password };
    return { ...user, first_name: 'Integration', last_name: label, address: '100 Fictional Integration Lane',
        phone: '313-555-0100', card_last_four: '4242' };
}

async function register(request, label) {
    const account = registration(label);
    const created = await request('POST', '/api/clients/register', 201, account);
    assert.equal(created.headers.get('cache-control'), 'no-store');
    const login = await request('POST', '/api/clients/login', 200, { email: account.email, password: account.password });
    assert.match(login.headers.get('set-cookie'), /HttpOnly/);
    assert.match(login.headers.get('set-cookie'), /SameSite=Lax/);
    const details = await request('GET', '/api/clients/me', 200);
    assert.equal(details.headers.get('cache-control'), 'no-store');
    return details;
}

async function testCustomerPasswords() {
    const customer = visit();
    const prefix = 'é'.repeat(35);
    for (const suffix of ['x', 'xy', 'xyz']) {
        const password = prefix + suffix;
        const bytes = Buffer.byteLength(password);
        const allowed = bytes <= 72;
        const account = registration('Boundary', password);
        await customer('POST', '/api/clients/register', allowed ? 201 : 400, account);
        await customer('POST', '/api/clients/login', allowed ? 200 : 400, { email: account.email, password });
    }

    const effectivePassword = prefix + 'xy';
    const legacy = registration('LegacyCredential', effectivePassword);
    const { data: { client_id: clientId } } = await customer('POST', '/api/clients/register', 201, legacy);
    // Recreate a historic bcrypt hash issued before the UTF-8 byte limit was enforced.
    const historicalPassword = effectivePassword + 'old suffix';
    const hash = await bcrypt.hash(historicalPassword, 10);
    await db.execute('UPDATE clients SET password_hash = ? WHERE client_id = ?', [hash, clientId]);
    await customer('POST', '/api/clients/login', 400, { email: legacy.email, password: historicalPassword });
    await customer('POST', '/api/clients/login', 400, { email: legacy.email, password: effectivePassword + 'different suffix' });
    await customer('POST', '/api/clients/login', 200, { email: legacy.email, password: effectivePassword });
    const nextPassword = randomUUID();
    execFileSync(process.execPath, [path.join(__dirname, '../scripts/reset-customer-password.js'), legacy.email],
        { input: nextPassword, stdio: ['pipe', 'pipe', 'pipe'] });
    assert.equal((await customer('GET', '/api/clients/me', 401)).headers.get('cache-control'), 'no-store');
    await customer('POST', '/api/clients/login', 401, { email: legacy.email, password: effectivePassword });
    await customer('POST', '/api/clients/login', 200, { email: legacy.email, password: nextPassword });
    assert.equal((await customer('GET', '/api/clients/me', 200)).data.client_id, clientId);
}

async function testFuturePayment(anna) {
    const { data: clock } = await anna('GET', '/api/admin/bills/payment-clock', 200);
    assert.match(clock.stamp, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);
    const target = actions.slow.billId;
    const billPath = '/api/admin/bills/' + target;
    const bill = (await anna('GET', billPath, 200)).data;
    assert.equal(bill.remainingBalance, '200.00');
    const [[{ future }]] = await db.query("SELECT DATE_FORMAT(CURRENT_TIMESTAMP + INTERVAL 10 MINUTE, '%Y-%m-%dT%H:%i:%s') AS future");
    const [paymentDate, paymentTime] = future.split('T');
    const reportResults = async () => Promise.all([8, 9, 10].map(async (number) => {
        const { data } = await anna('GET', '/api/reports/' + number, 200);
        return number === 8 ? data.map(({ days_outstanding, ...row }) => row) : data;
    }));
    const before = await reportResults();
    const result = await anna('POST', billPath + '/payments', 400, {
        amount: '200', paymentDate, paymentTime, paymentMethod: 'Check', idempotencyKey: randomUUID()
    });
    assert.match(result.data.message, /future/);
    assert.deepEqual((await anna('GET', billPath, 200)).data, bill);
    assert.deepEqual(await reportResults(), before);
}

function login(request, name) {
    return request('POST', '/api/clients/login', 200, { email: customers[name].email, password: fixture.password });
}

async function submitProject(request, name) {
    const { data } = await request('POST', '/api/requests', 201, {
        service_address: '100 Fictional Integration Lane', budget: '600.00',
        rooms: [{ room_name: name, length: 12, width: 10, product_id: products.Oak.productId }]
    });
    return data.request_id;
}

function pay(request, billId, amount, idempotencyKey = randomUUID(), expected = 201) {
    return request('POST', '/api/customer/bills/' + billId + '/payments', expected, { amount, idempotencyKey });
}

async function reports(anna) {
    return Promise.all(Array.from({ length: 10 }, async (_, i) => {
        const n = i + 1;
        const query = n === 3 ? '?month=' + fixture.month + '&year=' + fixture.year : '';
        const { data } = await anna('GET', '/api/reports/' + n + query, 200);
        assert.ok(data.length > 0, 'Report ' + n + ' should contain meaningful data');
        return data;
    }));
}

function findCustomer(rows, name) {
    return rows.find(row => row.customer === customers[name].name);
}

function assertReports(results, after, caseyOrderId) {
    const [best, shoppers, sales, inactive, largest, materials, costs, overdue, problem, excellent] = results;
    assert.equal(best[0].customer, customers[after ? 'Challenger' : 'Leader'].name);
    assert.equal(Number(best[0].total_paid), after ? 2200 : 1600);
    assert.equal(Number(best[0].completed_projects), 1);
    assert.equal(Boolean(findCustomer(shoppers, 'Casey')), !after);
    assert.ok(findCustomer(shoppers, 'Avery'));
    assert.equal(sales.some(row => row.request_id === actions.casey.requestId && Number(row.quoted_amount) === 4200), after);
    assert.equal(Boolean(findCustomer(inactive, 'Morgan')), !after);
    assert.ok(findCustomer(inactive, 'Pat'));
    assert.equal(largest[0].order_id, after ? caseyOrderId : checks.leaderOrder);
    assert.equal(Number(largest[0].installed_sqft), after ? 1100 : 800);

    const area = name => Number(materials.find(row => row.product_name === products[name].name)?.installed_sqft);
    assert.equal(area('Oak') >= 880, true);
    assert.equal(area('Birch'), 55);
    assert.equal(area('Maple'), after ? 1100 : 0);
    assert.equal(area('Unused'), 0);
    assert.equal(materials[0].product_name, products[after ? 'Maple' : 'Oak'].name);
    const office = costs.find(row => row.order_id === checks.measuredOrder);
    assert.equal(Number(office.percentage_difference), 10);
    assert.equal(Number(office.additional_material_cost), 30);
    assert.equal(costs.filter(row => row.order_id === checks.measuredOrder).length, 1);
    if (after) {
        const casey = costs.find(row => row.order_id === caseyOrderId);
        assert.equal(Number(casey.percentage_difference), 20);
        assert.equal(Number(casey.additional_material_cost), 800);
    }
    assert.equal(overdue.some(row => row.bill_id === actions.slow.billId && Number(row.amount_due) === 200), !after);
    assert.ok(overdue.some(row => row.bill_id === checks.disputed.billId));
    assert.ok(!overdue.some(row => row.bill_id === checks.fresh.billId || row.bill_id === actions.slow.originalBillId));
    assert.equal(Boolean(findCustomer(problem, 'Slow')), !after);
    assert.ok(findCustomer(problem, 'Late'));
    assert.ok(!findCustomer(problem, 'Grace') && !findCustomer(problem, 'OneOverdue'));
    assert.equal(Boolean(findCustomer(excellent, 'Credited')), after);
    const prompt = findCustomer(excellent, 'Prompt');
    assert.equal(Number(prompt.bill_count), 2);
    assert.equal(Number(prompt.total_paid), 600);
    assert.equal(Number(prompt.average_payment_hours), 21.5);
    assert.ok(findCustomer(excellent, 'SameTerms'));
    for (const name of ['Fresh', 'Mixed', 'TwentyFive', 'Repriced']) assert.ok(!findCustomer(excellent, name), name);
}

async function complete(anna, orderId, installed, actual) {
    const { data: order } = await anna('GET', '/api/admin/orders/' + orderId, 200);
    assert.equal(order.items.length, 1);
    const [[clock]] = await db.query("SELECT DATE_FORMAT(CURRENT_DATE, '%Y-%m-%d') AS date");
    const date = clock.date;
    await anna('PATCH', '/api/admin/orders/' + orderId + '/status', 200, { status: 'in_progress', actualInstallationDate: date });
    await anna('POST', '/api/admin/orders/' + orderId + '/completion', 200, {
        actualInstallationDate: date, completionDate: date,
        items: [{ orderItemId: order.items[0].orderItemId, installedSqft: installed, actualQuantity: actual }]
    });
}

async function testWorkflow(anna, apprentice, stranger, anon) {
    const customer = await register(apprentice, 'Owner');
    await register(stranger, 'Other');
    const project = await submitProject(apprentice, 'Integration Room');
    const { data: rooms } = await anna('GET', '/api/admin/requests/' + project + '/rooms', 200);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X56kAAAAASUVORK5CYII=', 'base64');
    const upload = new FormData();
    upload.append('photos', new Blob([png], { type: 'image/png' }), 'fixture.png');
    await apprentice('POST', '/api/requests/' + project + '/photos', 200, upload);
    assert.equal((await apprentice('GET', '/api/requests', 200)).headers.get('cache-control'), 'no-store');
    assert.equal((await apprentice('GET', '/api/requests/' + project, 200)).headers.get('cache-control'), 'no-store');
    await stranger('GET', '/api/requests/' + project, 404);
    await stranger('POST', '/api/requests/' + project + '/photos', 404, upload);
    const malformedPhoto = new FormData();
    malformedPhoto.append('photos', new Blob(['Not a photo'], { type: 'image/png' }), 'invalid.png');
    const invalid = await apprentice('POST', '/api/requests/' + project + '/photos', 400, malformedPhoto);
    assert.equal(invalid.data.message, 'Choose a valid JPG or PNG photo.');
    assert.equal(invalid.headers.get('cache-control'), 'no-store');
    const { data: { photos } } = await anna('GET', '/api/admin/requests/' + project + '/photos', 200);
    assert.equal(photos.length, 1);
    const photo = photos[0];
    assert.deepEqual((await anna('GET', photo.url, 200)).data, png);
    const customerPhoto = '/api/requests/photos/' + photo.photoId + '/view';
    const ownedPhoto = await apprentice('GET', customerPhoto, 200);
    assert.deepEqual(ownedPhoto.data, png);
    assert.match(ownedPhoto.headers.get('cache-control'), /no-store/);
    await stranger('GET', customerPhoto, 404);
    await anon('GET', customerPhoto, 401);
    await stranger('GET', photo.url, 403);
    const [[stored]] = await db.execute('SELECT photo_path AS path FROM photos WHERE photo_id=?', [photo.photoId]);
    await anon('GET', '/' + stored.path, 404);
    const quotePath = '/api/admin/requests/' + project + '/quotes';
    const customerQuotes = '/api/customer/quotes/' + project;
    const dates = { installationDate: '2028-01-10', installationEndDate: '2028-01-12' };
    const items = [
        { itemType: 'material', roomId: rooms.rooms[0].roomId, productId: products.Oak.productId,
            description: 'Saved oak', unitPrice: '2.50' },
        { itemType: 'installation', description: 'Installation', quantity: '1', unitPrice: '100' }
    ];
    const { data: first } = await anna('POST', quotePath, 201, { ...dates, items });
    await apprentice('POST', customerQuotes + '/negotiate', 201, { quote_id: first.quoteId, proposed_price: '390', message: 'Please review.' });
    await apprentice('POST', customerQuotes + '/reject', 200, { quote_id: first.quoteId, message: 'Please revise the dates.' });
    assert.equal((await anna('GET', '/api/admin/requests/' + project, 200)).data.status, 'negotiating');
    const { data: second } = await anna('POST', quotePath, 201, {
        ...dates, items, baseQuoteId: first.quoteId, response: { message: 'Anna revision.' }
    });
    const { data: third } = await anna('POST', quotePath, 201, { ...dates, items, baseQuoteId: second.quoteId });
    await apprentice('POST', customerQuotes + '/accept', 409, { quote_id: second.quoteId });
    await stranger('POST', customerQuotes + '/accept', 404, { quote_id: third.quoteId });
    const acceptances = await Promise.all(Array.from({ length: 2 }, () => apprentice('POST', customerQuotes + '/accept', [200, 201], { quote_id: third.quoteId })));
    assert.deepEqual(acceptances.map(result => result.status).sort(), [200, 201]);
    const orderId = acceptances[0].data.orderId;
    assert.equal(acceptances[1].data.orderId, orderId);
    const { data: { projects } } = await apprentice('GET', '/api/customer/quotes', 200);
    const history = projects.find(row => row.requestId === project);
    assert.deepEqual(history.quotes.map(quote => quote.status), ['accepted', 'superseded', 'rejected']);
    assert.deepEqual(history.negotiations.map(entry => entry.message),
        ['Please review.', 'Please revise the dates.', 'Anna revision.']);
    assert.equal((await apprentice('GET', '/api/customer/orders', 200)).data.orders[0].order_id, orderId);
    assert.ok(!(await stranger('GET', '/api/customer/orders', 200)).data.orders.some(order => order.order_id === orderId));
    await complete(anna, orderId, '120', '125');

    const { data: bill } = await anna('POST', '/api/admin/bills', 201, { orderId });
    await anna('POST', '/api/admin/bills', 409, { orderId });
    assert.equal(bill.totalAmount, '400.00');
    await stranger('GET', '/api/customer/bills/' + bill.billId, 404);
    await pay(stranger, bill.billId, '1', randomUUID(), 404);
    await pay(apprentice, bill.billId, '100', randomUUID(), 409);
    await pay(apprentice, bill.billId, '401', randomUUID(), 409);
    const adminPayment = {
        amount: '100', paymentDate: '2026-01-01', paymentTime: '12:00',
        paymentMethod: 'Check', idempotencyKey: randomUUID()
    };
    await anna('POST', '/api/admin/bills/' + bill.billId + '/payments', 409, adminPayment);

    // Simulate a historical partial receipt from before the single-payment policy was restored.
    const [legacyReceipt] = await db.execute(
        "INSERT INTO payments(bill_id, amount, payment_method) VALUES (?, 100, 'Check')", [bill.billId]
    );
    const legacyBill = (await apprentice('GET', '/api/customer/bills/' + bill.billId, 200)).data;
    assert.equal(legacyBill.remainingBalance, '300.00');
    assert.equal(legacyBill.hasVersionPayment, true);
    await pay(apprentice, bill.billId, '300', randomUUID(), 409);
    await anna('POST', '/api/admin/bills/' + bill.billId + '/payments', 409, { ...adminPayment, amount: '300' });

    const revisedItems = value => ({ items: [{ type: 'material', description: 'Agreed correction', quantity: '1', unitPrice: value }] });
    await anna('POST', '/api/admin/bills/' + bill.billId + '/revisions', 409, revisedItems('99'));
    const { data: revised } = await anna('POST', '/api/admin/bills/' + bill.billId + '/revisions', 201, revisedItems('450'));
    assert.equal((await apprentice('GET', '/api/customer/bills/' + revised.billId, 200)).data.remainingBalance, '350.00');
    await pay(apprentice, bill.billId, '1', randomUUID(), 409);

    const { data: dispute } = await apprentice('POST', '/api/customer/bills/' + revised.billId + '/disputes', 201, { reason: 'Verify the extra charge.' });
    const disputePath = '/api/customer/disputes/' + dispute.disputeId;
    await stranger('GET', disputePath, 404);
    await stranger('POST', disputePath + '/responses', 404, { message: 'Invalid owner' });
    const annaDispute = '/api/admin/disputes/' + dispute.disputeId;
    await anna('PATCH', annaDispute + '/status', 200, { status: 'under_review' });
    await anna('POST', annaDispute + '/responses', 201, { kind: 'clarification', message: 'Please check the receipt.' });
    await apprentice('POST', disputePath + '/responses', 201, { message: 'Receipt checked.' });
    assert.ok((await apprentice('GET', disputePath, 200)).data.history.some(entry => entry.message === 'Receipt checked.'));
    await pay(apprentice, revised.billId, '50', randomUUID(), 409);
    const token = randomUUID();
    const receipts = await Promise.all(Array.from({ length: 2 }, () => pay(apprentice, revised.billId, '350', token, [200, 201])));
    assert.deepEqual(receipts.map(result => result.status).sort(), [200, 201]);
    assert.ok(receipts.every(result => result.headers.get('cache-control') === 'no-store'));
    assert.equal(receipts[0].data.paymentId, receipts[1].data.paymentId);
    await pay(apprentice, revised.billId, '349', token, 409);
    await pay(apprentice, revised.billId, '350', randomUUID(), 409);
    const paidDisputed = (await apprentice('GET', '/api/customer/bills/' + revised.billId, 200)).data;
    assert.equal(paidDisputed.status, 'disputed');
    assert.equal(paidDisputed.remainingBalance, '0.00');
    assert.equal(paidDisputed.payments.length, 2);
    assert.equal(paidDisputed.payments.filter(receipt => receipt.billId === revised.billId).length, 1);
    await anna('POST', '/api/admin/bills/' + revised.billId + '/revisions', 409, revisedItems('500'));
    await anna('PATCH', annaDispute + '/status', 200, { status: 'resolved', message: 'Accepted explanation.' });
    const billing = await apprentice('GET', '/api/customer/bills', 200);
    assert.equal(billing.headers.get('cache-control'), 'no-store');
    const combined = billing.data.orders.find(row => row.current.orderId === orderId);
    assert.equal(combined.current.status, 'paid');
    assert.equal(combined.historical[0].status, 'superseded');
    assert.equal(combined.historical[0].payments[0].paymentId, legacyReceipt.insertId);
    assert.equal((await apprentice('GET', disputePath, 200)).data.status, 'resolved');
    await anna('POST', '/api/admin/bills/' + revised.billId + '/revisions', 409, revisedItems('500'));

    const cancel = await submitProject(apprentice, 'Canceled Room');
    await apprentice('POST', '/api/customer/quotes/' + cancel + '/cancel', 200, {});
    assert.equal((await anna('GET', '/api/admin/requests/' + cancel, 200)).data.status, 'canceled');
    await anna('POST', '/api/admin/requests/' + cancel + '/quotes', 409, { ...dates, items });

    const legacy = await submitProject(apprentice, 'Legacy Room');
    const [legacyQuote] = await db.execute("INSERT INTO quotes(request_id,material_cost,labor_cost,total_price) VALUES (?,70,30,100)", [legacy]);
    await db.execute("UPDATE requests SET status='quoted' WHERE request_id=?", [legacy]);
    await apprentice('POST', '/api/customer/quotes/' + legacy + '/accept', 409, { quote_id: legacyQuote.insertId });
    const [[legacyResult]] = await db.execute('SELECT status FROM quotes WHERE quote_id=?', [legacyQuote.insertId]);
    assert.equal(legacyResult.status, 'pending');
    assert.equal((await apprentice('GET', '/api/customer/orders', 200)).data.orders.length, 1);
    assert.ok(customer.data.client_id);
}

async function main() {
    const [[present]] = await db.execute('SELECT product_name FROM products WHERE product_id=?', [products.Oak.productId]);
    assert.equal(present?.product_name, products.Oak.name);
    const anon = visit();
    const anna = visit();
    const client = visit();
    const stranger = visit();
    await anon('GET', '/test', 200);
    for (const path of ['/admin/', '/admin/index.html', '/admin/admin.css', '/admin/admin.js',
        '/reports.html', '/reports.js', '/reports.css']) {
        assert.equal((await anon('GET', path, 303)).headers.get('location'), '/anna-login.html');
    }
    for (const path of ['/a%64min/admin.js', '/%72eports.html', '/private/admin/index.html']) await anon('GET', path, 404);
    for (const path of ['/overview', '/products', '/requests', '/quotes', '/orders', '/bills', '/disputes']) {
        await anon('GET', '/api/admin' + path, 403);
    }
    await anon('GET', '/api/reports/6', 403);
    await anon('POST', '/api/anna/login', 403, annaCredentials, { headers: { Origin: 'https://example.test' } });
    await anon('POST', '/api/anna/login', 401, { ...annaCredentials, password: 'wrong' });
    await anon('POST', '/api/anna/login', 401, { ...annaCredentials, password: 'é'.repeat(37) });
    const auth = await anna('POST', '/api/anna/login', 200, annaCredentials);
    assert.match(auth.headers.get('set-cookie'), /HttpOnly/);
    await anna('GET', '/api/clients/me', 401);
    await anna('GET', '/admin/', 200);
    await anna('GET', '/admin/admin.css', 200);
    await anna('GET', '/reports.html', 200);
    await anna('GET', '/api/admin/overview', 200);
    const before = await reports(anna);
    assertReports(before, false);
    await anna('GET', '/api/reports/3?month=13&year=' + fixture.year, 400);
    const noSales = await anna('GET', '/api/reports/3?month=1&year=2001', 200);
    assert.equal(noSales.data.length, 0);
    await testFuturePayment(anna);
    await testCustomerPasswords();
    await testWorkflow(anna, client, stranger, anon);
    await client('GET', '/api/reports/6', 403);
    await client('GET', '/reports.html', 303);
    await client('POST', '/api/clients/logout', 200);
    await client('GET', '/api/clients/me', 401);

    const challenger = visit();
    await login(challenger, 'Challenger');
    await pay(challenger, actions.challenger.billId, '1700');
    const casey = visit();
    await login(casey, 'Casey');
    const accepted = await casey('POST', '/api/customer/quotes/' + actions.casey.requestId + '/accept', 201, { quote_id: actions.casey.quoteId });
    await complete(anna, accepted.data.orderId, '1100', '1200');
    const morgan = visit();
    await login(morgan, 'Morgan');
    await submitProject(morgan, 'Report Request');
    const slow = actions.slow;
    await anna('POST', '/api/admin/bills/' + slow.billId + '/payments', 201,
        { amount: '200', paymentDate: slow.paymentDate, paymentTime: slow.paymentTime, paymentMethod: 'Check', idempotencyKey: randomUUID() });
    const credited = visit();
    await login(credited, 'Credited');
    await pay(credited, actions.credited.billId, '50', randomUUID(), 409);
    await pay(credited, actions.credited.billId, '200');
    const after = await reports(anna);
    assertReports(after, true, accepted.data.orderId);
    const deadSession = auth.cookie;
    await anna('POST', '/api/anna/logout', 303);
    await anon('GET', '/api/reports/6', 403, undefined, { headers: { Cookie: deadSession } });
    console.log('Verified customer password boundaries and reset, Anna sign-in, private data and uploads, quote history and acceptance, installation, bill revisions, future-payment rejection, backdated settlement, retries, historical credits, disputes, and all ten reports.');
    console.log('Before report rows:', before.map(rows => rows.length).join(', '));
    console.log('After report rows:', after.map(rows => rows.length).join(', '));
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => db.end());
