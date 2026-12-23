const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const db = require('../utils/db');
const { renameMember } = db;
const { enforcePermissions } = require('../utils/permissions');
const { findMemberByName, memberNames } = require('../utils/members');
const { respondFiltered } = require('../utils/autocomplete');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('rename')
        .setDescription('Rename a guild member in the database')
        .addStringOption(opt =>
            opt.setName('old_name')
                .setDescription('Current in-game name')
                .setRequired(true)
                .setAutocomplete(true)
        )
        .addStringOption(opt =>
            opt.setName('new_name')
                .setDescription('Correct in-game name')
                .setRequired(true)
        ),

    async autocomplete(interaction) {
        await respondFiltered(interaction, memberNames(db, { active: true }));
    },

    async execute(interaction) {
        if (!(await enforcePermissions(interaction, 'rename', null))) return;
        const oldName = interaction.options.getString('old_name');
        const newName = interaction.options.getString('new_name').trim();

        const member = findMemberByName(db, oldName);
        if (!member) {
            return interaction.reply({ content: `❌ Member **${oldName}** not found.`, flags: MessageFlags.Ephemeral });
        }

        const result = renameMember(member.id, newName, 'admin');
        const content = result.merged
            ? `✅ Merged **${member.ingame_name}** into **${newName}** (duplicate removed).`
            : result.unchanged
                ? `**${member.ingame_name}** already has that name.`
                : `✅ Renamed **${member.ingame_name}** → **${newName}**`;
        await interaction.reply({ content, flags: MessageFlags.Ephemeral });
    },
};
