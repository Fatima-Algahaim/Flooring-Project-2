const express = require('express');
const db = require('../dbService');

const multer = require('multer');
const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { uploadDirectory, sendUpload } = require('../privateUploads');
const { WorkflowError, id, transaction } = require('../workflowUtils');

const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        files: 5,
        fileSize: 5 * 1024 * 1024
    },
    fileFilter: (req, file, cb) => {
        const allowed = ['image/jpeg', 'image/png'];

        if (allowed.includes(file.mimetype)) {
            cb(null, true);
        } else {
            cb(new Error('Only JPG and PNG photos are allowed.'));
        }
    }
});

const router = express.Router();

// get available flooring products
router.get('/products', async (req, res) => {
    try {
        const [products] = await db.query(
            'SELECT * FROM products WHERE active = TRUE'
        );

        res.json(products);
    } catch (error) {
        res.status(500).json({
            message: 'Unable to load products.'
        });
    }
});

// submit a flooring request
router.post('/', async (req, res) => {
    if (!req.session.client_id) {
        return res.status(401).json({
            message: 'Please log in first.'
        });
    }

    const {
        service_address,
        preferred_start_date,
        preferred_end_date,
        budget,
        notes,
        rooms
    } = req.body || {};

    if (!service_address || budget == null ||
        budget === '' ||
        !Array.isArray(rooms) || rooms.length === 0) {
        return res.status(400).json({
            message: 'Please complete all required fields.'
        });
    }

    if (!Number.isFinite(Number(budget)) || Number(budget) < 0) {
        return res.status(400).json({
            message: 'Enter a valid budget.'
        });
    }

    if (preferred_start_date && preferred_end_date &&
        preferred_end_date < preferred_start_date) {
        return res.status(400).json({
            message: 'End date must be after the start date.'
        });
    }

    let connection;

    try {
        connection = await db.getConnection();
        await connection.beginTransaction();

        const [result] = await connection.query(
            `INSERT INTO requests
            (client_id, service_address, preferred_start_date,
             preferred_end_date, budget, notes)
            VALUES (?, ?, ?, ?, ?, ?)`,
            [
                req.session.client_id,
                service_address,
                preferred_start_date || null,
                preferred_end_date || null,
                budget,
                notes || null
            ]
        );

        const request_id = result.insertId;

        for (const room of rooms) {
            const length = room.length ? Number(room.length) : null;
            const width = room.width ? Number(room.width) : null;

            const sqft = length && width
                ? length * width
                : Number(room.square_footage);

            if (!room.room_name || !room.product_id ||
                !Number.isFinite(sqft) || sqft <= 0 ||
                (length !== null && (!Number.isFinite(length) || length <= 0)) ||
                (width !== null && (!Number.isFinite(width) || width <= 0)) ||
                ((length === null) !== (width === null))) {
                throw new Error('Invalid room information.');
            }

            const [products] = await connection.query(
                'SELECT product_id FROM products WHERE product_id = ? AND active = TRUE',
                [room.product_id]
            );

            if (products.length === 0) {
                throw new Error('Invalid flooring product.');
            }

            await connection.query(
                `INSERT INTO rooms
                (request_id, product_id, room_name,
                 length, width, square_footage,
                 current_flooring, removal_required,
                 installation_pattern)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    request_id,
                    room.product_id,
                    room.room_name,
                    length,
                    width,
                    sqft,
                    room.current_flooring || null,
                    room.removal_required ? 1 : 0,
                    room.installation_pattern || null
                ]
            );
        }

        await connection.commit();

        res.status(201).json({
            message: 'Project request submitted successfully!',
            request_id: request_id
        });

    } catch (error) {
        if (connection) {
            await connection.rollback();
        }

        console.error('Customer project submission failed', error.code || error.name);

        res.status(400).json({
            message: 'Unable to submit project request. Check your information.'
        });

    } finally {
        if (connection) {
            connection.release();
        }
    }
});

// get customer's project requests
router.get('/', async (req, res) => {
    if (!req.session.client_id) {
        return res.status(401).json({
            message: 'Please log in first.'
        });
    }

    try {
        const [requests] = await db.query(
            `SELECT r.*,
             (SELECT SUM(square_footage)
              FROM rooms
              WHERE request_id = r.request_id) AS total_area
             FROM requests r
             WHERE r.client_id = ?
             ORDER BY r.created_at DESC`,
            [req.session.client_id]
        );

        res.json(requests);

    } catch (error) {
        res.status(500).json({
            message: 'Unable to load requests.'
        });
    }
});


const photoUpload = upload.array('photos', 5);

router.post('/:id/photos', (req, res, next) => {
    if (!req.session.client_id) {
        return res.status(401).json({ message: 'Please log in first.' });
    }
    photoUpload(req, res, (error) => {
        if (error) return res.status(400).json({ message: 'Upload up to 5 JPG or PNG photos, 5 MB each.' });
        next();
    });
}, async (req, res) => {
    const savedFiles = [];
    try {
        const requestId = id(req.params.id, 'request ID');
        await transaction(async (connection) => {
            const [[project]] = await connection.execute(
                "SELECT request_id FROM requests WHERE request_id = ? AND client_id = ? AND status = 'pending' FOR UPDATE",
                [requestId, req.session.client_id]
            );
            if (!project) throw new WorkflowError(404, 'Project request not found or unavailable.');

            const [rows] = await connection.execute('SELECT photo_number FROM photos WHERE request_id = ?', [requestId]);
            const files = req.files || [];
            if (files.length === 0 || rows.length + files.length > 5) {
                throw new WorkflowError(400, 'Choose at least one photo. A project can have up to 5 photos.');
            }

            await fs.mkdir(uploadDirectory, { recursive: true, mode: 0o700 });
            const used = new Set(rows.map(row => row.photo_number));
            for (const file of files) {
                const png = file.buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
                const jpg = file.buffer.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'));
                if (!png && !jpg) throw new WorkflowError(400, 'Choose a valid JPG or PNG photo.');

                const filename = crypto.randomUUID() + (png ? '.png' : '.jpg');
                const fullPath = path.join(uploadDirectory, filename);
                const handle = await fs.open(fullPath, 'wx', 0o600);
                savedFiles.push(fullPath);
                try {
                    await handle.writeFile(file.buffer);
                } finally {
                    await handle.close();
                }

                let number = 1;
                while (used.has(number)) number++;
                used.add(number);
                await connection.execute(
                    'INSERT INTO photos (request_id, photo_path, photo_number) VALUES (?, ?, ?)',
                    [requestId, 'uploads/' + filename, number]
                );
            }
        });
    } catch (error) {
        for (const file of savedFiles) {
            await fs.unlink(file).catch((cleanupError) => {
                if (cleanupError.code !== 'ENOENT') {
                    console.error('Customer photo cleanup failed', cleanupError.code || cleanupError.name);
                }
            });
        }
        if (error instanceof WorkflowError) {
            return res.status(error.status).json({ message: error.message });
        }
        console.error('Customer photo upload failed', error.code || error.name);
        return res.status(500).json({ message: 'Unable to upload photos. Please try again.' });
    }
    res.json({ message: 'Photos uploaded successfully!' });
});

// get details for a single project
router.get('/:id', async (req, res) => {

    if (!req.session.client_id) {
        return res.status(401).json({
            message: 'Please log in first.'
        });
    }

    try {
        const [requests] = await db.query(
            `SELECT * FROM requests
             WHERE request_id = ? AND client_id = ?`,
            [req.params.id, req.session.client_id]
        );

        if (requests.length === 0) {
            return res.status(404).json({
                message: 'Project not found.'
            });
        }

        const [rooms] = await db.query(
            `SELECT r.*, p.product_name
             FROM rooms r
             JOIN products p ON r.product_id = p.product_id
             WHERE r.request_id = ?`,
            [req.params.id]
        );

        const [photos] = await db.query(
            `SELECT photo_id, photo_number
             FROM photos WHERE request_id = ?`,
            [req.params.id]
        );

        res.json({
            project: requests[0],
            rooms: rooms,
            photos: photos
        });

    } catch (error) {
        console.error('Customer project lookup failed', error.code || error.name);

        res.status(500).json({
            message: 'Unable to load project.'
        });
    }
});

// display an uploaded photo
router.get('/photos/:id/view', async (req, res) => {

    if (!req.session.client_id) {
        return res.status(401).send('Please log in.');
    }

    try {
        const [photos] = await db.query(
            `SELECT p.photo_path
             FROM photos p
             JOIN requests r ON p.request_id = r.request_id
             WHERE p.photo_id = ? AND r.client_id = ?`,
            [req.params.id, req.session.client_id]
        );

        if (photos.length === 0) {
            return res.status(404).send('Photo not found.');
        }

        await sendUpload(res, photos[0].photo_path);

    } catch (error) {
        res.status(500).send('Unable to load photo.');
    }
});

module.exports = router;