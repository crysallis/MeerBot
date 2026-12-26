const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { top10Average, seasonWindow, latestRankings, memberPageData, seasonsWithData } = require('./memberPage');

function memDb() {
    const h = new Database(':memory:');
    h.exec(`
      CREATE TABLE warbands (id INTEGER PRIMARY KEY, name TEXT, sort_order INTEGER, archived INTEGER DEFAULT 0);
      CREATE TABLE members (id INTEGER PRIMARY KEY, ingame_name TEXT, discord_id TEXT, first_seen TEXT, notes TEXT,
        active INTEGER DEFAULT 1, pending INTEGER DEFAULT 0, warband_id INTEGER);
      CREATE TABLE snapshots (id INTEGER PRIMARY KEY, scraped_at TEXT);
      CREATE TABLE member_snapshots (id INTEGER PRIMARY KEY, snapshot_id INTEGER, member_id INTEGER, last_active TEXT,
        combat_power_value INTEGER, season_id INTEGER);
      CREATE TABLE member_afk (id INTEGER PRIMARY KEY, member_id INTEGER, reason TEXT, return_date TEXT);
      CREATE TABLE guild_duel_rankings (member_id INTEGER, period_start TEXT, rank INTEGER, crests INTEGER, damage INTEGER,
        PRIMARY KEY (member_id, period_start));
      CREATE TABLE dream_realm_bosses (id INTEGER PRIMARY KEY, name TEXT, season INTEGER, sort_order INTEGER);
      CREATE TABLE dream_realm_scores (id INTEGER PRIMARY KEY, member_id INTEGER, boss_id INTEGER, boss_name TEXT,
        scan_date TEXT, rank INTEGER, score TEXT, scanned_at TEXT);
      CREATE TABLE supreme_arena_rankings (member_id INTEGER, period_start TEXT, rank INTEGER, scanned_at TEXT,
        PRIMARY KEY (member_id, period_start));
      CREATE TABLE arena_rankings (member_id INTEGER PRIMARY KEY, rank INTEGER, scanned_at TEXT);
      CREATE TABLE honor_duel_rankings (member_id INTEGER PRIMARY KEY, rank INTEGER, scanned_at TEXT);
      CREATE TABLE arcane_lab_rankings (member_id INTEGER PRIMARY KEY, rank INTEGER, scanned_at TEXT);
      CREATE TABLE afk_stage_rankings (member_id INTEGER, season INTEGER, phase INTEGER, rank INTEGER, progress TEXT,
        scanned_at TEXT, PRIMARY KEY (member_id, season, phase));
      INSERT INTO warbands (id, name, sort_order) VALUES (1, 'RiffRaff', 1);
    `);
    const addMember = h.prepare('INSERT INTO members (id, ingame_name, discord_id, first_seen, notes, warband_id) VALUES (?, ?, ?, ?, ?, 1)');
    for (let i = 1; i <= 12; i++) addMember.run(i, `M${i}`, i === 1 ? '111' : null, '2026-01-01', 'leadership note');
    h.prepare("INSERT INTO members (id, ingame_name, active) VALUES (20, 'Gone', 0)").run();
    h.prepare("INSERT INTO members (id, ingame_name, pending) VALUES (21, 'Pending', 1)").run();
    h.exec(`
      INSERT INTO snapshots (id, scraped_at) VALUES (1, '2026-11-02T03:00:00'), (2, '2026-11-09T03:00:00'), (3, '2026-11-16T03:00:00');
    `);
    const snap = h.prepare('INSERT INTO member_snapshots (snapshot_id, member_id, last_active, combat_power_value, season_id) VALUES (?, ?, ?, ?, ?)');
    for (let i = 2; i <= 12; i++) snap.run(1, i, 'Online', i * 1000, 7);
    for (let i = 1; i <= 12; i++) snap.run(2, i, 'Online', i * 1000 + 100, 7);
    for (let i = 1; i <= 12; i++) snap.run(3, i, i === 1 ? '2h ago' : 'Online', i * 1000 + 300, 8);
    return h;
}

const mean = xs => xs.reduce((a, b) => a + b, 0) / xs.length;
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

test('top10Average averages the best ten', () => {
    assert.equal(top10Average(range(1, 12)), 7.5);
    assert.equal(top10Average(range(1, 12), { lowerIsBetter: true }), 5.5);
    assert.equal(top10Average([3, null, 5]), 4);
    assert.equal(top10Average([]), null);
    assert.equal(top10Average([null]), null);
});

test('memberPageData returns null for unknown, inactive and pending members', () => {
    const h = memDb();
    assert.equal(memberPageData(h, 999), null);
    assert.equal(memberPageData(h, 20), null);
    assert.equal(memberPageData(h, 21), null);
});

test('the power series lines up with every snapshot and carries the top-10 average', () => {
    const h = memDb();
    const d = memberPageData(h, 1);
    assert.deepEqual(d.power.labels, ['2026-11-02', '2026-11-09', '2026-11-16']);
    assert.deepEqual(d.power.member, [null, 1100, 1300]);
    assert.equal(d.power.top10[0], mean(range(3, 12).map(i => i * 1000)));
    assert.equal(d.power.top10[2], mean(range(3, 12).map(i => i * 1000 + 300)));
});

