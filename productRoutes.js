const express = require('express');
const db = require('./dbService');

const adminProducts = express.Router();
adminProducts.use(express.json());
const productColumns = `
    product_id AS productId, product_name AS productName, category, brand, material, color,
    unit_price AS unitPrice, pricing_unit AS pricingUnit, dimensions,
    coverage_per_box AS coveragePerBox, description, (active <=> TRUE) AS active
`;
const editableColumns = {
    productName: 'product_name', category: 'category', brand: 'brand', material: 'material',
    color: 'color', unitPrice: 'unit_price', pricingUnit: 'pricing_unit', dimensions: 'dimensions',
    coveragePerBox: 'coverage_per_box', description: 'description'
};
const variantFields = ['productName', 'category', 'brand', 'material', 'color', 'pricingUnit', 'dimensions'];
const sortProducts = 'ORDER BY product_name, product_id';

function productResponse(row) {
    return { ...row, active: Boolean(row.active) };
}

function route(action) {
    return async (req, res) => {
        res.set('Cache-Control', 'no-store');
        try {
            await action(req, res);
        } catch (error) {
            console.error('Product catalog query failed', error.code || error.name);
            res.status(500).json({ message: 'The product catalog is temporarily unavailable.' });
        }
    };
}

function validateProduct(body) {
    const errors = {};
    const product = {};

    function readText(key, label, limit, { required = false, fallback = null } = {}) {
        const value = body[key];
        if (value != null && typeof value !== 'string') {
            errors[key] = `${label} must be text.`;
            return;
        }
        const text = value?.trim() || fallback;
        if (required && !text) {
            errors[key] = `${label} is required.`;
        } else if (text && Array.from(text).length > limit) {
            errors[key] = `${label} must be ${limit.toLocaleString('en-US')} characters or fewer.`;
        } else {
            product[key] = text;
        }
    }

    function readDecimal(key, label, minimum, required = false) {
        const value = body[key];
        const text = typeof value === 'string' ? value.trim() : value;
        if (text == null || text === '') {
            if (required) {
                errors[key] = `${label} is required.`;
            } else {
                product[key] = null;
            }
            return;
        }
        if ((typeof text !== 'string' && typeof text !== 'number') ||
            !/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(String(text)) ||
            Number(text) < minimum || Number(text) > 99999999.99) {
            errors[key] = `${label} must be between ${minimum} and 99,999,999.99 with up to two decimal places.`;
        } else {
            product[key] = String(text);
        }
    }

    readText('productName', 'Product name', 100, { required: true });
    readText('category', 'Category', 50, { required: true });
    readText('brand', 'Brand', 100);
    readText('material', 'Material/style', 100);
    readText('color', 'Color', 50);
    readText('pricingUnit', 'Pricing unit', 30, { fallback: 'sqft' });
    readText('dimensions', 'Dimensions', 100);
    readText('description', 'Description', 65535);
    if (product.description && Buffer.byteLength(product.description) > 65535) {
        errors.description = 'Description is too long. Shorten it and try again.';
    }
    readDecimal('unitPrice', 'Unit price', 0, true);
    readDecimal('coveragePerBox', 'Coverage per box', 0.01);
    return { errors, product };
}

adminProducts.param('productId', (req, res, next, value) => {
    if (!/^\d{1,10}$/.test(value) || Number(value) < 1 || Number(value) > 2147483647) {
        return res.status(400).json({ message: 'Enter a valid product ID.' });
    }
    req.productId = Number(value);
    next();
});

