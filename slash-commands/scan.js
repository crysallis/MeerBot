const { SlashCommandBuilder, EmbedBuilder, MessageFlags } = require("discord.js");
const { execFile, exec } = require("child_process");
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

function readScanOutput(stdout) {
	const lines = String(stdout ?? "").split("\n").map((l) => l.replace(/\r$/, ""));
	const after = (prefix) => lines.filter((l) => l.startsWith(prefix)).map((l) => l.slice(prefix.length).trim());
	return {
		lines,
		busy: after("SCAN_BUSY:")[0] ?? null,
		snapshotSaved: lines.some((l) => l.includes("Saved to DB as snapshot")),
		done: lines.find((l) => l.includes("Done.")) ?? lines.find((l) => l.includes("Saved to DB as snapshot")) ?? null,
		aborted: after("MODE_ABORTED:"),
		logFile: after("LOG_FILE:")[0] ?? null,
		reviewNames: [...new Set(after("REVIEW_NAMES:").flatMap((l) => l.split(",")).map((n) => n.trim()).filter(Boolean))],
		modeResults: lines.filter((l) => MODE_OUTPUT_RE.test(l)).map((l) => l.trim()),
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

function scanOutcome(out, error) {
	if (out.busy) return "busy";
	if (!out.snapshotSaved) return "failed";
	return error ? "partial" : "complete";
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
			.setDescription("Trigger a guild member scan (requires game open on BlueStacks)");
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
		const modeList = modeFlags.length ? ` + ${modeFlags.map((f) => f.slice(2)).join(", ")}` : "";
		await interaction.reply(`⏳ Scan started (guild${modeList}) · results will be posted here when done.`);

		await new Promise((resolve) => {
			exec("adb devices", (_err, stdout) => {
				if (stdout && stdout.includes("127.0.0.1:5555\tdevice")) return resolve();
				exec("adb connect 127.0.0.1:5555", resolve);
			});
		});

		const channel = interaction.channel;
		execFile(PYTHON, [SCAN_SCRIPT(), "--guild", ...modeFlags], { cwd: require("path").dirname(SCAN_SCRIPT()) }, async (error, stdout) => {
			let out;
			let outcome;
			try {
				out = readScanOutput(stdout);
				outcome = scanOutcome(out, error);
				if (outcome === "busy") {
					return await channel.send(`⏳ A scan is already running (${out.busy}) · this one did not start.`);
				}
				if (outcome === "failed") {
					console.error("Scan error:", error);
					return await channel.send(failureReport(out, error));
				}
				if (outcome === "partial") console.error("Scan ended early after saving the snapshot:", error.message);

				for (const part of scanReport(out, outcome === "partial")) await channel.send(part);

				// Clashfronts unresolved names are higher-stakes than other modes: a
				// dropped/unmatched signup means /clashfronts remind could publicly
				// ping someone who already signed up. Ping crysallis directly rather
				// than relying on the general reviewNames note above.
				if (out.reviewNames.length && modeFlags.includes("--clashfronts")) {
					const reviewerId = getReviewerDiscordId();
					if (reviewerId) {
						await channel.send(
							`<@${reviewerId}> ⚠️ Clashfronts scan had unresolved names (see above) · review before running \`/clashfronts remind\` to avoid pinging someone who already signed up.`
						);
					}
				}
			} catch (err) {
				console.error("[Scan] Reporting the scan failed:", err);
			}
			if (outcome === "partial" || outcome === "complete") await runPostScanSteps(interaction.client, channel);
		});
	},
};

module.exports.MODE_OUTPUT_RE = MODE_OUTPUT_RE;
module.exports.MODE_FLAGS = MODE_FLAGS;
module.exports.resolveModeFlags = resolveModeFlags;
module.exports.readScanOutput = readScanOutput;
module.exports.scanReport = scanReport;
module.exports.scanOutcome = scanOutcome;
module.exports.failureReport = failureReport;
module.exports.clashfrontsReviewPing = clashfrontsReviewPing;
module.exports.runPostScanSteps = runPostScanSteps;
module.exports.getReviewerDiscordId = getReviewerDiscordId;
module.exports.modeOptionName = modeOptionName;
