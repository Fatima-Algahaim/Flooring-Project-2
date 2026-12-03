const db = require('../../dbService');

// Share the advisory lock with the retired migration.
const lockName = "SHA2(CONCAT(DATABASE(), ':payment-installments'), 256)";

async function migrate() {
    const connection = await db.getConnection();
    let locked = false;
    try {
        const [[lock]] = await connection.query(`SELECT GET_LOCK(${lockName}, 10) AS acquired`);
        if (lock.acquired !== 1) throw new Error('Another payment migration is running.');
        locked = true;
        const [[duplicates]] = await connection.query(`
            SELECT COUNT(*) AS versions FROM (
                SELECT bill_id FROM payments GROUP BY bill_id HAVING COUNT(*) > 1
            ) AS duplicate_versions
        `);
        if (Number(duplicates.versions) > 0) {
            throw new Error(`${duplicates.versions} bill version(s) have multiple payments. Stopped before changing the schema. All receipts were preserved.`);
        }

        const [[foreignKey]] = await connection.query(`
            SELECT COUNT(*) AS matches FROM information_schema.KEY_COLUMN_USAGE
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payments' AND COLUMN_NAME = 'bill_id'
              AND REFERENCED_TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME = 'bills'
              AND REFERENCED_COLUMN_NAME = 'bill_id'
        `);
        if (Number(foreignKey.matches) !== 1) throw new Error('The expected payments-to-bills foreign key is missing or differs.');

        const [indexes] = await connection.query('SHOW INDEX FROM payments');
        const original = indexes.filter(row => row.Key_name === 'bill_id');
        const helper = indexes.filter(row => row.Key_name === 'payments_bill_id_idx');
        for (const index of [original, helper]) {
            if (index.length && (index.length !== 1 || index[0].Column_name !== 'bill_id' || index[0].Sub_part != null)) {
                throw new Error('An existing payment index has an unexpected definition. Review it before migrating.');
            }
        }
        if (helper.length && helper[0].Non_unique !== 1) {
            throw new Error('The former installment index has an unexpected definition. Review it before migrating.');
        }

        const statements = [];
        if (original[0]?.Non_unique !== 0) {
            if (original.length) statements.push('DROP INDEX bill_id');
            statements.push('ADD UNIQUE INDEX bill_id (bill_id)');
        }
        if (helper.length) statements.push('DROP INDEX payments_bill_id_idx');
        if (!statements.length) {
            console.log('One payment per bill version is already enforced.');
            return;
        }

        try {
            await connection.query('ALTER TABLE payments ' + statements.join(', '));
        } catch (error) {
            if (error.code !== 'ER_DUP_ENTRY') throw error;
            throw new Error('A duplicate payment appeared during migration. The unique index was not applied and all receipts were preserved.');
        }
        console.log('Restored UNIQUE payments.bill_id. Existing receipts and the bill foreign key were preserved.');
    } finally {
        if (locked) {
            try {
                await connection.query(`SELECT RELEASE_LOCK(${lockName})`);
            } catch {
                connection.destroy();
            }
        }
        connection.release();
    }
}

migrate().catch((error) => {
    console.error('Payment migration failed:', error.message);
    process.exitCode = 1;
}).finally(() => db.end());