adminProducts.get('/', route(async (req, res) => {
    const { search = '', category = '', status = 'all' } = req.query;
    if (typeof search !== 'string' || search.length > 100 || typeof category !== 'string' ||
        Array.from(category).length > 50 || !['all', 'active', 'inactive'].includes(status)) {
        return res.status(400).json({ message: 'Use a valid search, category, and product status.' });
    }

    const conditions = [];
    const params = [];
    if (search.trim()) {
        conditions.push(`(
            LOCATE(?, product_name) > 0 OR LOCATE(?, category) > 0 OR LOCATE(?, brand) > 0
            OR LOCATE(?, material) > 0 OR LOCATE(?, color) > 0
        )`);
        params.push(...Array(5).fill(search.trim()));
    }
    if (category) {
        conditions.push('category = ?');
        params.push(category);
    }
    if (status !== 'all') {
        conditions.push('(active <=> TRUE) = ?');
        params.push(status === 'active');
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const [[rows], [categories]] = await Promise.all([
        db.execute(`SELECT ${productColumns} FROM products ${where} ${sortProducts}`, params),
        db.execute(`
            SELECT category, COUNT(*) AS total, COUNT(CASE WHEN active = TRUE THEN 1 END) AS active
            FROM products GROUP BY category ORDER BY category
        `)
    ]);
    const total = categories.reduce((sum, row) => sum + Number(row.total), 0);
    const active = categories.reduce((sum, row) => sum + Number(row.active), 0);
    res.json({
        products: rows.map(productResponse),
        categories: categories.map((row) => row.category),
        counts: { total, active, inactive: total - active }
    });
}));

adminProducts.get('/:productId', route(async (req, res) => {
    const [[product]] = await db.execute(`SELECT ${productColumns} FROM products WHERE product_id = ?`, [req.productId]);
    if (!product) {
        return res.status(404).json({ message: 'Product not found.' });
    }
    res.json(productResponse(product));
}));

// The schema has no unique variant key. Serialize the duplicate check and write across server processes.
const catalogLock = "SHA2(CONCAT(DATABASE(), ':flooring-product-variants'), 256)";

const saveProduct = route(async (req, res) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        return res.status(400).json({ message: 'Provide product details as a JSON object.' });
    }
    const { errors, product } = validateProduct(req.body);
    if (Object.keys(errors).length) {
        return res.status(400).json({ message: 'Check the product details and try again.', errors });
    }

    const connection = await db.getConnection();
    let locked = false;
    try {
        const [[result]] = await connection.execute(`SELECT GET_LOCK(${catalogLock}, 5) AS locked`);
        locked = result.locked === 1;
        if (!locked) {
            return res.status(503).json({ message: 'The catalog is busy. Try saving again.' });
        }

        const id = req.productId;
        if (id) {
            const [[existing]] = await connection.execute('SELECT product_id FROM products WHERE product_id = ?', [id]);
            if (!existing) {
                return res.status(404).json({ message: 'Product not found.' });
            }
        }

        const matchVariant = variantFields.map((field) => `${editableColumns[field]} <=> ?`).join(' AND ');
        const [[duplicate]] = await connection.execute(`
            SELECT product_id FROM products WHERE ${matchVariant} AND product_id <> ? LIMIT 1
        `, [...variantFields.map((field) => product[field]), id || 0]);
        if (duplicate) {
            return res.status(409).json({ message: 'This product variant already exists. Edit or reactivate it in the catalog.' });
        }

        const fields = Object.keys(editableColumns);
        const values = fields.map((field) => product[field]);
        if (id) {
            const assignments = fields.map((field) => `${editableColumns[field]} = ?`).join(', ');
            await connection.execute(`UPDATE products SET ${assignments} WHERE product_id = ?`, [...values, id]);
            return res.json({ productId: id });
        }

        const placeholders = fields.map(() => '?').join(', ');
        const [inserted] = await connection.execute(`
            INSERT INTO products (${Object.values(editableColumns).join(', ')}, active) VALUES (${placeholders}, TRUE)
        `, values);
        res.location(`/api/admin/products/${inserted.insertId}`).status(201).json({ productId: inserted.insertId });
    } finally {
        if (locked) {
            try {
                await connection.execute(`SELECT RELEASE_LOCK(${catalogLock})`);
            } catch (error) {
                connection.destroy();
                console.error('Product catalog lock release failed', error.code || error.name);
            }
        }
        connection.release();
    }
});

adminProducts.post('/', saveProduct);
adminProducts.put('/:productId', saveProduct);

adminProducts.patch('/:productId', route(async (req, res) => {
    const active = req.body?.active;
    if (typeof active !== 'boolean') {
        return res.status(400).json({ message: 'Set active to true or false.' });
    }

    const [result] = await db.execute('UPDATE products SET active = ? WHERE product_id = ?', [active, req.productId]);
    if (!result.affectedRows) {
        const [[existing]] = await db.execute('SELECT product_id FROM products WHERE product_id = ?', [req.productId]);
        if (!existing) {
            return res.status(404).json({ message: 'Product not found.' });
        }
    }
    res.json({ productId: req.productId, active });
}));

adminProducts.use((error, req, res, next) => {
    if (error.status === 400) {
        return res.status(400).json({ message: 'The product request is invalid. Check the URL or JSON body.' });
    }
    if (error.status === 413) {
        return res.status(413).json({ message: 'The product request is too large.' });
    }
    if (error.status === 415) {
        return res.status(415).json({ message: 'Use a supported encoding and send JSON product details.' });
    }
    console.error('Product catalog request failed', error.code || error.name);
    res.status(500).json({ message: 'The product catalog is temporarily unavailable.' });
});

const listAvailableProducts = route(async (req, res) => {
    const [rows] = await db.execute(`SELECT ${productColumns} FROM products WHERE active = TRUE ${sortProducts}`);
    res.json({ products: rows.map(productResponse) });
});

module.exports = { adminProducts, listAvailableProducts };
