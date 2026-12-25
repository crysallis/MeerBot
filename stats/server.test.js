'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { app } = require('./server');

let server;
let base;

before(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise(resolve => server.close(resolve)));

test('a malformed JSON body is a JSON 400 with no stack trace', async () => {
    const res = await fetch(base + '/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad' });
    const text = await res.text();
    assert.equal(res.status, 400);
    assert.match(res.headers.get('content-type'), /application\/json/);
    assert.doesNotMatch(text, /node_modules|at .*\.js:\d+/);
});

test('a deep link serves the app page', async () => {
    const res = await fetch(base + '/some/deep/link');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/html/);
});
