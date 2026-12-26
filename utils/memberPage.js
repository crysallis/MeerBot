const { weekStartOf } = require('./duelWeeks');

function top10Average(values, { lowerIsBetter = false } = {}) {
    const nums = values.filter(v => typeof v === 'number' && Number.isFinite(v));
    if (!nums.length) return null;
    nums.sort((a, b) => (lowerIsBetter ? a - b : b - a));
    const best = nums.slice(0, 10);
    return best.reduce((a, b) => a + b, 0) / best.length;
}

function seasonWindow(h, seasonId) {
    if (!Number.isInteger(seasonId)) return null;
    const row = h.prepare(`
        SELECT MIN(s.scraped_at) AS first FROM snapshots s
        WHERE s.id IN (SELECT snapshot_id FROM member_snapshots WHERE season_id = ?)
    `).get(seasonId);
    if (!row?.first) return null;
    const next = h.prepare(`
        SELECT MIN(s.scraped_at) AS first FROM snapshots s
        JOIN member_snapshots ms ON ms.snapshot_id = s.id
        WHERE ms.season_id <> ? GROUP BY ms.season_id HAVING MIN(s.scraped_at) > ?
        ORDER BY first LIMIT 1
    `).get(seasonId, row.first);
    const to = next ? new Date(Date.parse(next.first.slice(0, 10) + 'T00:00:00Z') - 864e5).toISOString().slice(0, 10) : '9999-12-31';
    return { from: row.first.slice(0, 10), to };
}

function latestRankings(h, memberId) {
    const rank = sql => h.prepare(sql).get(memberId)?.rank ?? null;
    return {
        arena: rank('SELECT rank FROM arena_rankings WHERE member_id = ? ORDER BY scanned_at DESC LIMIT 1'),
        honor: rank('SELECT rank FROM honor_duel_rankings WHERE member_id = ? ORDER BY scanned_at DESC LIMIT 1'),
        lab: rank('SELECT rank FROM arcane_lab_rankings WHERE member_id = ? ORDER BY scanned_at DESC LIMIT 1'),
        supremeArena: rank('SELECT rank FROM supreme_arena_rankings WHERE member_id = ? ORDER BY scanned_at DESC LIMIT 1'),
        afkStages: h.prepare(`
            SELECT phase, progress, rank FROM afk_stage_rankings
            WHERE member_id = ? AND scanned_at = (SELECT MAX(scanned_at) FROM afk_stage_rankings WHERE member_id = ?)
            ORDER BY phase
        `).all(memberId, memberId),
    };
}

// rows: [{ key, member_id, value }] already filtered and ordered by key.
function seriesFrom(rows, memberId, lowerIsBetter = false) {
    const byKey = new Map();
    for (const r of rows) {
        if (!byKey.has(r.key)) byKey.set(r.key, { values: [], mine: null });
        const slot = byKey.get(r.key);
        slot.values.push(r.value);
        if (r.member_id === memberId) slot.mine = r.value;
    }
    const labels = [...byKey.keys()];
    return {
        labels,
        member: labels.map(k => byKey.get(k).mine),
        top10: labels.map(k => top10Average(byKey.get(k).values, { lowerIsBetter })),
    };
}

function weekRange(win) {
    return win ? [weekStartOf(win.from), win.to] : ['0000-00-00', '9999-99-99'];
}

function dateRange(win) {
    return win ? [win.from, win.to] : ['0000-00-00', '9999-99-99'];
}

function powerSeries(h, memberId, seasonId) {
    const filter = Number.isInteger(seasonId) ? 'WHERE ms.snapshot_id IN (SELECT snapshot_id FROM member_snapshots WHERE season_id = ?)' : '';
    const rows = h.prepare(`
        SELECT s.id AS snap, substr(s.scraped_at, 1, 10) AS label, ms.member_id, ms.combat_power_value AS value
        FROM member_snapshots ms JOIN snapshots s ON s.id = ms.snapshot_id
        ${filter}
        ORDER BY s.scraped_at, s.id
    `).all(...(filter ? [seasonId] : []));
    const series = seriesFrom(rows.map(r => ({ key: r.snap, member_id: r.member_id, value: r.value })), memberId);
    const labelOf = new Map(rows.map(r => [r.snap, r.label]));
    return { ...series, labels: series.labels.map(k => labelOf.get(k)) };
}

function snapshotHistory(h, memberId, seasonId) {
    const filter = Number.isInteger(seasonId) ? 'AND ms.snapshot_id IN (SELECT snapshot_id FROM member_snapshots WHERE season_id = ?)' : '';
    const rows = h.prepare(`
        SELECT substr(s.scraped_at, 1, 10) AS date, ms.combat_power_value AS power, ms.last_active AS lastActive,
               CASE WHEN ms.combat_power_value IS NULL THEN NULL ELSE 1 + (
                   SELECT COUNT(*) FROM member_snapshots o
                   WHERE o.snapshot_id = ms.snapshot_id AND o.combat_power_value > ms.combat_power_value
               ) END AS rank
        FROM member_snapshots ms JOIN snapshots s ON s.id = ms.snapshot_id
        WHERE ms.member_id = ? ${filter}
        ORDER BY s.scraped_at DESC, s.id DESC
    `).all(memberId, ...(filter ? [seasonId] : []));
    return rows.map((r, i) => {
        const older = rows[i + 1];
        const change = older && r.power != null && older.power != null ? r.power - older.power : null;
        return { date: r.date, power: r.power, change, rank: r.rank, lastActive: r.lastActive ?? null };
    });
}

