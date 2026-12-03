// Integration regression for fresh, upgraded, and duplicate-receipt schemas.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const mysql = require('mysql2/promise');

require('dotenv').config({ quiet: true });
assert.ok(['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST));
const migration = path.join(__dirname, '../database/migrations/007_restore_single_bill_payment.js');
const originalDDL = readFileSync(path.join(__dirname, '../database/schema.sql'), 'utf8');
const uniqueIndex = row => row.Key_name === 'bill_id' && row.Non_unique === 0 && row.Column_name === 'bill_id';

function runMigration(database) {
    return execFileSync(process.execPath, [migration], {
        env: { ...process.env, DB_NAME: database }, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8'
    });
}

async function withSchema(connection, test) {
    const database = 'flooring_payment_test_' + randomBytes(4).toString('hex');
    await connection.query(originalDDL.replaceAll('flooring_db', database));
    try {
        await test(database);
    } finally {
        await connection.query('DROP DATABASE ??', [database]);
    }
}

async function test() {
    const connection = await mysql.createConnection({
        host: process.env.DB_HOST, port: Number(process.env.DB_PORT),
        user: process.env.DB_USER, password: process.env.DB_PASSWORD, multipleStatements: true
    });
    try {
        await withSchema(connection, async database => {
            const [[before]] = await connection.query('SHOW CREATE TABLE payments');
            assert.match(runMigration(database), /already enforced/);
            assert.deepEqual((await connection.query('SHOW CREATE TABLE payments'))[0][0], before);
        });
        await withSchema(connection, async database => {
            await connection.query(`
                ALTER TABLE payments ADD INDEX payments_bill_id_idx (bill_id);
                ALTER TABLE payments DROP INDEX bill_id;
                INSERT INTO clients(first_name,last_name,address,phone,email,password_hash)
                    VALUES('Test','Migration','Fixture','000','migration@example.test','unused');
                INSERT INTO requests(client_id,service_address,budget) VALUES(1,'Fixture',10);
                INSERT INTO quotes(request_id,material_cost,labor_cost,total_price) VALUES(1,10,0,10);
                INSERT INTO orders(request_id,quote_id,client_id,service_address,agreed_price) VALUES(1,1,1,'Fixture',10);
                INSERT INTO bills(order_id,material_cost,labor_cost,total_amount) VALUES(1,10,0,10);
                INSERT INTO payments(bill_id,amount,payment_date) VALUES(1,3,'2026-01-01 10:00:00');
            `);
            const [historical] = await connection.query('SELECT * FROM payments');
            assert.match(runMigration(database), /Restored UNIQUE/);
            assert.match(runMigration(database), /already enforced/);
            assert.deepEqual((await connection.query('SELECT * FROM payments'))[0], historical);
            const [index] = await connection.query('SHOW INDEX FROM payments');
            assert.ok(index.some(uniqueIndex));
            assert.ok(!index.some(row => row.Key_name === 'payments_bill_id_idx'));
            await assert.rejects(connection.query('INSERT INTO payments(bill_id,amount) VALUES(1,7)'), { code: 'ER_DUP_ENTRY' });
            await assert.rejects(connection.query('INSERT INTO payments(bill_id,amount) VALUES(2,1)'), { code: 'ER_NO_REFERENCED_ROW_2' });

            await connection.query(`
                ALTER TABLE payments ADD INDEX payments_bill_id_idx (bill_id);
                ALTER TABLE payments DROP INDEX bill_id;
                INSERT INTO payments(bill_id,amount,payment_date) VALUES(1,7,'2026-01-02 12:00:00');
            `);
            const [duplicates] = await connection.query('SELECT * FROM payments ORDER BY payment_id');
            const [[legacyDDL]] = await connection.query('SHOW CREATE TABLE payments');
            assert.throws(() => runMigration(database), error => error.status === 1 && /1 bill version\(s\) have multiple payments/.test(error.stderr));
            assert.deepEqual((await connection.query('SELECT * FROM payments ORDER BY payment_id'))[0], duplicates);
            assert.deepEqual((await connection.query('SHOW CREATE TABLE payments'))[0][0], legacyDDL);
        });
        console.log('Passed fresh setup, conversion, repeat migration, receipt and foreign key preservation, and duplicate refusal with no changes.');
    } finally {
        await connection.end();
    }
}

test().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
