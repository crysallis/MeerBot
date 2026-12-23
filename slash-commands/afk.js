const { SlashCommandBuilder, EmbedBuilder, MessageFlags } = require('discord.js');
const db = require('../utils/db');
const { pickColor } = require('../utils/colors');
const { enforcePermissions } = require('../utils/permissions');
const { archiveEnded } = require('../utils/afkHistory');
const { parseUtcDate } = require('../utils/duelWeeks');

const { findMemberByName, memberNames } = require('../utils/members');
const { respondFiltered } = require('../utils/autocomplete');

const getMemberByName = name => findMemberByName(db, name);

async function autocomplete(interaction) {
    await respondFiltered(interaction, memberNames(db, { active: true }));
}

module.exports = {
    autocomplete,
    data: new SlashCommandBuilder()
        .setName('afk')
        .setDescription('Manage AF AFK status for guild members')
        .addSubcommand(s => s
            .setName('set')
            .setDescription('Mark a member as AF AFK (exempts from inactivity alerts)')
            .addStringOption(o => o.setName('name').setDescription('Member name').setRequired(true).setAutocomplete(true))
            .addStringOption(o => o.setName('reason').setDescription('Reason').setRequired(true))
            .addStringOption(o => o.setName('return_date').setDescription('Expected return (e.g. 2025-06-01)').setRequired(false))
        )
        .addSubcommand(s => s
            .setName('clear')
            .setDescription('Remove AF AFK status from a member')
            .addStringOption(o => o.setName('name').setDescription('Member name').setRequired(true).setAutocomplete(true))
        )
        .addSubcommand(s => s
            .setName('list')
            .setDescription('List all members currently marked AF AFK')
        ),

    async execute(interaction) {
        const sub = interaction.options.getSubcommand();
        if (!(await enforcePermissions(interaction, 'afk', sub))) return;

        if (sub === 'set') {
            const name = interaction.options.getString('name').trim();
            const reason = interaction.options.getString('reason') ?? null;
            const rawDate = interaction.options.getString('return_date') ?? null;

            let returnDate = null;
            if (rawDate) {
                if (!parseUtcDate(rawDate)) {
                    return interaction.reply({ content: '❌ Return date must be in `YYYY-MM-DD` format (e.g. `2025-06-15`).', flags: MessageFlags.Ephemeral });
                }
                returnDate = rawDate;
            }

            const member = getMemberByName(name);
            if (!member) {
                return interaction.reply({ content: `Member **${name}** not found.`, flags: MessageFlags.Ephemeral });
            }
            archiveEnded(db, member.id, new Date().toISOString());
            db.prepare(`
                INSERT OR REPLACE INTO member_afk (member_id, reason, return_date, set_by, set_at)
                VALUES (?, ?, ?, ?, ?)
            `).run(member.id, reason, returnDate, interaction.user.id, new Date().toISOString());

            const parts = [`✈️ **${member.ingame_name}** is now marked AFK.`];
            if (reason) parts.push(`Reason: ${reason}`);
            if (returnDate) parts.push(`Expected back: ${returnDate}`);
            return interaction.reply({ content: parts.join('\n') });
        }

        if (sub === 'clear') {
            const name = interaction.options.getString('name').trim();
            const member = getMemberByName(name);
            if (!member) {
                return interaction.reply({ content: `Member **${name}** not found.`, flags: MessageFlags.Ephemeral });
            }
            archiveEnded(db, member.id, new Date().toISOString());
            const result = db.prepare('DELETE FROM member_afk WHERE member_id = ?').run(member.id);
            if (result.changes === 0) {
                return interaction.reply({ content: `**${member.ingame_name}** was not marked AFK.`, flags: MessageFlags.Ephemeral });
            }
            return interaction.reply({ content: `✅ AFK status cleared for **${member.ingame_name}**.` });
        }

        if (sub === 'list') {
            const rows = db.prepare(`
                SELECT m.ingame_name, afk.reason, afk.return_date, afk.set_by, afk.set_at,
                       setter.ingame_name AS setter_ingame
                FROM member_afk afk
                JOIN members m ON m.id = afk.member_id
                LEFT JOIN members setter ON setter.discord_id = afk.set_by
                ORDER BY afk.set_at DESC
            `).all();

            if (rows.length === 0) {
                return interaction.reply({ content: '✅ No members currently marked AFK.', flags: MessageFlags.Ephemeral });
            }

            const lines = rows.map(r => {
                let line = `· **${r.ingame_name}**`;
                if (r.reason) line += ` · ${r.reason}`;
                if (r.return_date) line += ` · back ${r.return_date}`;
                const setterStr = r.setter_ingame
                    ? `<@${r.set_by}> / ${r.setter_ingame}`
                    : `<@${r.set_by}>`;
                line += ` · set by ${setterStr}`;
                return line;
            });

            return interaction.reply({ embeds: [
                new EmbedBuilder()
                    .setTitle('✈️ AFK Members')
                    .setDescription(lines.join('\n'))
                    .setColor(pickColor()),
            ], flags: MessageFlags.Ephemeral });
        }
    },
};
