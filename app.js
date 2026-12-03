require('dotenv').config();

const express = require('express');
const cors = require('cors');
const session = require('express-session');
const db = require('./dbService');

const app = express();

app.use(cors());
app.use(express.json());

app.use(session({
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        sameSite: 'lax'
    }
}));

app.use(express.static('public'));

app.use('/api/clients', require('./routes/clients'));
app.use('/api/requests', require('./routes/requests'));
app.use('/api/customer', require('./routes/customer-work'));
app.use('/api/reports', require('./routes/reports'));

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
