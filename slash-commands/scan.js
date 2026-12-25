const { SlashCommandBuilder, EmbedBuilder, MessageFlags } = require("discord.js");
const { spawn, exec } = require("child_process");
const path = require("path");
const scanRuns = require("../utils/scanRuns");
const db = require("../utils/db");
const { pickColor } = require("../utils/colors");
const { enforce, enforcePermissions } = require("../utils/permissions");
const botConfig = require("../utils/botConfig");
const { CHECKIN_MESSAGE, CHECKIN_REACTIONS } = require("../utils/checkinContent");
const warnings = require("../utils/warnings");
const { buildPagedEmbeds, plural, chunkLines } = require("../utils/discordText");
const { inactivityDays, loadInactiveRows } = require("../utils/inactivity");

const PYTHON = process.env.SCRAPER_PYTHON || "python";
const SCAN_SCRIPT = () => process.env.SCRAPER_SCRIPT;

const MODE_FLAGS = {
	SCAN_DREAM_REALM: "--dream-realm",
	SCAN_AFK_STAGES: "--afk-stages",
	SCAN_ARENA: "--arena",
	SCAN_SUPREME_ARENA: "--supreme-arena",
	SCAN_HONOR_DUEL: "--honor-duel",
	SCAN_ARCANE_LAB: "--arcane-lab",
	SCAN_CLASHFRONTS: "--clashfronts",
	SCAN_GUILD_DUEL: "--guild-duel",
	SCAN_GUILD_DUEL_DAMAGE: "--guild-duel-damage",
	SCAN_HORN_RALLY: "--horn-rally",
};

const MESSAGE_MAX = 2000;

const MODE_OUTPUT_RE = /^(DREAM_REALM|AFK_STAGES|ARENA|SUPREME_ARENA|HONOR_DUEL|ARCANE_LAB|CLASHFRONTS|GUILD_DUEL|GUILD_DUEL_DAMAGE|HORN_RALLY|MODE_FAILED):/;

const modeOptionName = (flag) => flag.slice(2).replace(/-/g, "_");

function resolveModeFlags(getConfig, picks = {}) {
	return Object.entries(MODE_FLAGS)
		.filter(([key, flag]) => picks[modeOptionName(flag)] ?? getConfig(key) === "true")
		.map(([, flag]) => flag);
}

function scanArgs({ script, guild, modeFlags, runId }) {
	return [script, ...(guild ? ["--guild"] : []), ...modeFlags, "--run-id", String(runId)];
}

function nothingToRun(guild, modeFlags) {
	return guild === false && modeFlags.length === 0;
}

function launchSpec(python, args, cwd) {
	return {
		file: "cmd.exe",
		args: ["/d", "/c", "start", '""', "/b", python, ...args],
		options: { cwd, detached: true, stdio: "ignore", windowsHide: true },
	};
}

function getReviewerDiscordId() {
	const row = db.prepare("SELECT discord_id FROM members WHERE id = 6").get();
	return row?.discord_id ?? null;
}

function recordOfflineWarnings(days) {
	try {
		const created = warnings.recordOfflineWarnings(db, loadInactiveRows(db, days), { thresholdDays: days, now: new Date() });
		if (created) console.log(`[Warnings] Logged ${created} offline warning(s).`);
	} catch (err) {
		console.error('[Warnings] recordOfflineWarnings failed:', err.message);
	}
}

async function postInactivityAlert(client, days) {
	const INACTIVITY_CHANNEL = botConfig.get('INACTIVITY_ALERT_CHANNEL_ID');
	if (!INACTIVITY_CHANNEL) return;

	const inactive = loadInactiveRows(db, days).sort((a, b) => b.days_inactive - a.days_inactive);

	if (inactive.length === 0) return;

	const lines = inactive.map((r) => {
		const who = r.discord_id ? `<@${r.discord_id}>` : `**${r.name}**`;
		return `· ${who} · last active ${r.last_active}`;
	});

	const channel = await client.channels.fetch(INACTIVITY_CHANNEL).catch(() => null);
	if (!channel) return;

	await channel.send({
		embeds: buildPagedEmbeds({
			title: `⚠️ ${plural(inactive.length, "member")} inactive ${days}+ days`,
			lines,
			footer: "AF AFK members are excluded · see a guild leader to set an /afk exemption",
		}),
	});
}

