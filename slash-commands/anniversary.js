const { SlashCommandBuilder, EmbedBuilder, MessageFlags } = require('discord.js');
const db = require('../utils/db');
const { milestoneFor } = require('../utils/handlers/anniversaryCheck');
const { pickColor } = require('../utils/colors');
const { enforcePermissions } = require('../utils/permissions');
const { parseUtcDate } = require('../utils/duelWeeks');

/**
 * Returns the next upcoming milestone for a member, or null if first_seen
 * is invalid. Considers 1/3/6 month milestones (only if still in the future)
 * and the next yearly anniversary, picking whichever comes soonest.
 */
function nextAnniversary(firstSeenIso, fromDate) {
    const from = new Date(firstSeenIso);
    if (isNaN(from)) return null;

    const candidates = [];

    for (const months of [1, 3, 6]) {
        const targetMonth = (from.getUTCMonth() + months) % 12;
        const targetYear = from.getUTCFullYear() + Math.floor((from.getUTCMonth() + months) / 12);
        const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
        const targetDay = Math.min(from.getUTCDate(), lastDay);
        const date = new Date(Date.UTC(targetYear, targetMonth, targetDay));
        if (date >= fromDate) candidates.push({ date, label: `${months} month${months > 1 ? 's' : ''}` });
    }

    for (let yearsAhead = 1; yearsAhead <= 100; yearsAhead++) {
        const targetYear = from.getUTCFullYear() + yearsAhead;
        const date = new Date(Date.UTC(targetYear, from.getUTCMonth(), from.getUTCDate()));
        if (date >= fromDate) {
            candidates.push({ date, label: `${yearsAhead} year${yearsAhead > 1 ? 's' : ''}` });
            break;
        }
    }

    candidates.sort((a, b) => a.date - b.date);
    return candidates[0] || null;
}

function findMatches(today) {
    const members = db.prepare(`
        SELECT ingame_name, discord_id, first_seen
        FROM members
        WHERE active = 1 AND first_seen IS NOT NULL
    `).all();

    return members
        .map(m => ({ ...m, label: milestoneFor(m.first_seen, today) }))
        .filter(m => m.label);
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('anniversary')
        .setDescription('Guild anniversary tools')
        .addSubcommand(s => s
            .setName('list')
            .setDescription('Show the next N upcoming anniversaries (default 5)')
            .addIntegerOption(o => o
                .setName('count')
                .setDescription('How many to show (1-20)')
                .setMinValue(1)
                .setMaxValue(20)
                .setRequired(false)
            )
        )
        .addSubcommand(s => s
            .setName('upcoming')
            .setDescription('Show all anniversaries in the next N days (default 30)')
            .addIntegerOption(o => o
                .setName('days')
                .setDescription('Days to look ahead (1-365)')
                .setMinValue(1)
                .setMaxValue(365)
                .setRequired(false)
            )
        )
        .addSubcommand(s => s
            .setName('set')
            .setDescription('Override a member\'s join date (first_seen) in the DB')
            .addStringOption(o => o
                .setName('member')
                .setDescription('In-game name')
                .setRequired(true)
                .setAutocomplete(true)
            )
            .addStringOption(o => o
                .setName('date')
                .setDescription('New join date (YYYY-MM-DD)')
                .setRequired(true)
            )
        ),

    async autocomplete(interaction) {
        const focused = interaction.options.getFocused().toLowerCase();
        const names = db.prepare(
            `SELECT ingame_name FROM members WHERE active = 1 ORDER BY ingame_name`
        ).all().map(r => r.ingame_name);
        const filtered = names.filter(n => n.toLowerCase().includes(focused)).slice(0, 25);
        await interaction.respond(filtered.map(n => ({ name: n, value: n })));
    },

    async execute(interaction) {
        const sub = interaction.options.getSubcommand();
        if (!(await enforcePermissions(interaction, 'anniversary', sub))) return;

        if (sub === 'list') {
            const count = interaction.options.getInteger('count') ?? 5;
            const now = new Date();
            const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

            const members = db.prepare(`
                SELECT ingame_name, discord_id, first_seen
                FROM members WHERE active = 1 AND first_seen IS NOT NULL
            `).all();

            const all = [];
            for (const m of members) {
                const next = nextAnniversary(m.first_seen, today);
                if (next) all.push({ ...m, ...next });
            }
            all.sort((a, b) => a.date - b.date);
            const top = all.slice(0, count);

            if (top.length === 0) {
                return interaction.reply({ content: 'No upcoming anniversaries found.', flags: MessageFlags.Ephemeral });
            }

            const lines = top.map(m => {
                const days = Math.round((m.date - today) / 86_400_000);
                const when = days === 0 ? '**today!**' : days === 1 ? 'tomorrow' : `in ${days} days`;
                return `· **${m.date.toISOString().slice(0, 10)}** · ${m.ingame_name} · ${m.label} (${when})`;
            });

            return interaction.reply({
                embeds: [
                    new EmbedBuilder()
                        .setTitle(`📆 Next ${top.length} Anniversaries`)
                        .setDescription(lines.join('\n'))
                        .setColor(pickColor()),
                ],
                flags: MessageFlags.Ephemeral,
            });
        }

        if (sub === 'upcoming') {
            const days = interaction.options.getInteger('days') ?? 30;
            const now = new Date();
            const found = [];

            for (let i = 0; i < days; i++) {
                const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + i));
                const matches = findMatches(d);
                for (const m of matches) {
                    found.push({ date: d.toISOString().slice(0, 10), ...m });
                }
            }

            if (found.length === 0) {
                return interaction.reply({
                    content: `No anniversaries in the next ${days} days.`,
                    flags: MessageFlags.Ephemeral,
                });
            }

            const lines = found.map(m => `**${m.date}** · ${m.ingame_name} · ${m.label}`);

            return interaction.reply({
                embeds: [
                    new EmbedBuilder()
                        .setTitle(`📆 Upcoming Anniversaries · next ${days} days`)
                        .setDescription(lines.join('\n'))
                        .setColor(pickColor()),
                ],
                flags: MessageFlags.Ephemeral,
            });
        }

        if (sub === 'set') {
            const memberName = interaction.options.getString('member');
            const dateStr = interaction.options.getString('date');

            if (!parseUtcDate(dateStr)) {
                return interaction.reply({ content: '❌ Invalid date. Use YYYY-MM-DD format.', flags: MessageFlags.Ephemeral });
            }

            const member = db.prepare(`SELECT ingame_name, first_seen FROM members WHERE ingame_name = ?`).get(memberName);
            if (!member) {
                return interaction.reply({ content: `❌ Member not found: **${memberName}**`, flags: MessageFlags.Ephemeral });
            }

            db.prepare(`UPDATE members SET first_seen = ? WHERE ingame_name = ?`).run(dateStr, memberName);

            const old = member.first_seen ?? '(none)';
            return interaction.reply({
                content: `✅ Updated **${memberName}** join date: \`${old}\` → \`${dateStr}\``,
                flags: MessageFlags.Ephemeral,
            });
        }
    },
};
