/**
 * Refresh step (part of `npm run refresh`), re-runnable: for every linked
 * member, moves first_seen back to their Discord server join date when that
 * is earlier, or fills it in when first_seen is empty.
 *
 *   node scripts/sync-join-dates.js
 */
const { withGuild } = require('./lib/withGuild');
const { GatewayIntentBits } = require('discord.js');
const db = require('../utils/db');

withGuild([GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers], async ({ guild }) => {
    const discordMembers = await guild.members.fetch();

    console.log(`Fetched ${discordMembers.size} Discord server members.\n`);

    const linked = db.prepare(`
        SELECT id, ingame_name, discord_id, first_seen
        FROM members
        WHERE discord_id IS NOT NULL
    `).all();

    console.log(`${linked.length} linked members in DB:\n`);

    let updated = 0;
    let already_good = 0;
    let not_in_server = 0;

    for (const member of linked) {
        const dm = discordMembers.get(member.discord_id);

        if (!dm) {
            console.log(`  ⚠  ${member.ingame_name} · discord_id ${member.discord_id} not found in server`);
            not_in_server++;
            continue;
        }

        const joinedAt = dm.joinedAt?.toISOString() ?? null;
        if (!joinedAt) {
            console.log(`  ?  ${member.ingame_name} · no joinedAt date available`);
            continue;
        }

        if (!member.first_seen || joinedAt < member.first_seen) {
            db.prepare('UPDATE members SET first_seen = ? WHERE id = ?').run(joinedAt, member.id);
            const before = member.first_seen ? member.first_seen.slice(0, 10) : '(none)';
            console.log(`  +  ${member.ingame_name.padEnd(20)} ${before} -> ${joinedAt.slice(0, 10)}`);
            updated++;
        } else {
            console.log(`  =  ${member.ingame_name.padEnd(20)} already correct (${member.first_seen.slice(0, 10)})`);
            already_good++;
        }
    }

    console.log(`\nDone. Updated: ${updated}  Already correct: ${already_good}  Not in server: ${not_in_server}`);
}).finally(() => db.close());
