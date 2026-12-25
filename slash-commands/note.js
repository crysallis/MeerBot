const { SlashCommandBuilder, EmbedBuilder, MessageFlags } = require('discord.js');
const db = require('../utils/db');
const { pickColor } = require('../utils/colors');
const { enforcePermissions } = require('../utils/permissions');

const { findMemberByName, memberNames } = require('../utils/members');
const { respondFiltered } = require('../utils/autocomplete');

const getMemberByName = name => findMemberByName(db, name);

async function autocomplete(interaction) {
    await respondFiltered(interaction, memberNames(db, { active: true }));
}

module.exports = {
    autocomplete,
    data: new SlashCommandBuilder()
        .setName('note')
        .setDescription('Guild leader notes on members')
        .addSubcommand(s => s
            .setName('add')
            .setDescription('Add a note to a member')
            .addStringOption(o => o.setName('name').setDescription('Member name').setRequired(true).setAutocomplete(true))
            .addStringOption(o => o.setName('text').setDescription('Note text').setRequired(true))
        )
        .addSubcommand(s => s
            .setName('view')
            .setDescription('View notes for a member')
            .addStringOption(o => o.setName('name').setDescription('Member name').setRequired(true).setAutocomplete(true))
        )
        .addSubcommand(s => s
            .setName('delete')
            .setDescription('Delete a note by ID')
            .addIntegerOption(o => o.setName('id').setDescription('Note ID (shown in /note view)').setRequired(true))
        ),

    async execute(interaction) {
        const sub = interaction.options.getSubcommand();
        if (!(await enforcePermissions(interaction, 'note', sub))) return;

        if (sub === 'add') {
            const name = interaction.options.getString('name').trim();
            const text = interaction.options.getString('text').trim();
            const member = getMemberByName(name);
            if (!member) {
                return interaction.reply({ content: `Member **${name}** not found.`, flags: MessageFlags.Ephemeral });
            }
            db.prepare(`
                INSERT INTO member_notes (member_id, note, created_by, created_at)
                VALUES (?, ?, ?, ?)
            `).run(member.id, text, interaction.user.id, new Date().toISOString());
            return interaction.reply({ content: `📝 Note added for **${member.ingame_name}**.`, flags: MessageFlags.Ephemeral });
        }

        if (sub === 'view') {
            const name = interaction.options.getString('name').trim();
            const member = getMemberByName(name);
            if (!member) {
                return interaction.reply({ content: `Member **${name}** not found.`, flags: MessageFlags.Ephemeral });
            }
            const notes = db.prepare(`
                SELECT id, note, created_by, created_at FROM member_notes
                WHERE member_id = ? ORDER BY created_at DESC
            `).all(member.id);

            if (notes.length === 0) {
                return interaction.reply({ content: `No notes for **${member.ingame_name}**.`, flags: MessageFlags.Ephemeral });
            }

            const fields = notes.map(n => ({
                name: `#${n.id} · ${n.created_at.slice(0, 10)}`,
                value: `${n.note}\n· <@${n.created_by}>`,
                inline: false,
            }));

            return interaction.reply({ embeds: [
                new EmbedBuilder()
                    .setTitle(`📝 Notes · ${member.ingame_name}`)
                    .addFields(fields)
                    .setColor(pickColor()),
            ], flags: MessageFlags.Ephemeral });
        }

        if (sub === 'delete') {
            const id = interaction.options.getInteger('id');
            const note = db.prepare('SELECT id FROM member_notes WHERE id = ?').get(id);
            if (!note) {
                return interaction.reply({ content: `Note #${id} not found.`, flags: MessageFlags.Ephemeral });
            }
            db.prepare('DELETE FROM member_notes WHERE id = ?').run(id);
            return interaction.reply({ content: `🗑️ Note #${id} deleted.`, flags: MessageFlags.Ephemeral });
        }
    },
};
