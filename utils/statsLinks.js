const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');

function statsUrl(query = '', host = process.env.STATS_PUBLIC_HOST) {
    const clean = String(host ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    if (!clean) return null;
    return `https://${clean}/${query}`;
}

function memberStatsUrl(name, host = process.env.STATS_PUBLIC_HOST) {
    return statsUrl(`?tab=member&name=${encodeURIComponent(name)}`, host);
}

function statsLinkRow(label, url) {
    if (!url) return null;
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel(label).setStyle(ButtonStyle.Link).setURL(url)
    );
}

module.exports = { statsUrl, memberStatsUrl, statsLinkRow };