async function sendInactivityCheckins(client, days) {
	const RELAY_CHANNEL = botConfig.get('CHECKIN_RELAY_CHANNEL_ID');

	let eligible = db.getMembersEligibleForCheckin(days + 1);

	// Rollout safety gate: while this feature is being verified live, set
	// CHECKIN_TEST_MODE_DISCORD_ID (admin panel) to restrict every check-in
	// to ONLY that one Discord account, regardless of who's actually
	// eligible -- this is unsolicited DMs to real members with no private
	// preview equivalent (unlike a channel post you can check in bot-chatter
	// first), so real eligibility stays disabled until this is cleared.
	const testModeId = botConfig.get('CHECKIN_TEST_MODE_DISCORD_ID');
	if (testModeId) {
		eligible = eligible.filter(m => m.discord_id === testModeId);
		console.log(`[Checkin] TEST MODE active -- only DMing discord_id ${testModeId} (${eligible.length} match(es) in eligible list).`);
	}

	if (eligible.length === 0) return;

	const relayChannel = RELAY_CHANNEL
		? await client.channels.fetch(RELAY_CHANNEL).catch(() => null)
		: null;

	for (const member of eligible) {
		if (!member.discord_id) continue; // no way to DM an unlinked member

		try {
			const user = await client.users.fetch(member.discord_id);
			const dmMessage = await user.send(CHECKIN_MESSAGE);
			for (const emoji of Object.keys(CHECKIN_REACTIONS)) {
				await dmMessage.react(emoji).catch(() => {});
			}
			db.createCheckinDm({
				memberId: member.id,
				discordId: member.discord_id,
				dmMessageId: dmMessage.id,
				sentAt: new Date().toISOString(),
				daysInactiveAtSend: member.days_inactive,
				status: 'pending',
			});
		} catch (err) {
			console.error(`Check-in DM failed for ${member.ingame_name}:`, err.message);
			db.createCheckinDm({
				memberId: member.id,
				discordId: member.discord_id,
				dmMessageId: null,
				sentAt: new Date().toISOString(),
				daysInactiveAtSend: member.days_inactive,
				status: 'dm_failed',
			});
			if (relayChannel) {
				await relayChannel.send({
					embeds: [
						new EmbedBuilder()
							.setTitle(`⚠️ Couldn't reach ${member.ingame_name} for a check-in`)
							.setDescription("DMs may be closed... consider reaching out another way.")
							.setColor(pickColor())
							.setFooter({ text: `Inactive ${member.days_inactive}+ days` }),
					],
				}).catch(() => {});
			}
		}
	}
}

async function runPostScanSteps(client, channel) {
	try {
		const days = inactivityDays(botConfig.get);
		recordOfflineWarnings(days);
		await postInactivityAlert(client, days);
		try {
			const returned = db.markReturnedCheckins();
			if (returned) console.log(`[Checkin] Marked ${returned} pending check-in(s) as returned (member seen active again).`);
		} catch (err) {
			console.error('[Checkin] markReturnedCheckins failed:', err.message);
		}
		await sendInactivityCheckins(client, days);
	} catch (err) {
		console.error('[Scan] Post-scan steps failed:', err);
		await channel?.send(`⚠️ The scan saved, but the follow-ups (warnings, inactivity alert, check-ins) hit an error: ${String(err.message).slice(0, 300)}`).catch(() => {});
	}
}

function scanReport(out, failed) {
	const saved = out.snapshotSaved === false ? "some modes saved" : "the member snapshot saved";
	const lines = failed
		? [out.aborted.length
			? `⚠️ Scan partly done · ${saved}, then a mode got stuck.`
			: `⚠️ Scan partly done · ${saved}, then the scan stopped early.`]
		: ["✅ Scan complete!", out.done || (out.snapshotSaved === false ? null : "Snapshot saved.")].filter(Boolean);
	if (failed && out.done) lines.push(out.done);
	lines.push(...out.modeResults.map((l) => `· ${l}`));
	if (failed && out.aborted.length) lines.push(`· Stopped: ${out.aborted.join("; ")} · the modes after it did not run.`);
	if (out.reviewNames.length) {
		lines.push("", "⚠️ **Name review needed** · these were saved as-is (ambiguous OCR characters, no history match):",
			`\`${out.reviewNames.join(", ")}\``, "Use `/rename` to correct if any look wrong.");
	}
	if (failed && out.logFile) lines.push(`Log: \`logs/${out.logFile}\``);
	return chunkLines(lines, MESSAGE_MAX);
}

function clashfrontsReviewPing(reviewNames, modes, reviewerId) {
	if (!reviewNames.length || !reviewerId || !modes.includes("clashfronts")) return null;
	return `<@${reviewerId}> ⚠️ Clashfronts scan had unresolved names (see above) · review before running \`/clashfronts remind\` to avoid pinging someone who already signed up.`;
}

