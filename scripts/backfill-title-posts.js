/**
 * One-time backfill: walks every thread (active + archived) under the easter-eggs
 * forum channel, scans every message for a [Title] post, and seeds title_posts.
 * Safe to re-run (upsert on message_id UNIQUE).
 *
 * Run with:  node scripts/backfill-title-posts.js
 */
const { withGuild, fetchAllMessages } = require('./lib/withGuild');
const { GatewayIntentBits } = require('discord.js');
const db = require('../utils/db');
const titles = require('../utils/titlePosts');
const { EASTER_EGGS_FORUM_ID, postFrom } = require('../utils/handlers/titlePostHandler');

withGuild([GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], async ({ client }) => {
    const forum = await client.channels.fetch(EASTER_EGGS_FORUM_ID);
    console.log(`Scanning threads under #${forum.name}...`);

    const active = await forum.threads.fetchActive();
    const archived = await forum.threads.fetchArchived();
    const threads = [...active.threads.values(), ...archived.threads.values()];
    console.log(`Found ${threads.length} threads (${active.threads.size} active, ${archived.threads.size} archived).\n`);

    let saved = 0;
    for (const thread of threads) {
        console.log(`--- ${thread.name} (${thread.id}) ---`);
        const messages = await fetchAllMessages(thread);
        console.log(`  ${messages.length} messages`);

        for (const msg of messages) {
            const title = titles.extractTitle(msg.content);
            if (!title) continue;
            titles.savePost(db, postFrom(msg), title);
            console.log(`  + [${title}] by ${msg.author?.tag ?? 'unknown'} (${msg.createdAt.toISOString().slice(0, 10)})`);
            saved++;
        }
    }

    const total = db.prepare('SELECT COUNT(*) AS n FROM title_posts').get().n;
    console.log(`\nDone. ${saved} title posts saved/updated. ${total} rows, ${titles.getKnownTitles(db).length} distinct titles in the DB.`);
});
