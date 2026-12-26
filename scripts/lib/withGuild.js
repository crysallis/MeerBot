// Require this before anything that loads utils/db: db.js reads GUILD_DB_PATH on first
// require, and without .env loaded it falls back to the production guild.db.
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env'), quiet: true });

const { Client } = require('discord.js');

async function withGuild(intents, fn) {
    const token = process.env.DISCORD_TOKEN;
    const guildId = process.env.GUILD_ID;
    if (!token || !guildId) {
        console.error('Missing GUILD_ID or DISCORD_TOKEN in .env');
        process.exitCode = 1;
        return undefined;
    }

    const client = new Client({ intents });
    try {
        await new Promise((resolve, reject) => {
            client.once('clientReady', resolve);
            client.login(token).catch(reject);
        });
        console.log(`Connected as ${client.user.tag}`);
        const guild = await client.guilds.fetch(guildId);
        return await fn({ client, guild });
    } catch (err) {
        console.error(`Failed: ${err.stack || err.message}`);
        process.exitCode = 1;
        return undefined;
    } finally {
        await client.destroy();
    }
}

// Every message in a channel or thread, oldest first.
async function fetchAllMessages(channel) {
    const messages = [];
    let before;
    while (true) {
        const batch = await channel.messages.fetch({ limit: 100, before });
        if (batch.size === 0) break;
        messages.push(...batch.values());
        before = batch.last().id;
        if (batch.size < 100) break;
    }
    return messages.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
}

module.exports = { withGuild, fetchAllMessages };
