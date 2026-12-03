const { createHash } = require('node:crypto');
const db = require('./dbService');

const customerPasswordMessage = 'Use at least 6 characters and at most 72 UTF-8 bytes. Contact the flooring office if you need a password reset.';

function validCustomerPassword(password) {
    return typeof password === 'string' && password.length >= 6 && Buffer.byteLength(password, 'utf8') <= 72;
}

function customerCredential(passwordHash) {
    return createHash('sha256').update(passwordHash).digest('hex');
}

async function verifyCustomerSession(req, res, next) {
    const { client_id: clientId, customerCredential: credential } = req.session;
    if (!clientId) return next();

    const [[current]] = await db.execute('SELECT password_hash AS passwordHash FROM clients WHERE client_id = ?', [clientId]);
    if (current && customerCredential(current.passwordHash) === credential) return next();

    req.session.destroy((error) => {
        if (error) return next(error);
        res.clearCookie('connect.sid', { path: '/' });
        res.status(401).json({ message: 'Please sign in again.' });
    });
}

module.exports = { customerPasswordMessage, validCustomerPassword, customerCredential, verifyCustomerSession };
