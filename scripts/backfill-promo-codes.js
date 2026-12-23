/**
 * One-time backfill: reads every message in the promo codes channel and seeds
 * promo_codes. Safe to re-run (INSERT OR IGNORE on code UNIQUE). Reads oldest
 * first, so a code posted twice keeps its first date.
 *
 * Run with:  node scripts/backfill-promo-codes.js
 */
const { withGuild, fetchAllMessages } = require('./lib/withGuild');
const { GatewayIntentBits } = require('discord.js');
const db = require('../utils/db');
const { PROMO_CHANNEL_ID, extractCodes, messageText, saveCodes } = require('../utils/handlers/promoCodeHandler');

withGuild([GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], async ({ client }) => {
    const channel = await client.channels.fetch(PROMO_CHANNEL_ID);
    console.log(`Fetching messages from #${channel.name}...`);
    const messages = await fetchAllMessages(channel);
    console.log(`Fetched ${messages.length} messages.\n`);

    let saved = 0;
    let skipped = 0;
    for (const msg of messages) {
        const codes = extractCodes(messageText(msg));
        const fresh = saveCodes(msg, codes);
        for (const code of fresh) console.log(`  + ${code}  (${msg.createdAt.toISOString().slice(0, 10)})`);
        saved += fresh.length;
        skipped += codes.length - fresh.length;
    }

    console.log(`\nDone. ${saved} codes inserted, ${skipped} already existed.`);
    console.log(`Total codes in DB: ${db.prepare('SELECT COUNT(*) AS n FROM promo_codes').get().n}`);
});
