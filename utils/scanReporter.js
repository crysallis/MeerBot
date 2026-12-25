const runs = require('./scanRuns');

const POLL_MS = 30_000;
const CHANNEL_RETRY_MS = 10 * 60000;
let polling = false;

function isAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return err.code === 'EPERM';
	}
}

function jsonList(text) {
	try {
		const v = JSON.parse(text);
		return Array.isArray(v) ? v : [];
	} catch {
		return [];
	}
}

function lostMessage(row) {
	const log = row.log_file ? `\nLog: \`logs/${row.log_file}\`` : '';
	return `⚠️ The scan ${row.error || 'stopped without finishing'} · its results and follow-ups were not reported.${log}`;
}

function messagesFor(row, reviewerId) {
	const scan = require('../slash-commands/scan');
	const out = runs.rowToReport(row);
	if (row.status === 'busy') return [`⏳ A scan is already running (${out.busy}) · this one did not start.`];
	if (row.status === 'lost') return [lostMessage(row)];
	if (row.status === 'failed') return [scan.failureReport(out, out.error ? { message: out.error } : null)];
	const parts = scan.scanReport(out, row.status === 'partial');
	const ping = scan.clashfrontsReviewPing(out.reviewNames, jsonList(row.modes), reviewerId);
	return ping ? [...parts, ping] : parts;
}

async function reportRun(row, { h, client, postScan, now = new Date(), reviewerId }) {
	const channel = await client.channels.fetch(row.channel_id).catch((err) => {
		console.error(`[ScanReporter] Channel ${row.channel_id} unavailable for run ${row.id}:`, err.message);
		return null;
	});
	if (!channel && now.getTime() - runs.parseUtc(row.ended_at).getTime() < CHANNEL_RETRY_MS) return 'retry';
	if (!runs.claimRun(h, row.id, now)) return 'skipped';
	if (channel) {
		for (const msg of messagesFor(row, reviewerId)) {
			try {
				await channel.send(msg);
			} catch (err) {
				console.error(`[ScanReporter] Posting run ${row.id} failed:`, err.message);
			}
		}
	}
	if (row.snapshot_id != null && (row.status === 'partial' || row.status === 'complete')) {
		await postScan(client, channel);
	}
	return 'reported';
}

async function pollScanRuns({ h, client, postScan, now = new Date(), isAlive: alive = isAlive, reviewerId }) {
	for (const row of runs.staleRuns(h, { now, isAlive: alive })) {
		runs.markLost(h, row.id, now, row.status === 'launching' ? 'never started' : 'stopped without finishing');
	}
	let reported = 0;
	for (const row of runs.finishedUnreported(h)) {
		if (await reportRun(row, { h, client, postScan, now, reviewerId }) === 'reported') reported++;
	}
	return reported;
}

function startScanReporter(client) {
	const db = require('./db');
	const scan = require('../slash-commands/scan');
	const tick = async () => {
		if (polling) return;
		polling = true;
		try {
			await pollScanRuns({ h: db, client, postScan: scan.runPostScanSteps, reviewerId: scan.getReviewerDiscordId() });
		} catch (err) {
			console.error('[ScanReporter] Poll failed:', err);
		} finally {
			polling = false;
		}
	};
	tick();
	return setInterval(tick, POLL_MS);
}

module.exports = { isAlive, reportRun, pollScanRuns, startScanReporter };
