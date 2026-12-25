require('dotenv').config();
const test = require('node:test');
const assert = require('node:assert/strict');
const botConfig = require('../utils/botConfig');
const Database = require('better-sqlite3');
const scanCmd = require('./scan');
const { MODE_OUTPUT_RE, MODE_FLAGS, resolveModeFlags, scanReport, failureReport, modeOptionName, scanArgs, nothingToRun, launchSpec } = scanCmd;
const { loadInactiveRows } = require('../utils/inactivity');
const { rowToReport } = require('../utils/scanRuns');
const report = (row) => rowToReport({ review_names: '[]', mode_results: '[]', ...row });

test('MODE_OUTPUT_RE matches every mode result line, including the damage scan', () => {
	assert.ok(MODE_OUTPUT_RE.test('GUILD_DUEL_DAMAGE: saved 40 entries for period 2026-10-19.'));
	assert.ok(MODE_OUTPUT_RE.test('GUILD_DUEL: saved 5 entries for period 2026-10-12.'));
	assert.ok(MODE_OUTPUT_RE.test('MODE_FAILED: guild_duel_damage - boom'));
});

test('MODE_OUTPUT_RE ignores progress chatter', () => {
	assert.ok(!MODE_OUTPUT_RE.test('Mode scan: guild_duel_damage'));
	assert.ok(!MODE_OUTPUT_RE.test('  Guild Duel Damage: skipped unmatched \'x\''));
});

test('the damage scan has an admin toggle that maps to its CLI flag, off by default', () => {
	assert.equal(MODE_FLAGS.SCAN_GUILD_DUEL_DAMAGE, '--guild-duel-damage');
	assert.equal(botConfig.CONFIG_META.SCAN_GUILD_DUEL_DAMAGE.category, 'scan_modes');
	assert.equal(botConfig.CONFIG_META.SCAN_GUILD_DUEL_DAMAGE.default, 'false');
});

test('the Horn Rally scan has an admin toggle, a CLI flag and a recognised status line', () => {
	assert.equal(MODE_FLAGS.SCAN_HORN_RALLY, '--horn-rally');
	assert.equal(botConfig.CONFIG_META.SCAN_HORN_RALLY.category, 'scan_modes');
	assert.equal(botConfig.CONFIG_META.SCAN_HORN_RALLY.default, 'false');
	assert.ok(MODE_OUTPUT_RE.test('HORN_RALLY: saved 41 attendees for 2026-11-06 (44 names read).'));
});

test('every scan flag key is registered in the admin config', () => {
	for (const key of Object.keys(MODE_FLAGS)) {
		assert.ok(botConfig.CONFIG_META[key], `${key} missing from CONFIG_META`);
	}
});

function inactiveDb() {
	const h = new Database(':memory:');
	h.exec(`
		CREATE TABLE members (id INTEGER PRIMARY KEY, ingame_name TEXT, discord_id TEXT, active INTEGER DEFAULT 1);
		CREATE TABLE snapshots (id INTEGER PRIMARY KEY, scraped_at TEXT);
		CREATE TABLE member_snapshots (snapshot_id INTEGER, member_id INTEGER, name TEXT, last_active TEXT, last_seen_approx TEXT);
		CREATE TABLE member_afk (member_id INTEGER);
		INSERT INTO members (id, ingame_name, discord_id, active) VALUES
			(1, 'Alpha', '111', 1), (2, 'Beta', NULL, 1), (3, 'Gamma', '333', 1), (4, 'Delta', '444', 0),
			(5, 'Eps', '555', 1), (6, 'Zeta', '666', 1);
		INSERT INTO snapshots (id, scraped_at) VALUES (1, '2026-11-01T00:00:00.000Z'), (2, '2026-11-02T00:00:00.000Z');
		INSERT INTO member_snapshots (snapshot_id, member_id, name, last_active, last_seen_approx) VALUES
			(1, 6, 'Zeta', '9d ago', NULL),
			(2, 1, 'Alpha', '3d ago', '2026-10-30T00:00:00.000000'), (2, 2, 'Beta', '7d ago', NULL), (2, 3, 'Gamma', '2d ago', NULL),
			(2, 4, 'Delta', '5d ago', NULL), (2, 5, 'Eps', '4d ago', NULL), (2, 6, 'Zeta', 'Online', NULL);
		INSERT INTO member_afk (member_id) VALUES (5);
	`);
	return h;
}

test('loadInactiveRows lists active, non-AFK members at the threshold or beyond from the latest snapshot', () => {
	const rows = loadInactiveRows(inactiveDb(), 3);
	assert.deepEqual(rows.map(r => [r.member_id, r.name, r.days_inactive]).sort((a, b) => a[0] - b[0]), [[1, 'Alpha', 3], [2, 'Beta', 7]]);
});

test('loadInactiveRows keeps the Discord link (or its absence) and the last_active text', () => {
	const byId = Object.fromEntries(loadInactiveRows(inactiveDb(), 3).map(r => [r.member_id, r]));
	assert.equal(byId[1].discord_id, '111');
	assert.equal(byId[2].discord_id, null);
	assert.equal(byId[2].last_active, '7d ago');
});

test('loadInactiveRows uses the threshold it is given', () => {
	assert.deepEqual(loadInactiveRows(inactiveDb(), 2).map(r => r.member_id).sort(), [1, 2, 3]);
});

test('loadInactiveRows returns nothing when there is no snapshot', () => {
	const h = new Database(':memory:');
	h.exec('CREATE TABLE snapshots (id INTEGER PRIMARY KEY); CREATE TABLE members (id INTEGER); CREATE TABLE member_snapshots (snapshot_id INTEGER); CREATE TABLE member_afk (member_id INTEGER);');
	assert.deepEqual(loadInactiveRows(h, 3), []);
});

