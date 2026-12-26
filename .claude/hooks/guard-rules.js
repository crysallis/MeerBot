#!/usr/bin/env node
// PreToolUse guard for this repo's CLAUDE.md landmines.
// Exit 2 with a reason on stderr blocks the call. Exit 0 with JSON
// additionalContext lets it through with a warning. Exit 0 and no output allows.
const fs = require('node:fs');
const path = require('node:path');

const EM_DASH = '\u2014';
const WORKSPACES = new Set(['admin', 'stats']);
const FILTERS = new Set(['grep', 'egrep', 'rg', 'tail', 'head', 'findstr', 'select-string', 'sls', 'select-object', 'select']);
const CD = new Set(['cd', 'set-location', 'sl', 'pushd', 'chdir']);
const PM2_BLOCKED = new Set(['restart', 'start', 'stop', 'reload']);
const NPM_INSTALL = new Set(['install', 'i', 'ci', 'add', 'isntall']);
const NPM_VALUE_FLAGS = new Set(['--prefix', '-C', '-w', '--workspace']);
const INSERT_REPLACE = /INSERT\s+OR\s+REPLACE[\s\S]{0,300}?guild_duel_rankings|guild_duel_rankings[\s\S]{0,300}?INSERT\s+OR\s+REPLACE/i;

