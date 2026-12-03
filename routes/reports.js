const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const db = require('../dbService');

const router = express.Router();
const source = fs.readFileSync(path.join(__dirname, '..', 'sql.txt'), 'utf8');
const reports = Array.from({ length: 10 }, (_, index) => {
    const number = index + 1;
    const match = source.match(new RegExp(
        '^-- Query ' + number + ' — [^\\r\\n]+\\r?\\n([\\s\\S]*?)^-- End Query ' + number + '\\r?$', 'm'
    ));
    if (!match) throw new Error('Missing SQL for report ' + number);
    return match[1].trim();
});

function digest(value) {
    return crypto.createHash('sha256').update(value).digest();
}

const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    // Renee's login can grant this permission on Anna's authenticated session.
    const accessKey = process.env.REPORTS_LOCAL_DEMO === '1' && process.env.REPORTS_ACCESS_KEY;
    const standalone = accessKey && loopback.has(req.socket.remoteAddress) && !req.get('Forwarded') &&
        !req.get('X-Forwarded-For') && crypto.timingSafeEqual(
        digest(req.get('Authorization') || ''), digest('Bearer ' + accessKey)
    );
    if (req.session?.isAnna !== true && !standalone) {
        return res.status(403).json({ message: 'Anna’s report access is required.' });
    }
    next();
});

router.get('/:number', async (req, res) => {
    if (!/^(?:[1-9]|10)$/.test(req.params.number)) {
        return res.status(404).json({ message: 'Report not found.' });
    }

    const reportNumber = Number(req.params.number);
    const values = [];
    if (reportNumber === 3) {
        const { year, month } = req.query;
        if (typeof year !== 'string' || !/^[1-9]\d{3}$/.test(year) || Number(year) > 9998 ||
            typeof month !== 'string' || !/^(0?[1-9]|1[0-2])$/.test(month)) {
            return res.status(400).json({ message: 'Select a valid month and year.' });
        }
        const monthNumber = Number(month);
        const nextYear = monthNumber === 12 ? Number(year) + 1 : year;
        const nextMonth = monthNumber === 12 ? 1 : monthNumber + 1;
        values.push(year + '-' + String(monthNumber).padStart(2, '0') + '-01');
        values.push(nextYear + '-' + String(nextMonth).padStart(2, '0') + '-01');
    }

    try {
        const [results] = await db.execute(reports[reportNumber - 1], values);
        res.json(results);
    } catch (error) {
        console.error(error.code || error.name);
        res.status(500).json({ message: 'Unable to run this report.' });
    }
});

module.exports = router;