test('loadInactiveRows passes the last seen time through for the warning streak check', () => {
	const byId = Object.fromEntries(loadInactiveRows(inactiveDb(), 3).map(r => [r.member_id, r]));
	assert.equal(byId[1].last_seen_approx, '2026-10-30T00:00:00.000000');
	assert.equal(byId[2].last_seen_approx, null);
});

test('a mode stuck after the snapshot saved reports partly done with the stopped mode and the log', () => {
	const out = report({ snapshot_id: 42, log_file: 'scan-20261225-070000.log', mode_results: '["ARENA: saved 30 entries."]', aborted: 'horn_rally (stuck on the same screen)' });
	const reply = scanReport(out, true).join('\n');
	assert.match(reply, /partly done · the member snapshot saved/);
	assert.match(reply, /Stopped: horn_rally \(stuck on the same screen\)/);
	assert.match(reply, /ARENA: saved 30 entries/);
	assert.match(reply, /logs\/scan-20261225-070000\.log/);
});

test('MODE_FAILED lines show in the report and a complete run has no log line', () => {
	const reply = scanReport(report({ snapshot_id: 1, member_count: 87, mode_results: '["MODE_FAILED: arena - boom"]', log_file: 'scan-x.log' }), false).join('\n');
	assert.match(reply, /Scan complete/);
	assert.match(reply, /Done\. Captured 87 members\./);
	assert.match(reply, /MODE_FAILED: arena - boom/);
	assert.doesNotMatch(reply, /Log:/);
});

test('resolveModeFlags: unset uses the admin default, true adds a mode, false skips it', () => {
	const config = { SCAN_ARENA: 'true', SCAN_HORN_RALLY: 'false', SCAN_CLASHFRONTS: 'true' };
	const get = (k) => config[k];
	assert.deepEqual(resolveModeFlags(get), ['--arena', '--clashfronts']);
	assert.deepEqual(resolveModeFlags(get, { horn_rally: true, clashfronts: false, arena: null }), ['--arena', '--horn-rally']);
});

test('every mode flag maps to a valid slash option name', () => {
	for (const flag of Object.values(MODE_FLAGS)) assert.match(modeOptionName(flag), /^[a-z_]{1,32}$/);
	assert.equal(modeOptionName('--guild-duel-damage'), 'guild_duel_damage');
});

test('a stop without a watchdog line says the scan stopped early, not that a mode got stuck', () => {
	const reply = scanReport(report({ snapshot_id: 1 }), true).join('\n');
	assert.match(reply, /stopped early/);
	assert.doesNotMatch(reply, /got stuck/);
});

test('the failure message stays under Discord\'s 2000 characters with a long error and output', () => {
	const out = report({ log_file: 'scan-20261225-070000.log', output_tail: Array.from({ length: 15 }, (_, i) => `line ${i} ${'x'.repeat(300)}`).join('\n') });
	const msg = failureReport(out, new Error('E'.repeat(5000)));
	assert.ok(msg.length <= 2000, `length ${msg.length}`);
	assert.match(msg, /logs\/scan-20261225-070000\.log/);
	assert.match(msg, /Last output before failure/);
});

test('a long scan report splits into messages under 2000 characters each', () => {
	const names = Array.from({ length: 300 }, (_, i) => `Name${i}`).join(', ');
	const modes = Array.from({ length: 10 }, (_, i) => `ARENA: saved ${i} ${'y'.repeat(250)}`);
	const out = report({ snapshot_id: 1, member_count: 87, mode_results: JSON.stringify(modes), review_names: JSON.stringify(names.split(', ')) });
	const parts = scanReport(out, false);
	assert.ok(parts.length > 1);
	for (const p of parts) assert.ok(p.length <= 2000, `length ${p.length}`);
	assert.match(parts[0], /Scan complete/);
});

test('scanArgs includes --guild unless guild is false and always ends with the run id', () => {
	assert.deepEqual(scanArgs({ script: 'C:/m/src/scraper.py', guild: true, modeFlags: ['--arena'], runId: 12 }),
		['C:/m/src/scraper.py', '--guild', '--arena', '--run-id', '12']);
	assert.deepEqual(scanArgs({ script: 's.py', guild: false, modeFlags: ['--horn-rally'], runId: 3 }),
		['s.py', '--horn-rally', '--run-id', '3']);
});

test('the guild option exists, is boolean and optional', () => {
	const opts = scanCmd.data.toJSON().options;
	const guild = opts.find((o) => o.name === 'guild');
	assert.ok(guild, 'guild option missing');
	assert.equal(guild.type, 5);
	assert.ok(!guild.required);
	assert.equal(opts.length, 11);
	for (const o of opts) assert.ok(o.description.length <= 100, `${o.name} description too long`);
});

test('nothing to run only when the roster scan is off and no modes resolved', () => {
	assert.equal(nothingToRun(false, []), true);
	assert.equal(nothingToRun(false, ['--arena']), false);
	assert.equal(nothingToRun(true, []), false);
});

test('launchSpec runs the scraper through cmd start so a bot restart does not kill it', () => {
	const spec = launchSpec('C:/m/venv/Scripts/python.exe', ['C:/m/src/scraper.py', '--guild', '--run-id', '5'], 'C:/m/src');
	assert.equal(spec.file, 'cmd.exe');
	assert.deepEqual(spec.args, ['/d', '/c', 'start', '""', '/b', 'C:/m/venv/Scripts/python.exe', 'C:/m/src/scraper.py', '--guild', '--run-id', '5']);
	assert.equal(spec.options.detached, true);
	assert.equal(spec.options.stdio, 'ignore');
	assert.equal(spec.options.windowsHide, true);
	assert.equal(spec.options.cwd, 'C:/m/src');
});