function stripBodies(cmd) {
    return cmd
        .replace(/(<<-?\s*(['"]?)(\w+)\2)([^\n]*)\n[\s\S]*?\n[ \t]*\3[ \t]*(?=\r?\n|$)/g, '$1$4')
        .replace(/@(['"])\r?\n[\s\S]*?\r?\n\1@/g, "''");
}

function splitSegments(cmd) {
    const segments = [];
    let cur = '';
    let quote = null;
    const push = (sep) => { segments.push({ text: cur.trim(), sep }); cur = ''; };
    for (let i = 0; i < cmd.length; i++) {
        const c = cmd[i];
        const next = cmd[i + 1];
        if (quote) {
            if (c === quote) quote = null;
            cur += c;
            continue;
        }
        if (c === "'" || c === '"') { quote = c; cur += c; continue; }
        if (c === ';' || c === '\n') { push(';'); continue; }
        if (c === '&' && next === '&') { push(';'); i++; continue; }
        if (c === '|' && next === '|') { push(';'); i++; continue; }
        if (c === '|') { push('|'); continue; }
        if (c === '&') {
            if (cmd[i - 1] === '>' || next === '>') { cur += c; continue; }
            push(';');
            continue;
        }
        cur += c;
    }
    push(';');
    return segments.filter((s) => s.text);
}

function tokenize(text) {
    const tokens = [];
    const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
    let m;
    while ((m = re.exec(text))) tokens.push(m[1] ?? m[2] ?? m[3]);
    return tokens;
}

function commandName(token) {
    return path.basename(token.replace(/\\/g, '/')).replace(/\.(cmd|exe|ps1)$/i, '').toLowerCase();
}

function parseSegment(text) {
    const tokens = tokenize(text);
    while (tokens.length && /^\w+=/.test(tokens[0])) tokens.shift();
    if (tokens[0] && ['npx', 'sudo', 'time'].includes(commandName(tokens[0]))) tokens.shift();
    if (!tokens.length) return null;
    return { cmd: commandName(tokens[0]), args: tokens.slice(1), text };
}

function toLocalPath(p) {
    if (process.platform === 'win32') return p.replace(/^\/([a-zA-Z])(?=\/|$)/, '$1:');
    return p;
}

function isWorkspaceDir(dir) {
    let cur = path.resolve(dir);
    while (true) {
        const parent = path.dirname(cur);
        if (parent === cur) return false;
        if (WORKSPACES.has(path.basename(cur).toLowerCase())
            && fs.existsSync(path.join(cur, 'package.json'))
            && fs.existsSync(path.join(parent, 'package.json'))) return true;
        cur = parent;
    }
}

function npmInstallTarget(args, cwd) {
    let sub = null;
    let prefix = null;
    let workspace = false;
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a.startsWith('--prefix=')) { prefix = a.slice(9); continue; }
        if (a.startsWith('--workspace=')) { workspace = true; continue; }
        if (NPM_VALUE_FLAGS.has(a)) {
            if (a === '--prefix' || a === '-C') prefix = args[i + 1];
            else workspace = true;
            i++;
            continue;
        }
        if (a.startsWith('-')) continue;
        if (sub === null) sub = a.toLowerCase();
    }
    if (!NPM_INSTALL.has(sub) || workspace) return null;
    return prefix ? path.resolve(cwd, toLocalPath(prefix)) : cwd;
}

function runsTests(seg) {
    if (seg.cmd === 'npm') {
        const [a, b] = seg.args;
        return a === 'test' || a === 't' || (a === 'run' && b === 'test');
    }
    return seg.cmd === 'node' && seg.args.includes('--test');
}

function checkShell(command, startCwd) {
    const blocks = [];
    const warnings = [];
    if (INSERT_REPLACE.test(command)) warnings.push(upsertWarning());

    const segments = splitSegments(stripBodies(command));
    let cwd = startCwd;
    let pipeline = [];

    const closePipeline = () => {
        const testIdx = pipeline.findIndex(runsTests);
        if (testIdx !== -1 && pipeline.slice(testIdx + 1).some((s) => FILTERS.has(s.cmd))) {
            blocks.push('Blocked: test output piped into a filter. A pipe to grep/tail/Select-Object can hide a failure and swallows the exit code. Run `npm test` (or `npm test -- path/to/file.test.js`) on its own and judge it on the exit code.');
        }
        pipeline = [];
    };

    const cwdStack = [];
    for (const segment of segments) {
        let text = segment.text;
        const { sep } = segment;
        while (text.startsWith('(')) {
            cwdStack.push(cwd);
            text = text.slice(1).trim();
        }
        let closes = 0;
        const count = (ch) => text.split(ch).length - 1;
        while (text.endsWith(')') && count(')') > count('(')) {
            closes++;
            text = text.slice(0, -1).trim();
        }
        const seg = text ? parseSegment(text) : null;
        if (seg) {
            pipeline.push(seg);

            if (CD.has(seg.cmd)) {
                const target = seg.args.find((a) => !a.startsWith('-'));
                if (target && target !== '~' && target !== '-') cwd = path.resolve(cwd, toLocalPath(target));
            }

            if (seg.cmd === 'node' && seg.args.includes('--test') && !seg.args.some((a) => a.startsWith('--test-global-setup'))) {
                blocks.push('Blocked: `node --test` without `--test-global-setup` skips test/setup.mjs and runs against the live guild.db. Use `npm test` or `npm test -- path/to/file.test.js`.');
            }

            if (seg.cmd === 'npm') {
                const target = npmInstallTarget(seg.args, cwd);
                if (target && isWorkspaceDir(target)) {
                    blocks.push('Blocked: `npm install` inside admin/ or stats/. They are npm workspaces sharing the root package-lock.json. Run `npm install` at the repo root, or `npm install <pkg> -w admin` (or `-w stats`) to add a dependency to one.');
                }
            }

            if (seg.cmd === 'pm2' && PM2_BLOCKED.has((seg.args[0] || '').toLowerCase())) {
                blocks.push(`Blocked: PM2 needs elevation in this setup. Hand the user the command to run themselves: \`${seg.text}\``);
            }
        }
        for (; closes > 0 && cwdStack.length; closes--) cwd = cwdStack.pop();
        if (sep !== '|') closePipeline();
    }
    closePipeline();
    return { blocks, warnings };
}

function upsertWarning() {
    return '`INSERT OR REPLACE` near guild_duel_rankings: the crest scan and the damage scan each own half the row\'s columns, and a replace wipes the other half. UPSERT only your own columns (`INSERT ... ON CONFLICT DO UPDATE SET <your columns>`).';
}

function editedText(tool, input) {
    if (tool === 'Write') return input.content || '';
    if (tool === 'Edit') return input.new_string || '';
    if (tool === 'MultiEdit') return (input.edits || []).map((e) => e.new_string || '').join('\n');
    return '';
}

function checkEdit(tool, input) {
    const warnings = [];
    const file = String(input.file_path || '');
    const norm = file.replace(/\\/g, '/');
    const text = editedText(tool, input);
    if (!text) return { blocks: [], warnings };

    if (text.includes(EM_DASH)) {
        warnings.push(`This change adds an em dash (U+2014) to ${path.basename(file)}. House style has none: use \`·\` or \`...\` instead.`);
    }

    const isScript = /(^|\/)scripts\/[^/]+\.js$/.test(norm) && !/\.test\.js$/.test(norm);
    if (isScript) {
        if (tool === 'Write' && !fs.existsSync(file)) {
            const first = text.match(/require\(\s*['"`]([^'"`]+)['"`]\s*\)/);
            if (first && !/withGuild/.test(first[1])) {
                warnings.push(`New script ${path.basename(file)}: its first require is '${first[1]}', not './lib/withGuild'. If it talks to Discord or loads utils/db, require withGuild FIRST so .env loads before utils/db falls back to the production DB.`);
            }
        }
        if (/process\.exit\s*\(/.test(text)) {
            warnings.push(`${path.basename(file)} calls process.exit(). Scripts set process.exitCode instead, so withGuild can destroy the client and any follow-up work (like onboard-guild's snapshot refresh) still runs.`);
        }
    }

    if (!/\.md$/i.test(norm) && INSERT_REPLACE.test(text)) warnings.push(upsertWarning());
    return { blocks: [], warnings };
}

function check(data) {
    const tool = data && data.tool_name;
    const input = (data && data.tool_input) || {};
    if (tool === 'Bash' || tool === 'PowerShell') {
        if (typeof input.command !== 'string') return { blocks: [], warnings: [] };
        return checkShell(input.command, data.cwd || process.cwd());
    }
    if (tool === 'Edit' || tool === 'Write' || tool === 'MultiEdit') return checkEdit(tool, input);
    return { blocks: [], warnings: [] };
}

function main() {
    let data;
    try {
        data = JSON.parse(fs.readFileSync(0, 'utf8'));
    } catch {
        return 0;
    }
    let result;
    try {
        result = check(data);
    } catch (err) {
        process.stderr.write(`guard-rules hook error (allowed): ${err.message}\n`);
        return 0;
    }
    if (result.blocks.length) {
        process.stderr.write(result.blocks.join('\n'));
        return 2;
    }
    if (result.warnings.length) {
        process.stdout.write(JSON.stringify({
            hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: result.warnings.join('\n') },
        }));
    }
    return 0;
}

if (require.main === module) process.exitCode = main();

module.exports = { check };
