const { execSync } = require('child_process');
const path = require('path');

const RULES = [
	{ test: (p) => /^(index\.js|config\.js|deploy-commands\.js|slash-commands\/|utils\/)/.test(p) && !isTest(p), restart: 'meerbot' },
	{ test: (p) => p === 'docs/bot-guide.md', restart: 'meerbot' },
	{ test: (p) => /^slash-commands\//.test(p) && !isTest(p), note: 'slash-commands changed: also restart meerbot-admin if a subcommand was added or renamed (the Permissions tab lists them from startup)' },
	{ test: (p) => /^utils\//.test(p) && !isTest(p), restart: 'meerbot-admin' },
	{ test: (p) => /^utils\//.test(p) && !isTest(p), restart: 'meerbot-stats' },
	{ test: (p) => /^admin\/[^/]+\.js$/.test(p) && !isTest(p), restart: 'meerbot-admin' },
	{ test: (p) => /^stats\/[^/]+\.js$/.test(p) && !isTest(p), restart: 'meerbot-stats' },
	{ test: (p) => /^(admin\/src|admin\/public|admin\/vite|admin\/package)/.test(p) || /^shared\/(?!.*\.test\.)/.test(p), build: 'admin' },
	{ test: (p) => /^(stats\/src|stats\/public|stats\/vite|stats\/package)/.test(p) || /^shared\/(?!.*\.test\.)/.test(p), build: 'stats' },
	{ test: (p) => /^((admin|stats)\/)?package(-lock)?\.json$/.test(p), install: true },
	{ test: (p) => p === 'ecosystem.config.js', ecosystem: true },
];

function isTest(p) {
	return /\.test\.(js|mjs)$/.test(p) || p.startsWith('test/');
}

function releasePlan(paths) {
	const restarts = new Set();
	const builds = new Set();
	let install = false;
	let ecosystem = false;
	const notes = new Set();
	for (const p of paths.map((x) => x.replace(/\\/g, '/'))) {
		for (const rule of RULES) {
			if (!rule.test(p)) continue;
			if (rule.restart) restarts.add(rule.restart);
			if (rule.build) builds.add(rule.build);
			if (rule.install) install = true;
			if (rule.ecosystem) ecosystem = true;
			if (rule.note) notes.add(rule.note);
		}
	}
	const order = ['meerbot', 'meerbot-admin', 'meerbot-stats'];
	return {
		restarts: order.filter((n) => restarts.has(n)),
		builds: ['admin', 'stats'].filter((b) => builds.has(b)),
		install,
		ecosystem,
		notes: [...notes],
	};
}

function statusPath(line) {
	return line.slice(3).split(' -> ').pop().replace(/^"|"$/g, '');
}

function restartCommand(name) {
	return name === 'meerbot-admin' ? `pm2 restart ${name}` : `pm2 restart ${name} --update-env`;
}

function changedPaths(base, cwd) {
	const run = (cmd) => execSync(cmd, { cwd, encoding: 'utf8' }).split('\n').map((s) => s.replace(/\r$/, '')).filter(Boolean);
	const committed = run(`git diff --name-only ${base}...HEAD`);
	const working = run('git status --porcelain').map(statusPath);
	return [...new Set([...committed, ...working])];
}

function main() {
	const base = process.argv[2] || '@{u}';
	const cwd = path.join(__dirname, '..');
	let paths;
	try {
		paths = changedPaths(base, cwd);
	} catch (err) {
		console.error(`Could not diff against ${base}: ${err.message.split('\n')[0]}`);
		process.exitCode = 1;
		return;
	}
	const plan = releasePlan(paths);
	console.log(`Changed since ${base}: ${paths.length} file(s)`);
	if (plan.install) console.log('Dependencies changed: npm install at the root (admin and stats are workspaces, one install covers all three), then restart every process whose packages changed');
	for (const b of plan.builds) console.log(`Build: npm run build:${b}`);
	if (plan.ecosystem) console.log('ecosystem.config.js changed: a restart keeps the old app definitions; it applies when the apps are re-created from the file (see CLAUDE.md Deploy)');
	if (plan.restarts.length) {
		console.log('Restart:');
		for (const r of plan.restarts) console.log(`  ${restartCommand(r)}`);
	} else {
		console.log('Restart: none needed');
	}
	for (const n of plan.notes) console.log(n);
	if (plan.builds.length && !plan.restarts.length) console.log('(a rebuilt dist is served on the next page load, no restart)');
}

if (require.main === module) main();

module.exports = { releasePlan, restartCommand, isTest, statusPath };
