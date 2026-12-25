const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { ensureScanRunsSchema } = require('./scanRuns');
const { pollScanRuns, isAlive } = require('./scanReporter');

const NOW = new Date('2026-12-25T12:00:00.000Z');
const ago = (min) => new Date(NOW.getTime() - min * 60000).toISOString();

function setup() {
	const h = new Database(':memory:');
	ensureScanRunsSchema(h);
	const sent = [];
	const channel = { send: async (msg) => { sent.push(typeof msg === 'string' ? msg : JSON.stringify(msg)); } };
	const client = { channels: { fetch: async () => channel } };
	const postScanCalls = [];
	const postScan = async (c, ch) => { postScanCalls.push(ch); };
	return { h, sent, channel, client, postScan, postScanCalls };
}

function insert(h, fields) {
	const row = { run_started_at: ago(30), origin: 'discord', channel_id: '111', modes: '["guild"]', ...fields };
	const cols = Object.keys(row);
	return h.prepare(`INSERT INTO scan_runs (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
		.run(...cols.map((c) => row[c])).lastInsertRowid;
}

const poll = (s, extra = {}) => pollScanRuns({ h: s.h, client: s.client, postScan: s.postScan, now: NOW, isAlive: () => true, reviewerId: '999', ...extra });

test('a complete row with a snapshot posts the report and runs follow-ups once', async () => {
	const s = setup();
	insert(s.h, { status: 'complete', ended_at: ago(1), snapshot_id: 7, member_count: 87, mode_results: '["ARENA: saved 30 entries."]' });
	assert.equal(await poll(s), 1);
	assert.match(s.sent.join('\n'), /Scan complete/);
	assert.match(s.sent.join('\n'), /Done\. Captured 87 members\./);
	assert.match(s.sent.join('\n'), /ARENA: saved 30 entries/);
	assert.equal(s.postScanCalls.length, 1);
	const before = s.sent.length;
	assert.equal(await poll(s), 0);
	assert.equal(s.sent.length, before);
	assert.equal(s.postScanCalls.length, 1);
});

test('a partial guild:false row posts the saved modes and skips follow-ups', async () => {
	const s = setup();
	insert(s.h, { status: 'partial', ended_at: ago(1), modes: '["arena","horn_rally"]', modes_finished: 1,
		mode_results: '["ARENA: saved 30 entries."]', aborted: 'horn_rally (no game progress for 300s)', log_file: 'scan-x.log' });
	await poll(s);
	const text = s.sent.join('\n');
	assert.match(text, /partly done · some modes saved/);
	assert.doesNotMatch(text, /snapshot saved/i);
	assert.match(text, /Stopped: horn_rally/);
	assert.match(text, /ARENA: saved 30 entries/);
	assert.match(text, /logs\/scan-x\.log/);
	assert.equal(s.postScanCalls.length, 0);
});

test('a complete guild:false row does not claim a snapshot saved', async () => {
	const s = setup();
	insert(s.h, { status: 'complete', ended_at: ago(1), modes: '["arena"]', modes_finished: 1, mode_results: '["ARENA: saved 30 entries."]' });
	await poll(s);
	assert.match(s.sent.join('\n'), /Scan complete/);
	assert.doesNotMatch(s.sent.join('\n'), /Snapshot saved/);
	assert.equal(s.postScanCalls.length, 0);
});

test('a busy row posts already running and no follow-ups', async () => {
	const s = setup();
	insert(s.h, { status: 'busy', ended_at: ago(1), exit_code: 4, error: 'another scan (pid 12) started 2026-12-25T11:50:00' });
	await poll(s);
	assert.match(s.sent.join('\n'), /already running \(another scan \(pid 12\)/);
	assert.equal(s.postScanCalls.length, 0);
});

test('a failed row posts the failure message under 2000 characters', async () => {
	const s = setup();
	insert(s.h, { status: 'failed', ended_at: ago(1), exit_code: 1, error: 'E'.repeat(5000),
		output_tail: Array.from({ length: 15 }, (_, i) => `line ${i} ${'x'.repeat(300)}`).join('\n'), log_file: 'scan-y.log' });
	await poll(s);
	assert.equal(s.sent.length, 1);
	assert.match(s.sent[0], /Scan failed/);
	assert.ok(s.sent[0].length <= 2000, `length ${s.sent[0].length}`);
	assert.equal(s.postScanCalls.length, 0);
});

test('terminal rows are never posted', async () => {
	const s = setup();
	insert(s.h, { origin: 'terminal', channel_id: null, status: 'complete', ended_at: ago(1), snapshot_id: 7 });
	insert(s.h, { origin: 'terminal', channel_id: null, status: 'running', pid: 5, run_started_at: ago(60) });
	assert.equal(await poll(s, { isAlive: () => false }), 0);
	assert.deepEqual(s.sent, []);
	assert.equal(s.postScanCalls.length, 0);
});

test('a send that throws still runs the follow-ups', async () => {
	const s = setup();
	s.channel.send = async () => { throw new Error('Missing Access'); };
	insert(s.h, { status: 'complete', ended_at: ago(1), snapshot_id: 7 });
	await poll(s);
	assert.equal(s.postScanCalls.length, 1);
});

test('a channel fetch that fails leaves a fresh row for the next poll, which posts it', async () => {
	const s = setup();
	const fetch = s.client.channels.fetch;
	s.client.channels.fetch = async () => { throw new Error('ECONNRESET'); };
	insert(s.h, { status: 'complete', ended_at: ago(1), snapshot_id: 7, member_count: 87 });
	assert.equal(await poll(s), 0);
	assert.equal(s.postScanCalls.length, 0);
	s.client.channels.fetch = fetch;
	assert.equal(await poll(s), 1);
	assert.match(s.sent.join('\n'), /Scan complete/);
	assert.equal(s.postScanCalls.length, 1);
});

test('a channel that stays unavailable for 10 minutes still runs the follow-ups once', async () => {
	const s = setup();
	s.client.channels.fetch = async () => { throw new Error('Unknown Channel'); };
	insert(s.h, { status: 'partial', ended_at: ago(11), snapshot_id: 7, aborted: 'arena (stuck)' });
	assert.equal(await poll(s), 1);
	assert.equal(s.postScanCalls.length, 1);
	assert.equal(await poll(s), 0);
	assert.equal(s.postScanCalls.length, 1);
});

test('a stale launching row is reported lost once', async () => {
	const s = setup();
	insert(s.h, { status: 'launching', run_started_at: ago(10) });
	assert.equal(await poll(s), 1);
	assert.match(s.sent.join('\n'), /never started/);
	assert.equal(await poll(s), 0);
	assert.equal(s.sent.length, 1);
});

test('a running row whose process died is reported lost with its log', async () => {
	const s = setup();
	insert(s.h, { status: 'running', pid: 4242, run_started_at: ago(30), log_file: 'scan-z.log' });
	await poll(s, { isAlive: () => false });
	assert.match(s.sent.join('\n'), /stopped without finishing/);
	assert.match(s.sent.join('\n'), /logs\/scan-z\.log/);
	assert.equal(s.postScanCalls.length, 0);
});

test('clashfronts review names add the reviewer ping', async () => {
	const s = setup();
	insert(s.h, { status: 'complete', ended_at: ago(1), snapshot_id: 7, modes: '["guild","clashfronts"]', review_names: '["Foo"]' });
	await poll(s);
	assert.match(s.sent.join('\n'), /<@999> ⚠️ Clashfronts scan had unresolved names/);
});

test('no reviewer ping without clashfronts in the run', async () => {
	const s = setup();
	insert(s.h, { status: 'complete', ended_at: ago(1), snapshot_id: 7, modes: '["guild"]', review_names: '["Foo"]' });
	await poll(s);
	assert.match(s.sent.join('\n'), /Name review needed/);
	assert.doesNotMatch(s.sent.join('\n'), /<@999>/);
});

test('isAlive is true for this process and false for an unused pid', () => {
	assert.equal(isAlive(process.pid), true);
	assert.equal(isAlive(99999999), false);
});
