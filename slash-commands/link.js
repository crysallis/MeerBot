const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const db = require('../utils/db');
const { enforcePermissions } = require('../utils/permissions');
const { findMemberByName, memberNames, linkDiscord } = require('../utils/members');
const { respondFiltered } = require('../utils/autocomplete');

function linkByName(h, discordId, discordName, ingameName) {
    return h.transaction(() => {
        let member = findMemberByName(h, ingameName);
        const created = !member;
        if (created) {
            const id = h.prepare('INSERT INTO members (ingame_name, first_seen) VALUES (?, ?)')
                .run(ingameName, new Date().toISOString()).lastInsertRowid;
            member = { id, ingame_name: ingameName, active: 0 };
        }
        const result = linkDiscord(h, member.id, discordId, discordName);
        h.prepare("INSERT OR REPLACE INTO name_corrections (ocr_name, correct_name, source) VALUES (?, ?, 'player')")
            .run(member.ingame_name.toLowerCase(), member.ingame_name);
        return { ...result, name: member.ingame_name, created, active: !!member.active };
    })();
}

async function autocomplete(interaction) {
    await respondFiltered(interaction, memberNames(db, { active: true }));
}

module.exports = {
    autocomplete,
    linkByName,
    data: new SlashCommandBuilder()
        .setName('link')
        .setDescription('Link your Discord account to your in-game name')
        .addStringOption(opt =>
            opt.setName('ingame_name')
                .setDescription('Your exact in-game name')
                .setRequired(true)
                .setAutocomplete(true)
        )
        .addUserOption(opt =>
            opt.setName('user')
                .setDescription('(Admin) Link a different member')
                .setRequired(false)
        ),

    async execute(interaction) {
        if (!(await enforcePermissions(interaction, 'link', null))) return;
        try {
            const ingameName = interaction.options.getString('ingame_name').trim();
            const targetUser = interaction.options.getUser('user');

            if (targetUser && targetUser.id !== interaction.user.id) {
                if (!interaction.member.permissions.has(PermissionFlagsBits.ManageGuild)) {
                    return interaction.reply({
                        content: 'You need **Manage Server** permission to link other members.',
                        flags: MessageFlags.Ephemeral
                    });
                }
            }

            const linkTarget = targetUser ?? interaction.user;
            const r = linkByName(db, linkTarget.id, linkTarget.username, ingameName);

            const who = targetUser ? `<@${linkTarget.id}>` : 'You';
            const lines = [`✅ ${who} linked to **${r.name}**.`];
            if (r.unlinkedFrom) lines.push(`· Unlinked from **${r.unlinkedFrom}**.`);
            if (r.replaced) lines.push(`· **${r.name}** was linked to <@${r.replaced}>, now replaced.`);
            if (r.created) lines.push(`· ⚠️ **${r.name}** was not a known member, so a new one was added. Check the spelling.`);
            else if (!r.active) lines.push(`· ⚠️ **${r.name}** is not active in the latest scan.`);

            await interaction.reply({ content: lines.join('\n'), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
        } catch (err) {
            console.error('Link command error:', err);
            const msg = 'Failed to link account.';
            if (!interaction.replied) await interaction.reply({ content: msg, flags: MessageFlags.Ephemeral });
            else await interaction.editReply(msg);
        }
    }
};
