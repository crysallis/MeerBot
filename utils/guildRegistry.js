const KNOWN_GUILDS = {
    'RKF RiffRaff': {
        guild_role_id: '1523580372208717964',
        category_id: '1510145205582692393',
    },
    'RKF Black Bulls': {
        guild_role_id: '1533951415633051688',
        leader_role_id: '1571758016326406214',
        category_id: '1510143019951849492',
    },
};

const ID_COLUMN = {
    guildRoleId: 'guild_role_id',
    leaderRoleId: 'leader_role_id',
    categoryId: 'category_id',
    mainChannelId: 'main_channel_id',
};

function ensureGuildSchema(h) {
    h.exec(`
        CREATE TABLE IF NOT EXISTS guilds (
            id                INTEGER PRIMARY KEY AUTOINCREMENT,
            name              TEXT NOT NULL UNIQUE,
            override_role_ids TEXT NOT NULL DEFAULT '[]',
            guild_role_id     TEXT,
            leader_role_id    TEXT,
            category_id       TEXT,
            main_channel_id   TEXT
        );
        CREATE TABLE IF NOT EXISTS guild_channels (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            guild_id   INTEGER NOT NULL REFERENCES guilds(id),
            kind       TEXT NOT NULL CHECK(kind IN ('channel','shared_grant')),
            key        TEXT NOT NULL,
            discord_id TEXT NOT NULL,
            UNIQUE(guild_id, kind, discord_id)
        )
    `);
}

function getGuildById(h, id) {
    return h.prepare('SELECT * FROM guilds WHERE id = ?').get(id);
}

function getGuildByName(h, name) {
    return h.prepare('SELECT * FROM guilds WHERE name = ?').get(name);
}

function createGuild(h, name) {
    h.prepare('INSERT OR IGNORE INTO guilds (name) VALUES (?)').run(name);
    return getGuildByName(h, name);
}

function setGuildDiscordIds(h, guildId, ids) {
    for (const [key, col] of Object.entries(ID_COLUMN)) {
        if (ids[key] === undefined) continue;
        h.prepare(`UPDATE guilds SET ${col} = ? WHERE id = ?`).run(ids[key], guildId);
    }
}

function getGuilds(h) {
    return h.prepare('SELECT * FROM guilds ORDER BY name COLLATE NOCASE').all();
}

// override_role_ids is a JSON array of Discord role ids; anything unreadable counts as none.
function parseOverrideRoles(raw) {
    try {
        const roles = JSON.parse(raw);
        return Array.isArray(roles) ? roles : [];
    } catch {
        return [];
    }
}

function getGuildOverrideRoles(h, guildId) {
    const row = getGuildById(h, guildId);
    return row ? parseOverrideRoles(row.override_role_ids) : [];
}

function setGuildOverrideRoles(h, guildId, roleIds) {
    h.prepare('UPDATE guilds SET override_role_ids = ? WHERE id = ?').run(JSON.stringify(roleIds), guildId);
}

function addOverrideRole(h, guildId, roleId) {
    if (!getGuildById(h, guildId)) return;
    const roles = getGuildOverrideRoles(h, guildId);
    if (roles.includes(roleId)) return;
    setGuildOverrideRoles(h, guildId, [...roles, roleId]);
}

// Active first, by sort order.
function getWarbands(h, includeArchived = false) {
    return h.prepare(`SELECT * FROM warbands ${includeArchived ? '' : 'WHERE archived = 0'}
                      ORDER BY archived, sort_order, name COLLATE NOCASE`).all();
}

// Leader role must approve transfers into or out of the warband; member role is granted or removed on transfer.
function setWarbandLeaderRole(h, warbandId, roleId) {
    h.prepare('UPDATE warbands SET leader_role_id = ? WHERE id = ?').run(roleId || null, warbandId);
}

function setWarbandMemberRole(h, warbandId, roleId) {
    h.prepare('UPDATE warbands SET member_role_id = ? WHERE id = ?').run(roleId || null, warbandId);
}

// Renames the canonical row and re-syncs the denormalized name on member_snapshots so every view follows.
function renameWarband(h, id, newName) {
    newName = String(newName || '').trim();
    if (!newName) throw new Error('Warband name required');
    const clash = h.prepare('SELECT id FROM warbands WHERE name = ? AND id != ?').get(newName, id);
    if (clash) throw new Error('A warband with that name already exists');
    h.transaction(() => {
        h.prepare('UPDATE warbands SET name = ? WHERE id = ?').run(newName, id);
        h.prepare('UPDATE member_snapshots SET warband = ? WHERE warband_id = ?').run(newName, id);
    })();
}

// Manual override of a member's current warband (null clears). Also stamps their latest snapshot row
// so /guild views reflect it without waiting for a re-scan.
function setMemberWarband(h, memberId, warbandId) {
    warbandId = warbandId ? Number(warbandId) : null;
    const name = warbandId ? (h.prepare('SELECT name FROM warbands WHERE id = ?').get(warbandId)?.name ?? '') : '';
    const latest = h.prepare('SELECT MAX(id) AS id FROM snapshots').get()?.id;
    h.transaction(() => {
        h.prepare('UPDATE members SET warband_id = ? WHERE id = ?').run(warbandId, memberId);
        if (latest) {
            h.prepare('UPDATE member_snapshots SET warband_id = ?, warband = ? WHERE member_id = ? AND snapshot_id = ?')
                .run(warbandId, name, memberId, latest);
        }
    })();
}

function addGuildChannel(h, guildId, kind, key, discordId) {
    h.prepare('INSERT OR IGNORE INTO guild_channels (guild_id, kind, key, discord_id) VALUES (?, ?, ?, ?)')
        .run(guildId, kind, key, discordId);
}

function getGuildChannels(h, guildId) {
    return h.prepare('SELECT * FROM guild_channels WHERE guild_id = ? ORDER BY id').all(guildId);
}

// Creates the known guilds if missing, then fills only their null id columns.
function seedKnownGuilds(h) {
    for (const [name, ids] of Object.entries(KNOWN_GUILDS)) {
        const row = createGuild(h, name);
        for (const [col, value] of Object.entries(ids)) {
            if (row[col] == null) {
                h.prepare(`UPDATE guilds SET ${col} = ? WHERE id = ?`).run(value, row.id);
            }
        }
        if (ids.leader_role_id) addOverrideRole(h, row.id, ids.leader_role_id);
    }
}

const KNOWN_GUILD_NAMES = Object.keys(KNOWN_GUILDS);

module.exports = {
    KNOWN_GUILD_NAMES,
    ensureGuildSchema,
    createGuild,
    getGuildById,
    getGuildByName,
    getGuilds,
    setGuildDiscordIds,
    parseOverrideRoles,
    getGuildOverrideRoles,
    setGuildOverrideRoles,
    addOverrideRole,
    getWarbands,
    setWarbandLeaderRole,
    setWarbandMemberRole,
    renameWarband,
    setMemberWarband,
    addGuildChannel,
    getGuildChannels,
    seedKnownGuilds,
};
