const test = require('node:test');
const assert = require('node:assert/strict');
const { releasePlan, restartCommand, statusPath } = require('./release-check');

test('a slash command change restarts only the bot', () => {
	assert.deepEqual(releasePlan(['slash-commands/scan.js']), { restarts: ['meerbot'], builds: [], install: false, ecosystem: false, notes: [releasePlan(['slash-commands/scan.js']).notes[0]] });
});

test('a shared utils change restarts all three, since admin and stats load utils too', () => {
	assert.deepEqual(releasePlan(['utils/db.js']).restarts, ['meerbot', 'meerbot-admin', 'meerbot-stats']);
});

test('admin frontend builds the admin dist with no restart; the admin server restarts the panel', () => {
	assert.deepEqual(releasePlan(['admin/src/main.js']), { restarts: [], builds: ['admin'], install: false, ecosystem: false, notes: [] });
	assert.deepEqual(releasePlan(['admin/server.js']).restarts, ['meerbot-admin']);
});

test('shared frontend code rebuilds both dists', () => {
	assert.deepEqual(releasePlan(['shared/theme.css']).builds, ['admin', 'stats']);
	assert.deepEqual(releasePlan(['shared/dom.test.mjs']).builds, []);
});

test('tests, docs and test setup need nothing', () => {
	const plan = releasePlan(['utils/db.test.js', 'slash-commands/scan.test.js', 'test/setup.mjs', 'CLAUDE.md', 'docs/x.md', 'githooks/pre-push']);
	assert.deepEqual(plan, { restarts: [], builds: [], install: false, ecosystem: false, notes: [] });
});

test('dependency and ecosystem changes are flagged, Windows paths are normalised', () => {
	const plan = releasePlan(['package-lock.json', 'ecosystem.config.js', 'stats\\server.js']);
	assert.equal(plan.install, true);
	assert.equal(plan.ecosystem, true);
	assert.deepEqual(plan.restarts, ['meerbot-stats']);
});

test('the admin panel restart never takes --update-env, the others do', () => {
	assert.equal(restartCommand('meerbot-admin'), 'pm2 restart meerbot-admin');
	assert.equal(restartCommand('meerbot'), 'pm2 restart meerbot --update-env');
});

test('git status lines keep their full path, including renames', () => {
	assert.equal(statusPath(' M ecosystem.config.js'), 'ecosystem.config.js');
	assert.equal(statusPath('A  githooks/pre-push'), 'githooks/pre-push');
	assert.equal(statusPath('R  old.js -> utils/new.js'), 'utils/new.js');
});

test('the ask bot guide is read at startup, so it restarts the bot; birthday wishes are read per run', () => {
	assert.deepEqual(releasePlan(['docs/bot-guide.md']).restarts, ['meerbot']);
	assert.deepEqual(releasePlan(['data/birthday-wishes.json']).restarts, []);
});

test('a command change notes the admin subcommand cache; site dependency changes flag an install', () => {
	assert.match(releasePlan(['slash-commands/warn.js']).notes[0], /meerbot-admin/);
	assert.equal(releasePlan(['stats/package-lock.json']).install, true);
	assert.equal(releasePlan(['admin/package.json']).install, true);
});
