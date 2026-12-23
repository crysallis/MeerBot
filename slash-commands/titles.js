const { SlashCommandBuilder, EmbedBuilder, MessageFlags } = require('discord.js');
const { pickColor } = require('../utils/colors');
const { enforcePermissions } = require('../utils/permissions');
const { respondFiltered } = require('../utils/autocomplete');
const db = require('../utils/db');
const { getTitlePosts, getKnownTitles } = require('../utils/titlePosts');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('titles')
        .setDescription('Find the easter-eggs post(s) explaining how to get a title')
        .addStringOption(opt =>
            opt.setName('titlename')
                .setDescription('The title to look up')
                .setRequired(true)
                .setAutocomplete(true)
        ),

    async autocomplete(interaction) {
        await respondFiltered(interaction, getKnownTitles(db));
    },

    async execute(interaction) {
        if (!(await enforcePermissions(interaction, 'titles', null))) return;

        const titleName = interaction.options.getString('titlename');
        const posts = getTitlePosts(db, titleName);

        if (posts.length === 0) {
            return interaction.reply({
                content: `No posts found for title **${titleName}**.`,
                flags: MessageFlags.Ephemeral,
            });
        }

        const embed = new EmbedBuilder()
            .setColor(pickColor())
            .setTitle(`🏷️ ${posts[0].title}`)
            .setDescription(
                posts.map((p, i) => `${i + 1}. [Jump to post](${p.message_url})${p.posted_by ? ` — <@${p.posted_by}>` : ''}`).join('\n')
            );

        await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
    },
};