function duelSeries(h, memberId, column, win) {
    const where = column === 'crests' ? 'crests IS NOT NULL' : 'damage > 0';
    const rows = h.prepare(`
        SELECT period_start AS key, member_id, ${column} AS value FROM guild_duel_rankings
        WHERE ${where} AND period_start BETWEEN ? AND ?
        ORDER BY period_start
    `).all(...weekRange(win));
    return seriesFrom(rows, memberId);
}

function supremeArenaSeries(h, memberId, win) {
    const rows = h.prepare(`
        SELECT period_start AS key, member_id, rank AS value FROM supreme_arena_rankings
        WHERE rank IS NOT NULL AND period_start BETWEEN ? AND ?
        ORDER BY period_start
    `).all(...weekRange(win));
    return seriesFrom(rows, memberId, true);
}

function dreamRealmSeries(h, memberId, win) {
    const rows = h.prepare(`
        SELECT ds.boss_name, ds.scan_date AS key, ds.member_id, ds.rank AS value
        FROM dream_realm_scores ds
        WHERE ds.rank IS NOT NULL AND ds.scan_date BETWEEN ? AND ?
        ORDER BY COALESCE((SELECT MIN(b.sort_order) FROM dream_realm_bosses b WHERE b.name = ds.boss_name), 999), ds.boss_name, ds.scan_date
    `).all(...dateRange(win));
    const bosses = [...new Set(rows.map(r => r.boss_name))];
    return bosses.map(boss => ({ boss, ...seriesFrom(rows.filter(r => r.boss_name === boss), memberId, true) }));
}

function rankWithTop10(h, table, rank) {
    const all = h.prepare(`
        SELECT t.rank FROM ${table} t JOIN members m ON m.id = t.member_id
        WHERE t.rank IS NOT NULL AND m.active = 1 AND m.pending = 0
    `).all().map(r => r.rank);
    return { rank, top10: top10Average(all, { lowerIsBetter: true }) };
}

function memberPageData(h, memberId, { seasonId = null } = {}) {
    const m = h.prepare(`
        SELECT m.id, m.ingame_name, m.discord_id, m.first_seen, w.name AS warband
        FROM members m LEFT JOIN warbands w ON w.id = m.warband_id
        WHERE m.id = ? AND m.active = 1 AND m.pending = 0
    `).get(memberId);
    if (!m) return null;

    const win = seasonWindow(h, seasonId);
    const season = win ? seasonId : null;
    const latestSnap = h.prepare('SELECT MAX(id) AS id FROM snapshots').get()?.id ?? null;
    const latest = h.prepare(`
        SELECT ms.combat_power_value AS power, ms.last_active FROM member_snapshots ms
        JOIN snapshots s ON s.id = ms.snapshot_id
        WHERE ms.member_id = ? ORDER BY s.scraped_at DESC, s.id DESC LIMIT 1
    `).get(m.id);
    const powerRank = h.prepare(`
        SELECT 1 + (
            SELECT COUNT(*) FROM member_snapshots o JOIN members om ON om.id = o.member_id
            WHERE o.snapshot_id = ms.snapshot_id AND om.active = 1 AND om.pending = 0
              AND o.combat_power_value > ms.combat_power_value
        ) AS rank
        FROM member_snapshots ms
        WHERE ms.snapshot_id = ? AND ms.member_id = ? AND ms.combat_power_value IS NOT NULL
    `).get(latestSnap, m.id)?.rank ?? null;
    const afk = h.prepare('SELECT return_date FROM member_afk WHERE member_id = ?').get(m.id);

    const power = powerSeries(h, m.id, season);
    const owned = power.member.filter(v => v != null);
    const rankings = latestRankings(h, m.id);

    return {
        season,
        member: { id: m.id, name: m.ingame_name, warband: m.warband ?? null, linked: !!m.discord_id, firstSeen: m.first_seen?.slice(0, 10) ?? null },
        tiles: {
            power: latest?.power ?? null,
            powerRank,
            growth: owned.length >= 2 ? owned.at(-1) - owned[0] : null,
            lastActive: latest?.last_active ?? null,
            afk: { now: !!afk, until: afk?.return_date ?? null },
        },
        power,
        crests: duelSeries(h, m.id, 'crests', win),
        damage: duelSeries(h, m.id, 'damage', win),
        supremeArena: supremeArenaSeries(h, m.id, win),
        dreamRealm: dreamRealmSeries(h, m.id, win),
        history: snapshotHistory(h, m.id, season),
        rankings: {
            arena: rankWithTop10(h, 'arena_rankings', rankings.arena),
            honor: rankWithTop10(h, 'honor_duel_rankings', rankings.honor),
            lab: rankWithTop10(h, 'arcane_lab_rankings', rankings.lab),
            afkStages: rankings.afkStages,
        },
    };
}

function seasonsWithData(h) {
    return new Set(h.prepare('SELECT DISTINCT season_id FROM member_snapshots WHERE season_id IS NOT NULL').all().map(r => r.season_id));
}

module.exports = { top10Average, seasonWindow, latestRankings, memberPageData, seasonsWithData };
