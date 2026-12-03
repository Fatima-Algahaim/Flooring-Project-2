const bcrypt = require('bcryptjs');

const annaEmail = process.env.ANNA_EMAIL?.trim().toLowerCase();
const annaHash = process.env.ANNA_PASSWORD_HASH;
if ((annaEmail || annaHash) && (!annaEmail || !/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(annaHash || '') ||
    bcrypt.getRounds(annaHash) < 12 || bcrypt.getRounds(annaHash) > 15)) {
    throw new Error('Configure both ANNA_EMAIL and a bcrypt ANNA_PASSWORD_HASH with a cost between 12 and 15.');
}

function requireAnna(req, res, next) {
    res.set('Cache-Control', 'private, no-store');
    if (req.session?.isAnna !== true) return res.status(403).json({ message: 'Anna’s sign-in is required.' });
    next();
}

function requireAnnaPage(req, res, next) {
    res.set('Cache-Control', 'private, no-store');
    if (req.session?.isAnna !== true) return res.redirect(303, '/anna-login.html');
    next();
}

function requireSameOrigin(req, res, next) {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const host = req.get('Host');
    if (!host || req.get('Origin') !== req.protocol + '://' + host ||
        (req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site') !== 'same-origin')) {
        return res.status(403).json({ message: 'Submit this action from the website.' });
    }
    next();
}

const attempts = new Map();
const attemptWindow = 15 * 60 * 1000;
const cleanup = setInterval(() => {
    for (const [address, entry] of attempts) {
        if (entry.until <= Date.now()) attempts.delete(address);
    }
}, attemptWindow);
cleanup.unref();

async function loginAnna(req, res) {
    res.set('Cache-Control', 'private, no-store');
    if (!annaEmail) return res.status(503).json({ message: 'Anna’s sign-in is unavailable.' });

    const address = req.ip;
    const now = Date.now();
    let entry = attempts.get(address);
    if (!entry || entry.until <= now) {
        if (!entry && attempts.size >= 10000) return res.status(429).json({ message: 'Try again later.' });
        entry = { count: 0, until: now + attemptWindow };
        attempts.set(address, entry);
    }
    if (entry.count >= 8) {
        res.set('Retry-After', String(Math.ceil((entry.until - now) / 1000)));
        return res.status(429).json({ message: 'Too many sign-in attempts. Try again later.' });
    }
    entry.count += 1;

    const { email, password } = req.body || {};
    const valid = typeof password === 'string' && Buffer.byteLength(password) <= 72 && await bcrypt.compare(password, annaHash);
    if (!valid || typeof email !== 'string' || email.trim().toLowerCase() !== annaEmail) {
        return res.status(401).json({ message: 'Incorrect email or password.' });
    }

    await new Promise((resolve, reject) => req.session.regenerate(error => error ? reject(error) : resolve()));
    req.session.isAnna = true;
    await new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
    attempts.delete(address);
    res.json({ message: 'Signed in.' });
}

function logoutAnna(req, res, next) {
    req.session.destroy((error) => {
        if (error) return next(error);
        res.clearCookie('connect.sid', { path: '/' });
        res.redirect(303, '/anna-login.html');
    });
}

module.exports = { requireAnna, requireAnnaPage, requireSameOrigin, loginAnna, logoutAnna };
