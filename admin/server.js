'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '../.env') });

const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const path = require('path');
const fs = require('fs');
const { exec } = require('child_process');
const botConfig = require('../utils/botConfig');
const db = require('../utils/db');
const { linkDiscord } = require('../utils/members');
const { parseOverrideRoles } = require('../utils/guildRegistry');
const { MONTHLY_LAST_DAY } = require('../utils/jobScheduler');
const auth = require('./auth');
const { replacePermGroup } = require('./permissionRules');
const { commandFiles } = require('../utils/commandFiles');
const { HttpError, badRequest, notFound, rejectIf, unique, asBadRequest, wrap, errorHandler } = require('./errors');
const { validateRecurrence, validateTextJob, validateReactionRule } = require('./validate');

const ROOT = path.join(__dirname, '..');
const PORT = process.env.ADMIN_PORT || 3001;
const app = express();

// Behind the Cloudflare tunnel cloudflared connects from loopback and sets
// x-forwarded-proto · trust that one hop so secure cookies and req.secure work.
app.set('trust proxy', 1);

app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc:     ["'self'"],
            scriptSrc:      ["'self'", "'unsafe-inline'"],
            styleSrc:       ["'self'", "'unsafe-inline'"],
            imgSrc:         ["'self'", "data:", "https://cdn.discordapp.com"],
            connectSrc:     ["'self'"],
            fontSrc:        ["'self'"],
            objectSrc:      ["'none'"],
            frameAncestors: ["'none'"],
        },
    },
}));

// Host/Origin guard · allow loopback plus the public tunnel host, reject everything
// else. Blocks DNS rebinding and cross-origin POSTs in both local and remote modes.
const ALLOWED_HOSTS = new Set(auth.LOCAL_HOSTS);
if (process.env.ADMIN_PUBLIC_HOST) ALLOWED_HOSTS.add(process.env.ADMIN_PUBLIC_HOST.toLowerCase());
app.use((req, res, next) => {
    const host = (req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
    if (!ALLOWED_HOSTS.has(host)) return res.status(403).json({ error: 'Forbidden' });
    const origin = req.headers.origin;
    if (origin) {
        try {
            if (!ALLOWED_HOSTS.has(new URL(origin).hostname.toLowerCase())) {
                return res.status(403).json({ error: 'Forbidden' });
            }
        } catch {
            return res.status(403).json({ error: 'Forbidden' });
        }
    }
    next();
});

app.use(express.json());
app.use(express.static(path.join(__dirname, 'dist')));

// Sessions + Discord OAuth · login routes are public, /auth is rate limited.
app.use(auth.sessionMiddleware());
app.use('/auth', rateLimit({ windowMs: 15 * 60 * 1000, max: 30 }));
auth.registerRoutes(app);

// POST /api/client-error · browser error reports, before auth so pre-login errors are captured.
const clip = v => String(v ?? '').slice(0, 500);
app.post('/api/client-error', rateLimit({ windowMs: 60 * 1000, max: 30 }), (req, res) => {
    const { type, message, detail, at } = Object.fromEntries(['type', 'message', 'detail', 'at'].map(k => [k, clip(req.body?.[k])]));
    // %s-substitute the request-controlled fields: a message carrying its own
    // %s/%d would otherwise be read as a format string and garble the log line.
    console.error('[client-error] [%s] %s', type || '?', message || '', detail || '', `at=${at || ''}`);
    res.json({ ok: true });
});

// Everything under /api requires authentication, tier authorization, and is audited.
app.use('/api', rateLimit({ windowMs: 60 * 1000, max: 300 }));
app.use('/api', auth.authorize);
app.use('/api', auth.audit);

const toId = value => parseInt(value, 10);

// 404s when no row has that id, so a route never edits a member, guild or job that is not there.
function requireRow(table, id, label) {
    if (!db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id)) throw notFound(`${label} not found`);
}

function requireChange(result, label) {
    if (result.changes === 0) throw notFound(`${label} not found`);
}

function requireConfigKey(key) {
    if (!Object.prototype.hasOwnProperty.call(botConfig.CONFIG_META, key)) throw badRequest(`Unknown config key: ${key}`);
}

// ── Config ──────────────────────────────────────────────────────────────────

app.get('/api/config', (req, res) => {
    res.json(botConfig.getAll());
});

app.put('/api/config/:key', (req, res) => {
    const { key } = req.params;
    requireConfigKey(key);
    botConfig.set(key, req.body.value ?? '');
    res.json({ ok: true, key, value: req.body.value });
});

// DELETE /api/config/:key · remove the DB override, falling back to ENV or the default
app.delete('/api/config/:key', (req, res) => {
    const { key } = req.params;
    requireConfigKey(key);
    botConfig.set(key, null);
    res.json({ ok: true, key });
});

// ── Discord + process helpers ───────────────────────────────────────────────

const DISCORD_API = 'https://discord.com/api/v10';

