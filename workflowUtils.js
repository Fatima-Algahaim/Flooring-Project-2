const express = require('express');
const db = require('./dbService');
const { hundredths, decimal } = require('./private/admin/quoteMath');

class WorkflowError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

function id(value, label = 'ID') {
    if (!['string', 'number'].includes(typeof value) || !/^\d{1,10}$/.test(String(value)) ||
        Number(value) < 1 || Number(value) > 2147483647) {
        throw new WorkflowError(400, `Enter a valid ${label}.`);
    }
    return Number(value);
}

function searchId(term) {
    const value = term.replace(/^#\s*/, '');
    return /^\d{1,10}$/.test(value) && Number(value) <= 2147483647 ? Number(value) : null;
}

function text(value, label, length, required = false) {
    if (value == null && !required) return null;
    if (typeof value !== 'string' || value.trim().length > length || (required && !value.trim())) {
        throw new WorkflowError(400, `${label} ${required ? 'is required and ' : ''}must be at most ${length} characters.`);
    }
    return value.trim() || null;
}

function date(value, label) {
    if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) {
        throw new WorkflowError(400, `Enter a valid ${label}.`);
    }
    const parsed = new Date(`${value}T00:00:00Z`);
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
        throw new WorkflowError(400, `Enter a valid ${label}.`);
    }
    return value;
}

function dateRange(start, end, startLabel, endLabel) {
    const first = date(start, startLabel);
    const last = date(end, endLabel);
    if (last < first) throw new WorkflowError(400, `The ${endLabel} cannot be before the ${startLabel}.`);
    return [first, last];
}

function amount(value, label) {
    try {
        return decimal(hundredths(value, label));
    } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        throw new WorkflowError(400, error.message);
    }
}

function listQuery(query, statuses) {
    const { search = '', status = 'all', page = '1', pageSize = '25' } = query;
    if (typeof search !== 'string' || search.length > 255 || !['all', ...statuses].includes(status) ||
        typeof page !== 'string' || !/^[1-9]\d{0,8}$/.test(page) ||
        typeof pageSize !== 'string' || !/^[1-9]\d{0,2}$/.test(pageSize) || Number(pageSize) > 100) {
        throw new WorkflowError(400, 'Enter a valid search, status or page.');
    }
    return { term: search.trim(), status, page: Number(page), pageSize: Number(pageSize) };
}

async function transaction(work) {
    const connection = await db.getConnection();
    let reusable = true;
    try {
        await connection.beginTransaction();
        const result = await work(connection);
        await connection.commit();
        return result;
    } catch (error) {
        try {
            await connection.rollback();
        } catch (rollbackError) {
            reusable = false;
            connection.destroy();
            console.error('Workflow rollback failed', rollbackError.code || rollbackError.name);
        }
        throw error;
    } finally {
        if (reusable) connection.release();
    }
}

function workflowRouter() {
    const router = express.Router({ mergeParams: true });
    router.use((req, res, next) => {
        res.set('Cache-Control', 'no-store');
        next();
    });
    router.use(express.json());
    return router;
}

function workflowErrorHandler(error, req, res, next) {
    if (res.headersSent) return next(error);
    if (error instanceof WorkflowError) return res.status(error.status).json({ message: error.message });
    if ([400, 413, 415].includes(error.status)) {
        return res.status(error.status).json({ message: 'Check the URL and send a valid JSON request body.' });
    }
    console.error('Workflow operation failed', error.code || error.name);
    res.status(500).json({ message: 'The operation is temporarily unavailable. Try again.' });
}

module.exports = { WorkflowError, id, searchId, text, date, dateRange, amount, listQuery, transaction, workflowRouter, workflowErrorHandler };
