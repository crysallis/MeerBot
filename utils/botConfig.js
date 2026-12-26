'use strict';
require('dotenv').config({ quiet: true });
const db = require('./db');

const CONFIG_META = {
    // --- Channels ---
    BIRTHDAY_CHANNEL_ID:         { label: 'Birthday Channel',          description: 'Channel for birthday posts',              category: 'channels',    default: '' },
    ANNIVERSARY_CHANNEL_ID:      { label: 'Anniversary Channel',       description: 'Channel for anniversary posts',           category: 'channels',    default: '' },
    GENERAL_CHANNEL_ID:          { label: 'General Channel',           description: 'Where the Translation role instructions go when a member has DMs off', category: 'channels',    default: '' },
    COMMAND_LOG_CHANNEL_ID:      { label: 'Command Log Channel',       description: 'Channel for command audit log',           category: 'channels',    default: '' },
    INACTIVITY_ALERT_CHANNEL_ID: { label: 'Inactivity Alert Channel',  description: 'Channel for inactivity alerts post-scan', category: 'channels',    default: '' },
    CHECKIN_RELAY_CHANNEL_ID:    { label: 'Check-in Relay Channel',    description: 'Channel for day-4 check-in DM responses', category: 'channels',    default: '' },
    SCAN_REMINDER_CHANNEL_ID:    { label: 'Scan Reminder Channel',     description: 'Channel for daily scan reminder',         category: 'channels',    default: '' },
    WEEKLY_SUMMARY_CHANNEL_ID:          { label: 'Weekly Summary Channel',          description: 'Channel for Monday power summary',               category: 'channels',    default: '' },
    RECRUITMENT_REMINDER_CHANNEL_ID:    { label: 'Recruitment Reminder Channel',    description: 'Channel for 2-day recruit follow-up pings',     category: 'channels',    default: '' },
    ROSTER_WELCOME_RIFFRAFF_CHANNEL_ID: { label: 'Roster Welcome - RiffRaff',       description: 'Channel for new RiffRaff member welcome posts',  category: 'channels',    default: '' },
    ROSTER_WELCOME_FROP_CHANNEL_ID:     { label: 'Roster Welcome - Black Bulls',    description: 'Channel for new Black Bulls member welcome posts', category: 'channels',    default: '' },
    HOMESTEAD_CHANNEL_ID:               { label: 'Homestead Channel',               description: 'Channel for /invasion alerts',                  category: 'channels',    default: '1403623893444329564' },
    CLASHFRONTS_REMINDER_CHANNEL_ID:    { label: 'Clashfronts Reminder Channel',    description: 'Channel for /clashfronts remind posts',         category: 'channels',    default: '' },
    TRANSFER_APPROVAL_CHANNEL_ID:       { label: 'Transfer Approval Channel',       description: 'Channel for /roster transfer approval requests', category: 'channels',    default: '1434387291538718760' },
    NEWSLETTER_CHANNEL_ID:              { label: 'Newsletter Channel',              description: 'Channel /newsletter seed reads past issues from', category: 'channels',    default: '1303788137876684931' },
    ASK_REPORT_CHANNEL_ID:              { label: 'Ask MeerBot Report Channel',      description: 'Channel for member-reported DM answers (reaction on the bot\'s reply)', category: 'channels', default: '' },
    // --- Thresholds ---
    INACTIVITY_DAYS:             { label: 'Inactivity Days',           description: 'Days before flagging a member inactive',  category: 'thresholds',  default: '3' },
    LATE_WARNING_MINUTES:        { label: 'Late Warning Minutes',      description: 'Minutes late before adding a late footer',category: 'thresholds',  default: '30' },
    AUTO_DELETE_SECONDS:         { label: 'Auto-Delete Delay (seconds)', description: 'How long after posting an auto-delete-enabled reply is removed', category: 'thresholds', default: '30' },
    GUILDDUEL_ACTIVENESS_MIN:    { label: 'Activeness Minimum',    description: 'any complete week with activeness under this is flagged',                          category: 'thresholds', group: 'guildduel', hint: 'Raise it to flag more people, lower it to flag fewer.',  default: '500' },
    GUILDDUEL_CREST_GAP:         { label: 'Crest Gap',             description: 'a week counts as low when crests are this many under the weekly guild median',       category: 'thresholds', group: 'guildduel', hint: 'Lower is stricter (more people flagged), higher is looser.',  default: '1000' },
    GUILDDUEL_FLAG_WEEKS:        { label: 'Low Weeks To Flag',     description: 'flag on crests after this many low weeks within the lookback',                       category: 'thresholds', group: 'guildduel', hint: 'Lower flags people sooner, higher needs a longer pattern.',  default: '3' },
    GUILDDUEL_LOOKBACK_WEEKS:    { label: 'Lookback Weeks',        description: 'how many weeks back to look',                                                          category: 'thresholds', group: 'guildduel', hint: 'A longer lookback takes longer to build up and longer to clear.',  default: '8' },
    GUILDDUEL_MIN_WEEKS:         { label: 'Minimum Weeks Of Data', description: 'crest-based flags need at least this many weeks of data on a member',              category: 'thresholds', group: 'guildduel', hint: 'Members with fewer weeks of data than this cannot be flagged on crests.',  default: '4' },
    GUILDDUEL_HIT_FLOOR:         { label: 'Damage Floor (% of mean hit)', description: 'a member counts as hitting at or above the guild mean when their damage per crest earned reaches this share of the guild mean damage per hit', category: 'thresholds', group: 'guildduel', hint: 'Shown as a note under flagged members, never a flag by itself. Also sets the recap line for members who used only a small part of their crests.', default: '50' },
    // --- Permissions ---
    SCAN_AUTHORIZED_USER:        { label: 'Scan Authorized User',      description: 'Discord user ID allowed to run /scan',    category: 'permissions', default: '' },
    CHECKIN_TEST_MODE_DISCORD_ID: { label: 'Check-in Test Mode (Discord ID)', description: 'ROLLOUT SAFETY GATE: when set, check-in DMs go ONLY to this Discord ID, ignoring real eligibility. Clear once verified.', category: 'permissions', default: '' },
    // --- Scan Modes ---
    SCAN_DREAM_REALM:            { label: 'Dream Realm Scan',          description: 'Include Dream Realm rankings in /scan',   category: 'scan_modes',  default: 'false' },
    SCAN_AFK_STAGES:             { label: 'AFK Stages Scan',           description: 'Include AFK Stage rankings in /scan',     category: 'scan_modes',  default: 'false' },
    SCAN_ARENA:                  { label: 'Arena Scan',                description: 'Include Arena rankings in /scan',         category: 'scan_modes',  default: 'false' },
    SCAN_SUPREME_ARENA:          { label: 'Supreme Arena Scan',        description: 'Include Supreme Arena rankings in /scan', category: 'scan_modes',  default: 'false' },
    SCAN_HONOR_DUEL:             { label: 'Honor Duel Scan',           description: 'Include Honor Duel rankings in /scan',    category: 'scan_modes',  default: 'false' },
    SCAN_ARCANE_LAB:             { label: 'Arcane Lab Scan',           description: 'Include Arcane Labyrinth rankings in /scan', category: 'scan_modes', default: 'false' },
    SCAN_CLASHFRONTS:            { label: 'Clashfronts Scan',          description: 'Include Clashfronts sign-ups in /scan',   category: 'scan_modes',  default: 'false' },
    SCAN_GUILD_DUEL:             { label: 'Guild Duel Scan',           description: 'Include Guild Duel crest rankings in /scan', category: 'scan_modes', default: 'false' },
    SCAN_GUILD_DUEL_DAMAGE:      { label: 'Guild Duel Damage Scan',     description: 'Include weekend Guild Duel damage in /scan (Saturday-Sunday UTC only)', category: 'scan_modes', default: 'false' },
    SCAN_HORN_RALLY:             { label: 'Horn Rally Scan',           description: 'Include Horn Rally attendance in /scan (only while a horn is open, Events tab)', category: 'scan_modes', default: 'false' },
};