test('tiles show latest power, power rank, growth inside the season, last active and AFK without a reason', () => {
    const h = memDb();
    h.prepare("INSERT INTO member_afk (member_id, reason, return_date) VALUES (1, 'secret reason', '2026-12-30')").run();
    const d = memberPageData(h, 1);
    assert.equal(d.member.name, 'M1');
    assert.equal(d.member.warband, 'RiffRaff');
    assert.equal(d.member.linked, true);
    assert.equal(d.tiles.power, 1300);
    assert.equal(d.tiles.powerRank, 12);
    assert.equal(d.tiles.growth, 200);
    assert.equal(d.tiles.lastActive, '2h ago');
    assert.deepEqual(d.tiles.afk, { now: true, until: '2026-12-30' });
    const json = JSON.stringify(d);
    assert.doesNotMatch(json, /secret reason|leadership note|"reason"|"notes"/);
    assert.equal(memberPageData(h, 2).member.linked, false);
});

test('a member with no crests, damage or Dream Realm rows gets empty series, not errors', () => {
    const h = memDb();
    h.prepare("INSERT INTO guild_duel_rankings (member_id, period_start, crests) VALUES (2, '2026-11-09', 9000)").run();
    const d = memberPageData(h, 1);
    assert.deepEqual(d.crests, { labels: ['2026-11-09'], member: [null], top10: [9000] });
    assert.deepEqual(d.damage, { labels: [], member: [], top10: [] });
    assert.deepEqual(d.dreamRealm, []);
    assert.deepEqual(d.supremeArena, { labels: [], member: [], top10: [] });
    assert.deepEqual(d.rankings.arena, { rank: null, top10: null });
    assert.deepEqual(d.rankings.afkStages, []);
});

test('rank modes use the best (lowest) ten', () => {
    const h = memDb();
    const sa = h.prepare("INSERT INTO supreme_arena_rankings (member_id, period_start, rank) VALUES (?, '2026-11-10', ?)");
    for (let i = 1; i <= 12; i++) sa.run(i, i * 10);
    const ar = h.prepare('INSERT INTO arena_rankings (member_id, rank) VALUES (?, ?)');
    for (let i = 1; i <= 12; i++) ar.run(i, 13 - i);
    const d = memberPageData(h, 1);
    assert.deepEqual(d.supremeArena.member, [10]);
    assert.equal(d.supremeArena.top10[0], mean(range(1, 10).map(i => i * 10)));
    assert.deepEqual(d.rankings.arena, { rank: 12, top10: 5.5 });
});

test('Dream Realm gives one series per boss with the best ten ranks', () => {
    const h = memDb();
    h.exec("INSERT INTO dream_realm_bosses (id, name, sort_order) VALUES (1, 'Zeta', 2), (2, 'Alpha', 1)");
    const dr = h.prepare('INSERT INTO dream_realm_scores (member_id, boss_id, boss_name, scan_date, rank) VALUES (?, ?, ?, ?, ?)');
    for (let i = 1; i <= 12; i++) dr.run(i, 1, 'Zeta', '2026-11-10', i);
    dr.run(1, 2, 'Alpha', '2026-11-11', 4);
    const d = memberPageData(h, 1);
    assert.deepEqual(d.dreamRealm.map(b => b.boss), ['Alpha', 'Zeta']);
    assert.deepEqual(d.dreamRealm[1], { boss: 'Zeta', labels: ['2026-11-10'], member: [1], top10: [5.5] });
});

test('latestRankings reads each mode and the latest AFK Stages scan', () => {
    const h = memDb();
    h.exec(`
      INSERT INTO honor_duel_rankings (member_id, rank) VALUES (1, 7);
      INSERT INTO supreme_arena_rankings (member_id, period_start, rank, scanned_at) VALUES (1, '2026-11-03', 50, '2026-11-04'), (1, '2026-11-10', 40, '2026-11-11');
      INSERT INTO afk_stage_rankings (member_id, season, phase, rank, progress, scanned_at) VALUES
        (1, 7, 1, 30, '1200', '2026-10-01'), (1, 8, 1, 20, '1500', '2026-11-12'), (1, 8, 2, 25, '900', '2026-11-12');
    `);
    const r = latestRankings(h, 1);
    assert.equal(r.honor, 7);
    assert.equal(r.arena, null);
    assert.equal(r.supremeArena, 40);
    assert.deepEqual(r.afkStages, [{ phase: 1, progress: '1500', rank: 20 }, { phase: 2, progress: '900', rank: 25 }]);
});

test('seasonWindow is null for null, unknown and empty seasons', () => {
    const h = memDb();
    assert.equal(seasonWindow(h, null), null);
    assert.equal(seasonWindow(h, 99), null);
    assert.equal(seasonWindow(h, 'x'), null);

});

