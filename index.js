require('dotenv').config({ quiet: true });
const { commandFiles } = require('./utils/commandFiles');
const { Client, GatewayIntentBits, Partials, MessageFlags, ActivityType } = require('discord.js');
const { initJobScheduler } = require('./utils/jobScheduler');
const { startScanReporter } = require('./utils/scanReporter');
const { logCommand } = require('./utils/commandLogger');
const { scheduleCommandAutoDelete } = require('./utils/autoDelete');
const { handleMessage } = require('./utils/messageReactions');
const { handleTranslationRole } = require('./utils/handlers/translationRoleHandler');
const { handleMemberLeave } = require('./utils/handlers/memberLeaveHandler');
const { handlePromoCode } = require('./utils/handlers/promoCodeHandler');
const { handleTitlePost, handleTitlePostEdit, handleTitlePostDelete, isTitleThreadMessage } = require('./utils/handlers/titlePostHandler');
const { AFK_STAGES_CHANNEL_ID, handleAfkStagePost, handleAfkStageEdit, handleAfkStageDelete } = require('./utils/handlers/afkStagePostHandler');
const { isRelayChannel, handleTranslationRelay, handleTranslationReactionSync, handleTranslationEditSync, handleTranslationDeleteSync } = require('./utils/handlers/translationRelayHandler');
const { dispatchReaction } = require('./utils/handlers/reactionGate');
const { handleTransferButton } = require('./utils/handlers/transferButtonHandler');
const { handleGloryctaReactionGuard } = require('./utils/handlers/gloryctaReactionGuard');
const { handleGloryctaCancelButton } = require('./utils/handlers/gloryctaCancelButtonHandler');
const { handleWarnStrikeButton } = require('./utils/handlers/warnStrikeButtonHandler');
const { handleAsk, handleAskReport, isAskReply } = require('./utils/handlers/askHandler');
const { handleCheckinReaction, resolveCheckinReply, postCheckinRelayAndConfirm } = require('./utils/handlers/checkinResponseHandler');
const { rateLimit } = require('./config');

const db = require('./utils/db');

const token = process.env.DISCORD_TOKEN;

const cmdTimestamps = [];

function isRateLimited() {
  const now = Date.now();
  while (cmdTimestamps.length && cmdTimestamps[0] < now - rateLimit.windowMs) {
    cmdTimestamps.shift();
  }
  if (cmdTimestamps.length >= rateLimit.maxCommands) return true;
  cmdTimestamps.push(now);
  return false;
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.MessageContent,
    // DMs are a separate intent from GuildMessages -- required for askHandler.js
    // to receive messageCreate events for DMs to the bot at all.
    GatewayIntentBits.DirectMessages,
    // Separately from GuildMessageReactions -- required for handleAskReport to
    // receive messageReactionAdd events on reactions to the bot's own DM replies.
    GatewayIntentBits.DirectMessageReactions,
  ],
  partials: [Partials.Message, Partials.Reaction, Partials.Channel, Partials.GuildMember],
});

client.slashCommands = new Map();

for (const file of commandFiles()) {
  try {
    const cmd = require(file);
    if (cmd?.data && typeof cmd.execute === 'function') {
      client.slashCommands.set(cmd.data.name, cmd);
      console.log(`Loaded: ${cmd.data.name}`);
    }
  } catch (err) {
    console.error(`Failed to load ${file}:`, err);
  }
}

client.once('clientReady', () => {
  console.log(`Ready. Logged in as ${client.user?.tag}`);
  client.user.setActivity('DM me for help or use the /help command', { type: ActivityType.Playing });
  initJobScheduler(client);
  startScanReporter(client);
  // guildMemberRemove carries roles only for members already in the cache
  for (const guild of client.guilds.cache.values()) {
    guild.members.fetch().catch(err => console.error(`[memberLeave] member cache warm failed: ${err.message}`));
  }
});

// One handler throwing (sync or async) must not skip the handlers after it.
function safe(name, fn) {
  try {
    const result = fn();
    if (result && typeof result.catch === 'function') {
      result.catch(err => console.error(`[${name}] Unhandled error:`, err));
    }
    return result;
  } catch (err) {
    console.error(`[${name}] Unhandled error:`, err);
    return undefined;
  }
}