async function discordGet(route) {
    const r = await fetch(`${DISCORD_API}${route}`, {
        headers: { Authorization: `Bot ${process.env.DISCORD_TOKEN}` },
    });
    if (!r.ok) throw new HttpError(502, `Discord returned ${r.status} for ${route}`);
    return r.json();
}

function runScript(command) {
    return new Promise((resolve, reject) => {
        exec(command, { cwd: ROOT }, (err, stdout, stderr) => {
            if (err) reject(new Error(`${command} failed: ${stderr || err.message}`));
            else resolve(stdout);
        });
    });
}

app.get('/api/roles', wrap(async (req, res) => {
    const roles = await discordGet(`/guilds/${process.env.GUILD_ID}/roles`);
    res.json({
        roles: roles
            .filter(role => !role.managed && role.id !== process.env.GUILD_ID)
            .sort((a, b) => b.position - a.position)
            .map(({ id, name, color, position }) => ({ id, name, color, position })),
    });
}));

// Text channels only
app.get('/api/channels', wrap(async (req, res) => {
    const channels = await discordGet(`/guilds/${process.env.GUILD_ID}/channels`);
    res.json({
        channels: channels
            .filter(ch => ch.type === 0)
            .sort((a, b) => a.position - b.position)
            .map(({ id, name, position, parent_id }) => ({ id, name, position, parent_id })),
    });
}));

// Command -> subcommand names, read from the slash-command files
app.get('/api/commands', (req, res) => {
    const result = {};
    for (const file of commandFiles()) {
        try {
            const mod = require(file);
            if (!mod.data) continue;
            const json = mod.data.toJSON();
            result[json.name] = (json.options || [])
                .filter(o => o.type === 1 || o.type === 2)
                .map(o => o.name);
        } catch { /* skip malformed command files */ }
    }
    res.json(result);
});

// ── Command permissions + auto-delete ───────────────────────────────────────

app.get('/api/permissions', (req, res) => {
    res.json(db.prepare('SELECT * FROM command_permissions ORDER BY command, subcommand, type').all());
});

// PUT /api/permissions/group · delete deleteIds and add the given rules in one transaction
app.put('/api/permissions/group', (req, res) => {
    const { deleteIds, command, subcommand, roleIds, channelIds } = req.body;
    const { added } = replacePermGroup(db, {
        deleteIds: Array.isArray(deleteIds) ? deleteIds : [],
        command, subcommand,
        roleIds: Array.isArray(roleIds) ? roleIds : [],
        channelIds: Array.isArray(channelIds) ? channelIds : [],
    });
    res.json({ ok: true, added });
});

app.delete('/api/permissions/:id', (req, res) => {
    requireChange(db.prepare('DELETE FROM command_permissions WHERE id = ?').run(toId(req.params.id)), 'Rule');
    res.json({ ok: true });
});

app.get('/api/auto-delete', (req, res) => {
    const { scope } = req.query;
    const rows = scope
        ? db.prepare('SELECT * FROM auto_delete_rules WHERE scope = ? ORDER BY command, subcommand, reaction_rule_id').all(scope)
        : db.prepare('SELECT * FROM auto_delete_rules ORDER BY scope, command, subcommand, reaction_rule_id').all();
    res.json(rows);
});

