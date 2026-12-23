'use strict';

class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

const badRequest = message => new HttpError(400, message);
const notFound = message => new HttpError(404, message);

function rejectIf(message) {
    if (message) throw badRequest(message);
}

const UNIQUE_CODES = new Set(['SQLITE_CONSTRAINT_UNIQUE', 'SQLITE_CONSTRAINT_PRIMARYKEY']);
const isUniqueViolation = err => UNIQUE_CODES.has(err?.code);

function unique(message, fn) {
    try {
        return fn();
    } catch (err) {
        if (isUniqueViolation(err)) throw badRequest(message);
        throw err;
    }
}

function asBadRequest(fn) {
    try {
        return fn();
    } catch (err) {
        throw badRequest(err.message);
    }
}

const wrap = fn => (req, res, next) => {
    try {
        const result = fn(req, res, next);
        if (result && typeof result.catch === 'function') result.catch(next);
    } catch (err) {
        next(err);
    }
};

function errorHandler(err, req, res, next) {
    if (res.headersSent) return next(err);
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Request body is not valid JSON' });
    if (isUniqueViolation(err)) return res.status(400).json({ error: 'That already exists' });
    const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
    if (status >= 500) console.error(`[admin] ${req.method} ${req.path} failed:`, err.stack || err);
    res.status(status).json({ error: err.message || 'Something went wrong' });
}

module.exports = { HttpError, badRequest, notFound, rejectIf, unique, asBadRequest, isUniqueViolation, wrap, errorHandler };