client.on('messageCreate', message => {
  const resolvedCheckin = safe('Checkin', () => resolveCheckinReply(message)); // synchronous, must run before handleAsk
  safe('MessageReactions', () => handleMessage(message, client));
  safe('PromoCode', () => handlePromoCode(message));
  safe('TitlePost', () => handleTitlePost(message));
  safe('AfkStage', () => handleAfkStagePost(message));
  safe('TranslationRelay', () => handleTranslationRelay(message, client));
  safe('AskHandler', () => handleAsk(message, client));
  if (resolvedCheckin) {
    client.users.fetch(message.author.id)
      .then(user => postCheckinRelayAndConfirm(resolvedCheckin, {
        user,
        responseLine: resolvedCheckin.response_text,
      }))
      .catch(err => console.error('[Checkin] Failed to post relay/confirm for reply:', err.message));
  }
});
const relayReactionSync = isAdd => ({
  name: 'TranslationRelay',
  claims: r => isRelayChannel(r.message.channelId),
  run: (r, user) => handleTranslationReactionSync(r, user, client, isAdd),
});
const REACTION_ADD_HANDLERS = [
  relayReactionSync(true),
  { name: 'Glorycta', claims: r => Boolean(db.getGloryctaPollByMessageId(r.message.id)), run: (r, user) => handleGloryctaReactionGuard(r, user, client) },
  { name: 'AskHandler', claims: r => isAskReply(r.message.id), run: (r, user) => handleAskReport(r, user, client) },
  { name: 'Checkin', claims: r => Boolean(db.getOpenCheckinByMessageId(r.message.id)), run: (r, user) => handleCheckinReaction(r, user, client) },
];
const REACTION_REMOVE_HANDLERS = [relayReactionSync(false)];

client.on('messageReactionAdd', (reaction, user) => dispatchReaction(reaction, user, REACTION_ADD_HANDLERS));
client.on('messageReactionRemove', (reaction, user) => dispatchReaction(reaction, user, REACTION_REMOVE_HANDLERS));

client.on('messageUpdate', async (oldMessage, newMessage) => {
  // A partial newMessage means oldMessage was uncached too, which relay edit sync skips
  // below (its content can't be compared), so only the indexed post channels need the fetch.
  if (newMessage.partial) {
    if (!isTitleThreadMessage(newMessage) && newMessage.channelId !== AFK_STAGES_CHANNEL_ID) return;
    try {
      newMessage = await newMessage.fetch();
    } catch (err) {
      console.error('[messageUpdate] Failed to fetch partial message:', err.message);
      return;
    }
  }
  safe('TitlePost', () => handleTitlePostEdit(newMessage));
  safe('AfkStage', () => handleAfkStageEdit(newMessage));
  // Discord also fires messageUpdate ~1s after a link embed unfurls, with identical content:
  // skip those (and any edit whose old content is unknown) so Claude is not re-billed.
  if (oldMessage?.partial || oldMessage?.content === newMessage.content) return;
  if (!isRelayChannel(newMessage.channelId)) return;
  safe('TranslationRelay edit sync', () => handleTranslationEditSync(newMessage, client));
});
client.on('messageDelete', message => {
  // A deleted message cannot be fetched, but even a partial one carries id and channelId.
  safe('AfkStage', () => handleAfkStageDelete(message));
  safe('TitlePost', () => handleTitlePostDelete(message));
  if (!isRelayChannel(message.channelId)) return;
  safe('TranslationRelay delete sync', () => handleTranslationDeleteSync(message, client));
});
client.on('guildMemberUpdate', (oldMember, newMember) => handleTranslationRole(oldMember, newMember, client));

client.on('guildMemberRemove', member => {
  if (member.guild.id !== process.env.GUILD_ID) return;
  handleMemberLeave(member, client);
});

client.on('interactionCreate', async interaction => {
  if (interaction.isButton()) {
    try {
      let handled = await handleTransferButton(interaction);
      if (!handled) handled = await handleGloryctaCancelButton(interaction);
      if (!handled) await handleWarnStrikeButton(interaction);
    } catch (err) {
      console.error('Button interaction error:', err);
    }
    return;
  }

  if (interaction.isAutocomplete()) {
    if (interaction.guildId !== process.env.GUILD_ID) return;
    const cmd = client.slashCommands.get(interaction.commandName);
    if (cmd?.autocomplete) {
      try { await cmd.autocomplete(interaction); } catch (err) {
        console.error('Autocomplete error:', err);
      }
    }
    return;
  }

  if (!interaction.isChatInputCommand()) return;
  if (interaction.guildId !== process.env.GUILD_ID) return;
  const cmd = client.slashCommands.get(interaction.commandName);
  if (!cmd) return;

  if (isRateLimited()) {
    console.warn(`[RateLimit] Blocked /${interaction.commandName} from ${interaction.user.tag}`);
    return interaction.reply({ content: 'The bot is receiving too many commands right now... please try again in a moment.', flags: MessageFlags.Ephemeral });
  }

  logCommand(interaction);

  try {
    await cmd.execute(interaction);
    scheduleCommandAutoDelete(interaction, interaction.commandName, interaction.options.getSubcommand(false));
  } catch (err) {
    console.error('Slash command error:', err);
    const msg = 'There was an error while executing that command.';
    if (interaction.replied || interaction.deferred) {
      try { await interaction.editReply(msg); } catch (e) {}
    } else {
      try { await interaction.reply({ content: msg, flags: MessageFlags.Ephemeral }); } catch (e) {}
    }
  }
});

if (token) {
  (async () => {
    try {
      if (process.env.DEV_REGISTER === 'true') {
        const deploy = require('./deploy-commands');
        if (typeof deploy.registerCommands === 'function') {
          console.log('DEV_REGISTER: registering slash commands...');
          await deploy.registerCommands();
        }
      }
      await client.login(token);
    } catch (err) {
      console.error('Login failed:', err);
    }
  })();
}
