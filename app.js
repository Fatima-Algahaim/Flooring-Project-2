require('dotenv').config();

const express = require('express');
const path = require('node:path');
const session = require('express-session');
const { requireAnna, requireAnnaPage, requireSameOrigin, loginAnna, logoutAnna } = require('./auth');
const db = require('./dbService');
const { verifyCustomerSession } = require('./customerAuth');
const { adminProducts, listAvailableProducts } = require('./productRoutes');
const adminRequests = require('./requestRoutes');
const { adminQuotes } = require('./quoteRoutes');
const adminOrders = require('./orderRoutes');
const adminBills = require('./billingRoutes');
const adminDisputes = require('./disputeRoutes');
const { billingCounts } = require('./billingService');

const app = express();

const sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret || Buffer.byteLength(sessionSecret) < 32) {
    throw new Error('Set SESSION_SECRET to a random value of at least 32 bytes.');
}
app.disable('x-powered-by');
app.use(session({
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.SESSION_COOKIE_SECURE === 'true',
        maxAge: 8 * 60 * 60 * 1000
    }
}));
app.use(['/api/clients', '/api/requests', '/api/customer'], (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
});
app.use('/api', requireSameOrigin);
app.use(express.json());
app.post('/api/anna/login', loginAnna);
app.post('/api/anna/logout', requireAnna, logoutAnna);

app.use('/api/admin', requireAnna);
app.use('/api/admin/products', adminProducts);
app.use('/api/admin/requests', adminRequests);
app.use('/api/admin/quotes', adminQuotes);
app.use('/api/admin/orders', adminOrders);
app.use('/api/admin/bills', adminBills);
app.use('/api/admin/disputes', adminDisputes);
app.use(['/api/clients/me', '/api/requests', '/api/customer'], verifyCustomerSession);
app.use('/api/clients', require('./routes/clients'));
app.use('/api/requests', require('./routes/requests'));
app.use('/api/customer', require('./routes/customer-work'));
app.use('/api/reports', require('./routes/reports'));

const privateFiles = path.join(__dirname, 'private');
app.use('/admin', requireAnnaPage, express.static(path.join(privateFiles, 'admin'), { cacheControl: false }));
for (const file of ['reports.html', 'reports.js', 'reports.css']) {
    app.get('/' + file, requireAnnaPage, (req, res) => res.sendFile(file, {
        root: path.join(privateFiles, 'reports'),
        cacheControl: false
    }));
}
app.use(express.static(path.join(__dirname, 'public')));
app.get('/api/products/available', listAvailableProducts);

app.get('/test', async (req, res) => {
    try {
        await db.query('SELECT 1');
        res.json({ message: 'Database connected!' });
    } catch (error) {
        console.error('Database test failed', error.code || error.name);
        res.status(500).json({ message: 'Database connection failed.' });
    }
});

app.get('/api/admin/overview', async (req, res) => {
    res.set('Cache-Control', 'no-store');

    try {
        const [[statsRows], [recentRequests], billing] = await Promise.all([
            db.execute(`
                SELECT
                    (SELECT COUNT(*) FROM products WHERE active = TRUE) AS activeProducts,
                    (SELECT COUNT(*) FROM requests WHERE status = ?) AS pendingRequests,
                    (SELECT COUNT(*) FROM orders WHERE status IN (?, ?)) AS activeOrders
            `, ['pending', 'scheduled', 'in_progress']),
            db.execute(`
                SELECT
                    r.request_id AS requestId,
                    CONCAT(c.first_name, ' ', c.last_name) AS customerName,
                    r.service_address AS serviceAddress,
                    r.status,
                    DATE_FORMAT(r.created_at, '%Y-%m-%d') AS submissionDate
                FROM requests AS r
                JOIN clients AS c ON c.client_id = r.client_id
                ORDER BY r.created_at DESC, r.request_id DESC
                LIMIT ?
            `, [5]),
            billingCounts()
        ]);

        res.json({
            stats: { ...statsRows[0], outstandingBills: billing.outstanding, totalPaymentsReceived: billing.totalPayments },
            recentRequests
        });
    } catch (error) {
        console.error('Admin overview query failed', error.code || error.name);
        res.status(500).json({ message: 'The dashboard data is temporarily unavailable.' });
    }
});

app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.type === 'entity.parse.failed') return res.status(400).json({ message: 'Send valid JSON.' });
    if (error.type === 'entity.too.large') return res.status(413).json({ message: 'The request is too large.' });
    console.error('Request failed', error.code || error.name);
    res.status(500).json({ message: 'Unable to complete this request.' });
});

const port = process.env.PORT || 5050;
const host = process.env.HOST || '127.0.0.1';
const server = app.listen(port, host, (error) => {
    if (error) {
        console.error(`Unable to start server on port ${port} (${error.code || error.name}).`);
        process.exitCode = 1;
        return;
    }
    console.log(`Server running on http://${host}:${server.address().port}`);
});
