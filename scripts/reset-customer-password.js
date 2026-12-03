const { readFileSync } = require('node:fs');
const bcrypt = require('bcryptjs');
const db = require('../dbService');
const { validCustomerPassword, customerPasswordMessage } = require('../customerAuth');

async function reset() {
    const email = process.argv[2]?.trim();
    if (!email || process.argv.length !== 3 || process.stdin.isTTY) {
        throw new Error('After verifying account ownership, supply the customer email as the only argument and the new password on stdin.');
    }
    const password = readFileSync(0, 'utf8');
    if (!validCustomerPassword(password)) throw new Error(customerPasswordMessage);
    const hash = await bcrypt.hash(password, 10);
    const [result] = await db.execute('UPDATE clients SET password_hash = ? WHERE email = ?', [hash, email]);
    if (!result.affectedRows) throw new Error('No customer account matches that email.');
    console.log('Customer password reset. Existing sessions will require the customer to sign in again.');
}

reset().catch((error) => {
    console.error(error.code ? 'Customer password reset failed (' + error.code + ').' : error.message);
    process.exitCode = 1;
}).finally(() => db.end());
