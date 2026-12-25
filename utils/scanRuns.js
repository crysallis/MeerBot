const LAUNCH_TIMEOUT_MS = 5 * 60000;
const RUNNING_GRACE_MS = 2 * 60000;
const RUNNING_CEILING_MS = 3 * 3600000;

function parseUtc(text) {
	const s = String(text ?? '');
	return new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`);
}

function ensureScanRunsSchema(h) {
	h.exec(`
		CREATE TABLE IF NOT EXISTS scan_runs (
			id              INTEGER PRIMARY KEY AUTOINCREMENT,
			run_started_at  TEXT NOT NULL,
			ended_at        TEXT,
			pid             INTEGER,
			origin          TEXT NOT NULL,
			channel_id      TEXT,
			requested_by    TEXT,
			modes           TEXT NOT NULL DEFAULT '[]',
			status          TEXT NOT NULL,
			exit_code       INTEGER,
			snapshot_id     INTEGER,
			member_count    INTEGER,
			review_names    TEXT NOT NULL DEFAULT '[]',
			mode_results    TEXT NOT NULL DEFAULT '[]',
			modes_finished  INTEGER NOT NULL DEFAULT 0,
			aborted         TEXT,
			error           TEXT,
			output_tail     TEXT,
			log_file        TEXT,
			reported_at     TEXT
		);
		CREATE INDEX IF NOT EXISTS idx_scan_runs_unreported ON scan_runs (origin, reported_at);
	`);
}

function createDiscordRun(h, { channelId, requestedBy, modes, now = new Date() }) {
	return Number(h.prepare(`
		INSERT INTO scan_runs (run_started_at, origin, channel_id, requested_by, modes, status)
		VALUES (?, 'discord', ?, ?, ?, 'launching')
	`).run(now.toISOString(), channelId, requestedBy, JSON.stringify(modes)).lastInsertRowid);
}

function finishedUnreported(h) {
	return h.prepare(`
		SELECT * FROM scan_runs
		WHERE origin = 'discord' AND ended_at IS NOT NULL AND reported_at IS NULL
		ORDER BY id
	`).all();
}

function claimRun(h, id, now = new Date()) {
	return h.prepare('UPDATE scan_runs SET reported_at = ? WHERE id = ? AND reported_at IS NULL')
		.run(now.toISOString(), id).changes === 1;
}

function staleRuns(h, { now = new Date(), isAlive }) {
	const rows = h.prepare(`
		SELECT * FROM scan_runs
		WHERE origin = 'discord' AND ended_at IS NULL AND reported_at IS NULL AND status IN ('launching', 'running')
		ORDER BY id
	`).all();
	return rows.filter((r) => {
		const age = now.getTime() - parseUtc(r.run_started_at).getTime();
		if (r.status === 'launching') return age > LAUNCH_TIMEOUT_MS;
		if (age > RUNNING_CEILING_MS) return true;
		return age > RUNNING_GRACE_MS && !(r.pid && isAlive(r.pid));
	});
}

function markLost(h, id, now, reason) {
	h.prepare(`UPDATE scan_runs SET status = 'lost', ended_at = ?, error = ? WHERE id = ? AND ended_at IS NULL`)
		.run(now.toISOString(), reason, id);
}

function jsonList(text) {
	try {
		const v = JSON.parse(text);
		return Array.isArray(v) ? v : [];
	} catch {
		return [];
	}
}

function rowToReport(row) {
	return {
		busy: row.status === 'busy' ? (row.error || 'another scan is running') : null,
		snapshotSaved: row.snapshot_id != null,
		done: row.member_count != null ? `Done. Captured ${row.member_count} members.` : null,
		aborted: row.aborted ? [row.aborted] : [],
		logFile: row.log_file ?? null,
		reviewNames: jsonList(row.review_names),
		modeResults: jsonList(row.mode_results),
		lines: String(row.output_tail ?? '').split('\n').filter(Boolean),
		error: row.error ?? null,
	};
}

module.exports = { parseUtc, ensureScanRunsSchema, createDiscordRun, finishedUnreported, claimRun, staleRuns, markLost, rowToReport };
