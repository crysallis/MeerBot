const DAY_MS = 86400000;

function parseUtcDate(str) {
    if (typeof str !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(str)) return null;
    const d = new Date(`${str}T00:00:00Z`);
    return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== str ? null : d;
}

function isoDate(d) {
    return d.toISOString().slice(0, 10);
}

function addDays(dateStr, n) {
    return isoDate(new Date(parseUtcDate(dateStr).getTime() + n * DAY_MS));
}

function weekStartOf(str) {
    const d = parseUtcDate(str);
    if (!d) return null;
    return isoDate(new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY_MS));
}

// Every AFK period as {memberId, startedAt, endedAt}: finished ones from history, plus current
// records running to the end of their return day (open-ended when there is no return date).
function loadAfkSpans(handle) {
    return [
        ...handle.prepare('SELECT member_id AS memberId, started_at AS startedAt, ended_at AS endedAt FROM member_afk_history').all(),
        ...handle.prepare(`
            SELECT member_id AS memberId, set_at AS startedAt,
                   CASE WHEN return_date IS NULL THEN NULL ELSE return_date || 'T23:59:59.999Z' END AS endedAt
            FROM member_afk
        `).all(),
    ];
}

// An AFK period touches a duel week when it started before the week ended and had not ended
// before the week began. AFK that began after the week does not count.
function spanOverlapsWeek(span, weekStart) {
    const start = Date.parse(`${weekStart}T00:00:00Z`);
    return Date.parse(span.startedAt) < start + 7 * DAY_MS && (span.endedAt == null || Date.parse(span.endedAt) >= start);
}

function afkMemberIdsForWeek(handle, weekStart, onlyMemberId = null) {
    const ids = new Set();
    for (const s of loadAfkSpans(handle)) {
        if (onlyMemberId != null && s.memberId !== onlyMemberId) continue;
        if (spanOverlapsWeek(s, weekStart)) ids.add(s.memberId);
    }
    return ids;
}

function isMemberAfkForWeek(handle, memberId, weekStart) {
    return afkMemberIdsForWeek(handle, weekStart, memberId).has(memberId);
}

module.exports = {
    parseUtcDate, isoDate, addDays, weekStartOf, loadAfkSpans, spanOverlapsWeek, afkMemberIdsForWeek, isMemberAfkForWeek,
};
