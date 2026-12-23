const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const db = require('../utils/db');
const { milestoneFor, nextAnniversary } = require('../utils/anniversaryMath');
const { enforcePermissions } = require('../utils/permissions');
const { parseUtcDate } = require('../utils/duelWeeks');
const { findMemberByName, memberNames } = require('../utils/members');
const { respondFiltered } = require('../utils/autocomplete');
const { buildPagedEmbeds } = require('../utils/discordText');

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
        await respondFiltered(interaction, memberNames(db, { active: true }));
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
                embeds: buildPagedEmbeds({ title: `📆 Next ${top.length} Anniversaries`, lines }),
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
                embeds: buildPagedEmbeds({ title: `📆 Upcoming Anniversaries · next ${days} days`, lines }),
                flags: MessageFlags.Ephemeral,
            });
        }

        if (sub === 'set') {
            const memberName = interaction.options.getString('member');
            const dateStr = interaction.options.getString('date');

            if (!parseUtcDate(dateStr)) {
                return interaction.reply({ content: '❌ Invalid date. Use YYYY-MM-DD format.', flags: MessageFlags.Ephemeral });
            }

            const member = findMemberByName(db, memberName);
            if (!member) {
                return interaction.reply({ content: `❌ Member not found: **${memberName}**`, flags: MessageFlags.Ephemeral });
            }

            db.prepare(`UPDATE members SET first_seen = ? WHERE id = ?`).run(dateStr, member.id);

            const old = member.first_seen ?? '(none)';
            return interaction.reply({
                content: `✅ Updated **${member.ingame_name}** join date: \`${old}\` → \`${dateStr}\``,
                flags: MessageFlags.Ephemeral,
            });
        }
    },
};
