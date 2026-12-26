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

test('the member endpoint needs a login', async () => {
    const res = await fetch(base + '/api/member/1');
    assert.equal(res.status, 401);
    assert.match(res.headers.get('content-type'), /application\/json/);
});

function fakeRes() {
    return { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
}

test('the member route answers 400, 404 and 200 with the page data', () => {
    const { memberRoute } = require('./server');
    const db = require('../utils/db');
    const { lastInsertRowid: id } = db.prepare(
        "INSERT INTO members (ingame_name, first_seen, active, pending) VALUES ('zz-test-memberpage', '2026-01-01', 1, 0)"
    ).run();
    try {
        let res = fakeRes();
        memberRoute({ params: { id: 'abc' }, query: {} }, res);
        assert.equal(res.statusCode, 400);
        res = fakeRes();
        memberRoute({ params: { id: '999999999' }, query: {} }, res);
        assert.equal(res.statusCode, 404);
        assert.equal(res.body.error, 'No stats for that member');
        res = fakeRes();
        memberRoute({ params: { id: String(id) }, query: { season: 'nope' } }, res);
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.member.name, 'zz-test-memberpage');
    } finally {
        db.prepare('DELETE FROM members WHERE id = ?').run(id);
    }
});
