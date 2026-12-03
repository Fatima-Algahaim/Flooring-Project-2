const express = require('express');
const { findUpload, sendUpload } = require('./privateUploads');
const db = require('./dbService');
const { quoteRequestRoutes } = require('./quoteRoutes');

const adminRequests = express.Router();
const statuses = ['pending', 'quoted', 'negotiating', 'accepted', 'rejected', 'canceled'];
const unavailableMessage = 'Project requests are temporarily unavailable.';
const requestFields = `
    r.request_id AS requestId, r.service_address AS serviceAddress, r.status, r.budget,
    DATE_FORMAT(r.preferred_start_date, '%Y-%m-%d') AS preferredStartDate,
    DATE_FORMAT(r.preferred_end_date, '%Y-%m-%d') AS preferredEndDate,
    DATE_FORMAT(r.created_at, '%Y-%m-%d') AS submissionDate
`;

adminRequests.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
});
adminRequests.use(express.json());

adminRequests.param('requestId', (req, res, next, value) => {
    if (!/^\d{1,10}$/.test(value) || Number(value) < 1 || Number(value) > 2147483647) {
        return res.status(400).json({ message: 'Enter a valid request ID.' });
    }
    req.requestId = Number(value);
    next();
});

adminRequests.get('/', async (req, res) => {
    const { search = '', status = 'all', page = '1', pageSize = '25' } = req.query;
    if (typeof search !== 'string' || search.length > 255 || !['all', ...statuses].includes(status)) {
        return res.status(400).json({ message: 'Enter a valid search or choose a supported request status.' });
    }
    if (typeof page !== 'string' || !/^[1-9]\d{0,8}$/.test(page) ||
        typeof pageSize !== 'string' || !/^[1-9]\d{0,2}$/.test(pageSize) || Number(pageSize) > 100) {
        return res.status(400).json({ message: 'Enter a positive page number and a page size between 1 and 100.' });
    }

    const conditions = [];
    const params = [];
    const term = search.trim();
    if (term) {
        conditions.push(`(
            LOCATE(?, CONCAT(c.first_name, ' ', c.last_name)) > 0 OR LOCATE(?, c.email) > 0
            OR LOCATE(?, r.service_address) > 0 OR r.request_id = ?
        )`);
        const id = term.replace(/^#\s*/, '');
        params.push(term, term, term, /^\d{1,10}$/.test(id) && Number(id) <= 2147483647 ? Number(id) : null);
    }
    if (status !== 'all') {
        conditions.push('r.status = ?');
        params.push(status);
    }

    const from = `FROM requests r JOIN clients c ON c.client_id = r.client_id`;
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = Number(pageSize);
    const pageNumber = Number(page);
    const [[rows], [[matched]], [[counts]]] = await Promise.all([
        db.execute(`
            SELECT ${requestFields}, CONCAT(c.first_name, ' ', c.last_name) AS customerName,
                (SELECT COUNT(*) FROM rooms WHERE request_id = r.request_id) AS roomCount,
                (SELECT COALESCE(SUM(square_footage), 0.00) FROM rooms WHERE request_id = r.request_id) AS totalSquareFootage
            ${from} ${where}
            ORDER BY r.created_at DESC, r.request_id DESC
            LIMIT ? OFFSET ?
        `, [...params, limit, (pageNumber - 1) * limit]),
        db.execute(`SELECT COUNT(*) AS total ${from} ${where}`, params),
        db.execute(`
            SELECT COUNT(*) AS total,
                COUNT(CASE WHEN status = 'pending' THEN 1 END) AS pending,
                COUNT(CASE WHEN status = 'quoted' THEN 1 END) AS quoted,
                COUNT(CASE WHEN status = 'accepted' THEN 1 END) AS accepted,
                COUNT(CASE WHEN status IN ('rejected', 'canceled') THEN 1 END) AS closed
            FROM requests
        `)
    ]);

    res.json({ requests: rows, counts, page: pageNumber, pageSize: limit, matched: matched.total });
});

adminRequests.get('/:requestId', async (req, res) => {
    const [[row]] = await db.execute(`
        SELECT ${requestFields}, r.notes, c.first_name AS firstName, c.last_name AS lastName, c.email, c.phone
        FROM requests r JOIN clients c ON c.client_id = r.client_id
        WHERE r.request_id = ?
    `, [req.requestId]);
    if (!row) return res.status(404).json({ message: 'Project request not found.' });

    const { firstName, lastName, email, phone, ...request } = row;
    res.json({ ...request, customer: { firstName, lastName, email, phone } });
});

adminRequests.get('/:requestId/rooms', async (req, res) => {
    const [rows] = await db.execute(`
        SELECT rm.room_id AS roomId, rm.room_name AS roomName, rm.length, rm.width,
            rm.square_footage AS squareFootage, rm.current_flooring AS currentFlooring,
            rm.removal_required AS removalRequired, rm.installation_pattern AS installationPattern,
            p.product_id AS productId, p.product_name AS productName, p.category, p.brand,
            (p.active <=> TRUE) AS productActive, COALESCE(SUM(rm.square_footage) OVER (), 0.00) AS projectArea
        FROM requests r LEFT JOIN rooms rm ON rm.request_id = r.request_id
        LEFT JOIN products p ON p.product_id = rm.product_id
        WHERE r.request_id = ?
        ORDER BY rm.room_id
    `, [req.requestId]);
    if (!rows.length) return res.status(404).json({ message: 'Project request not found.' });

    const rooms = rows.filter((row) => row.roomId !== null).map(({
        productId, productName, category, brand, productActive, projectArea, removalRequired, ...room
    }) => ({
        ...room,
        removalRequired: removalRequired === null ? null : Boolean(removalRequired),
        product: productId === null ? null : { productId, productName, category, brand, active: Boolean(productActive) }
    }));
    res.json({ rooms, totalSquareFootage: rows[0].projectArea });
});

adminRequests.get('/:requestId/photos', async (req, res) => {
    const [rows] = await db.execute(`
        SELECT p.photo_id AS photoId, p.photo_number AS photoNumber, p.photo_path AS storedPath,
            DATE_FORMAT(p.uploaded_at, '%Y-%m-%d') AS uploadedDate
        FROM requests r LEFT JOIN photos p ON p.request_id = r.request_id
        WHERE r.request_id = ?
        ORDER BY p.photo_number
    `, [req.requestId]);
    if (!rows.length) return res.status(404).json({ message: 'Project request not found.' });

    const photos = await Promise.all(rows.filter((row) => row.photoId !== null).map(async ({ storedPath, ...photo }) => ({
        ...photo, url: await findUpload(storedPath) ? `/api/admin/requests/${req.requestId}/photos/${photo.photoId}` : null
    })));
    res.json({ photos });
});

adminRequests.get('/:requestId/photos/:photoId', async (req, res) => {
    const { photoId } = req.params;
    if (!/^[1-9]\d{0,9}$/.test(photoId) || Number(photoId) > 2147483647) {
        return res.status(400).json({ message: 'Enter a valid photo ID.' });
    }
    const [[photo]] = await db.execute('SELECT photo_path AS storedPath FROM photos WHERE photo_id = ? AND request_id = ?',
        [Number(photoId), req.requestId]);
    await sendUpload(res, photo?.storedPath);
});

adminRequests.post('/:requestId/rejection', async (req, res) => {
    const explanation = typeof req.body?.explanation === 'string' ? req.body.explanation.trim() : '';
    if (!explanation || explanation.length > 4000) {
        return res.status(400).json({ message: 'Enter a rejection explanation between 1 and 4,000 characters.' });
    }

    const connection = await db.getConnection();
    let negotiationId;
    try {
        await connection.beginTransaction();
        const [updated] = await connection.execute(`
            UPDATE requests SET status = 'rejected' WHERE request_id = ? AND status = 'pending'
        `, [req.requestId]);
        if (updated.affectedRows !== 1) {
            const [[existing]] = await connection.execute('SELECT status FROM requests WHERE request_id = ?', [req.requestId]);
            await connection.rollback();
            if (!existing) return res.status(404).json({ message: 'Project request not found.' });
            return res.status(409).json({ message: 'Only pending requests can be rejected.', status: existing.status });
        }

        const [inserted] = await connection.execute(`
            INSERT INTO negotiations (request_id, quote_id, sender, message, created_at)
            VALUES (?, NULL, 'anna', ?, CURRENT_TIMESTAMP)
        `, [req.requestId, explanation]);
        negotiationId = inserted.insertId;
        await connection.commit();
    } catch (error) {
        try {
            await connection.rollback();
        } catch (rollbackError) {
            connection.destroy();
            console.error('Project request rollback failed', rollbackError.code || rollbackError.name);
        }
        throw error;
    } finally {
        connection.release();
    }

    res.status(201).json({ requestId: req.requestId, status: 'rejected', negotiationId });
});

adminRequests.use('/:requestId', quoteRequestRoutes);

adminRequests.use((error, req, res, next) => {
    if (error.status === 400) return res.status(400).json({ message: 'Check the request URL or JSON body.' });
    if (error.status === 413) return res.status(413).json({ message: 'The request body is too large.' });
    if (error.status === 415) return res.status(415).json({ message: 'Send the request details as JSON.' });
    console.error('Project request operation failed', error.code || error.name);
    res.status(500).json({ message: unavailableMessage });
});

module.exports = adminRequests;