function failureReport(out, error) {
	const head = `❌ Scan failed:\n\`\`\`${String(error?.message ?? "no snapshot saved").slice(0, 500)}\`\`\``;
	const logNote = out.logFile ? `\nLog: \`logs/${out.logFile}\`` : "";
	const room = MESSAGE_MAX - head.length - logNote.length - "\n\nLast output before failure:\n``````".length;
	const tail = out.lines.filter(Boolean).slice(-15).join("\n").slice(-Math.max(0, room));
	const tailBlock = tail ? `\n\nLast output before failure:\n\`\`\`${tail}\`\`\`` : "";
	return head + tailBlock + logNote;
}

module.exports = {
	data: (() => {
		const cmd = new SlashCommandBuilder()
			.setName("scan")
			.setDescription("Trigger a guild member scan (requires game open on BlueStacks)")
			.addBooleanOption((o) => o
				.setName("guild")
				.setDescription("Roster scan: false skips it this run (default: on)")
				.setRequired(false));
		for (const [key, flag] of Object.entries(MODE_FLAGS)) {
			const label = (botConfig.CONFIG_META[key]?.label ?? key).replace(/\s+Scan$/i, "");
			cmd.addBooleanOption((o) => o
				.setName(modeOptionName(flag))
				.setDescription(`${label}: true to include, false to skip this run (default: admin Scan Modes)`.slice(0, 100))
				.setRequired(false));
		}
		return cmd;
	})(),

	async execute(interaction) {
		if (!(await enforcePermissions(interaction, 'scan', null))) return;
		if (!(await enforce(interaction, "scanUser"))) return;
		if (!SCAN_SCRIPT()) {
			return interaction.reply({
				content: "❌ `SCRAPER_SCRIPT` not set in `.env`.",
				flags: MessageFlags.Ephemeral,
			});
		}

		const picks = Object.fromEntries(Object.values(MODE_FLAGS).map((flag) => {
			const name = modeOptionName(flag);
			return [name, interaction.options.getBoolean(name)];
		}));
		const modeFlags = resolveModeFlags(botConfig.get, picks);
		const guild = interaction.options.getBoolean("guild") ?? true;
		if (nothingToRun(guild, modeFlags)) {
			return interaction.reply({
				content: "Nothing to run · the roster scan is off and no scan modes are on. Turn a mode on for this run (e.g. `horn_rally:true`).",
				flags: MessageFlags.Ephemeral,
			});
		}
		const names = [...(guild ? ["guild"] : []), ...modeFlags.map((f) => f.slice(2))];
		await interaction.reply(`⏳ Scan started (${names.join(", ")}) · results will be posted here when done.`);

		await new Promise((resolve) => {
			exec("adb devices", (_err, stdout) => {
				if (stdout && stdout.includes("127.0.0.1:5555\tdevice")) return resolve();
				exec("adb connect 127.0.0.1:5555", resolve);
			});
		});

		const runId = scanRuns.createDiscordRun(db, {
			channelId: interaction.channelId,
			requestedBy: interaction.user.id,
			modes: names.map((n) => n.replace(/-/g, "_")),
		});
		const spec = launchSpec(PYTHON, scanArgs({ script: SCAN_SCRIPT(), guild, modeFlags, runId }), path.dirname(SCAN_SCRIPT()));
		try {
			const child = spawn(spec.file, spec.args, spec.options);
			child.on("error", (err) => {
				console.error("[Scan] Launch failed:", err);
				scanRuns.markLost(db, runId, new Date(), `could not start (${err.message})`);
			});
			child.unref();
		} catch (err) {
			console.error("[Scan] Launch failed:", err);
			scanRuns.markLost(db, runId, new Date(), `could not start (${err.message})`);
		}
	},
};

module.exports.MODE_OUTPUT_RE = MODE_OUTPUT_RE;
module.exports.MODE_FLAGS = MODE_FLAGS;
module.exports.resolveModeFlags = resolveModeFlags;
module.exports.scanReport = scanReport;
module.exports.failureReport = failureReport;
module.exports.clashfrontsReviewPing = clashfrontsReviewPing;
module.exports.runPostScanSteps = runPostScanSteps;
module.exports.getReviewerDiscordId = getReviewerDiscordId;
module.exports.modeOptionName = modeOptionName;
module.exports.scanArgs = scanArgs;
module.exports.nothingToRun = nothingToRun;
module.exports.launchSpec = launchSpec;
