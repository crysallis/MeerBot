'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../utils/db');
const { app } = require('./server');

let server;
let base;

before(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise(resolve => server.close(resolve)));

async function call(method, route, body, raw) {
    const res = await fetch(base + route, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
    const text = await res.text();
    return { status: res.status, type: res.headers.get('content-type') || '', text, data: text ? JSON.parse(text) : null };
}

const NAME = `ZZ_admin_test_${process.pid}`;

test('a duplicate warband is a 400 with the friendly message', async () => {
    const first = await call('POST', '/api/warbands', { name: NAME });
    assert.equal(first.status, 200);
    try {
        const dup = await call('POST', '/api/warbands', { name: NAME });
        assert.equal(dup.status, 400);
        assert.equal(dup.data.error, 'That warband already exists');
    } finally {
        db.prepare('DELETE FROM warbands WHERE id = ?').run(first.data.id);
    }
});

test('a duplicate season rename is a 400 with the friendly message', async () => {
    const a = await call('POST', '/api/seasons', { name: `${NAME}_a` });
    const b = await call('POST', '/api/seasons', { name: `${NAME}_b` });
    try {
        const r = await call('PUT', `/api/seasons/${b.data.id}`, { name: `${NAME}_a` });
        assert.equal(r.status, 400);
        assert.equal(r.data.error, 'That season name already exists');
    } finally {
        db.prepare('DELETE FROM ally_seasons WHERE id IN (?, ?)').run(a.data.id, b.data.id);
    }
});

test('merging a member into itself or a missing id stays a 400', async () => {
    const r = await call('POST', '/api/members/merge', { keepId: 999999991, dropId: 999999992 });
    assert.equal(r.status, 400);
    assert.ok(r.data.error);
});

test('a missing row is a JSON 404', async () => {
    const r = await call('POST', '/api/members/999999993/approve');
    assert.equal(r.status, 404);
    assert.equal(r.data.error, 'Member not found');
});

test('malformed JSON is a 400 with a JSON body, not an HTML stack trace', async () => {
    const r = await call('POST', '/api/warbands', undefined, '{"name": ');
    assert.equal(r.status, 400);
    assert.match(r.type, /application\/json/);
    assert.equal(r.data.error, 'Request body is not valid JSON');
});

test('an unknown /api route is a JSON 404, not the SPA page', async () => {
    const r = await call('GET', '/api/does-not-exist');
    assert.equal(r.status, 404);
    assert.match(r.type, /application\/json/);
});

test('removed routes are gone', async () => {
    for (const route of ['/api/refresh-discord-data', '/api/message-reactions/reload', '/api/permissions']) {
        assert.equal((await call('POST', route, {})).status, 404, route);
    }
});

test('a bad permission group is a 400, not a 500', async () => {
    const r = await call('PUT', '/api/permissions/group', { command: 'ping', roleIds: [], channelIds: [] });
    assert.equal(r.status, 400);
    assert.equal(r.data.error, 'Select at least one role or channel');
});

test('text job create and update share one validator', async () => {
    const missing = await call('POST', '/api/text-jobs', { name: NAME, channel_id: '1', fire_at: new Date().toISOString() });
    assert.equal(missing.status, 400);
    assert.equal(missing.data.error, 'body is required');

    const made = await call('POST', '/api/text-jobs', {
        name: NAME, channel_id: '1', body: 'hi', fire_at: new Date(Date.now() + 864e5).toISOString(),
    });
    assert.equal(made.status, 200);
    try {
        const blank = await call('PUT', `/api/text-jobs/${made.data.id}`, { body: '  ' });
        assert.equal(blank.status, 400);
        assert.equal(blank.data.error, 'body is required');
        const ok = await call('PUT', `/api/text-jobs/${made.data.id}`, { title: 'T' });
        assert.equal(ok.status, 200);
        assert.equal(db.prepare('SELECT title, body FROM text_jobs WHERE job_id = ?').get(made.data.id).title, 'T');
    } finally {
        db.prepare('DELETE FROM scheduled_jobs WHERE id = ?').run(made.data.id);
    }
});

test('a reaction update keeps fields it does not send, and only one mention rule may exist', async () => {
    const rule = { name: NAME, pattern: '', pattern_type: 'mention', response_type: 'reply', response_content: 'yo', cooldown_seconds: 5 };
    const made = await call('POST', '/api/message-reactions', rule);
    assert.equal(made.status, 200);
    try {
        const second = await call('POST', '/api/message-reactions', { ...rule, name: `${NAME}_2` });
        assert.equal(second.status, 400);
        assert.equal(second.data.error, 'Only one @mention rule is allowed');

        const upd = await call('PUT', `/api/message-reactions/${made.data.id}`, { enabled: false, name: null });
        assert.equal(upd.status, 200);
        const row = db.prepare('SELECT * FROM message_reactions WHERE id = ?').get(made.data.id);
        assert.equal(row.enabled, 0);
        assert.equal(row.name, NAME);
        assert.equal(row.response_content, 'yo');
        assert.equal(row.cooldown_seconds, 5);
        assert.equal(row.ignore_case, 1);

        const blankName = await call('PUT', `/api/message-reactions/${made.data.id}`, { name: ' ' });
        assert.equal(blankName.status, 400);
        assert.equal(blankName.data.error, 'name is required');
    } finally {
        db.prepare('DELETE FROM message_reactions WHERE id = ?').run(made.data.id);
    }
});

test('a POST with no body is a 400 from validation, not a 500 from a missing req.body', async () => {
    const res = await fetch(base + '/api/warbands', { method: 'POST' });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'Warband name required');
});

test('a deep link outside /api serves the app page', async () => {
    const res = await fetch(base + '/some/deep/link');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/html/);
});
