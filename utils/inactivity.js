const DAYS_AGO_RE = /^(\d+)d\s*ago$/i;

function inactivityDays(getConfig) {
	return Number(getConfig('INACTIVITY_DAYS', '3'));
}

// Active, non-AFK members from the latest snapshot whose last_active reads "Nd ago" with N at or past the
// threshold. Online / "Xm ago" / "Xh ago" never count. last_seen_approx passes through for the streak checks.
function loadInactiveRows(h, days) {
	const snapshot = h.prepare('SELECT id FROM snapshots ORDER BY id DESC LIMIT 1').get();
	if (!snapshot) return [];
	return h.prepare(`
		SELECT ms.member_id, ms.name, ms.last_active, ms.last_seen_approx, m.discord_id
		FROM member_snapshots ms
		LEFT JOIN members m ON m.id = ms.member_id
		LEFT JOIN member_afk afk ON afk.member_id = ms.member_id
		WHERE ms.snapshot_id = ?
		  AND m.active = 1
		  AND afk.member_id IS NULL
	`).all(snapshot.id)
		.map(r => {
			const m = r.last_active && r.last_active.match(DAYS_AGO_RE);
			return m ? { ...r, days_inactive: parseInt(m[1], 10) } : null;
		})
		.filter(r => r && r.days_inactive >= days);
}

module.exports = { inactivityDays, loadInactiveRows };
