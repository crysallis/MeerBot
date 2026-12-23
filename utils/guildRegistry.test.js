const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const reg = require('./guildRegistry');

let h;

beforeEach(() => {
    h = new Database(':memory:');
    h.exec(`CREATE TABLE guilds (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        override_role_ids TEXT NOT NULL DEFAULT '[]'
    )`);
    reg.ensureGuildSchema(h);
});

const colNames = () => new Set(h.prepare('PRAGMA table_info(guilds)').all().map(c => c.name));

test('ensureGuildSchema adds the four columns and is idempotent', () => {
    for (const c of ['guild_role_id', 'leader_role_id', 'category_id', 'main_channel_id']) {
        assert.ok(colNames().has(c), c);
    }
    assert.doesNotThrow(() => reg.ensureGuildSchema(h));
    assert.ok(h.prepare("SELECT 1 FROM sqlite_master WHERE name = 'guild_channels'").get());
});

test('createGuild is idempotent and returns the row', () => {
    const a = reg.createGuild(h, 'RKF Bulls');
    const b = reg.createGuild(h, 'RKF Bulls');
    assert.equal(a.name, 'RKF Bulls');
    assert.equal(a.id, b.id);
    assert.equal(h.prepare('SELECT COUNT(*) AS n FROM guilds').get().n, 1);
});

test('getGuildByName is exact and getGuildById resolves', () => {
    const g = reg.createGuild(h, 'RKF Bulls');
    assert.equal(reg.getGuildById(h, g.id).name, 'RKF Bulls');
    assert.equal(reg.getGuildByName(h, 'RKF Bulls').id, g.id);
    assert.equal(reg.getGuildByName(h, 'rkf bulls'), undefined);
});

test('setGuildDiscordIds updates only the given keys', () => {
    const g = reg.createGuild(h, 'RKF Bulls');
    reg.setGuildDiscordIds(h, g.id, { guildRoleId: 'r1', categoryId: 'c1' });
    reg.setGuildDiscordIds(h, g.id, { leaderRoleId: 'l1' });
    const row = reg.getGuildById(h, g.id);
    assert.equal(row.guild_role_id, 'r1');
    assert.equal(row.category_id, 'c1');
    assert.equal(row.leader_role_id, 'l1');
    assert.equal(row.main_channel_id, null);
});

test('addOverrideRole appends once', () => {
    const g = reg.createGuild(h, 'RKF Bulls');
    reg.addOverrideRole(h, g.id, 'l1');
    reg.addOverrideRole(h, g.id, 'l1');
    reg.addOverrideRole(h, g.id, 'l2');
    assert.deepEqual(JSON.parse(reg.getGuildById(h, g.id).override_role_ids), ['l1', 'l2']);
});

test('addGuildChannel ignores a duplicate discord_id', () => {
    const g = reg.createGuild(h, 'RKF Bulls');
    reg.addGuildChannel(h, g.id, 'channel', 'guildduel', 'ch1');
    reg.addGuildChannel(h, g.id, 'channel', 'guildduel', 'ch1');
    reg.addGuildChannel(h, g.id, 'shared_grant', 'category', 'cat9');
    const rows = reg.getGuildChannels(h, g.id);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map(r => r.kind).sort(), ['channel', 'shared_grant']);
});

test('seedKnownGuilds fills role and category ids, leaves the welcome channel to the legacy config, and never overwrites', () => {
    reg.createGuild(h, 'RKF RiffRaff');
    const frop = reg.createGuild(h, 'RKF Black Bulls');
    reg.setGuildDiscordIds(h, frop.id, { categoryId: 'x' });
    reg.seedKnownGuilds(h);
    reg.seedKnownGuilds(h);
    const f = reg.getGuildByName(h, 'RKF Black Bulls');
    assert.equal(f.category_id, 'x');
    assert.equal(f.guild_role_id, '1533951415633051688');
    assert.equal(f.leader_role_id, '1571758016326406214');
    assert.equal(f.main_channel_id, null);
    assert.deepEqual(JSON.parse(f.override_role_ids), ['1571758016326406214']);
    const r = reg.getGuildByName(h, 'RKF RiffRaff');
    assert.equal(r.guild_role_id, '1523580372208717964');
    assert.equal(r.category_id, '1510145205582692393');
    assert.equal(r.main_channel_id, null);
    assert.equal(r.leader_role_id, null);
});

test('seedKnownGuilds creates a known guild that is missing', () => {
    reg.seedKnownGuilds(h);
    assert.deepEqual(reg.getGuilds(h).map(g => g.name), ['RKF Black Bulls', 'RKF RiffRaff']);
});

test('parseOverrideRoles reads a JSON array and treats anything else as none', () => {
    assert.deepEqual(reg.parseOverrideRoles('["a","b"]'), ['a', 'b']);
    assert.deepEqual(reg.parseOverrideRoles('not json'), []);
    assert.deepEqual(reg.parseOverrideRoles('{"a":1}'), []);
    assert.deepEqual(reg.parseOverrideRoles(null), []);
});

test('renameWarband refuses a clash and renames the snapshot cache with the row', () => {
    h.exec(`CREATE TABLE warbands (id INTEGER PRIMARY KEY, name TEXT UNIQUE, archived INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
            CREATE TABLE member_snapshots (member_id INTEGER, warband_id INTEGER, warband TEXT);
            INSERT INTO warbands (id, name) VALUES (1, 'Old'), (2, 'Other');
            INSERT INTO member_snapshots VALUES (10, 1, 'Old');`);
    assert.throws(() => reg.renameWarband(h, 1, 'Other'), /already exists/);
    reg.renameWarband(h, 1, '  New ');
    assert.equal(reg.getWarbands(h).find(w => w.id === 1).name, 'New');
    assert.equal(h.prepare('SELECT warband FROM member_snapshots').get().warband, 'New');
});
