require('dotenv').config();

const express = require('express');
const cors = require('cors');
const db = require('./dbService');

const app = express();

app.use(cors());
app.use(express.json());
app.use(express.static('public'));

app.get('/test', async (req, res) => {
    try {
        await db.query('SELECT 1');
        res.json({ message: 'Database connected!' });
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
});

app.listen(process.env.PORT || 5050, () => {
    console.log('Server running on http://localhost:5050');
});