test('a season keeps only its snapshots, weeks and scan dates', () => {
    const h = memDb();
    h.exec(`
      INSERT INTO guild_duel_rankings (member_id, period_start, crests) VALUES (1, '2026-10-26', 5000), (1, '2026-11-09', 7000), (1, '2026-11-16', 8000);
      INSERT INTO dream_realm_bosses (id, name, sort_order) VALUES (1, 'Zeta', 1);
      INSERT INTO dream_realm_scores (member_id, boss_id, boss_name, scan_date, rank) VALUES (1, 1, 'Zeta', '2026-11-05', 3), (1, 1, 'Zeta', '2026-11-20', 2);
    `);
    const d = memberPageData(h, 1, { seasonId: 7 });
    assert.deepEqual(d.power.labels, ['2026-11-02', '2026-11-09']);
    assert.equal(d.tiles.growth, null);
    assert.deepEqual(d.crests.labels, ['2026-11-09']);
    assert.deepEqual(d.dreamRealm[0].labels, ['2026-11-05']);
    assert.equal(d.tiles.power, 1300);
});

test('a boss listed in two seasons is counted once per score', () => {
    const h = memDb();
    h.exec("INSERT INTO dream_realm_bosses (id, name, season, sort_order) VALUES (1, 'Zeta', 1, 5), (2, 'Zeta', 8, 1), (3, 'Alpha', 8, 2)");
    const dr = h.prepare('INSERT INTO dream_realm_scores (member_id, boss_id, boss_name, scan_date, rank) VALUES (?, ?, ?, ?, ?)');
    for (let i = 1; i <= 12; i++) dr.run(i, 2, 'Zeta', '2026-11-10', i);
    dr.run(1, 3, 'Alpha', '2026-11-11', 4);
    const d = memberPageData(h, 1);
    assert.deepEqual(d.dreamRealm.map(b => b.boss), ['Zeta', 'Alpha']);
    assert.deepEqual(d.dreamRealm[0].top10, [5.5]);
});

test('the newest season stays open and an older season runs up to the next one', () => {
    const h = memDb();
    assert.deepEqual(seasonWindow(h, 7), { from: '2026-11-02', to: '2026-11-15' });
    assert.deepEqual(seasonWindow(h, 8), { from: '2026-11-16', to: '9999-12-31' });
    h.exec("INSERT INTO dream_realm_bosses (id, name, sort_order) VALUES (1, 'Zeta', 1)");
    h.exec("INSERT INTO dream_realm_scores (member_id, boss_id, boss_name, scan_date, rank) VALUES (1, 1, 'Zeta', '2026-11-12', 3), (1, 1, 'Zeta', '2026-11-20', 2)");
    assert.deepEqual(memberPageData(h, 1, { seasonId: 7 }).dreamRealm[0].labels, ['2026-11-12']);
    assert.deepEqual(memberPageData(h, 1, { seasonId: 8 }).dreamRealm[0].labels, ['2026-11-20']);
});

test('the current top-10 average leaves out former and pending members', () => {
    const h = memDb();
    const ar = h.prepare('INSERT INTO arena_rankings (member_id, rank) VALUES (?, ?)');
    ar.run(20, 1);
    ar.run(21, 2);
    for (let i = 1; i <= 10; i++) ar.run(i, i + 10);
    assert.deepEqual(memberPageData(h, 1).rankings.arena, { rank: 11, top10: 15.5 });
});

test('the reply says which season was applied', () => {
    const h = memDb();
    assert.equal(memberPageData(h, 1, { seasonId: 8 }).season, 8);
    assert.equal(memberPageData(h, 1, { seasonId: 3 }).season, null);
    assert.equal(memberPageData(h, 1).season, null);
});

test('seasonsWithData lists only seasons that have snapshots', () => {
    assert.deepEqual([...seasonsWithData(memDb())].sort(), [7, 8]);
});

test('snapshot history lists each scan newest first with change, rank at that scan and last active', () => {
    const h = memDb();
    assert.deepEqual(memberPageData(h, 2).history, [
        { date: '2026-11-16', power: 2300, change: 200, rank: 11, lastActive: 'Online' },
        { date: '2026-11-09', power: 2100, change: 100, rank: 11, lastActive: 'Online' },
        { date: '2026-11-02', power: 2000, change: null, rank: 11, lastActive: 'Online' },
    ]);
});

test('snapshot history follows the season and gives a first scan no change', () => {
    const h = memDb();
    assert.deepEqual(memberPageData(h, 1, { seasonId: 7 }).history, [
        { date: '2026-11-09', power: 1100, change: null, rank: 12, lastActive: 'Online' },
    ]);
    assert.deepEqual(memberPageData(h, 1, { seasonId: 8 }).history.map(r => r.date), ['2026-11-16']);
});

test('tied power shares a rank, on the tile and in the history', () => {
    const h = memDb();
    h.prepare('UPDATE member_snapshots SET combat_power_value = 12300 WHERE snapshot_id = 3 AND member_id IN (11, 12)').run();
    const d = memberPageData(h, 11);
    assert.equal(d.tiles.powerRank, 1);
    assert.equal(d.history[0].rank, 1);
    assert.equal(memberPageData(h, 12).tiles.powerRank, 1);
});
