const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const runs = require('./scanRuns');

const NOW = new Date('2026-12-25T12:00:00.000Z');
const ago = (min) => new Date(NOW.getTime() - min * 60000).toISOString();

function fresh() {
	const h = new Database(':memory:');
	runs.ensureScanRunsSchema(h);
	return h;
}

function insert(h, fields) {
	const cols = Object.keys(fields);
	return h.prepare(`INSERT INTO scan_runs (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
		.run(...cols.map((c) => fields[c])).lastInsertRowid;
}

test('createDiscordRun stores a launching discord row', () => {
	const h = fresh();
	const id = runs.createDiscordRun(h, { channelId: '111', requestedBy: '222', modes: ['guild', 'arena'], now: NOW });
	const row = h.prepare('SELECT * FROM scan_runs WHERE id = ?').get(id);
	assert.equal(row.status, 'launching');
	assert.equal(row.origin, 'discord');
	assert.equal(row.channel_id, '111');
	assert.equal(row.requested_by, '222');
	assert.deepEqual(JSON.parse(row.modes), ['guild', 'arena']);
	assert.equal(row.run_started_at, NOW.toISOString());
	assert.equal(row.reported_at, null);
});

test('finishedUnreported skips terminal, running and reported rows', () => {
	const h = fresh();
	insert(h, { run_started_at: ago(30), origin: 'terminal', status: 'complete', ended_at: ago(1) });
	insert(h, { run_started_at: ago(30), origin: 'discord', status: 'running', channel_id: '1' });
	insert(h, { run_started_at: ago(30), origin: 'discord', status: 'complete', ended_at: ago(1), reported_at: ago(1), channel_id: '1' });
	const want = insert(h, { run_started_at: ago(30), origin: 'discord', status: 'complete', ended_at: ago(1), channel_id: '1' });
	assert.deepEqual(runs.finishedUnreported(h).map((r) => r.id), [want]);
});

test('claimRun returns false the second time', () => {
	const h = fresh();
	const id = insert(h, { run_started_at: ago(30), origin: 'discord', status: 'complete', ended_at: ago(1), channel_id: '1' });
	assert.equal(runs.claimRun(h, id, NOW), true);
	assert.equal(runs.claimRun(h, id, NOW), false);
	assert.equal(h.prepare('SELECT reported_at FROM scan_runs WHERE id = ?').get(id).reported_at, NOW.toISOString());
});

test('a launching row older than 5 minutes is lost, a newer one is not', () => {
	const h = fresh();
	const old = insert(h, { run_started_at: ago(6), origin: 'discord', status: 'launching', channel_id: '1' });
	insert(h, { run_started_at: ago(4), origin: 'discord', status: 'launching', channel_id: '1' });
	insert(h, { run_started_at: ago(60), origin: 'terminal', status: 'running', pid: 5 });
	assert.deepEqual(runs.staleRuns(h, { now: NOW, isAlive: () => true }).map((r) => r.id), [old]);
});

test('a running row with a dead pid older than 2 minutes is stale, a live or fresh one is not', () => {
	const h = fresh();
	const dead = insert(h, { run_started_at: ago(10), origin: 'discord', status: 'running', pid: 101, channel_id: '1' });
	insert(h, { run_started_at: ago(10), origin: 'discord', status: 'running', pid: 202, channel_id: '1' });
	insert(h, { run_started_at: ago(1), origin: 'discord', status: 'running', pid: 101, channel_id: '1' });
	const isAlive = (pid) => pid !== 101;
	assert.deepEqual(runs.staleRuns(h, { now: NOW, isAlive }).map((r) => r.id), [dead]);
});

test('a running row older than 3 hours is stale even if its pid looks alive (pid reuse)', () => {
	const h = fresh();
	const old = insert(h, { run_started_at: ago(181), origin: 'discord', status: 'running', pid: 101, channel_id: '1' });
	insert(h, { run_started_at: ago(170), origin: 'discord', status: 'running', pid: 101, channel_id: '1' });
	assert.deepEqual(runs.staleRuns(h, { now: NOW, isAlive: () => true }).map((r) => r.id), [old]);
});

test('markLost ends the row as lost with its reason', () => {
	const h = fresh();
	const id = insert(h, { run_started_at: ago(10), origin: 'discord', status: 'running', pid: 1, channel_id: '1' });
	runs.markLost(h, id, NOW, 'the scan stopped without finishing');
	const row = h.prepare('SELECT * FROM scan_runs WHERE id = ?').get(id);
	assert.equal(row.status, 'lost');
	assert.equal(row.ended_at, NOW.toISOString());
	assert.equal(row.error, 'the scan stopped without finishing');
	assert.deepEqual(runs.finishedUnreported(h).map((r) => r.id), [id]);
});

test('rowToReport maps a partial guild:false row', () => {
	const out = runs.rowToReport({
		status: 'partial', snapshot_id: null, member_count: null, modes_finished: 2,
		aborted: 'horn_rally (no game progress for 300s)', log_file: 'scan-x.log',
		review_names: '["Foo"]', mode_results: '["ARENA: saved 30 entries.","DREAM_REALM: saved 5."]',
		output_tail: 'a\nb', error: null,
	});
	assert.equal(out.snapshotSaved, false);
	assert.deepEqual(out.aborted, ['horn_rally (no game progress for 300s)']);
	assert.deepEqual(out.modeResults, ['ARENA: saved 30 entries.', 'DREAM_REALM: saved 5.']);
	assert.deepEqual(out.reviewNames, ['Foo']);
	assert.deepEqual(out.lines, ['a', 'b']);
	assert.equal(out.logFile, 'scan-x.log');
	assert.equal(out.done, null);
});

test('rowToReport reads a complete row with a snapshot and survives bad JSON', () => {
	const out = runs.rowToReport({ status: 'complete', snapshot_id: 42, member_count: 87, review_names: 'not json', mode_results: null, aborted: null });
	assert.equal(out.snapshotSaved, true);
	assert.equal(out.done, 'Done. Captured 87 members.');
	assert.deepEqual(out.reviewNames, []);
	assert.deepEqual(out.modeResults, []);
	assert.deepEqual(out.aborted, []);
});

test('zoneless timestamps from the miner are read as UTC', () => {
	const h = fresh();
	const zoneless = (min) => ago(min).replace('Z', '').replace(/\.\d+$/, '.123456');
	const old = insert(h, { run_started_at: zoneless(10), origin: 'discord', status: 'running', pid: 101, channel_id: '1' });
	insert(h, { run_started_at: zoneless(1), origin: 'discord', status: 'running', pid: 101, channel_id: '1' });
	assert.deepEqual(runs.staleRuns(h, { now: NOW, isAlive: () => false }).map((r) => r.id), [old]);
	assert.equal(runs.parseUtc('2026-12-25T12:00:00.123456').toISOString(), '2026-12-25T12:00:00.123Z');
	assert.equal(runs.parseUtc('2026-12-25T12:00:00.000Z').toISOString(), '2026-12-25T12:00:00.000Z');
});
