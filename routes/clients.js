const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../dbService');

const router = express.Router();

router.post('/register', async (req, res) => {

    const {
        first_name,
        last_name,
        address,
        phone,
        email,
        password,
        card_last_four
    } = req.body;

    if (!first_name || !last_name || !address ||
        !phone || !email || !password || !card_last_four) {

        return res.status(400).json({
            message: 'Please fill out all fields.'
        });
    }

    if (typeof password !== 'string' || password.length < 6 ||
        !/^\d{4}$/.test(card_last_four)) {

        return res.status(400).json({
            message: 'Enter a valid password and demo card.'
        });
    }

    try {
        const password_hash = await bcrypt.hash(password, 10);

        const [result] = await db.query(
            `INSERT INTO clients
            (first_name, last_name, address, phone, email,
             password_hash, card_last_four)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
                first_name,
                last_name,
                address,
                phone,
                email,
                password_hash,
                card_last_four
            ]
        );

        res.status(201).json({
            message: 'Account created successfully!',
            client_id: result.insertId
        });

    } catch (error) {

        if (error.code === 'ER_DUP_ENTRY') {
            return res.status(409).json({
                message: 'This email is already registered.'
            });
        }

        console.error(error);

        res.status(500).json({
            message: 'Registration failed.'
        });
    }
});
router.post('/login', async (req, res) => {

    const { email, password } = req.body;

    if (typeof email !== 'string' ||
        typeof password !== 'string') {
        return res.status(400).json({
            message: 'Enter your email and password.'
        });
    }

    try {
        const [rows] = await db.query(
            'SELECT * FROM clients WHERE email = ?',
            [email]
        );

        if (rows.length === 0) {
            return res.status(401).json({
                message: 'Incorrect email or password.'
            });
        }

        const client = rows[0];

        const validPassword = await bcrypt.compare(
            password,
            client.password_hash
        );

        if (!validPassword) {
            return res.status(401).json({
                message: 'Incorrect email or password.'
            });
        }

        req.session.regenerate((error) => {
            if (error) {
                return res.status(500).json({
                    message: 'Login failed.'
                });
            }

            req.session.client_id = client.client_id;

            res.json({
                message: 'Login successful!'
            });
        });

    } catch (error) {
        console.error(error);

        res.status(500).json({
            message: 'Login failed.'
        });
    }
});

router.get('/me', async (req, res) => {

    if (!req.session.client_id) {
        return res.status(401).json({
            message: 'Please log in.'
        });
    }

    try {
        const [rows] = await db.query(
            `SELECT client_id, first_name, last_name, email
             FROM clients WHERE client_id = ?`,
            [req.session.client_id]
        );

        if (rows.length === 0) {
            return res.status(401).json({
                message: 'Account not found.'
            });
        }

        res.json(rows[0]);

    } catch (error) {
        res.status(500).json({
            message: 'Unable to load account.'
        });
    }
});

router.post('/logout', (req, res) => {
    req.session.destroy((error) => {
        if (error) {
            return res.status(500).json({
                message: 'Logout failed.'
            });
        }

        res.clearCookie('connect.sid');
        res.json({ message: 'Logged out.' });
    });
});
module.exports = router;