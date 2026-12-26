const { test, describe } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const HOOK = path.join(__dirname, '..', '.claude', 'hooks', 'guard-rules.js');
const ROOT = path.join(__dirname, '..');
const DASH = '\u2014';
const MSYS_ROOT = ROOT.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);

function run(input) {
    const raw = typeof input === 'string' ? input : JSON.stringify(input);
    const r = spawnSync(process.execPath, [HOOK], { input: raw, encoding: 'utf8' });
    let json = null;
    if (r.stdout.trim()) json = JSON.parse(r.stdout);
    return { code: r.status, stderr: r.stderr, json };
}

const shell = (command, extra = {}) => run({ tool_name: 'Bash', cwd: ROOT, tool_input: { command }, ...extra });
const pwsh = (command, extra = {}) => run({ tool_name: 'PowerShell', cwd: ROOT, tool_input: { command }, ...extra });
const write = (file_path, content) => run({ tool_name: 'Write', cwd: ROOT, tool_input: { file_path, content } });
const edit = (file_path, old_string, new_string) => run({ tool_name: 'Edit', cwd: ROOT, tool_input: { file_path, old_string, new_string } });

function blocked(r, re) {
    assert.strictEqual(r.code, 2, `expected a block, got exit ${r.code}`);
    if (re) assert.match(r.stderr, re);
}
function allowed(r) {
    assert.strictEqual(r.code, 0, `expected allow, got exit ${r.code}: ${r.stderr}`);
    assert.strictEqual(r.json, null, `expected no warning, got ${JSON.stringify(r.json)}`);
}
function warned(r, re) {
    assert.strictEqual(r.code, 0);
    assert.ok(r.json, 'expected a warning');
    const out = r.json.hookSpecificOutput;
    assert.strictEqual(out.hookEventName, 'PreToolUse');
    assert.strictEqual(out.permissionDecision, undefined);
    assert.match(out.additionalContext, re);
}

describe('guard-rules hook: input handling', () => {
    test('malformed JSON is allowed', () => assert.strictEqual(run('not json').code, 0));
    test('unknown tool is allowed', () => allowed(run({ tool_name: 'Read', tool_input: { file_path: 'x' } })));
    test('missing tool_input is allowed', () => allowed(run({ tool_name: 'Bash' })));
});

describe('guard-rules hook: node --test without the global setup', () => {
    test('bare node --test is blocked', () => blocked(shell('node --test utils/format.test.js'), /npm test --/));
    test('with --test-global-setup is allowed', () => allowed(shell('node --test --test-global-setup=./test/setup.mjs utils/x.test.js')));
    test('--test-name-pattern alone is not --test', () => allowed(shell('node --test-name-pattern=foo x.js')));
    test('after cd and && is blocked', () => blocked(shell('cd /c/vscode/DiscordBotAfkJ && node --test x.test.js')));
    test('PowerShell form is blocked', () => blocked(pwsh('node --test .\\utils\\x.test.js')));
    test('mention inside grep is allowed', () => allowed(shell('grep -rn "node --test" CLAUDE.md')));
    test('npm test -- file is allowed', () => allowed(shell('npm test -- utils/format.test.js')));
});

describe('guard-rules hook: npm install in a workspace', () => {
    test('cd admin && npm install is blocked', () => blocked(shell('cd admin && npm install'), /root/));
    test('Set-Location stats; npm i is blocked', () => blocked(pwsh('Set-Location stats; npm i')));
    test('npm ci after cd into an absolute admin path is blocked', () => blocked(shell(`cd "${MSYS_ROOT}/admin" && npm ci`)));
    test('--prefix admin is blocked', () => blocked(shell('npm install --prefix admin')));
    test('-C admin is blocked', () => blocked(shell('npm -C admin install')));
    test('subshell (cd admin && npm install) is blocked', () => blocked(shell('(cd admin && npm install)')));
    test('root install after a subshell cd is allowed', () => allowed(shell('(cd admin && npm run build) && npm install')));
    test('npm --prefix stats install is blocked', () => blocked(shell('npm --prefix stats install')));
    test('cwd inside admin is blocked', () => blocked(shell('npm install chart.js', { cwd: path.join(ROOT, 'admin') })));
    test('root npm install is allowed', () => allowed(shell('npm install')));
    test('root npm install -w admin is allowed', () => allowed(shell('npm install chart.js -w admin')));
    test('npm run build in admin is allowed', () => allowed(shell('cd admin && npm run build')));
    test('cd admin/src is not the workspace root but still inside it', () => blocked(shell('cd admin/src && npm install')));
    test('a sibling folder named administration is allowed', () => allowed(shell('cd administration && npm install')));
});

describe('guard-rules hook: npm test piped to a filter', () => {
    test('npm test | tail is blocked', () => blocked(shell('npm test | tail -20'), /exit code/));
    test('npm test 2>&1 | grep is blocked', () => blocked(shell('npm test 2>&1 | grep fail')));
    test('npm run test | head is blocked', () => blocked(shell('npm run test | head')));
    test('PowerShell Select-Object is blocked', () => blocked(pwsh('npm test 2>&1 | Select-Object -Last 30')));
    test('PowerShell Select-String is blocked', () => blocked(pwsh('npm test | Select-String fail')));
    test('node --test with setup piped to tail is blocked', () => blocked(shell('node --test --test-global-setup=./test/setup.mjs | tail')));
    test('a later separate pipeline is allowed', () => allowed(shell('npm test; git log --oneline | head -5')));
    test('npm test || echo failed is allowed', () => allowed(shell('npm test || echo failed')));
    test('plain npm test is allowed', () => allowed(shell('npm test')));
});