function get(key, fallback = '') {
    const row = db.prepare('SELECT value FROM bot_config WHERE key = ?').get(key);
    if (row) return row.value;
    if (process.env[key]) return process.env[key];
    return CONFIG_META[key]?.default ?? fallback;
}

function set(key, value) {
    if (value === null || value === '') {
        db.prepare('DELETE FROM bot_config WHERE key = ?').run(key);
    } else {
        db.prepare(`
            INSERT INTO bot_config (key, value, updated_at) VALUES (?, ?, datetime('now'))
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
        `).run(key, String(value));
    }
}

function getAll() {
    const dbMap = Object.fromEntries(
        db.prepare('SELECT key, value, updated_at FROM bot_config').all().map(r => [r.key, r])
    );
    return Object.entries(CONFIG_META).map(([key, meta]) => {
        const dbRow = dbMap[key];
        let value, source;
        if (dbRow)               { value = dbRow.value;      source = 'DB';      }
        else if (process.env[key]) { value = process.env[key]; source = 'ENV';     }
        else                     { value = meta.default;     source = 'DEFAULT'; }
        return {
            key,
            value,
            source,
            label: meta.label,
            description: meta.description,
            category: meta.category,
            group: meta.group ?? null,
            hint: meta.hint ?? null,
            updated_at: dbRow?.updated_at ?? null,
        };
    });
}

module.exports = { get, set, getAll, CONFIG_META };
