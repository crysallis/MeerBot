'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { badRequest, unique, errorHandler } = require('./errors');

async function serve(register) {
    const app = express();
    register(app);
    app.use(errorHandler);
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const res = await fetch(`http://127.0.0.1:${server.address().port}/x`);
    const out = { status: res.status, text: await res.text() };
    await new Promise(resolve => server.close(resolve));
    return { ...out, data: JSON.parse(out.text) };
}

const quiet = fn => async () => {
    const orig = console.error;
    console.error = () => {};
    try { await fn(); } finally { console.error = orig; }
};

test('a sync throw is a JSON 500 with the message and no stack', quiet(async () => {
    const r = await serve(app => app.get('/x', () => { throw new Error('boom'); }));
    assert.equal(r.status, 500);
    assert.equal(r.data.error, 'boom');
    assert.doesNotMatch(r.text, /at .*\.js:\d+/);
}));

test('an async rejection reaches the error handler without a wrapper', quiet(async () => {
    const r = await serve(app => app.get('/x', async () => { throw new Error('later'); }));
    assert.equal(r.status, 500);
    assert.equal(r.data.error, 'later');
}));

test('an error with a 4xx status keeps it', async () => {
    const r = await serve(app => app.get('/x', () => { throw badRequest('nope'); }));
    assert.equal(r.status, 400);
    assert.equal(r.data.error, 'nope');
});

test('a UNIQUE violation is a 400, with the route message when given', async () => {
    const dup = Object.assign(new Error('UNIQUE constraint failed: t.name'), { code: 'SQLITE_CONSTRAINT_UNIQUE' });
    const plain = await serve(app => app.get('/x', () => { throw dup; }));
    assert.equal(plain.status, 400);
    assert.equal(plain.data.error, 'That already exists');

    const named = await serve(app => app.get('/x', () => unique('That thing exists', () => { throw dup; })));
    assert.equal(named.status, 400);
    assert.equal(named.data.error, 'That thing exists');
});

test('unique lets other errors through unchanged', () => {
    const other = new Error('disk full');
    assert.throws(() => unique('x', () => { throw other; }), e => e === other);
});
