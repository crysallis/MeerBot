/**
 * One-time backfill: reads every message in the AFK stages channel and stores the
 * ones that carry a stage label like [127] or [P127]. Safe to re-run: a message's
 * rows are replaced, never duplicated.
 *
 * Run with:  node scripts/backfill-afk-stage-posts.js
 */
const { withGuild, fetchAllMessages } = require('./lib/withGuild');
const { GatewayIntentBits } = require('discord.js');
const db = require('../utils/db');
const stages = require('../utils/afkStages');
const { AFK_STAGES_CHANNEL_ID, postFrom } = require('../utils/handlers/afkStagePostHandler');

withGuild([GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], async ({ client }) => {
    const channel = await client.channels.fetch(AFK_STAGES_CHANNEL_ID);
    console.log(`Scanning #${channel.name}...`);

    const messages = await fetchAllMessages(channel);
    console.log(`${messages.length} messages\n`);

    let saved = 0;
    for (const msg of messages) {
        const labels = stages.extractLabels(msg.content);
        if (!labels.length) continue;
        stages.savePost(db, postFrom(msg), labels);
        console.log(`  + ${labels.map(l => `[${l}]`).join(' ')} by ${msg.author?.tag ?? 'unknown'} (${msg.createdAt.toISOString().slice(0, 10)})`);
        saved++;
    }

    console.log(`\nDone. ${saved} posts saved/updated. ${stages.getKnownLabels(db).length} distinct labels in the DB.`);
});
