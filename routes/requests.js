const express = require('express');
const db = require('../dbService');

const multer = require('multer');
const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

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
    } = req.body;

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

        console.error(error);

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


router.post('/:id/photos', (req, res) => {
    if (!req.session.client_id) {
        return res.status(401).json({
            message: 'Please log in first.'
        });
    }

    upload.array('photos', 5)(req, res, async (error) => {
        if (error) {
            return res.status(400).json({
                message: 'Upload up to 5 JPG or PNG photos, 5 MB each.'
            });
        }

        const request_id = req.params.id;
        let connection;
        const savedFiles = [];

        try {
            connection = await db.getConnection();
            await connection.beginTransaction();

            const [requests] = await connection.query(
                `SELECT request_id FROM requests
                 WHERE request_id = ? AND client_id = ?
                 AND status = 'pending' FOR UPDATE`,
                [request_id, req.session.client_id]
            );

            if (requests.length === 0) {
                throw new Error('Project request not found or unavailable.');
            }

            const [rows] = await connection.query(
                `SELECT photo_number FROM photos
                 WHERE request_id = ?`,
                [request_id]
            );

            const files = req.files || [];

            if (files.length === 0 || rows.length + files.length > 5) {
                throw new Error('Maximum 5 photos per project.');
            }

            const folder = path.join(__dirname, '..', 'uploads');
            await fs.mkdir(folder, { recursive: true });

            const used = new Set(rows.map(row => row.photo_number));

            for (const file of files) {
                const png = file.buffer.subarray(0, 8)
                    .equals(Buffer.from('89504e470d0a1a0a', 'hex'));

                const jpg = file.buffer.subarray(0, 3)
                    .equals(Buffer.from('ffd8ff', 'hex'));

                if (!png && !jpg) {
                    throw new Error('Invalid image file.');
                }

                const extension = png ? '.png' : '.jpg';
                const filename = crypto.randomUUID() + extension;
                const fullPath = path.join(folder, filename);

                await fs.writeFile(fullPath, file.buffer);
                savedFiles.push(fullPath);

                let number = 1;

                while (used.has(number)) {
                    number++;
                }

                used.add(number);

                await connection.query(
                    `INSERT INTO photos
                    (request_id, photo_path, photo_number)
                    VALUES (?, ?, ?)`,
                    [request_id, 'uploads/' + filename, number]
                );
            }

            await connection.commit();

            res.json({
                message: 'Photos uploaded successfully!'
            });

        } catch (error) {
            if (connection) {
                await connection.rollback();
            }

            for (const file of savedFiles) {
                await fs.unlink(file).catch(() => {});
            }

            res.status(400).json({
                message: error.message
            });

        } finally {
            if (connection) {
                connection.release();
            }
        }
    });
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
        console.error(error);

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

        const folder = path.join(__dirname, '..', 'uploads');
        const filename = path.basename(photos[0].photo_path);

        res.sendFile(filename, {
            root: folder,
            headers: {
                'X-Content-Type-Options': 'nosniff',
                'Cache-Control': 'private, no-store'
            }
        });

    } catch (error) {
        res.status(500).send('Unable to load photo.');
    }
});

module.exports = router;