describe('guard-rules hook: pm2', () => {
    test('pm2 restart is blocked', () => blocked(shell('pm2 restart meerbot --update-env'), /elevation/));
    test('pm2 start is blocked', () => blocked(pwsh('pm2 start ecosystem.config.js --only meerbot-test')));
    test('pm2 stop after && is blocked', () => blocked(shell('npm run build && pm2 stop meerbot-admin')));
    test('npx pm2 restart is blocked', () => blocked(shell('npx pm2 restart meerbot')));
    test('pm2 logs is allowed', () => allowed(shell('pm2 logs meerbot --lines 20 --nostream')));
    test('pm2 list is allowed', () => allowed(shell('pm2 list')));
    test('grep for pm2 restart is allowed', () => allowed(shell('grep -rn "pm2 restart" docs')));
    test('heredoc body mentioning pm2 restart is allowed', () => allowed(shell("cat > msg.txt <<'EOF'\nthen pm2 restart meerbot\nEOF")));
    test('PowerShell here-string mentioning pm2 restart is allowed', () => allowed(pwsh("$m = @'\npm2 restart meerbot\n'@\nSet-Content msg.txt $m")));
    test('commit message mentioning pm2 restart is allowed', () => allowed(shell('git commit -m "docs: pm2 restart; then pm2 start"')));
});

describe('guard-rules hook: em dash warning', () => {
    test('em dash in Write content warns', () => warned(write(path.join(ROOT, 'docs', 'x.md'), `a ${DASH} b`), /em dash/));
    test('em dash in Edit new_string warns', () => warned(edit(path.join(ROOT, 'README.md'), 'a', `a ${DASH} b`), /em dash/));
    test('em dash only in old_string is allowed', () => allowed(edit(path.join(ROOT, 'README.md'), `a ${DASH} b`, 'a · b')));
    test('en dash is allowed', () => allowed(write(path.join(ROOT, 'docs', 'x.md'), 'pages 1\u20132')));
});

describe('guard-rules hook: new scripts', () => {
    const fresh = (name) => path.join(ROOT, 'scripts', name);
    test('new script without withGuild first warns', () =>
        warned(write(fresh('zz-new-thing.js'), "const db = require('../utils/db');\n"), /withGuild/));
    test('new script with withGuild first is allowed', () =>
        allowed(write(fresh('zz-new-thing.js'), "const { withGuild } = require('./lib/withGuild');\nconst db = require('../utils/db');\n")));
    test('new script calling process.exit warns', () =>
        warned(write(fresh('zz-new-thing.js'), "require('./lib/withGuild');\nprocess.exit(1);\n"), /process\.exit/));
    test('process.exitCode is allowed', () =>
        allowed(write(fresh('zz-new-thing.js'), "require('./lib/withGuild');\nprocess.exitCode = 1;\n")));
    test('backslash paths are normalised', () =>
        warned(write(`${ROOT}\\scripts\\zz-new-thing.js`, "require('dotenv');\n"), /withGuild/));
    test('rewriting an existing script is not a new script', () =>
        allowed(write(fresh('release-check.js'), "const x = require('node:path');\n")));
    test('test files are exempt', () => allowed(write(fresh('zz-new-thing.test.js'), "require('node:test');\n")));
    test('scripts/lib is exempt', () => allowed(write(fresh('lib/zz-helper.js'), "require('dotenv');\n")));
    test('an Edit adding process.exit to a script warns', () =>
        warned(edit(fresh('onboard-guild.js'), 'a', 'process.exit(2);'), /process\.exit/));
});

describe('guard-rules hook: INSERT OR REPLACE on guild_duel_rankings', () => {
    const sql = 'INSERT OR ' + 'REPLACE INTO guild_duel_rankings (member_id) VALUES (?)';
    test('in a JS edit warns', () => warned(edit(path.join(ROOT, 'utils', 'x.js'), 'a', sql), /UPSERT/));
    test('in a Python write warns', () => warned(write('C:/vscode/AFKDataMining/src/x.py', `db.execute("${sql}")`), /UPSERT/));
    test('table named first, within reach, warns', () =>
        warned(edit(path.join(ROOT, 'utils', 'x.js'), 'a', 'const T = "guild_duel_rankings";\ndb.prepare(`INSERT OR ' + 'REPLACE INTO ${T} ...`)'), /UPSERT/));
    test('in a shell command warns', () => warned(shell(`sqlite3 guild.db "${sql}"`), /UPSERT/));
    test('in a markdown file is allowed', () => allowed(edit(path.join(ROOT, 'CLAUDE.md'), 'a', sql)));
    test('on another table is allowed', () => allowed(edit(path.join(ROOT, 'utils', 'x.js'), 'a', 'INSERT OR ' + 'REPLACE INTO bot_config (key) VALUES (?)')));
});
