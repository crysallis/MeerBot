'use strict';

const session = require('express-session');
const SqliteStore = require('better-sqlite3-session-store')(session);

// The library's cleanup timer is never unref'd, which kept test processes alive (and its
// `clear: false` is ignored). A listening server keeps the real process up regardless.
class UnrefSqliteStore extends SqliteStore {
    startInterval() {
        setInterval(() => this.clearExpiredSessions(), this.expired.intervalMs).unref();
    }
}

function avatarUrl(user, member, guildId) {
    const ext = h => (h.startsWith('a_') ? 'gif' : 'png');
    if (member?.avatar) {
        return `https://cdn.discordapp.com/guilds/${guildId}/users/${user.id}/avatars/${member.avatar}.${ext(member.avatar)}?size=64`;
    }
    if (user.avatar) {
        return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.${ext(user.avatar)}?size=64`;
    }
    const idx = Number((BigInt(user.id) >> 22n) % 6n);
    return `https://cdn.discordapp.com/embed/avatars/${idx}.png`;
}

function markPresence(h, site, user) {
    if (!user) return null;
    h.prepare(`INSERT INTO panel_presence (site, discord_id, name, avatar, last_seen) VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(site, discord_id) DO UPDATE SET name = excluded.name, avatar = excluded.avatar, last_seen = excluded.last_seen`)
        .run(site, user.id, user.name, user.avatar || null, new Date().toISOString());
    return user.id;
}

function activePresence(h, site, windowSec = 120) {
    const now = Date.now();
    h.prepare('DELETE FROM panel_presence WHERE last_seen < ?')
        .run(new Date(now - 24 * 3600 * 1000).toISOString());
    return h.prepare('SELECT discord_id, name, avatar, last_seen FROM panel_presence WHERE site = ? AND last_seen >= ? ORDER BY last_seen DESC')
        .all(site, new Date(now - windowSec * 1000).toISOString());
}

module.exports = { UnrefSqliteStore, avatarUrl, markPresence, activePresence };