// POST /api/auto-delete · upsert a rule
app.post('/api/auto-delete', (req, res) => {
    const { scope, command, subcommand, reaction_rule_id, enabled } = req.body;
    if (!['command', 'reaction_rule'].includes(scope)) throw badRequest('scope must be command or reaction_rule');
    if (scope === 'command' && !command?.trim()) throw badRequest('command is required for scope=command');
    if (scope === 'reaction_rule' && !reaction_rule_id) throw badRequest('reaction_rule_id is required for scope=reaction_rule');
    const cmd = command?.trim() || null;
    const sub = subcommand?.trim() || null;
    const ruleId = reaction_rule_id || null;
    const existing = db.prepare(
        'SELECT id FROM auto_delete_rules WHERE scope = ? AND command IS ? AND subcommand IS ? AND reaction_rule_id IS ?'
    ).get(scope, cmd, sub, ruleId);
    if (existing) {
        db.prepare('UPDATE auto_delete_rules SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, existing.id);
        return res.json({ ok: true, id: existing.id });
    }
    const r = db.prepare(
        'INSERT INTO auto_delete_rules (scope, command, subcommand, reaction_rule_id, enabled) VALUES (?, ?, ?, ?, ?)'
    ).run(scope, cmd, sub, ruleId, enabled ? 1 : 0);
    res.json({ ok: true, id: r.lastInsertRowid });
});

app.delete('/api/auto-delete/:id', (req, res) => {
    requireChange(db.prepare('DELETE FROM auto_delete_rules WHERE id = ?').run(toId(req.params.id)), 'Rule');
    res.json({ ok: true });
});

// ── Server structure + bot process ──────────────────────────────────────────

// GET /api/server-structure · the last refresh's snapshot, never fetched live
// (it walks every channel's permissionsFor()/permissionsLocked).
app.get('/api/server-structure', (req, res) => {
    const dataPath = path.join(ROOT, 'data', 'discord-structure.json');
    if (!fs.existsSync(dataPath)) return res.json({ fetched_at: null, categories: [], uncategorised: [] });
    res.json(JSON.parse(fs.readFileSync(dataPath, 'utf8')));
});

app.post('/api/server-structure/refresh', wrap(async (req, res) => {
    await runScript('node scripts/show-server-structure.js');
    res.json({ ok: true });
}));

app.get('/api/bot-status', wrap(async (req, res) => {
    let list;
    try {
        list = JSON.parse(await runScript('pm2 jlist'));
    } catch (err) {
        throw new Error(err instanceof SyntaxError ? 'Failed to parse pm2 output' : err.message);
    }
    const proc = list.find(p => p.name === 'meerbot');
    if (!proc) return res.json({ status: 'not found' });
    res.json({
        status:    proc.pm2_env?.status ?? 'unknown',
        cpu:       proc.monit?.cpu ?? 0,
        memory:    proc.monit?.memory ?? 0,
        uptime_ms: proc.pm2_env?.pm_uptime ? Date.now() - proc.pm2_env.pm_uptime : null,
    });
}));

app.post('/api/bot/restart', wrap(async (req, res) => {
    const output = await runScript('pm2 restart meerbot --update-env');
    res.json({ ok: true, output });
}));

// ── Scheduled jobs ──────────────────────────────────────────────────────────

const JOB_DISPLAY = {
    './handlers/scanReminder':     'Scan Reminder',
    './handlers/weeklySummary':    'Weekly Summary',
    './handlers/anniversaryCheck': 'Anniversary Check',
    './handlers/afkExpiry':        'AFK Expiry',
    './handlers/birthdayCheck':    'Birthday Check',
};

const scheduleFields = r => ({
    id:              r.id,
    fire_at:         r.fire_at,
    recurrence:      r.recurrence ?? 'daily:1',
    day_of_month:    r.day_of_month,
    last_day_offset: r.last_day_offset,
    enabled:         r.enabled ?? 1,
});

app.get('/api/scheduled-jobs', (req, res) => {
    const scriptRows = db.prepare(`
        SELECT sj.id, sj.fire_at, sj.recurrence, sj.day_of_month, sj.last_day_offset, sj.enabled, scj.handler_path
        FROM scheduled_jobs sj
        JOIN script_jobs scj ON scj.job_id = sj.id
    `).all().map(r => ({
        ...scheduleFields(r),
        type:         'script_job',
        display:      JOB_DISPLAY[r.handler_path] ?? r.handler_path,
        handler_path: r.handler_path,
    }));

    const textRows = db.prepare(`
        SELECT sj.id, sj.fire_at, sj.recurrence, sj.day_of_month, sj.last_day_offset, sj.enabled,
               tj.name, tj.channel_id, tj.title, tj.body, tj.mentions, tj.days_of_week, tj.log_name
        FROM scheduled_jobs sj
        JOIN text_jobs tj ON tj.job_id = sj.id
    `).all().map(r => ({
        ...scheduleFields(r),
        type:         'text_job',
        display:      r.name,
        channel_id:   r.channel_id,
        title:        r.title,
        body:         r.body,
        mentions:     JSON.parse(r.mentions || '[]'),
        days_of_week: r.days_of_week,
        log_name:     r.log_name,
    }));

    res.json([...scriptRows, ...textRows].sort((a, b) => a.fire_at.localeCompare(b.fire_at)));
});

// Builds "a = ?, b = ?" plus values from the keys the request actually sent.
function updateSet(source, columns) {
    const fields = [];
    const values = [];
    for (const [key, toValue] of Object.entries(columns)) {
        if (source[key] === undefined) continue;
        fields.push(`${key} = ?`);
        values.push(toValue(source[key]));
    }
    return { fields, values };
}

const asIs = v => v;

app.put('/api/scheduled-jobs/:id', (req, res) => {
    const id = toId(req.params.id);
    const { fire_at, recurrence, day_of_month, last_day_offset } = req.body;
    if (fire_at && isNaN(new Date(fire_at))) throw badRequest('Invalid fire_at datetime');
    if (recurrence) rejectIf(validateRecurrence(recurrence, day_of_month, last_day_offset));

    if (!db.prepare('SELECT 1 FROM scheduled_jobs WHERE id = ? AND type IN (?, ?)').get(id, 'script_job', 'text_job')) {
        throw notFound('Job not found');
    }
    const { fields, values } = updateSet(req.body, {
        enabled: v => (v ? 1 : 0), fire_at: asIs, recurrence: asIs, day_of_month: asIs, last_day_offset: asIs,
    });
    if (fields.length) db.prepare(`UPDATE scheduled_jobs SET ${fields.join(', ')} WHERE id = ?`).run(...values, id);
    if (recurrence && recurrence.split(':')[0] === 'monthly') {
        db.prepare('UPDATE text_jobs SET days_of_week = NULL WHERE job_id = ?').run(id);
    }
    res.json({ ok: true });
});

// POST /api/text-jobs · create a panel-authored text job
app.post('/api/text-jobs', (req, res) => {
    rejectIf(validateTextJob(req.body));
    const { name, channel_id, title, body: msgBody, fire_at, recurrence, day_of_month, last_day_offset, days_of_week, mentions } = req.body;
    const unit = (recurrence || 'daily:1').split(':')[0];
    // A monthly job fires every month whatever the weekday, even though the UI already hides the day picker.
    const effectiveDow = unit === 'monthly' ? null : (days_of_week || null);
    const effectiveOffset = (unit === 'monthly' && parseInt(day_of_month, 10) === MONTHLY_LAST_DAY) ? (last_day_offset || 0) : null;

    const jobId = db.transaction(() => {
        const id = db.prepare(
            'INSERT INTO scheduled_jobs (type, fire_at, recurrence, day_of_month, last_day_offset, created_at) VALUES (?, ?, ?, ?, ?, ?)'
        ).run('text_job', fire_at, recurrence || 'daily:1', unit === 'monthly' ? day_of_month : null, effectiveOffset, new Date().toISOString()).lastInsertRowid;
        db.prepare(`
            INSERT INTO text_jobs (job_id, name, channel_id, title, body, mentions, days_of_week, log_name)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, name, channel_id, title || null, msgBody, JSON.stringify(mentions || []), effectiveDow, `text_job_${id}`);
        return id;
    })();
    res.json({ ok: true, id: jobId });
});

// PUT /api/text-jobs/:id · content, channel, mentions and day filter
app.put('/api/text-jobs/:id', (req, res) => {
    const id = toId(req.params.id);
    const job = db.prepare('SELECT recurrence FROM scheduled_jobs WHERE id = ? AND type = ?').get(id, 'text_job');
    if (!job) throw notFound('Text job not found');
    rejectIf(validateTextJob(req.body, { partial: true }));

    const patch = { ...req.body };
    if ((job.recurrence || '').split(':')[0] === 'monthly' && patch.days_of_week !== undefined) patch.days_of_week = null;
    const { fields, values } = updateSet(patch, {
        name: asIs, channel_id: asIs, title: asIs, body: asIs,
        days_of_week: v => v || null,
        mentions: v => JSON.stringify(v || []),
    });
    if (fields.length) db.prepare(`UPDATE text_jobs SET ${fields.join(', ')} WHERE job_id = ?`).run(...values, id);
    res.json({ ok: true });
});

app.delete('/api/text-jobs/:id', (req, res) => {
    const id = toId(req.params.id);
    if (!db.prepare('SELECT 1 FROM scheduled_jobs WHERE id = ? AND type = ?').get(id, 'text_job')) throw notFound('Text job not found');
    db.prepare('DELETE FROM scheduled_jobs WHERE id = ?').run(id); // cascades to text_jobs
    res.json({ ok: true });
});

// GET /api/jobs · recent scheduler_log entries
app.get('/api/jobs', (req, res) => {
    const rows = db.prepare('SELECT name, sent_date, sent_at, late FROM scheduler_log ORDER BY sent_at DESC LIMIT 50').all();
    // A live text job's log name (text_job_10) shows as its current display name;
    // script jobs and retired log names have no mapping and show as-is.
    const textJobNames = new Map(db.prepare('SELECT log_name, name FROM text_jobs').all().map(r => [r.log_name, r.name]));
    res.json(rows.map(r => ({ ...r, name: textJobNames.get(r.name) ?? r.name })));
});

// ── Message reactions ───────────────────────────────────────────────────────

const REACTION_COLUMNS = [
    'name', 'pattern', 'pattern_type', 'ignore_case', 'channel_filter', 'require_mention',
    'response_type', 'response_content', 'response_channel', 'cooldown_seconds', 'enabled',
    'embed_title', 'embed_description', 'embed_color',
    'embed_image_url', 'embed_thumbnail_url', 'embed_footer_text', 'embed_footer_icon_url',
];

// Required columns: a null in an update means "unchanged", never "clear".
const KEEP_ON_NULL = new Set([
    'name', 'pattern', 'pattern_type', 'ignore_case', 'require_mention',
    'response_type', 'response_content', 'cooldown_seconds', 'enabled',
]);

// Only one @mention rule may exist; an update may keep its own.
function rejectSecondMentionRule(rule, ownId = null) {
    if (rule.pattern_type !== 'mention') return;
    const clash = db.prepare(`SELECT id FROM message_reactions WHERE pattern_type = 'mention' AND id IS NOT ?`).get(ownId);
    if (clash) throw badRequest('Only one @mention rule is allowed');
}

const flag = v => (v ? 1 : 0);
const orNull = v => v || null;

function reactionRow(rule) {
    return [
        rule.name.trim(),
        rule.pattern || '',
        rule.pattern_type,
        flag(rule.ignore_case),
        orNull(rule.channel_filter),
        flag(rule.require_mention),
        rule.response_type,
        rule.response_content || '',
        orNull(rule.response_channel),
        rule.cooldown_seconds != null ? parseInt(rule.cooldown_seconds, 10) : 60,
        flag(rule.enabled),
        orNull(rule.embed_title),
        orNull(rule.embed_description),
        orNull(rule.embed_color),
        orNull(rule.embed_image_url),
        orNull(rule.embed_thumbnail_url),
        orNull(rule.embed_footer_text),
        orNull(rule.embed_footer_icon_url),
    ];
}

app.get('/api/message-reactions', (req, res) => {
    res.json(db.prepare('SELECT * FROM message_reactions ORDER BY enabled DESC, id').all());
});

app.post('/api/message-reactions', (req, res) => {
    const rule = { ignore_case: true, enabled: true, ...req.body };
    rejectIf(validateReactionRule(rule));
    rejectSecondMentionRule(rule);
    const result = db.prepare(
        `INSERT INTO message_reactions (${REACTION_COLUMNS.join(', ')}) VALUES (${REACTION_COLUMNS.map(() => '?').join(', ')})`
    ).run(...reactionRow(rule));
    res.json({ ok: true, id: result.lastInsertRowid });
});

// PUT /api/message-reactions/:id · any field left out keeps its stored value
app.put('/api/message-reactions/:id', (req, res) => {
    const id = toId(req.params.id);
    const existing = db.prepare('SELECT * FROM message_reactions WHERE id = ?').get(id);
    if (!existing) throw notFound('Rule not found');
    const sent = Object.fromEntries(Object.entries(req.body).filter(([k, v]) =>
        REACTION_COLUMNS.includes(k) && v !== undefined && !(v === null && KEEP_ON_NULL.has(k))));
    const rule = { ...existing, ...sent };
    rejectIf(validateReactionRule(rule));
    rejectSecondMentionRule(rule, id);
    db.prepare(`UPDATE message_reactions SET ${REACTION_COLUMNS.map(c => `${c} = ?`).join(', ')} WHERE id = ?`)
        .run(...reactionRow(rule), id);
    res.json({ ok: true });
});

app.delete('/api/message-reactions/:id', (req, res) => {
    requireChange(db.prepare('DELETE FROM message_reactions WHERE id = ?').run(toId(req.params.id)), 'Rule');
    res.json({ ok: true });
});

// ── Members ─────────────────────────────────────────────────────────────────

// GET /api/members · roster with latest power/warband, pending first
app.get('/api/members', (req, res) => {
    res.json(db.prepare(`
        SELECT m.id, m.ingame_name, m.discord_id, m.discord_name, m.active, m.pending,
               m.warband_id, w.name AS warband,
               m.ingame_id,
               ms.combat_power, ms.last_active
        FROM members m
        LEFT JOIN warbands w ON w.id = m.warband_id
        LEFT JOIN member_snapshots ms
               ON ms.member_id = m.id AND ms.snapshot_id = (SELECT MAX(id) FROM snapshots)
        ORDER BY m.pending DESC, m.active DESC, m.ingame_name COLLATE NOCASE
    `).all());
});

// PUT /api/members/:id · rename (merges if the new name already exists)
app.put('/api/members/:id', (req, res) => {
    const id = toId(req.params.id);
    const newName = (req.body.ingame_name || '').trim();
    if (!newName) throw badRequest('ingame_name is required');
    requireRow('members', id, 'Member');
    const result = db.renameMember(id, newName, 'admin');
    res.json(result.merged ? { ok: true, merged: true, into: result.into } : { ok: true });
});

// POST /api/members/:id/link · set or clear the Discord link
app.post('/api/members/:id/link', (req, res) => {
    const id = toId(req.params.id);
    const discordId = (req.body.discord_id || '').trim() || null;
    const member = db.prepare('SELECT id, discord_id, discord_name FROM members WHERE id = ?').get(id);
    if (!member) throw notFound('Member not found');
    const discordName = 'discord_name' in req.body
        ? (req.body.discord_name || '').trim() || null
        : (discordId && discordId === member.discord_id ? member.discord_name : null);
    const { unlinkedFrom } = linkDiscord(db, id, discordId, discordName);
    res.json({ ok: true, unlinked_from: unlinkedFrom });
});

app.post('/api/members/:id/approve', (req, res) => {
    requireChange(db.prepare('UPDATE members SET pending = 0 WHERE id = ?').run(toId(req.params.id)), 'Member');
    res.json({ ok: true });
});

// POST /api/members/merge · { keepId, dropId } · any failure is the request's fault (bad or equal ids)
app.post('/api/members/merge', (req, res) => {
    asBadRequest(() => db.mergeMembers(toId(req.body.keepId), toId(req.body.dropId)));
    res.json({ ok: true });
});

// POST /api/members/:id/ingame-id · set or clear the in-game User ID
app.post('/api/members/:id/ingame-id', (req, res) => {
    const id = toId(req.params.id);
    const raw = req.body.ingame_id;
    const ingameId = (raw != null && raw !== '') ? parseInt(raw, 10) : null;
    if (ingameId !== null && (isNaN(ingameId) || ingameId <= 0)) throw badRequest('ingame_id must be a positive integer');
    requireRow('members', id, 'Member');
    db.prepare('UPDATE members SET ingame_id = ? WHERE id = ?').run(ingameId, id);
    res.json({ ok: true });
});

// POST /api/members/:id/warband · { warband_id } (empty clears) · manual override
app.post('/api/members/:id/warband', (req, res) => {
    const id = toId(req.params.id);
    requireRow('members', id, 'Member');
    db.setMemberWarband(id, req.body.warband_id ? toId(req.body.warband_id) : null);
    res.json({ ok: true });
});

// ── Warbands + guilds ───────────────────────────────────────────────────────

app.get('/api/warbands', (req, res) => {
    res.json(db.prepare(`
        SELECT w.id, w.name, w.sort_order, w.archived, w.guild_id, w.leader_role_id, w.member_role_id,
               (SELECT COUNT(*) FROM members m WHERE m.warband_id = w.id AND m.active = 1) AS members
        FROM warbands w
        ORDER BY w.archived, w.sort_order, w.name COLLATE NOCASE
    `).all());
});

app.post('/api/warbands', (req, res) => {
    const name = (req.body.name || '').trim();
    if (!name) throw badRequest('Warband name required');
    const max = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM warbands').get().m;
    const r = unique('That warband already exists', () =>
        db.prepare('INSERT INTO warbands (name, sort_order) VALUES (?, ?)').run(name, max + 1));
    res.json({ ok: true, id: r.lastInsertRowid });
});

// PUT /api/warbands/:id · rename (renameWarband refuses a blank or taken name)
app.put('/api/warbands/:id', (req, res) => {
    asBadRequest(() => db.renameWarband(toId(req.params.id), req.body.name));
    res.json({ ok: true });
});

app.post('/api/warbands/:id/archive', (req, res) => {
    const r = db.prepare('UPDATE warbands SET archived = ? WHERE id = ?').run(req.body.archived ? 1 : 0, toId(req.params.id));
    requireChange(r, 'Warband');
    res.json({ ok: true });
});

// PUT /api/warbands/:id/roles · { leader_role_id, member_role_id } (either may be null to clear)
app.put('/api/warbands/:id/roles', (req, res) => {
    const id = toId(req.params.id);
    requireRow('warbands', id, 'Warband');
    if ('leader_role_id' in req.body) db.setWarbandLeaderRole(id, req.body.leader_role_id);
    if ('member_role_id' in req.body) db.setWarbandMemberRole(id, req.body.member_role_id);
    res.json({ ok: true });
});

app.put('/api/warbands/:id/guild', (req, res) => {
    const guildId = req.body.guild_id ? toId(req.body.guild_id) : null;
    requireChange(db.prepare('UPDATE warbands SET guild_id = ? WHERE id = ?').run(guildId, toId(req.params.id)), 'Warband');
    res.json({ ok: true });
});

app.get('/api/guilds', (req, res) => {
    res.json(db.getGuilds().map(g => ({ ...g, override_role_ids: parseOverrideRoles(g.override_role_ids) })));
});

// PUT /api/guilds/:id/override-roles · { role_ids: [...] } (whole-array replace)
app.put('/api/guilds/:id/override-roles', (req, res) => {
    const id = toId(req.params.id);
    requireRow('guilds', id, 'Guild');
    db.setGuildOverrideRoles(id, Array.isArray(req.body.role_ids) ? req.body.role_ids : []);
    res.json({ ok: true });
});

// ── Dream Realm bosses ──────────────────────────────────────────────────────

app.get('/api/dream-realm-bosses', (req, res) => {
    res.json(db.prepare(`
        SELECT b.id, b.name, b.sort_order, b.season, s.name AS season_name
        FROM dream_realm_bosses b
        LEFT JOIN ally_seasons s ON s.id = b.season
        ORDER BY b.season, b.sort_order, b.name COLLATE NOCASE
    `).all());
});

app.post('/api/dream-realm-bosses', (req, res) => {
    const name = (req.body.name || '').trim();
    if (!name) throw badRequest('Boss name required');
    const sortOrder = req.body.sort_order != null ? toId(req.body.sort_order) : null;
    const season = req.body.season != null ? toId(req.body.season) : null;
    const r = unique('That boss already exists for this season', () =>
        db.prepare('INSERT INTO dream_realm_bosses (name, sort_order, season) VALUES (?, ?, ?)').run(name, sortOrder, season));
    res.json({ ok: true, id: r.lastInsertRowid });
});

app.put('/api/dream-realm-bosses/:id', (req, res) => {
    const id = toId(req.params.id);
    const name = (req.body.name || '').trim() || null;
    const optionalInt = key => {
        if (!(key in req.body)) return undefined;
        if (req.body[key] === null || req.body[key] === '') return null;
        return toId(req.body[key]);
    };
    const sortOrder = optionalInt('sort_order');
    const season = optionalInt('season');
    if (Number.isNaN(sortOrder) || Number.isNaN(season)) throw badRequest('sort_order and season must be numbers');
    requireRow('dream_realm_bosses', id, 'Boss');
    if (name) db.prepare('UPDATE dream_realm_bosses SET name = ? WHERE id = ?').run(name, id);
    if (sortOrder !== undefined) db.prepare('UPDATE dream_realm_bosses SET sort_order = ? WHERE id = ?').run(sortOrder, id);
    if (season !== undefined) db.prepare('UPDATE dream_realm_bosses SET season = ? WHERE id = ?').run(season, id);
    res.json({ ok: true });
});

app.delete('/api/dream-realm-bosses/:id', (req, res) => {
    requireChange(db.prepare('DELETE FROM dream_realm_bosses WHERE id = ?').run(toId(req.params.id)), 'Boss');
    res.json({ ok: true });
});

// ── Seasons ─────────────────────────────────────────────────────────────────

app.get('/api/seasons', (req, res) => {
    res.json(db.prepare(`
        SELECT s.id, s.name, s.active, COUNT(sv.id) AS server_count
        FROM ally_seasons s
        LEFT JOIN ally_servers sv ON sv.season_id = s.id
        GROUP BY s.id
        ORDER BY s.id DESC
    `).all());
});

app.post('/api/seasons', (req, res) => {
    const name = (req.body.name || '').trim();
    if (!name) throw badRequest('Season name required');
    const r = unique('That season already exists', () =>
        db.prepare('INSERT INTO ally_seasons (name, active) VALUES (?, 0)').run(name));
    res.json({ ok: true, id: r.lastInsertRowid });
});

// PUT /api/seasons/:id · rename or toggle active
app.put('/api/seasons/:id', (req, res) => {
    const id = toId(req.params.id);
    const { name, active } = req.body;
    requireRow('ally_seasons', id, 'Season');
    if (name !== undefined) {
        const n = String(name).trim();
        if (!n) throw badRequest('Name cannot be empty');
        unique('That season name already exists', () =>
            db.prepare('UPDATE ally_seasons SET name = ? WHERE id = ?').run(n, id));
    }
    if (active !== undefined) db.prepare('UPDATE ally_seasons SET active = ? WHERE id = ?').run(active ? 1 : 0, id);
    res.json({ ok: true });
});

// DELETE /api/seasons/:id · clear recruitment's server refs first, then cascade-delete
app.delete('/api/seasons/:id', (req, res) => {
    const id = toId(req.params.id);
    requireRow('ally_seasons', id, 'Season');
    db.transaction(() => {
        db.prepare(`
            UPDATE recruitment SET server_id = NULL
            WHERE server_id IN (SELECT id FROM ally_servers WHERE season_id = ?)
        `).run(id);
        db.prepare('DELETE FROM ally_seasons WHERE id = ?').run(id);
    })();
    res.json({ ok: true });
});

app.get('/api/seasons/:id/servers', (req, res) => {
    const id = toId(req.params.id);
    requireRow('ally_seasons', id, 'Season');
    res.json(db.prepare('SELECT server_number FROM ally_servers WHERE season_id = ? ORDER BY server_number').all(id).map(r => r.server_number));
});

function serverNumbers(body) {
    if (!Array.isArray(body.numbers) || body.numbers.length === 0) throw badRequest('numbers must be a non-empty array');
    return body.numbers;
}

// POST /api/seasons/:id/servers · bulk add { numbers: [1,2,3,...] }
app.post('/api/seasons/:id/servers', (req, res) => {
    const id = toId(req.params.id);
    const numbers = serverNumbers(req.body);
    requireRow('ally_seasons', id, 'Season');
    const insert = db.prepare('INSERT OR IGNORE INTO ally_servers (server_number, season_id) VALUES (?, ?)');
    const added = db.transaction(() => numbers.reduce((n, num) => n + insert.run(num, id).changes, 0))();
    res.json({ ok: true, added, skipped: numbers.length - added });
});

// DELETE /api/seasons/:id/servers · bulk remove { numbers: [1,2,...] }
app.delete('/api/seasons/:id/servers', (req, res) => {
    const id = toId(req.params.id);
    const numbers = serverNumbers(req.body);
    const del = db.prepare('DELETE FROM ally_servers WHERE server_number = ? AND season_id = ?');
    const removed = db.transaction(() => numbers.reduce((n, num) => n + del.run(num, id).changes, 0))();
    res.json({ ok: true, removed });
});

// GET /api/presence · heartbeat + who else is active
app.get('/api/presence', (req, res) => {
    res.json({ me: auth.markPresence(req), users: auth.activePresence() });
});

// ── Translation relay ───────────────────────────────────────────────────────

// Allowlisted shape: webhook_id/webhook_token are non-expiring bearer credentials
// for the channel's webhook and must never reach read-tier clients.
app.get('/api/translation-relay', (req, res) => {
    res.json(db.getRelayChannels().map(({ id, channel_id, language, flag_emoji }) => ({ id, channel_id, language, flag_emoji })));
});

app.post('/api/translation-relay', (req, res) => {
    const channelId = (req.body.channelId || '').trim();
    const language = (req.body.language || '').trim();
    const flagEmoji = (req.body.flagEmoji || '').trim();
    if (!channelId || !language || !flagEmoji) throw badRequest('channelId, language, and flagEmoji are all required');
    const id = unique('That channel is already in the relay', () => db.addRelayChannel({ channelId, language, flagEmoji }));
    res.json({ ok: true, id });
});

// DELETE /api/translation-relay/:id · deletes the Discord webhook first (token-authenticated)
// so the bearer credential cannot outlive the row, and re-adding the channel does not mint
// a second webhook toward Discord's cap.
app.delete('/api/translation-relay/:id', wrap(async (req, res) => {
    const id = toId(req.params.id);
    const row = db.prepare('SELECT webhook_id, webhook_token FROM translation_relay_channels WHERE id = ?').get(id);
    if (row?.webhook_id && row?.webhook_token) {
        try {
            await fetch(`${DISCORD_API}/webhooks/${row.webhook_id}/${row.webhook_token}`, { method: 'DELETE' });
        } catch (err) {
            console.error('[TranslationRelay] Failed to delete Discord webhook:', err.message);
        }
    }
    db.removeRelayChannel(id);
    res.json({ ok: true });
}));

const RELAY_BATCH_TIMEOUT_KEY = 'translation_relay_batch_timeout_seconds';
const RELAY_BATCH_TIMEOUT_DEFAULT = 10;
const RELAY_BATCH_TIMEOUT_MAX = 15;

app.get('/api/translation-relay/batch-timeout', (req, res) => {
    const raw = botConfig.get(RELAY_BATCH_TIMEOUT_KEY, String(RELAY_BATCH_TIMEOUT_DEFAULT));
    res.json({ seconds: parseInt(raw, 10) || RELAY_BATCH_TIMEOUT_DEFAULT });
});

app.put('/api/translation-relay/batch-timeout', (req, res) => {
    const seconds = Number(req.body.seconds);
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > RELAY_BATCH_TIMEOUT_MAX) {
        throw badRequest(`seconds must be an integer between 1 and ${RELAY_BATCH_TIMEOUT_MAX}`);
    }
    botConfig.set(RELAY_BATCH_TIMEOUT_KEY, String(seconds));
    res.json({ ok: true, seconds });
});

// ── Access control (local-only · see auth.requiredTier) ─────────────────────

app.get('/api/access', (req, res) => {
    res.json({
        tiers: ['read', 'manage', 'local'],
        operations: auth.listOperations(),
        roles: auth.listRoleTiers(),
        audit: auth.recentAudit(100),
    });
});

// PUT /api/access/op · { op_key, tier } (tier '' or default clears the override)
app.put('/api/access/op', (req, res) => {
    asBadRequest(() => auth.setOperationTier(req.body.op_key, req.body.tier ?? ''));
    res.json({ ok: true });
});

// PUT /api/access/role · { role_id, tier } (tier 'none'/'' removes the grant)
app.put('/api/access/role', (req, res) => {
    asBadRequest(() => auth.setRoleTier(req.body.role_id, req.body.tier ?? ''));
    res.json({ ok: true });
});

// ────────────────────────────────────────────────────────────────────────────

// Ensure dream_realm_bosses.sort_order exists (added after initial schema creation)
try { db.exec('ALTER TABLE dream_realm_bosses ADD COLUMN sort_order INTEGER'); } catch {}

app.use('/api', (req, res) => res.status(404).json({ error: `No such endpoint: ${req.method} ${req.originalUrl}` }));
app.get('*', rateLimit({ windowMs: 60 * 1000, max: 300 }), (req, res) => res.sendFile(path.join(__dirname, 'dist', 'index.html')));
app.use(errorHandler);

if (require.main === module) {
    app.listen(PORT, '127.0.0.1', () => {
        console.log(`MeerBot admin panel running at http://127.0.0.1:${PORT}`);
    });
}

module.exports = { app };
