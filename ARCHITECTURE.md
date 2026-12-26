# MeerBot · Architecture

## Overview

MeerBot is a discord.js v14 slash command bot. It is purely a read/write layer on top of a shared SQLite database — it never calls the game directly. All game data flows in through the Python scraper.

```
guild.db (SQLite, WAL mode)
    ^                   ^
    | reads             | writes
    |                   |
MeerBot             AFKDataMining
(discord.js)        (Python scraper)
    |
    | slash commands
    v
Discord API
```

The two processes share the same file safely because SQLite WAL mode allows concurrent readers alongside a single writer without locking conflicts.

---

## Entry point · index.js

Startup sequence:

1. `require('dotenv').config()` · loads `.env` into `process.env`
2. `require('./utils/db')` · executes the schema creation block (all `CREATE TABLE IF NOT EXISTS` statements run, safe to call every boot)
3. `fs.readdirSync('slash-commands/')` · loads every `.js` file in the slash-commands directory and registers the command in `client.slashCommands` Map
4. If `DEV_REGISTER=true` · calls `deploy-commands.js` to register/update slash commands with the Discord API for the configured guild
5. `client.login(token)` · connects to the Discord gateway

### Global rate limiter

A sliding window rate limiter runs before every command dispatch:

```javascript
const RATE_WINDOW_MS = 60_000;  // 1 minute window
const RATE_MAX       = 20;      // max 20 commands per window

const cmdTimestamps = [];       // in-memory array of recent command timestamps

function isRateLimited() {
    const now = Date.now();
    // Drop timestamps outside the window
    while (cmdTimestamps.length && cmdTimestamps[0] < now - RATE_WINDOW_MS) {
        cmdTimestamps.shift();
    }
    if (cmdTimestamps.length >= RATE_MAX) return true;
    cmdTimestamps.push(now);
    return false;
}
```

This is global across all users. If any combination of users hits 20 commands in 60 seconds, all further commands are rejected with an ephemeral message until the window clears. Autocomplete interactions are excluded from the count since they fire continuously while a user is typing.

### Interaction routing

```javascript
client.on('interactionCreate', async interaction => {
    if (interaction.isAutocomplete()) {
        if (interaction.guildId !== GUILD_ID) return;  // foreign guild guard
        ... route to cmd.autocomplete() ...
        return;
    }
    if (!interaction.isChatInputCommand()) return;
    if (interaction.guildId !== GUILD_ID) return;      // foreign guild guard
    if (isRateLimited()) { ... reject ... return; }
    await cmd.execute(interaction);
});
```

Autocomplete is checked first and short-circuits before the rate limiter. This ensures the autocomplete dropdown stays responsive even if the main rate limit is hit.

Both autocomplete and command interactions are dropped silently if they originate from a guild other than the configured `GUILD_ID`. Without this guard, any server the bot is accidentally invited to would have full access to guild data.

### guildMemberUpdate events

```javascript
client.on('guildMemberUpdate', (oldMember, newMember) =>
    handleTranslationRole(oldMember, newMember, client));
```

The handler in `utils/handlers/translationRoleHandler.js` checks whether the translation role (`1516271538217943131`) was gained in this specific update (present in `newMember.roles.cache` but not in `oldMember.roles.cache`). If so, it:

1. DMs the member a bilingual (English/Spanish) embed with instructions for the interaction-bot.com translation bot.
2. If the DM fails (user has DMs disabled), posts a lighthearted fallback message in the general channel mentioning them.
3. Removes the translation role from the member regardless of DM success -- it is a one-shot trigger, not a persistent role.

Requires `GatewayIntentBits.GuildMembers` (privileged intent -- must also be enabled in the Discord Developer Portal under Bot → Server Members Intent).

**`GatewayIntentBits.DirectMessages`** (not privileged, no Developer Portal toggle) is also required -- separately from `GuildMessages` -- for the bot to receive `messageCreate` events for DMs at all. Nothing needed it before `utils/handlers/askHandler.js`: `transferButtonHandler.js`'s DM flow is button *interactions* (`INTERACTION_CREATE`), a different gateway event that doesn't depend on this intent. Without it, a DM to the bot produces no error anywhere -- Discord's gateway simply never sends the event, so no `messageCreate` handler fires at all. `Partials.Channel` is also set, so an uncached DM channel doesn't arrive partial and fail downstream.

### guildMemberRemove events

```javascript
client.on('guildMemberRemove', member => {
    if (member.guild.id !== process.env.GUILD_ID) return;
    handleMemberLeave(member, client);
});
```

`utils/handlers/memberLeaveHandler.js` looks the leaver up by `members.discord_id`. A Discord id the bot never linked posts nothing, because the bare id cannot be traced back to anyone afterwards. A linked member gets an embed in the command-log channel with their Discord name and id, in-game name, game id, warband, join date and the roles they held. It never writes to the DB: the next scan inactivates them in game on its own.

Roles are read from discord.js's member cache, and discord.js only emits `guildMemberRemove` for a cached member unless `Partials.GuildMember` is enabled. So `index.js` enables that partial (an uncached leaver still posts, with roles shown as unknown) and warms the cache with `guild.members.fetch()` on `clientReady`.

---

## utils/db.js (Database Layer)

Uses `better-sqlite3`, a synchronous SQLite driver. All queries are blocking — no async/await needed. This is intentional: it simplifies command handlers significantly and is appropriate for a low-concurrency Discord bot.

```javascript
const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
```

WAL mode is set on every connection. This is idempotent and ensures the setting is active even if the database file was created by a different process.

### Schema

All tables are created on startup via `CREATE TABLE IF NOT EXISTS`:

```sql
command_permissions Per-command/subcommand allowlists. type = 'role' | 'channel'.
                    value_id is a Discord role ID or channel ID. Checked by
                    enforcePermissions() at runtime. Editable from admin Permissions tab.
                    UNIQUE(command, subcommand, type, value_id).
birthdays           Discord user birthday registrations. UNIQUE(user_id, guild_id).
members             Guild members. Linked by discord_id to Discord users.
                    ingame_name is the primary key (UNIQUE). active = in latest scan.
                    pending = 1 when the scanner could not confidently match the read
                    to an existing member (awaiting /review).
                    warband_id = current warband (synced from scan, manually overridable).
                    last_scanned_at = when the member was last read by a scan (set by scraper).
guilds              Top-level guild (RKF RiffRaff, RKF Black Bulls). id, name UNIQUE,
                    override_role_ids (JSON array of Discord role IDs that bypass
                    transfer approval entirely for moves touching this guild).
warbands            Sub-unit within a guild (id, name UNIQUE, sort_order, archived,
                    guild_id FK, leader_role_id -- must approve transfers into/out of
                    this warband, member_role_id -- granted/removed on transfer).
                    Rename here propagates everywhere via renameWarband(). Bot-owned
                    (Discord role management is a bot concern); the miner still reads
                    this table read-only to resolve OCR'd warbands during scanning.
member_name_history Audit log of name changes from /rename and admin panel.
name_corrections    OCR correction map. Written by scraper and /rename, readable by bot.
member_notes        Admin notes on members. Multiple notes per member (/note command).
member_warnings     Member warnings (/warn). Active is derived: not ended early and not past expires_at.
warning_log         One row per /warn action, including the bot's automatic add. No FK to member_warnings, so a struck warning leaves only its action/actor/time.
member_afk          AFK status. One row per member (UNIQUE on member_id).
scheduled_jobs      Unified job queue. One row per pending or recurring job.
                    type = 'script_job' | 'text_job' | 'remindme' | 'recruitment_followup'
                    | 'glorycta_tally'. fire_at is next execution time. day_of_month
                    (1-31, or -1 for last day of month) and last_day_offset (N days
                    before the last day, only meaningful when day_of_month is -1)
                    drive monthly recurrence.
remindme_jobs       Sub-table for type='remindme'. Holds user_id, channel_id, message.
                    ON DELETE CASCADE from scheduled_jobs.
script_jobs         Sub-table for type='script_job'. Holds handler_path to module.
                    ON DELETE CASCADE from scheduled_jobs.
text_jobs           Sub-table for type='text_job'. Fully panel-authored scheduled
                    message: name, channel_id, title, body, mentions (JSON array),
                    days_of_week (comma-separated ISO 1-7, NULL = every day),
                    log_name (UNIQUE, the scheduler_log key). No code file or deploy
                    needed to create/edit -- see admin/src/jobs.js.
                    ON DELETE CASCADE from scheduled_jobs.
recruitment_followups Sub-table for type='recruitment_followup'. 2-day follow-up reminder
                    for /recruitment add. Holds user_id, recruitment_id, channel_id.
                    ON DELETE CASCADE from scheduled_jobs.
glorycta_polls      One row per open /glory cta or /glory confirm post. kind =
                    'cta' | 'confirm'. cta rows have job_id set (FK to scheduled_jobs,
                    ON DELETE CASCADE -- one-shot tally job, deleted once it fires);
                    confirm rows have job_id NULL (no timer, no auto-tally, never
                    auto-cleaned). emoji_a/emoji_b/label_a/label_b hold cta's two
                    options or confirm's yes/no; emoji_c/label_c (nullable) hold
                    confirm's third "maybe" option. Looked up by message_id (UNIQUE)
                    from the messageReactionAdd guard on every reaction add, and from
                    /glory count via a pasted message link.
scheduler_log       Audit log of every job execution. No uniqueness constraint --
                    every fire (including an accidental double-fire from an edited
                    fire_at) writes its own row, on purpose, so duplicates are visible
                    instead of silently absorbed. Pruned to the last 90 days by
                    jobLog.js on each write (see below).
bot_config          DB-backed config store. key/value overrides editable via admin panel.
                    Lookup order: DB > ENV > hardcoded default in CONFIG_META.
message_reactions   Configurable auto-response rules. Pattern matching (contains/exact/
                    regex/@mention), response type (reply/message/emoji/DM), per-user
                    cooldown, optional channel filter, optional embed fields.
ally_seasons        Ally season registry. id, name UNIQUE, active (0/1).
                    Multiple seasons can be inactive; only one is typically active.
ally_servers        Ally server numbers per season. UNIQUE(server_number, season_id).
                    ON DELETE CASCADE when a season is deleted.
recruitment         Prospect tracking. Stores power, server, rank columns, interest,
                    response, status (scouting/invited/joined/declined).
wishlist            Guild feature wishlist. priority (high/medium/low),
                    status (not started/in progress/done), submitted_by Discord user ID.
newsletters         Archived newsletter issues. Seeded from Discord channel via /newsletter seed.
                    posted_at is the authoritative anchor for the "since last newsletter" window.
newsletter_notes    Running memory for the next issue (events, member news, season notes).
                    created_at > MAX(newsletters.posted_at) = relevant to next generate call.
panel_roles         Admin-panel access map. role_id -> tier (read/manage). Seeded
                    Riff/Raff=manage, RiffRaffians=read. Editable in the Access tab.
panel_op_access     Per-operation tier overrides (op_key -> tier). Absent = use the
                    code default in auth.js OPERATIONS.
panel_audit         Admin-panel audit log. One row per login + per successful mutation
                    (discord_id or 'local', action, target, at).
panel_presence      Presence heartbeat. discord_id -> name/avatar/last_seen. Drives the
                    "who's viewing" avatar stack; active = seen within 2 min.
sessions            Admin-panel login sessions (auto-managed by better-sqlite3-session-store).
transfer_approvals  Pending/resolved /roster transfer requests. transfer_id (UUID, used
                    in button custom_id), member_id, from/to_warband_id, direction
                    (pull|push, informational -- audits which side initiated), status
                    (requested|approved|denied), approver_user_id + acted_at (who
                    resolved it and when -- null while requested), message_id (the
                    channel post, edited on resolution).
claude_usage        One row per successful Claude API call, across every feature that
                    makes one. feature = 'translation' | 'ask'. ref_id is feature-
                    specific (source message id for translation, asking user's Discord
                    id for ask). target_count is translation-only (languages in that
                    batch), NULL otherwise. Not logged on failure. One shared table
                    (rather than a table per feature) so total or per-feature Claude
                    cost is a single query instead of unioning several by hand.
transfer_approval_eligibility  One row per Discord user id eligible to approve/deny a
                    specific transfer, recorded at request time. message_id is the
                    DM sent to them (null if their DMs were closed). This is the
                    authorization source for button clicks -- checked by recorded
                    eligibility rather than a live role re-check, so the DM'd set and
                    the clickable set can never diverge (matters on the vacant-leader
                    fallback path, where multiple guild override roles can all be
                    eligible but only one is stored as transfer_approvals.approving_role_id).
```

The `members` table is the join hub. It links:
- To `member_snapshots` via `members.id = member_snapshots.member_id`
- To `birthdays` via `members.discord_id = birthdays.user_id`
- To `member_afk` via `members.id = member_afk.member_id`
- To `member_notes` via `members.id = member_notes.member_id`

### Canonical names & member deduplication

`members` is the single source of truth for a member's name. Everything downstream keys off
`member_id`, and display queries select `members.ingame_name` (via `COALESCE(m.ingame_name,
ms.name)` join) rather than the raw per-snapshot OCR text — so a rename in one place propagates
to every chart, summary, and lookup with no re-scan.

The scraper resolves each OCR read *into* this roster (alias → exact → fuzzy → else flag
`pending`), which prevents a noisy read from spawning a duplicate member row. When duplicates
still need collapsing, `mergeMembers(keepId, dropId)` (exported from `utils/db.js`) repoints all
of the dropped member's rows (`member_snapshots`, `member_notes`, `member_afk`,
`member_name_history`) onto the keeper, aliases the dropped name into `name_corrections`, carries
over a Discord link if the keeper lacks one, reactivates the keeper (`active = 1`, even if they'd
been marked inactive by a prior scan — matching into an existing name means they're a current
member), and deletes the dropped row — all in one transaction.

`mergeMembers` is the shared primitive behind `/rename` (merge-on-collision), `/review merge`
and the admin panel **Members** tab.

---

## Slash command architecture

Each file in `slash-commands/` exports:

```javascript
module.exports = {
    data: new SlashCommandBuilder()...,   // command definition
    async execute(interaction) { ... },   // required
    async autocomplete(interaction) { ... } // optional
};
```

The loader in `index.js` checks for both `data` and `execute` before registering. `autocomplete` is optional and only called when the interaction is an autocomplete event for that command name.

### guild.js

All thirteen `/guild` subcommands in one file. Shared helpers:

- `getLatestSnapshot()` · fetches the most recent snapshot row
- `getPrevSnapshotId(latestId)` · fetches the snapshot before the latest (for growth/nogrowth comparisons)
- `newMemberIds(snapshotId)` · returns a Set of member_ids whose `first_seen` is >= this week's Monday (UTC, via `duelWeeks.weekStartOf`)
- `afkMemberIds()` · returns a Set of member_ids currently in `member_afk`
- `badge(memberId, newIds, afkIds)` · returns `' ✈️'`, `' 🆕'`, both, or empty string

Every list command (`power`, `top`, `inactive`, `activeness`, `nogrowth`) calls both `newMemberIds` and `afkMemberIds` and appends the result of `badge()` to each member's line.

**Growth comparison** and **NoGrowth** both use an `INNER JOIN` against the previous snapshot, so members with no prior record are excluded entirely. Growth display format: `prev → current (+delta)`.

**seasongrowth/seasontonow** (`handleSeasonGrowth`, shared by both subcommands via a `toNow` boolean) intentionally do NOT use a single guild-wide start/end snapshot the way `growth`/`nogrowth` do. `getMemberSeasonGrowth(seasonId, toNow)` resolves start/end PER MEMBER via two correlated subqueries against `member_snapshots` joined to `snapshots` (for `scraped_at` ordering): start is always that member's own earliest snapshot tagged with the chosen `season_id`; end is either that member's own latest snapshot still tagged with that `season_id` (`seasongrowth`) or their single most recent snapshot overall with no season filter (`seasontonow`, `toNow=true`). This shape exists because `member_snapshots.season_id`'s backfill (added 2026-09-23) is flat — every historical row predating the column got `season_id = 1` — so a single guild-wide "start of season 1" snapshot resolves to the oldest scan in the whole database, not a meaningful date. An earlier version of this feature used one shared start/end snapshot pair (`getSeasonSnapshotRange`) and every member who'd joined after that ancient date showed as a spurious "NEW," sorted above real growth since `COALESCE(prev, 0)` treated their whole power as delta — caught live from a production screenshot, not by any prior test or review pass. Members with only one snapshot in the season show `+0`, not excluded and not flagged.

Output is chunked into embeds of 50 members each (`chunkLinesIntoDescriptions`) rather than one large description string — Discord embed descriptions cap at 4096 chars and the combined char total across a message's embeds caps at 6000; a length-based chunk boundary that measured only the description string got close enough to 4096 (4072/4096 on live ~89-member data) that something still broke in production (a member's line rendered with no visible content). Flat member-count chunking removes that margin entirely.

### member.js

Displays the latest row (`ORDER BY scanned_at DESC LIMIT 1`, no period filtering
even for period-keyed tables like `supreme_arena_rankings`/`guild_duel_rankings`)
from each mode's ranking table: AFK Stages, Supreme Arena, Arena, Honor Duel,
Arcane Lab, Guild Duel Crests and Guild Duel Damage, plus a separate multi-row Dream Realm field
(per-boss). Guild Duel Crests shows `{crests} (#{rank})` rather than just a
rank, since crests (not placement alone) is the tracked stat. Guild Duel Damage is that same
week's damage (`567B`, `19.2B`), `No damage` when that week has damage data (10+ members with
damage) and the member has none, and `·` for a week from before damage capture; a member who
was AFK that week (same rule as `/guildduel recap`) gets `AFK` in both fields, with the numbers
kept and ` · AFK` appended when they still attacked — see
AFKDataMining's `guild_duel_rankings` schema (owned by the Python miner, this
repo only reads it).

Supports two lookup modes selected at runtime:

```javascript
if (mentionedUser) {
    // query by members.discord_id = mentionedUser.id
} else {
    // query by members.ingame_name LIKE name
}
```

History is fetched in a separate query joining `member_snapshots -> snapshots -> members`, ordered by `scraped_at DESC LIMIT 8`. Displayed as a monospace code block table since history data is not a ranked list (code blocks are only problematic for long ranked lists on mobile).

### scan.js

Uses `execFile` (not `exec`) to avoid shell injection -- arguments are passed as an array, not a string:

```javascript
execFile(PYTHON, [SCRAPER, "--guild", ...modeFlags], { cwd: path.dirname(SCRAPER) }, callback)
```

`--guild` is always included so the roster scan always runs regardless of which mode flags are enabled. `modeFlags` is built from `bot_config` keys (`SCAN_DREAM_REALM`, `SCAN_ARENA`, etc.) at invocation time. `cwd` is set to the scraper's directory so relative imports within the Python project resolve correctly.

Permission check order: `enforcePermissions(interaction, 'scan', null)` first (DB-backed role/channel allowlist), then `enforce(interaction, 'scanUser')` (hardcoded scan-user ID check). Both must pass.

The callback runs `postInactivityAlert()` after a successful scan. This queries `member_snapshots` joined against `member_afk` (LEFT JOIN, `afk.member_id IS NULL` to exclude AFK members) and filters by `last_active` text matching `/^\d+d\s*ago$/i` with the day count >= `INACTIVITY_DAYS` (default 3).

`sendInactivityCheckins()` runs immediately after, one day past that threshold (`INACTIVITY_DAYS + 1`). It queries `db.getMembersEligibleForCheckin()`, which reuses the same "no active AFK" exclusion but adds a second condition: the member either has no `member_checkin_dms` row at all, or their most recent one was resolved (`responded_text`/`responded_reaction`) and their `last_seen_approx` (the miner's estimate of when they last played) is later than that row's `sent_at`. It does not compare against earlier snapshots, because the miner keeps one snapshot row per week and overwrites it on every scan, so a login between scans is often only ever seen as `1d ago`. So a member who checks in, comes back, then goes inactive again later gets a fresh DM rather than being permanently excluded.

For each eligible member, the DM (`utils/checkinContent.js`'s `CHECKIN_MESSAGE`) is sent with all four `CHECKIN_REACTIONS` emoji pre-added, and a `member_checkin_dms` row is inserted with `status='pending'`, `dm_message_id` set to the sent message's id (the only way to later match a reaction back to this specific row, since it lives in a DM channel outside any guild). After each scan, still-`pending` rows whose member has played since the DM (`last_seen_approx` later than `sent_at`) are tagged `returned` (with `returned_at`) so they do not stay open forever or swallow the member's later DMs; a reaction on that DM is still captured. A send failure inserts a `status='dm_failed'` row instead (no `dm_message_id`, since nothing was sent) and posts a note to `CHECKIN_RELAY_CHANNEL_ID` immediately, rather than waiting for a response that will never come.

**Rollout gate:** `CHECKIN_TEST_MODE_DISCORD_ID` (`bot_config`, admin-panel editable), when set, filters the eligible list down to just that one Discord id before any DM is sent -- this feature has no private-preview equivalent (unlike a channel post that can be checked in `bot-chatter` first), since it DMs real members directly. Clear it once the message content/behavior is verified live.

**Response capture** is split across two files because of a real ordering constraint. `index.js`'s `messageCreate` listener fires `handleTranslationRelay`/`handleAsk` as unawaited promises back-to-back -- so `checkinResponseHandler.js`'s `resolveCheckinReply(message)` is called *synchronously*, directly (not awaited, not wrapped in another `.catch()`-chained async call in that same list), before any of those async handlers start. It looks up a `pending` row by `message.author.id`, updates it to `responded_text`, and returns the resolved row (or `null`). This guarantees the row's status is already updated by the time `askHandler.js`'s own guard-check (`db.getRecentlyResolvedCheckin(message.author.id, 2000)`, a 2-second window specifically sized to only catch the *exact* message that just closed the check-in) reads it -- an async handler in that same fire-and-forget list would race the DB write against the guard's read, both starting at effectively the same instant.

Reactions are simpler: `handleCheckinReaction(reaction, user, client)` is wired into `messageReactionAdd` normally (async, `.catch()`-wrapped like every other handler there), since a reaction and the guard-check in `askHandler.js` don't share the same race -- reactions never touch `messageCreate` at all. It matches `reaction.message.id` against a `pending` `member_checkin_dms` row, ignores any reaction that isn't one of the four valid emoji (same fail-safe philosophy as `gloryctaReactionGuard.js` -- never act on something it can't positively identify), and otherwise resolves the row to `responded_reaction`.

Whichever happens first wins: both `resolveCheckinReply` and `handleCheckinReaction` query specifically for `status='pending'`, so once one resolves the row, the other's lookup simply finds nothing on any later attempt -- no explicit "already handled" bookkeeping needed.

`postCheckinRelayAndConfirm(row, {user, responseLine})` (shared by both paths) posts an embed to `CHECKIN_RELAY_CHANNEL_ID` and DMs the member a short confirmation. The member's name/mention is built by an internal `checkinDisplayName(row)` and placed in the embed's **description**, never the title -- confirmed live that Discord does not render mentions or markdown inside embed titles at all, so a mention in `setTitle()` shows as literal raw text (`<@123...>`) instead of a clickable ping.

`askHandler.js`'s system prompt also gets a soft, non-hardcoded nudge: if the sender has a check-in resolved within the last 5 minutes (a wider window than the 2s guard above -- this one is guidance text, not a hard gate), a note is added asking the model to gently mention that only their first message after the check-in went to the team, and point them to the main server if they want to share more. `docs/bot-guide.md` carries the member-facing explanation of the same rule.

### roster.js

Manages Discord role assignment for guild/warband membership. Three subcommands:

- **`add guild: user:`** -- adds the guild's role to the target member, removes the `Who Dis?` onboarding role if present, and optionally sends a welcome message to the guild's welcome channel (`guilds.main_channel_id`; RiffRaff and Black Bulls fall back to their legacy `ROSTER_WELCOME_*_CHANNEL_ID` `bot_config` keys). The `guild` option autocompletes over the `guilds` table (rows with a `guild_role_id`), so a newly onboarded guild appears with no code change. Guild-level only -- unrelated to warbands.
- **`remove guild: user:`** -- removes the guild role.
- **`transfer user: to_warband:`** -- requests moving a member to a different warband (autocomplete over the live `warbands` table). The target must already be linked (`members.discord_id` set via `/link`) -- blocks with an error otherwise, since there'd be nothing to key `transfer_approvals.member_id` off. No-ops with an error reply if the target is already in that warband.

  Approval routing (`resolveApprover()` in `utils/transferApproval.js`), in precedence order:
  1. Initiator holds a guild override role (`guilds.override_role_ids`) for either side's guild -> bypass, executes immediately.
  2. Initiator holds the `leader_role_id` for BOTH the source and destination warband -> bypass (no other party has standing to approve).
  3. Initiator leads exactly one side -> the OTHER side's warband leader must approve ("pull": initiator leads destination, source approves; "push": initiator leads source, destination approves). Falls back to that side's guild override roles if `leader_role_id` is unset or currently held by nobody in Discord.
  4. Initiator leads neither side and holds no override role (shouldn't normally be reachable past `command_permissions`) -> still creates a request, defaulting the approver to the destination warband's leader, so an eligible approver can deny it.

  A bypass calls `applyTransferRoles()` (also exported for the button handler to reuse) directly. Otherwise it creates a `transfer_approvals` row, posts an Approve/Deny-button embed to `TRANSFER_APPROVAL_CHANNEL_ID` (the-not-so-round-table), and DMs every currently-eligible approver the same embed -- recording each of them in `transfer_approval_eligibility` regardless of whether the DM actually sent, since that table (not a live role check) is what authorizes a later button click.

  **Approval only changes Discord roles, never `guild.db`.** `members.warband_id` is left for the next mining scan to resolve via OCR -- the in-game guild/warband move is a separate, human-driven action in AFK Journey that may not happen at the same moment as the Discord-side approval.

Permission to run `/roster transfer` at all is entirely DB-backed via `enforcePermissions(interaction, 'roster', subcommand)` -- no hardcoded role check. The override/leader roles above are a separate, later gate (can this approval be bypassed / who must approve), not a replacement for that command-level permission.

### Guild onboarding (scripts/onboard-guild.js)

`node scripts/onboard-guild.js --name Bulls --leader-role "..." --emoji X [--apply]` stands up a Discord-only guild (one the miner cannot scan): a `RKF <Name> (Guild)` role, the leader role, a category with five channels, and access to the shared categories, with every id recorded in the database. It is a dry run unless `--apply` is passed, and a re-run after a partial failure resumes without duplicates.

- `utils/guildOnboardingModel.js` is the fixed definition of what a new guild looks like (names and the three permission sets). Its values were copied once from Frop's category; it never reads another guild's setup.
- `utils/guildOnboardingDiscovery.js` finds the shared categories: places where EVERY existing guild role has View Channel, excluding each guild's own category (`guilds.category_id`). Today that is Battle Modes only.
- `utils/guildOnboarding.js` orchestrates against an adapter, so the dry run and the real run share one path; `utils/guildOnboardingDiscord.js` is the discord.js adapter. Editing a category's overwrites through the API does not cascade to its synced channels, so the adapter re-syncs each previously synced child with `lockPermissions()`.
- `utils/guildRegistry.js` owns the `guilds` columns (`guild_role_id`, `leader_role_id`, `category_id`, `main_channel_id`), the `guild_channels` table (the four non-main channels and the shared-access grants), and a startup seed that fills the guild role and category (and Black Bulls' leader role) for RiffRaff and Black Bulls. Their welcome channel stays on the `ROSTER_WELCOME_*` settings. A guild counts as onboarded only after a `grants_complete` row is written, so a failure while granting shared access can be resumed by running the same command again.
- No warbands, scanning or stats access for onboarded guilds; `stats/auth.js` stays RiffRaff and Black Bulls only.

### transferButtonHandler.js

`index.js`'s `interactionCreate` handler's `isButton()` branch (added for this feature -- previously the bot had no button interactions at all; a second handler, `gloryctaCancelButtonHandler.js`, was chained onto the same branch later -- see below). Dispatches on `custom_id` prefix `transfer_approve:`/`transfer_deny:`.

Clickable from either the channel post or a DM. A DM interaction has no `interaction.guild`/`interaction.member` (DMs aren't inside any guild), so the handler resolves the bot's one managed guild explicitly via `process.env.GUILD_ID` instead of relying on interaction context -- the same code path handles both origins.

Authorization checks `transfer_approval_eligibility` (was this user recorded eligible for this specific request) rather than re-deriving role membership at click time. This matters on the vacant-leader-role fallback path: `resolveEligibleApprovers()` can return multiple eligible people across several guild override roles, but only one role id is stored on `transfer_approvals.approving_role_id` -- checking that single role at click time would incorrectly reject some of the people who were actually DM'd.

Calls `interaction.deferUpdate()` immediately after the eligibility/status gates, before any role edits or REST fetches -- `applyTransferRoles()` plus several member/user lookups can exceed Discord's 3s interaction ack deadline. On resolution it edits whichever message was clicked, then syncs every other surviving copy (the channel post, if the click came from a DM or vice versa, and every other eligible approver's DM) to the resolved state via `Promise.all`.

### guildduel.js

`/guildduel recap` reads the same table plus the AFK tables and builds its numbers in `utils/guildDuelRecap.js` (pure functions over a db handle). `/guildduel missing` and `/guildduel add` work against the miner-owned `guild_duel_rankings` table (PK `member_id, period_start`). Both use `guildDuelPeriodKey()` in `utils/guildDuel.js`, a JS port of the miner's `guild_duel_period_key` (Monday of the current UTC week minus 7 days, since Battle Report shows the week that just ended) -- if the miner's boundary logic changes, change both. `missing` selects active, non-pending members with no row with crests for that period, so scan-written and hand-added rows both count as present while a weekend damage-only row does not. `add` is an UPSERT that sets only rank, crests and scanned_at, so re-adding corrects a row and keeps any weekend damage. The command sets `setDefaultMemberPermissions(ManageGuild)` because `enforcePermissions` treats a command with no configured rules as open to everyone, which is too loose for a DB write.

A `guild_duel_rankings` row can now exist with only `damage` (written by the miner's Saturday-Sunday `guild_duel_damage` scan) and no `crests` until the Monday Battle Report scan fills them, so every reader that means "has crests" filters `crests IS NOT NULL`. The shared SQL lives in `utils/guildDuelRows.js` (`missingForPeriod`, `upsertCrests`, `crestReport`), used by this command, `/member` and the stats site's `/api/guild-duel`, and `mergeMembers` combines overlapping weeks field by field so merging two members never drops one half of a week.

The stats site's Guild Duel tab also charts damage. `/api/guild-duel` returns `crestReport(db)` plus a `damage` block from `damageReport(db)` in `utils/guildDuelRows.js`: only weeks where the weekend scan clearly ran (10+ members with damage), those weeks' damage rows, and who was AFK in each (the same AFK rule as the recap, shared in `utils/duelWeeks.js`). The pure display logic lives in `stats/src/charts/guildDuelDamage.mjs` (tested under `node --test`): a bar chart that follows the same Warband / Period / Members selectors as the crests chart, and a Damage column in the Had Crests table. A member with crests and no damage in a week that has damage data reads `No damage` (red), an AFK member reads `AFK` instead, and a week without damage data shows a blank rather than accusing anyone. All Time adds the weeks up. The chart updates its Chart.js instance in place, because the shared theme-recolor loop calls `update()` on every chart after `_recolor` and throws on a destroyed one.

### hornrally.js

`/hornrally list participated: date:` reads `horn_rally_attendance` (written by the miner's Horn Rally scan, one row per member per horn date) through `utils/hornRally.js`: `participantsFor` lists the members on a date, `nonParticipantsFor` lists active, non-pending members with no row for it (AFK members are tagged, not dropped). The same module feeds `/member`'s Horn Rally field: `memberHornStatus` compares the member's latest attended date to the latest horn on record, and `hornRallyText` renders `Participated`, or `Missed` with the last date they attended. Manage Server by default, replies ephemeral.

### warn.js

`/warn` records warnings against members and does nothing else: no DMs, roles or escalation. All logic is in `utils/warnings.js` as functions over a db handle (so tests run on in-memory DBs), formatting is in `utils/warningReport.js`, and `slash-commands/warn.js` only parses options and replies, always ephemerally. The command sets `setDefaultMemberPermissions(ManageGuild)` for the same reason as `/guildduel add`: an unconfigured command is otherwise open to everyone. Ask MeerBot reads that default, so `/warn` is hidden from members without Manage Server.

A warning is `active` when it has not been ended early and `expires_at` has not passed; `expired` and `ended` are the other two states, all derived at read time. Expired and ended warnings stay in `/warn list`. The default expiry is three calendar months (about one in-game season).

`/warn strike` is a hard delete behind a confirm button (`utils/handlers/warnStrikeButtonHandler.js`, `warn_strike:<id>:<userId>:<issuedAtMs>`). The row goes, and so does the text: edit and expire log rows hold old/new reason text, so a strike also blanks `detail` on every earlier `warning_log` row for that warning. `commandLogger` records the invocation but not the outcome (and hides `/warn`'s `reason` and `note` values, so no reason text lands in the command-log channel), so the confirm handler also posts a one-line strike notice there. Autocomplete applies the same role and channel rules as the command (`evaluatePermissions`), because the picker labels show reasons.

The one automatic warning is written by `scan.js` right after a scan, before the inactivity alert: `loadInactiveRows(db, days)` (`utils/inactivity.js`) is the single query for both, and for the check-in eligibility list too, so the warning, the callout and the DMs always agree, and it runs even when no alert channel is configured. `recordOfflineWarnings` creates a `created_by = 'bot'` warning (`Offline 3+ days`) for each listed member, linked to Discord or not, once per absence streak: a member is skipped unless they have never had an `auto_add` log row or their `last_seen_approx` is later than the last `auto_add` time. This cannot use past snapshots, because the miner's `save_snapshot` keeps one row per week and overwrites it on every scan; `last_seen_approx` is the estimate it stores of when the member last played. The check reads `warning_log`, not `member_warnings`, so striking an automatic warning does not make the next scan re-create it.

### clashfronts.js

`/clashfronts signedup`, `notsigned` and `remind` only read `clashfronts_signups` (miner-owned: member_id, selected, scanned_at), which the miner's optional Clashfronts scan mode (`SCAN_CLASHFRONTS`, admin Scan Modes tab) rewrites in full on every run, so the table always reflects the last scan and goes stale between events. `notsigned` and `remind` use active members with no sign-up row and no `member_afk` row. `remind` posts to `CLASHFRONTS_REMINDER_CHANNEL_ID`, pings linked members in chunks of 50 (Discord's content and mention limits), and lists unlinked members in a separate embed. There is no code-level permission gate and no Discord default permission: access is the command-wide role rule on the admin Permissions tab (an unconfigured command is open to everyone, so keep that rule in place, especially for `remind`).

One command file (`slash-commands/glory.js`), three subcommands, all backed by the shared `glorycta_polls` table (see Database Tables above):

- **`/glory cta time1: time2: duration:`** -- posts a pinned two-option UTC battle-time vote. Picks 2 distinct random emoji per invocation from `utils/glorycta.js`'s `EMOJI_POOL` (40 entries, excludes flag and skin-tone-modifier emoji) -- deliberately never fixed/admin-set, so voters can't pattern-match a position instead of reading the times. Each option's `<t:UNIX:t>` Discord dynamic timestamp is computed independently via `nextOccurrenceUtc()` (rolls to tomorrow if that specific clock time already passed today; the two options are never assumed to share a calendar date). Creates a one-shot `scheduled_jobs` row (`type='glorycta_tally'`) and attaches a "Cancel Vote" button (`custom_id: glorycta_cancel:<glorycta_polls.id>`) via a follow-up `message.edit()` once the DB row's own id is known. The post/react/pin/DB-write sequence is wrapped in one try/catch -- on any failure, the partially-posted message and any already-inserted `scheduled_jobs` row are cleaned up so a mid-sequence failure can't leave an orphan poll with dead reaction enforcement (no `glorycta_polls` row = the guard's `if (!poll) return` treats it as untracked).
- **`/glory confirm time:`** -- posts an untimed yes/no/maybe (✅/❌/🤔, fixed, not randomized -- unlike `cta`, this isn't a vote-integrity-sensitive pick-one) availability check for a decided UTC time, shown Local + UTC same as `cta`. No `scheduled_jobs` row (no timer, no auto-tally); the `glorycta_polls` row is never auto-deleted.
- **`/glory count message:<link>`** -- parses a pasted Discord message link (`channels/<guild>/<channel>/<message>`), looks up the tracked row by `message_id`, fetches live reactions off the actual message (not stored data -- votes are never persisted anywhere but the Discord message's own reactions), and posts a tally embed in that post's own channel (not wherever `/glory count` was run from, if those differ).

`utils/handlers/gloryctaReactionGuard.js` is a `messageReactionAdd` listener (wired in `index.js` alongside the translation-relay reaction sync) enforcing that only a tracked post's own valid emoji survive on it -- anything else is removed immediately and silently, no DM. Compares emoji via `stripVariationSelectors()` (strips VS15/VS16 variation selectors from both sides before `===`) since Discord's gateway doesn't guarantee echoing them consistently and a naive comparison risks a false-negative that deletes a *legitimate* vote. On a `kind='confirm'` post specifically, reacting with a second valid emoji swaps the vote (the user's prior reaction on this message is auto-removed, keeping only the newest) -- `cta` polls are exempt from this, since holding both of `cta`'s two emoji is a legitimate "either time works" signal tallied in both columns by the tally handler, not a mistake to correct.

`utils/handlers/gloryctaCancelButtonHandler.js` handles `custom_id` prefix `glorycta_cancel:` on the same `isButton()` branch as `transferButtonHandler.js` (chained: `handleTransferButton` first, falls through to this handler on a falsy return). Re-checks `enforcePermissions(interaction, 'glory', 'cta')` -- the same gate as running the command itself, since a button click carries the same `interaction.member`/`interaction.channelId` shape a slash command does. Deletes the message, the `scheduled_jobs` row, and the `glorycta_polls` row.

The tally handler (`handleGloryctaTally` in `utils/jobScheduler.js`, dispatched from `tick()` for `type='glorycta_tally'`) resolves each reactor's Discord ID against `members.discord_id` for an in-game name where linked (unlinked = Discord tag only), posts results as a new message, unpins the original post, strips its Cancel button (`message.edit({components:[]})` -- avoids a dead control lingering on a resolved poll), and deletes its own `glorycta_polls` row in a `finally` block so cleanup runs even if the Discord fetch/post steps throw. No lateness gate (unlike `text_job`/`script_job`) -- if the bot was down across a poll's close time, the tally still fires whenever `tick()` next runs, however late; this is intentional (reactions are durable server-side, so a late tally is still correct), matching the existing `remindme`/`recruitment_followup` one-shot job precedent.

### askHandler.js / askCapabilities.js / askChannelGuide.js

Not a slash command -- a `messageCreate` handler (wired in `index.js` alongside the other message handlers) that answers plain-language questions about what the bot can do, in DMs and (since 2026-11-13) when someone @mentions the bot in a server channel. The DM path fires for `message.guild === null` from non-bot users; requires `GatewayIntentBits.DirectMessages` (see above).

**Channel mentions** (`handleChannelMention`, dispatched from `handleAsk` when `message.guild !== null`): only in the managed guild (`GUILD_ID`), and only for a TYPED mention of the bot (`message.mentions.has(botUser, { ignoreEveryone, ignoreRoles, ignoreRepliedUser })`, so `@everyone`, role pings and Discord's automatic ping when someone replies to one of the bot's own messages never trigger it). The question is the message the member replied to (`message.fetchReference()`), their own words, or both; a bare mention with nothing to answer gets a fixed nudge and no Claude call. The reply is public, so the prompt is built by the same `buildSystemPrompt` with `channelMode: true`: no per-member capability summary, the command list is what an ordinary member (no roles, no permissions) can run, the reply sets `allowedMentions: { parse: [] }` so nothing in it can ping, nothing is written to conversation history, and there is no report hint or `rememberReply` tracking (any reaction on a tracked reply counts as a report, which public reactions like a thumbs-up would trigger by accident). Shares the 10/hour rate limit with DMs. **A matching reaction rule always wins**: `messageReactions.matchesReactionRule(message, client)` (same channel filter, mention requirement and pattern as `handleMessage`, but ignoring cooldown, so a second greeting inside the cooldown does not fall through to Claude) makes the Ask handler stay out. The "Hello MeerBot" onboarding rule is a regex (`^\s*hello[\s,.!]*<@!?\d+>[\s.!?]*$`, set on the Reactions tab) so only a bare greeting DMs, and "hello @MeerBot how do I link my account?" is answered by Ask instead.

There's no slash-command-style auth gate on who can DM the bot -- anyone can. The real gate is a server-membership check (added 2026-09-10, before which any Discord user, guild member or not, got a full personalized-if-possible answer): `guild.members.fetch({ user: message.author.id, force: true })` resolves who the sender actually is, `force: true` specifically to bypass discord.js's member cache so someone who DMed once, then left the server, isn't mistaken for a current member on a later DM. When `guild` resolved but `member` didn't (`guild && !member`), the sender replies with a fixed one-line "guild members only" message (`NON_MEMBER_REPLY`) and is added to an in-memory `nonMemberSilence` Map for `NON_MEMBER_SILENCE_MS` (24h) -- every DM from them during that window is dropped with no reply at all (`isSilencedNonMember()`, checked before anything else in the handler, even before the membership fetch). This runs before the rate limit and before any Claude call, so a non-member never burns a real member's quota or costs a Claude token. `nonMemberSilence` is capped at `NON_MEMBER_SILENCE_MAX` (500, oldest-evicted-first, same pattern as `replyLookup` below) and, being in-memory, resets on every bot restart -- a silenced stranger who DMs again right after a restart gets the one-line reply again, which is an accepted tradeoff (the reply costs nothing) rather than a bug.

Rate limited to 10 questions/hour/user via an in-memory `Map<userId, {timestamp, question, answer}[]>` (`rateLimitLog`). `isRateLimited()` both checks and records the attempt (pushes an entry with `question: null` before the Claude call runs) so a question that gets through the limiter but then errors still consumes a slot -- the limit is on attempts, not successful answers. `recordExchange()` fills in that same in-flight entry once an answer exists, rather than pushing a second entry.

The last 3 *answered* exchanges (`getRecentHistory()`, filtered to `question !== null`) are sent as prior `user`/`assistant` turns in the Claude call, giving natural follow-up handling ("what about confirm?" after asking about `/glory cta`). History ages out on the exact same rolling hour window as the rate limit, since both live in the same `Map` -- no separate expiry timer.

System prompt is assembled from four sources every call: `slash-commands/help.js`'s exported `COMMANDS` object (the same data `/help` renders from, formatted into a flat command/subcommand text block), `docs/bot-guide.md` (a short doc written specifically to be read by the model -- guild/warband structure and how permissions work in plain terms; deliberately not a command reference, since `help.js` already covers that, and deliberately not written by/for developers, unlike README.md/ARCHITECTURE.md which were tried first and produced documentation-styled answers -- see the design spec's amendment note), a personalized capability summary from `askCapabilities.js`'s `buildCapabilitySummary()`, and a channel guide from `askChannelGuide.js`'s `getChannelGuideText()`.

`getChannelGuideText(guild)` scans `guild.channels.cache` (already populated from gateway events -- no REST call) for text channels whose `topic` contains the literal marker `[meerbot]` ANYWHERE in the string (case-insensitive), and formats each as `<#id> — <full topic text>`, marker included, nothing stripped. The match is deliberately not anchored to the start of the topic: a live test (2026-09-09) showed leadership naturally writes a human-readable description first and appends a `[meerbot] keyword, list` line after it, which an earlier `startsWith`-only version silently excluded -- the member asked "where can I bet on players," the marked channel's topic described exactly that ("...bet on/guess the winners... [meerbot] ...gamble, fortune..."), and the bot refused because the guide was empty for that DM, not because of any prompt-wording issue. Keeping the whole topic (not just the text after the marker) as the description means both the human prose and the keyword list stay available for the model to match loosely worded questions against. Leadership opts a channel into the guide simply by putting that marker anywhere in its Discord channel topic -- no admin panel field or DB row involved, by design (see the brainstorming discussion: the point was to avoid a second place to keep channel descriptions up to date). The result is cached in-module for 24h, purely to avoid rebuilding the string on every DM -- there's no API cost to avoid, since it's just re-scanning an already-warm cache. An empty result (no channels marked yet, or cache not yet warm) is never cached, so the guide can start working the moment a channel gets marked rather than waiting out a stale 24h window. When no channel is marked, the `--- CHANNEL GUIDE ---` block is omitted from the prompt entirely rather than sent empty. The system prompt's "answer ONLY using X, Y, Z" allowlist instruction explicitly names the channel guide as an allowed source -- an earlier version didn't, which (if the guide had been non-empty) would have given the model a competing reason to ignore it.

`buildCapabilitySummary()` resolves the asker's real guild roles (using the `member` already resolved by the membership check above, via `process.env.GUILD_ID`, same DM-context pattern as `transferButtonHandler.js`) and, for every command in `COMMANDS`, reads the matching `command_permissions` rows directly -- role rows and channel rows, resolved through `permissions.js`'s exported `pickRows()` (the same specific-overrides-general-per-type precedence `enforcePermissions()` uses). This is read-only: the handler never calls `enforcePermissions()` itself, since that function is for gating command execution, not describing capability. The result is one line per command ("you CAN/CANNOT use this", plus allowed channel IDs if restricted) appended to the system prompt as ground truth about *this specific asker*.

The system prompt also carries explicit negative formatting instructions (no markdown headers, no bold section titles, no emoji, bullets only for literal list requests) -- a first version relied on a vague "keep it conversational" instruction alone and the model still defaulted to documentation-style output once handed markdown-heavy reference material, which is what motivated writing `docs/bot-guide.md` in the first place rather than continuing to feed it README.md/ARCHITECTURE.md.

Token usage is logged per call by `utils/claude.js` `complete()` (the shared `claude_usage` table, `feature='ask'`, `ref_id` = the asking user's Discord id -- see Database Tables above). The DM and channel-mention paths share one `answer()` helper. On any failure (Claude API error, etc.) the catch block replies with a static fallback pointing to `/help` rather than leaving the DM unanswered.

### note.js / afk.js

Both use `setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)` on the `SlashCommandBuilder`. This causes Discord to hide the command entirely from users without that permission — they never see it in the `/` menu. All responses are ephemeral so note content stays private in the channel.

`member_afk` has a `UNIQUE` constraint on `member_id` and the insert uses `INSERT OR REPLACE`, so setting AFK on someone already AFK just updates the reason/date rather than erroring.

### help.js

Uses autocomplete (not `addChoices`) for the `command:` option. This allows the autocomplete function to filter results based on the caller's permissions at query time:

```javascript
async autocomplete(interaction) {
    const focused = interaction.options.getFocused().toLowerCase();
    const visible = visibleCommands(interaction);  // filters by ManageGuild + scan auth
    const filtered = visible.filter(k => k.includes(focused));
    await interaction.respond(filtered.map(k => ({ name: k, value: k })));
}
```

The `execute` handler also checks permissions before showing admin command detail, so even if someone types a command name manually they get a clean rejection rather than documentation for a command they can't use.

### newsletter.js

Handles `/newsletter note add/list/remove`, `/newsletter generate`, and `/newsletter seed`.

The temporal anchor for all queries is `MAX(posted_at) FROM newsletters` -- the "since last newsletter" window. `generate` queries new members, departures (`active=0, last_scanned_at > since`), anniversaries (daily milestone walk from `sinceDate` to today using `milestoneFor()` from `utils/anniversaryMath.js`), the active season, and all pending notes. It then pulls all past newsletters from the DB as style reference and calls Claude (`NEWSLETTER_REQUEST`: `MODELS.writer` `claude-sonnet-5-6`, medium effort, `max_tokens: 16000` since thinking counts against it) to produce a draft. Output is a `.txt` attachment with a material summary at the top followed by the Claude draft. No sign-off is generated -- Kit adds that before posting. Token usage is logged by `utils/claude.js` `complete()` into the shared `claude_usage` table (`feature='newsletter'`, `ref_id` = the issue number), like every other Claude call -- whenever the API answers, so a failed API call logs nothing.

`seed` paginates through the newsletter channel (`channel.messages.fetch({ limit: 100, before: lastId })`) until the batch is empty, filtering for human-authored messages > 300 chars and deduplicating against existing `posted_at` timestamps. Re-running seed after a new newsletter is posted is the intended workflow for updating the anchor.

### birthday.js

Day validation uses a hardcoded days-per-month array with February set to 29 so leap-day birthdays (Feb 29) can still be registered:

```javascript
const DAYS_IN_MONTH = [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
```

---

## utils/handlers/birthdayCheck.js

### Embed builder

`buildBirthdayEmbed(userId, username, month, day)` is a pure function (no side effects, no Discord API calls). It queries the DB for the linked guild member, constructs the embed, and returns `{ content, embed, displayName }`. The scheduled daily birthday check calls it.

### Year-over-year power growth

```javascript
function lastYearPower(memberId, month, day) {
    const target = `${currentYear - 1}-${month}-${day}`;
    // Search +-14 days around last year's birthday
    db.prepare(`
        SELECT ms.combat_power_value FROM member_snapshots ms
        JOIN snapshots s ON s.id = ms.snapshot_id
        WHERE ms.member_id = ? AND s.scraped_at BETWEEN ? AND ?
        ORDER BY ABS(julianday(s.scraped_at) - julianday(?))
        LIMIT 1
    `).get(memberId, windowStart, windowEnd, target);
}
```

SQLite's `julianday()` converts dates to a continuous float (Julian Day Number), allowing `ABS(diff)` to find the closest snapshot to the birthday date last year. The +-14 day window accounts for weeks where no scan was run around that date. If nothing is found within the window, growth is omitted from the embed.

---

## utils/handlers/translationRelayHandler.js

Relays a message posted in one admin-panel-configured Discord channel into every other channel in the same `relay_group`, translated by Claude Haiku 5.5, posted via a per-channel webhook so it appears under the original author's real name/avatar (`User X (app)`) rather than the bot's own identity.

### Batching

Consecutive same-author, non-reply messages in the same source channel within a configurable window (`translation_relay_batch_timeout_seconds`, default 10s, max 15s) combine into one Claude call and one relayed post per target channel, instead of firing independently. A reply, a different author, or a message from a different source channel force-flushes whatever batch is open and starts fresh. Batch state lives in an in-memory `Map` (`openBatches`, keyed by `relay_group`) with a per-batch `setTimeout`; `takeBatch()` synchronously claims/clears a group's slot so a timeout firing and an interrupting message racing for the same batch can't both process it.

### Data model

`translation_relay_messages` holds one row per relayed copy of a message, including the original (`channel_id` = source channel). Every copy of the same logical message shares one `relay_group_message_id` (the source row's own `id`), used to resolve reply-quote lookups and to find sibling copies for reaction/edit/delete sync. `batch_message_ids` stores `[{messageId, text}]` -- one entry per original Discord message folded into the batch, each with that line's own source text -- which is what makes it possible to precisely rebuild a batch after one line is edited or deleted, rather than only ever operating on an unsplittable joined blob.

### Translation call

`callClaude(sourceLanguage, targetLanguages, lines)` sends the whole batch as one numbered-list prompt and expects back a single JSON object keyed by target language, each value an array of translated lines in the same order -- one call handles every target language and every batched line at once, not one call per language or per message. `max_tokens` comes from `utils/relayLimits.js` `outputTokenBudget()`, which scales with text length, line count and target-language count (see the Key Files entry) since batching multiplies required output size. Since 2026-12-25 the reply shape is enforced by a structured-output schema (`translationSchema()`), which replaced the fence-stripping and object-scanning fallbacks. On translation failure, the message still relays untranslated with a flag-emoji reaction per target channel as a fallback signal.

### Attachments

`message.attachments` is captured onto each batch entry as `{url, name}` pairs and passed straight into the webhook `files` payload on send -- no re-hosting, no DB persistence, read once at send time. Because attachments are never persisted, `resyncRelayGroup()` (the shared edit/delete engine, below) has no attachment data to work with -- editing or deleting a line with an image re-flows the surviving text but cannot retain or re-attach the image.

### Reaction sync

`handleTranslationReactionSync()`, wired to `messageReactionAdd`/`messageReactionRemove`, mirrors a reaction bidirectionally across every copy of a relay group. Webhooks cannot react to messages at all (no such method exists on `discord.js`'s `WebhookClient`), so this always goes through the bot's own client/user account -- which means the synced reaction re-fires the same event, guarded against via `user.id === client.user.id`. This is not a reproduction of the real per-user reaction count, just one reaction from the bot's account mirrored onto each sibling.

### Edit and delete sync

`handleTranslationEditSync()`/`handleTranslationDeleteSync()`, wired to `messageUpdate`/`messageDelete`, re-translate and edit (or delete) every relayed copy when the source message changes. Both share `rebuildBatchAfterChange()` (replace or remove one entry from a batch's `{messageId,text}[]` array) and `resyncRelayGroup()` (rebuild the combined text, re-translate, re-derive the quote-prefix if the message was a reply, and edit every sibling copy via webhook).

Two guards precede any write in both handlers:

- `row.message_id !== message.id` -- `getRelayMessageByMessageId` matches a row either by its own `message_id` or by any entry inside *any* row's `batch_message_ids` (every sibling copy stores the source message's id for quote-lookup purposes), so a lookup by the source's own id can ambiguously return the source row or a sibling row with no guaranteed ordering. Only a genuine own-`message_id` match is trusted; anything else is treated as not-found.
- `row.id !== row.relay_group_message_id` -- only the source row has these equal (set together at insert time); a copy row can never pass. Editing/deleting a relayed *copy* is a documented no-op, matching the design intent that a moderator manually deleting a copy needs no special bot handling.

Both handlers route their entire body through `enqueueRelay()` (the same per-`relay_group` promise-chain queue batching uses), keyed by the row's actual `relay_group` string derived via `db.getRelayChannelByChannelId(row.channel_id).relay_group` -- not the numeric `relay_group_message_id`. This prevents a concurrent edit and delete on the same batch from interleaving; each queued task re-reads the row fresh rather than closing over a pre-queue snapshot, so one task always sees the other's effect if it ran first.

**Known limitation:** both handlers only ever act on a batch's anchor (first) message, since `row.message_id` is set once at insert time and never repoints. Editing or deleting a non-first line of an already-relayed batch is a no-op -- and once the anchor itself is deleted, every remaining line in that batch becomes permanently un-editable/undeletable, not just a one-off edge case. Accepted as a low-priority gap (deletes are rare); fixing it would need a source-row-only DB lookup, not a guard relaxation, since relaxing the guard alone would reintroduce the exact multi-row-match ambiguity described above.

---

## utils/permissions.js

Two complementary permission systems:

**Code-level checks (`enforce`)** -- static rules defined in the `PERMS` map: `everyone`, `admin` (ManageGuild), `scanUser` (matches `SCAN_AUTHORIZED_USER` from botConfig). Called as `await enforce(interaction, 'scanUser')`. Returns `true` and continues, or sends an ephemeral rejection and returns `false`.

**DB-backed checks (`enforcePermissions`)** -- reads `command_permissions` rows for the given `(command, subcommand)` pair. Two constraint types:

- `type = 'role'` -- caller must hold at least one of the listed role IDs.
- `type = 'channel'` -- command must be invoked in one of the listed channel IDs.

A row saved with `subcommand = NULL` (the admin panel's "whole command" option) applies to every subcommand of that command that has no more specific rule of its own. Precedence is decided independently per constraint type: if a subcommand has its own `role` rows, those replace the command-wide `role` rows for that call, but a command-wide `channel` rule still applies unless that subcommand also has its own `channel` rows -- a specific rule of one type never suppresses a general rule of the other type. (Fixed 2026-08-14, commit e4edaac -- previously the lookup only ever matched an exact `subcommand` value, so every command-wide rule was silently a no-op for any command with subcommands; see `utils/permissions.test.js` for the regression coverage.)

If no rows exist for a command (specific or general) it returns `true` (no restriction). This makes all commands open-by-default until an explicit allowlist is configured. Rules are managed from the admin panel's **Permissions** tab (command/subcommand dropdowns, role and channel chip pickers).

Most commands call `enforcePermissions` first and then an additional `enforce` check if needed (e.g. `/scan` requires both a DB allowlist pass and the scan-user ID check). New commands should call `enforcePermissions` as their first gate.

---

## utils/botConfig.js (DB-backed config layer)

Channel IDs, thresholds, and permission settings are read through `botConfig.get(key)` rather than `process.env` directly. Job timing is **not** in botConfig -- it lives directly on the `scheduled_jobs` row and is editable from the admin panel's Scheduled Jobs tab. The lookup order is:

1. `bot_config` table in SQLite (DB override set via admin panel)
2. `process.env[key]` (`.env` file value)
3. Hardcoded default defined in `CONFIG_META` inside `botConfig.js`

```javascript
function get(key, fallback = '') {
    const row = db.prepare('SELECT value FROM bot_config WHERE key = ?').get(key);
    if (row) return row.value;
    if (process.env[key]) return process.env[key];
    return CONFIG_META[key]?.default ?? fallback;
}
```

`CONFIG_META` is the registry of all known keys -- their human-readable labels, descriptions, categories, and defaults. The admin panel uses `getAll()` to render the UI; `CONFIG_META` membership also serves as an allowlist that prevents arbitrary keys being written to the DB via the API.

Values are always stored and returned as strings. Callers that need a number cast explicitly: `Number(botConfig.get('INACTIVITY_DAYS', '3'))`.

---

## admin/server.js (Admin panel)

An Express server bound to `127.0.0.1`. Runs as a separate PM2 process (`meerbot-admin`) so it never needs a restart when the bot restarts. It is reachable remotely via a **Cloudflare Tunnel** (`admin.meerbot.dev` -> `127.0.0.1:3001`) -- the process itself never opens a public port; only the local `cloudflared` daemon connects to it. See `admin/REMOTE_ACCESS.md` for the deployment + OAuth setup.

### Authentication & access tiers (`admin/auth.js`)

All `/api/*` routes are gated by `auth.authorize`, which fails closed. Three tiers, ranked `read` < `manage` < `local`:

- **read** -- view everything, no edits (RiffRaffian role, remote)
- **manage** -- day-to-day edits, minus reserved infra ops (Riff/Raff roles, remote)
- **local** -- everything, including reserved ops; **granted by request origin only** -- a request is `local` iff its `Host` is loopback AND it carries no Cloudflare headers (`cf-connecting-ip`/`cf-ray`). Tunnel traffic always carries those, so the host PC is the only `local` origin. A remote session is clamped to `manage` even if a role is mis-mapped, and a role can never be granted `local`.

Remote users authenticate with **Discord OAuth2** (`identify` scope); their tier comes from their guild roles via `panel_roles`. Sessions live in the `sessions` table (`better-sqlite3-session-store`), cookies are `HttpOnly`/`Secure`/`SameSite=Lax`, mutations require a CSRF synchronizer token, and `helmet` + rate limiting are applied. Which tier each action needs is data-driven: the `OPERATIONS` registry holds a default tier per action (grouped by tab), overridable at runtime via `panel_op_access` (edited in the Access tab). Logins and every successful mutation are written to `panel_audit`.

Errors: every route throws and one final `errorHandler` (`admin/errors.js`) answers in JSON. A 4xx status on the error is kept (`badRequest`, `notFound`, `PermRuleError`), a UNIQUE violation is a 400 (with the route's own sentence when it wraps the write in `unique(message, fn)`), malformed JSON is a 400, an unknown `/api` path is a JSON 404, and anything else is a 500 carrying the message, never a stack trace (the stack goes to the server log). Since 2026-12-25 (Express 5) async rejections reach the error handler on their own, so the old `wrap()` is gone; Express 5 also leaves `req.body` undefined on a bodyless request, so a middleware after `express.json()` defaults it to `{}` for the routes that destructure it. `stats/server.js` has its own small JSON error handler (bad JSON = 400, anything else a 500 with no stack); before that, with `NODE_ENV` unset, it served Express's HTML error page with the stack and file paths. Request checks for text jobs and reaction rules live in `admin/validate.js` (a create checks the whole body, an update checks only what it sends, a reaction update checks the stored row merged with the body). `admin/server.test.js` drives the real app over HTTP against the test DB copy.

REST API:

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/config` | Full config snapshot with source badges (DB/ENV/DEFAULT) |
| `PUT` | `/api/config/:key` | Write a DB override for a key |
| `DELETE` | `/api/config/:key` | Remove DB override, revert to ENV or DEFAULT |
| `GET` | `/api/channels` | Live channel list fetched from Discord API via the bot client |
| `GET` | `/api/roles` | Live role list fetched from Discord API via the bot client |
| `GET` | `/api/permissions` | All `command_permissions` rows |
| `PUT` | `/api/permissions/group` | Replace a command/subcommand's rules in one transaction (`replacePermGroup`) |
| `DELETE` | `/api/permissions/:id` | Remove a constraint row |
| `GET` | `/api/bot-status` | PM2 status for the `meerbot` process (status, CPU, memory, uptime) |
| `POST` | `/api/bot/restart` | Runs `pm2 restart meerbot --update-env` |
| `GET` | `/api/scheduled-jobs` | All jobs (system `script_job` + panel-authored `text_job`) with display name, `fire_at`, `recurrence`, enabled state |
| `PUT` | `/api/scheduled-jobs/:id` | Update `fire_at`, `recurrence`, and/or `enabled` for a job |
| `POST` | `/api/text-jobs` | Create a new panel-authored text job (name, channel, title, body, mentions, days_of_week) -- inserts both the `scheduled_jobs` row and its `text_jobs` sub-row |
| `PUT` | `/api/text-jobs/:id` | Update a text job's content/channel/mentions/day-filter |
| `DELETE` | `/api/text-jobs/:id` | Remove a text job entirely (cascades via `scheduled_jobs` FK) |
| `GET` | `/api/jobs` | Last 50 rows from `scheduler_log` (filterable/sortable in UI); `text_job_*` log names are resolved to the job's current display name via a live join against `text_jobs` |
| `GET` | `/api/members` | Roster with latest power/warband, `pending` flagged first |
| `PUT` | `/api/members/:id` | Rename (merges via `mergeMembers` if the name already exists) |
| `POST` | `/api/members/:id/link` | Set or clear the Discord link (moves it off another member if needed) |
| `POST` | `/api/members/:id/approve` | Clear the `pending` flag |
| `POST` | `/api/members/merge` | `{ keepId, dropId }` · collapse a duplicate |
| `POST` | `/api/members/:id/warband` | `{ warband_id }` · manual current-warband override |
| `GET` | `/api/warbands` | Warband list with active member counts |
| `POST` | `/api/warbands` | `{ name }` · add a warband |
| `PUT` | `/api/warbands/:id` | Rename (propagates everywhere via `renameWarband`) |
| `POST` | `/api/warbands/:id/archive` | `{ archived }` · hide from scans/filters, keep history |
| `PUT` | `/api/warbands/:id/roles` | `{ leader_role_id, member_role_id }` · either may be `null` to clear |
| `PUT` | `/api/warbands/:id/guild` | `{ guild_id }` · assign a warband to a parent guild |
| `GET` | `/api/guilds` | Guild list (`override_role_ids` parsed to an array) |
| `PUT` | `/api/guilds/:id/override-roles` | `{ role_ids: [...] }` · whole-array replace of transfer-approval-bypass roles |
| `GET` | `/api/seasons` | Season list with server counts |
| `POST` | `/api/seasons` | `{ name }` · create a season (inactive by default) |
| `PUT` | `/api/seasons/:id` | Update name and/or active status |
| `DELETE` | `/api/seasons/:id` | Delete season + cascade servers (nullifies recruitment refs first) |
| `GET` | `/api/seasons/:id/servers` | Sorted list of server numbers for a season |
| `POST` | `/api/seasons/:id/servers` | `{ numbers: [...] }` · bulk add server numbers |
| `DELETE` | `/api/seasons/:id/servers` | `{ numbers: [...] }` · bulk remove server numbers |
| `GET` | `/api/message-reactions` | All configured message reaction rules |
| `POST` | `/api/message-reactions` | Create a new reaction rule |
| `PUT` | `/api/message-reactions/:id` | Update a reaction rule |
| `DELETE` | `/api/message-reactions/:id` | Delete a reaction rule |
| `POST` | `/api/message-reactions/reload` | No-op acknowledgement (cache auto-refreshes every 5 min) |
| `GET` | `/api/dream-realm-bosses` / `POST` / `PUT /:id` / `DELETE /:id` | Manage Dream Realm boss list per season |
| `GET` | `/api/presence` | Heartbeat + list of currently-active viewers (read tier) |
| `GET` | `/api/access` | Operations (by tab) + role->tier map + recent audit log (**local only**) |
| `PUT` | `/api/access/op` | `{ op_key, tier }` · set/clear a per-operation tier override (**local only**) |
| `PUT` | `/api/access/role` | `{ role_id, tier }` · set/clear a role's tier (read/manage; **local only**) |
| `GET` | `/auth/me` · `GET /auth/login` · `GET /auth/callback` · `POST /auth/logout` | Discord OAuth2 login + session identity (outside `/api`) |

The admin panel UI has tabs for: **Commands** (command/event channel settings -- formerly "Channels"; each row reads "feature -> channel"), **Job Timing**, **Thresholds**, **Config** (DB-backed key/value config), **Permissions** (command_permissions allowlists -- role and channel pickers per command/subcommand), **Reactions**, **Scheduled Jobs**, **Job Runs**, **Members**, **Warbands**, **Seasons**, **DR Bosses**, and **Access** (local-only -- per-operation tiers, role->tier grants, audit log). Channel settings owned by a system `script_job` (birthday, anniversary, scan reminder, weekly summary) are not in the Commands tab -- they render as a "Posts to" channel select inside that job's Scheduled Jobs card (`JOB_CHANNEL_KEY` maps handler_path -> config key). The header shows the logged-in user (circular Discord avatar) and a presence stack of other active viewers; controls above the current tier are disabled (never hidden).

### Scheduled Jobs tab (admin/src/jobs.js)

Each job -- system `script_job` or panel-authored `text_job` alike -- renders as a
collapsible `.sj-tile`: a compact grid cell showing name, enabled/disabled status
badge, and next local fire time. Clicking a tile expands it in place (`.sj-card.expanded`,
spans the full grid width) into the full edit form: fire date/time (with a live
"will fire at HH:MM UTC" hint under the input, `attachUtcPreview`), repeat interval,
channel, and -- for text jobs -- title, body, day-of-week filter, and a mentions
picker. When the recurrence is monthly and the day is set to "Last day of month",
a Before/On offset row appears (`lastDayOffsetField`) to pick N days before the
last day, hidden otherwise. All three actions (Enabled/Disabled toggle, Delete Job
[text jobs only], Save) live together in one `actionsRow` at the bottom of the
expanded body.

A "Create Job" form (`#cjForm`) at the top of the tab creates new text jobs from
scratch -- no code file or deploy required. Both create and edit paths validate
required fields (name, time, channel, body) inline (red border + message under the
field) before the API call, rather than surfacing a raw 400 as a browser `alert()`.

The mentions picker and the Permissions tab's role/channel pickers share one module,
`admin/src/chipPicker.js` (`createChipPicker({ options, initial, placeholder })`) --
a dropdown that adds a removable chip per selection, styled from the active DaisyUI
theme rather than every option being listed as its own chip up front.

**Responsive layout.** The panel is desktop-first but adds a `@media (max-width: 768px)` layer that leaves the desktop look untouched. On mobile/tablet: a hamburger button opens a slide-out drawer (`#drawer`) holding the section nav, and the header utility controls (theme picker, mode toggle, Restart, logout) are relocated into the drawer via a `matchMedia` listener (`setupMobileChrome`) -- moved, not duplicated, so element IDs, handlers, and `lockTiers()` keep working. The Members table reflows into stacked labeled cards (`.cards-sm` + `data-label` per cell); all other tables scroll horizontally inside their card. Form controls are 16px to avoid iOS zoom-on-focus.

The panel supports 6 themes (Jewel, Chili, Tigereye, Plum, Lapis, Synthwave) in dark and light mode. Theme and mode are persisted to `localStorage`; an anti-FOUC script in `<head>` applies the saved choice before first paint. A `/theme-demo` page (served as `admin/public/theme-demo.html`) renders all DaisyUI component classes and custom vars in the active theme for visual verification.

The config PUT endpoint validates the key against `CONFIG_META` before writing, preventing arbitrary DB writes. The scheduled-jobs PUT validates that `recurrence` matches `daily:N` or `weekly:N` and that `fire_at` is a valid datetime.

Channel ID and threshold config changes take effect after bot restart. **Scheduled job timing changes take effect within 30 seconds** -- the scheduler reads `fire_at` from the DB on every tick, no restart required.

---

## utils/jobScheduler.js (Unified Job Queue)

All scheduled work -- system recurring jobs and user-created reminders -- flows through a single DB-backed job queue. This replaces the previous model of six independent `setInterval` loops.

### Schema (table inheritance pattern)

```text
scheduled_jobs          -- queue entry: type, fire_at, recurrence
    |
    +-- script_jobs     -- type='script_job': handler_path to require()
    |
    +-- text_jobs       -- type='text_job': name, channel_id, title, body,
    |                      mentions, days_of_week, log_name (panel-authored)
    |
    +-- remindme_jobs   -- type='remindme': user_id, channel_id, message
```

Each job type has its own sub-table. The scheduler JOINs both sub-tables on every tick and dispatches by `type`.

### Recurrence format

Stored in `scheduled_jobs.recurrence` as `daily:N`, `weekly:N`, or `monthly:N` where N is the repeat count. Examples: `daily:1` (every day), `daily:2` (every 2 days), `weekly:1` (every 7 days), `weekly:2` (every 14 days), `monthly:1` (every month).

Monthly recurrence also reads `day_of_month`: a fixed day 1-31 (clamped to the month's actual length), or the sentinel `-1` for "last day of month". When `day_of_month` is `-1`, `last_day_offset` (N, default 0) shifts the fire day to N days before the last day of the month, reclamped per month so the offset can never cross into the previous month (see `computeMonthlyNext`).

### Startup bootstrap

`initJobScheduler(client)` checks whether each system job exists in `scheduled_jobs` (identified by `handler_path`). If a row is missing, it is inserted with a hardcoded initial `fire_at` (e.g. next 20:00 UTC for scan reminder, next Monday 09:00 UTC for weekly summary). Bootstrap runs once per job lifetime -- after that, `fire_at` is owned by the scheduler and editable via the admin panel.

Adding a new recurring system job requires only a handler file and one entry in the `SYSTEM_JOBS` array in `jobScheduler.js`. No changes to `index.js` or the scheduler core.

### Poll loop

```javascript
setInterval(() => tick(client), 30_000);
```

Every 30 seconds, the tick queries `WHERE fire_at <= datetime('now')`. For each due job:

- **`script_job`**: `require(handler_path)` and call the handler. After firing, advance `fire_at` by the recurrence interval -- anchored to the previous `fire_at`, not wall clock, preventing drift:

  ```javascript
  function nextFire(job) {
      const [unit, n] = job.recurrence.split(':');
      const days = unit === 'weekly' ? parseInt(n) * 7 : parseInt(n);
      return new Date(new Date(job.fire_at).getTime() + days * 86_400_000).toISOString();
  }
  ```

- **`text_job`**: fully panel-authored, no handler file. `fire_at` advances the same way as `script_job` (before the send, so a failure doesn't retry every tick). `handleTextJob` checks `days_of_week` first (`shouldFireToday`) and returns immediately on a non-firing day -- before any lateness check or log write, so a Mon-Fri job ticking on a Saturday produces no `scheduler_log` row at all, not a skipped/late one. If it does fire today, `computeLateness` compares `fire_at` to now against `bot_config.LATE_WARNING_MINUTES` (late footer) and the fixed `MAX_LATE_MINUTES` = 120 (skip sending entirely, but still log). Title/body pass through `renderTemplate` (currently a no-op passthrough -- `{{var}}` substitution is wired but no variables are registered yet). `mentions` (JSON array of `{type: 'everyone'|'here'|'role', id?}`) goes through `buildMentions`, the only function allowed to turn that into real Discord mention syntax in the message `content` -- embeds never notify regardless of `allowedMentions`, so content is the actual ping guard, not decoration. See `utils/jobTemplate.js`.

- **`remindme`**: deliver via DM (fallback to channel mention), then `DELETE` the row. `ON DELETE CASCADE` cleans `remindme_jobs` automatically.

- **`recruitment_followup`**: post a 2-day follow-up embed to the channel (and DM the creator). Then `DELETE` the row. `ON DELETE CASCADE` cleans `recruitment_followups` automatically.

The immediate `tick(client)` call on startup catches any jobs that fired while the bot was offline.

### Handler interface

Each file in `utils/handlers/` exports a single async function:

```javascript
module.exports = async function handler(client, job) { ... }
```

The `job` object contains all columns from the JOIN (including `fire_at`, `handler_path`, `recurrence`). Handlers that need to export utilities for slash commands (e.g. `buildBirthdayEmbed`, `milestoneFor`) attach them as named exports on the function:

```javascript
module.exports.buildBirthdayEmbed = buildBirthdayEmbed;
```

### weeklySummary handler

The weekly comparison baseline is the oldest snapshot taken within the past 7 days, falling back to the immediately previous snapshot if only one scan exists in that window. This gives a true weekly delta rather than a scan-to-scan delta.

### Daily Reset (retired as a handler, now a text_job)

`dailyReset.js` was retired once panel-authored text jobs shipped -- the weekday
crest-earning reminder and the weekend boss-attack reminder are now two ordinary
`text_job` rows (different `days_of_week`, different body text), created and edited
entirely from the admin panel's Scheduled Jobs tab. No handler file, no deploy,
for either one. See the `text_job` dispatch path above.

---

## data/birthday-wishes.json

A plain JSON array of strings. Read fresh on every birthday message using `fs.readFileSync()` rather than `require()`. Node's `require()` caches module results, so changes to the file would not be picked up without a restart. `readFileSync` has no cache, so edits take effect immediately for the next birthday message without any restart required.

---

## deploy-commands.js

Reads all `.js` files from `slash-commands/`, collects their `.data.toJSON()` representations, and PUT them to the Discord guild commands endpoint via the Discord REST API. Running this replaces all guild slash commands atomically. Called automatically on startup when `DEV_REGISTER=true`.

For production with multiple guilds, this would be replaced with global command registration. For a single private guild, guild-scoped commands are preferred because they update instantly (global commands can take up to an hour to propagate).

---

## PM2

Two processes are defined in `ecosystem.config.js`:

- `meerbot` -- the Discord bot (`index.js`)
- `meerbot-admin` -- the admin panel (`admin/server.js`)

Both run in `fork` mode (single process each). Cluster mode is not appropriate for Discord bots -- it would spawn multiple bot instances all connecting to the Discord gateway simultaneously, causing duplicate responses and gateway conflicts.

```powershell
pm2 start ecosystem.config.js      # start both processes
pm2 restart meerbot --update-env   # restart bot, picks up .env changes
pm2 logs meerbot --lines 50        # recent bot log output
pm2 monit                          # live CPU/memory dashboard
```

The admin process never needs `--update-env` because it reads all config from the DB at request time, not at startup.

---

## Security model

| Layer | Mechanism |
|---|---|
| DB-backed allowlists | `enforcePermissions()` checks `command_permissions` (role + channel) per command/subcommand |
| Code-level gates | `enforce()` for static rules (scanUser ID, ManageGuild) applied on top of DB check |
| Admin commands | `setDefaultMemberPermissions(ManageGuild)` -- Discord hides from non-admins as a fallback |
| Rate limiting | Global sliding window, 20 commands per 60 seconds |
| Guild ID guard | Both autocomplete and command interactions silently dropped if `interaction.guildId !== GUILD_ID` |
| Permission fail-closed | `enforcePermissions()` catches DB errors and returns `false` (deny) -- never fails open |
| SQL injection | All queries use `better-sqlite3` prepared statements with `?` parameters |
| Token security | `.env` listed in `.gitignore`, never committed |
| Subprocess | `execFile` with array arguments, no shell interpolation |
| Ephemeral responses | All admin output uses `MessageFlags.Ephemeral` |
| Admin panel | Bound to `127.0.0.1`; reachable remotely only through a Cloudflare Tunnel -- Discord OAuth2 login with role-derived access tiers (read/manage/local), `local` reserved to the host PC by request origin -- CSRF synchronizer token on mutations, `helmet` with explicit CSP (self + unsafe-inline for scripts/styles + Discord CDN for avatars), rate limiting, session cookies (HttpOnly/Secure/SameSite=Lax) -- key writes validated against `CONFIG_META` allowlist -- Host + Origin allowlist blocks DNS rebinding -- logins + mutations audited |
| Inline onclick safety | Admin panel buttons that pass user data use `data-*` attributes + `dataset` reads -- never string-interpolated into JS. `escHtml()` (`shared/dom.js`, used by both sites) escapes all five HTML characters including `'`, which makes it safe in attributes, but it is still not a JS-string escape, so inline JS string context stays unsafe for user data. |
| Vulnerability reporting | `SECURITY.md` at repo root -- GitHub private advisory only, no public issue path |
| Cache over fetch | `commandLogger` and scheduled handler channel lookups use `channels.cache.get()` not `.fetch()` to avoid unnecessary API calls |

## Reference detail (moved from CLAUDE.md, 2026-12-25)

The full per-file, per-command and per-table write-ups that CLAUDE.md used to carry. CLAUDE.md now keeps only rules, landmines and a one-line map, and tells sessions to grep here before changing something. Add new design detail here, not to CLAUDE.md.

### Key Files
| File | Purpose |
|---|---|
| `index.js` | Entry point, command loader, rate limiter |
| `config.js` | Rate limit + ping tier constants (static code config only) |
| `utils/db.js` | DB connection + bot-only table CREATEs (shared scan/identity tables are owned by the miner's `db.py`) · exports `mergeMembers` (also reactivates the kept row — `active = 1` unconditionally, since matching an existing member means they're current), `renameMember(id, newName, source)` (the one rename path, used by `/rename` and the admin panel: merges via `mergeMembers` when the name exists, else renames + history + OCR alias in a transaction), and module-db wrappers over `guildRegistry.js` (`getWarbands`, `getGuilds`, `renameWarband`, `setMemberWarband`, override and warband role setters) · `getMembersEligibleForCheckin` builds on `utils/inactivity.js` `loadInactiveRows(h, days)`, the one inactive-member query (also `/scan`'s alert and automatic warnings) |
| `utils/members.js` | Shared member lookups, all db-handle-first (tested in memory) · `findMemberByName` (exact, `COLLATE NOCASE`, never `LIKE`: five real names contain `_`, which `LIKE` reads as a wildcard) · `findMemberByDiscordId` (adds `warband_name`) · `memberNames(h, {active, pending})` is the one autocomplete source, always `members.ingame_name` (never snapshot `ms.name`, which `/rename` does not touch, so a renamed member vanished from autocomplete until the next scan) · `renameMember` · `linkDiscord` (overwrite rule, see `/link`) |
| `utils/claude.js` | The one Claude client · `complete({feature, refId, model, system, messages, maxTokens, effort, targetCount})` returns `{text, usage}` and always writes `claude_usage` · always sends `output_config.effort` (default `medium`; relay and OG use `low`) · after recording usage it THROWS on `stop_reason` `refusal` (category in the message), `max_tokens`, `schema_enforcement_failed`, or an empty text reply, so every caller's fallback runs · reads only `type: "text"` blocks (thinking blocks are ignored) · `MODELS.fast` (`claude-haiku-5-5`: relay, ask, OG message) and `MODELS.writer` (`claude-sonnet-5-6`: newsletter); both think adaptively by default (Sonnet 5.6 cannot turn it off) and thinking counts against `max_tokens` · SDK 1.x (API version 2026-10-21) · `schema` sends a raw JSON schema as `output_config.format` and returns the parsed `data` from the last text block (a parse failure throws with the first 300 chars of the reply); used by the relay and Ask, which replaced the old `stripCodeFence`/`jsonObjects`/`extractJson` fallbacks on 2026-12-25 · live probe 2026-12-25: 11 calls, all `end_turn`, Haiku used 0 thinking tokens at low and medium effort, a 3,900-char Cyrillic post used 3,094 of its 8,890 budget · tests stub the SDK's `messages.create` prototype, as `claude.test.js` and `askHandler.flow.test.js` do |
| `utils/discordText.js` | Fitting text into Discord · `buildPagedEmbeds({title, lines, header, footer})` (use for any list that grows with the roster: pages whole lines across embeds in ONE message, keeps the whole message under the 6000-char cap with an `...and N more` line, and stays one message so auto-delete removes all of it) · `fitLines` (one description, never cuts mid-line or mid-`<@id>`, unlike a raw `.slice(0, 4000)`) · `chunkLines` (for follow-up pages, as `/warn` does) · `truncate`, `plural` · `ts(when, style)` builds `<t:unix:style>` and reads zoneless SQLite `datetime('now')` text as UTC (a bare `new Date()` reads it as local time) · `<t:>` tags do not render in embed titles, put them in the body |
| `utils/format.js` | `fmtPower(val, empty = '·')` (sign-aware) and `signedPower(delta)` (`+1.5M` / `-40K` / `+0`) · the only power formatter for bot code (the stats site keeps its own B/M chart formatter) · `formatDamage` (`5.2B`, `1,235B`, `420M`) is the one Guild Duel damage formatter for Discord output, and `stats/src/charts/guildDuelDamage.mjs` keeps an identical copy (Vite cannot import source-tree CJS), held equal by a parity test in `format.test.js` |
| `utils/duelWeeks.js` / `utils/guildDuelConstants.js` | The only Guild Duel date and AFK module: `weekStartOf`, `addDays`, `loadAfkSpans`, `spanOverlapsWeek`, `afkMemberIdsForWeek`, `isMemberAfkForWeek` (`guildDuelPeriodKey`, `/guildduel low`, the recap, `/member` and the stats damage report all go through it) · constants `HIT_CRESTS` (200), `DAMAGE_MIN_ROWS`/`CRESTS_MIN_ROWS` (10), `DEFAULT_HIT_FLOOR` (50, a percent everywhere, including `evaluateRecap`) |
| `utils/anniversaryMath.js` | `monthsLater` (clamps to month end, so a Jan 31 or Feb 29 join still has a date every month and year), `milestoneFor` (used by the daily anniversary post and `/newsletter`), `nextAnniversary` (`/anniversary list`) |
| `utils/autocomplete.js` | `respondFiltered(interaction, items, toChoice?, label?)` and pure `filterChoices`: case-insensitive substring match, 25-choice cap · use these for any new autocomplete instead of hand-writing filter/slice/map |
| `utils/botConfig.js` | DB-backed config store · `get(key)` reads DB → ENV → default · `set(key,val)` writes DB · `getAll()` for admin UI |
| `utils/jobScheduler.js` | Unified job queue · `tick()` polls `scheduled_jobs` every 30s (a tick that would overlap a still-running one is skipped, since one-shot jobs are deleted only after their handler finishes; every job type logs to `scheduler_log`), dispatches by `type` (`script_job`, `text_job`, `remindme`, `recruitment_followup`, `glorycta_tally`) · `handleGloryctaTally` resolves reactors to in-game names, posts results, unpins, strips the poll's Cancel Vote button, deletes its own `glorycta_polls` row in a `finally` (cleanup runs even if the Discord fetch/post throws) · no lateness gate on this or any one-shot job type — a late fire is still correct, unlike recurring `text_job`/`script_job` |
| `utils/jobTemplate.js` | Pure helpers for text jobs · `renderTemplate` (`{{var}}` substitution, currently a passthrough — no variables registered yet), `shouldFireToday` (days_of_week filter, checked before any lateness/log write), `computeLateness`, `buildMentions` (only function allowed to turn structured `mentions` into real Discord ping syntax — embeds never notify regardless of `allowedMentions`, so this is the actual ping guard) |
| `utils/handlers/afkExpiry.js` | Daily midnight UTC · clears expired AFK records, posts to inactivity channel |
| `utils/handlers/anniversaryCheck.js` | Daily at `ANNIVERSARY_TIME` UTC · posts guild anniversaries for active members (1/3/6 mo + yearly) · the 2-year OG announcement is written by Claude (`generateOgMessage`, Haiku 5.5 at low effort, 2048 tokens) and falls back to a hand-written message when the call throws or the text is over the 4096-char embed limit |
| `utils/handlers/weeklySummary.js` | Monday 09:00 UTC · power growth summary embed · adds a stats-site link button when `STATS_PUBLIC_HOST` is set (`utils/statsLinks.js`) |
| `utils/handlers/scanReminder.js` | Daily 20:00 UTC · pings authorized user to run /scan |
| `utils/handlers/birthdayCheck.js` | Daily at midnight · checks birthday table, posts embed |
| `utils/commandLogger.js` | Posts a Dyno-style audit embed for every slash command to `COMMAND_LOG_CHANNEL_ID` · uses cache.get (not fetch) |
| `utils/handlers/translationRoleHandler.js` | `guildMemberUpdate` handler · detects translation role gain (ID `1516271538217943131`) · DMs bilingual embed, then removes the role · fallback to general channel if DMs off |
| `utils/handlers/memberLeaveHandler.js` | `guildMemberRemove` handler · posts an embed to `COMMAND_LOG_CHANNEL_ID` (bot-chatter) when a member leaves the server, ONLY if their Discord id matches `members.discord_id` (an unlinked leaver posts nothing, since a bare Discord id is not actionable) · embed = Discord name + id, in-game name, game id (`ingame_id`), warband, joined-server date, first seen in game, roles held at departure (by position, `@everyone` dropped) · read-only, never touches the DB (the next scan inactivates them in game on its own) · roles come from discord.js's member cache, and `guildMemberRemove` only fires for cached members unless `Partials.GuildMember` is on, so `index.js` enables that partial AND warms the cache with `guild.members.fetch()` on `clientReady` · a partial member (uncached at departure) still posts, with roles shown as `Unknown` instead of `None` · `buildLeaveEmbed` is pure, `handleMemberLeave` takes injected `h`/`channelId` for tests |
| `utils/guildRegistry.js` | Owns the new `guilds` columns (`guild_role_id`, `leader_role_id`, `category_id`, `main_channel_id`) via `ensureGuildSchema(h)` (the `guilds` CREATE, called from `db.js`, also creates `guild_channels`; in-memory tests build `guilds` through it instead of a hand-written copy), plus db-handle-first helpers (`createGuild`, `getGuildById`/`ByName`, `getGuilds`, `setGuildDiscordIds`, `parseOverrideRoles` (the one reader of the `override_role_ids` JSON, unreadable = none), `get`/`setGuildOverrideRoles`, `addOverrideRole`, `addGuildChannel`, `getGuildChannels`, `getWarbands`, `renameWarband`, `setMemberWarband`, `setWarbandLeaderRole`/`MemberRole`) · warbands are never seeded (seeding by name brought a renamed one back) · `seedKnownGuilds(h)` runs at startup from `db.js`, creates RKF RiffRaff and RKF Black Bulls if missing, and fills ONLY null columns for RKF RiffRaff and RKF Black Bulls (guild role, category and, for Black Bulls, leader role; ids copied from the old hardcoded `roster.js` map and the server), so there is no manual backfill step · it deliberately does NOT seed `main_channel_id`: for those two guilds the admin-panel `ROSTER_WELCOME_*` settings stay authoritative (a seeded column would outrank them and make that setting silently stop working) · `KNOWN_GUILD_NAMES` lists them so onboarding never resumes or extends them by name |
| `utils/guildEntries.js` | Pure · `entryFromRow(row, getConfig)` turns a `guilds` row into `{id, label, welcomeChannelId}` for `/roster` (welcome channel = `main_channel_id`, else the legacy `ROSTER_WELCOME_*` key for RiffRaff/Black Bulls, else null) · `formatGuildNames(rows)` ("RiffRaff, Black Bulls and Bulls") used by `askHandler.js` |
| `utils/guildOnboardingModel.js` / `guildOnboardingDiscovery.js` / `guildOnboarding.js` / `guildOnboardingDiscord.js` | Guild onboarding · model = the fixed definition of a new guild (names, member/leader/shared permission sets, copied once from Frop, never reads another guild) · discovery = `findSharedTargets` returns categories/channels where EVERY existing guild role has View Channel, excluding each guild's own category (empty guild list returns nothing) · `runOnboarding({input, discord, h, apply, log})` orchestrates against an adapter so the dry run and the real run share one path, refuses unsafe input (a bad name, another guild's role as the leader role, missing bot permissions, or a bot role that sits below the existing guild roles, which Discord reports only as an opaque Missing Permissions), and resumes after a partial failure without duplicates · the adapter re-syncs a category's previously synced children with `lockPermissions()` after granting access, because Discord does not cascade overwrite edits made through the API |
| `scripts/onboard-guild.js` | `node scripts/onboard-guild.js --name Bulls --leader-role "..." --emoji X [--apply]` · dry run by default · after a successful `--apply` it runs `show-server-structure.js` and `list-roles.js` to refresh the two `data/` snapshots · onboarded guilds get no warbands, scanning or stats access (`stats/auth.js` stays RiffRaff + Black Bulls) · design `docs/superpowers/specs/2026-11-09-guild-onboarding-design.md` |
| `utils/handlers/promoCodeHandler.js` | `messageCreate` handler · watches promo codes channel (`1229551249209430066`) · `extractCodes()` is two small regexes applied per-line: `LINE_RE` (a whole line, 7-20 alphanumeric chars, optionally `**`/`` ` `` wrapped — matches how every code has ever been posted, bold/labeled/bare) + `LABELED_RE` (same shape sharing a line with a literal `code:` label, e.g. `Redeem Code: X`) · `NON_CODES` excludes Discord's own "Forwarded" UI chrome (same line-shape as a real code) · rewritten 2026-09-14 from an ~80-line multi-branch heuristic (STOP_WORDS list, separate bold/label/solo/AFKJ patterns) after a real post with 2 codes each on their own line got zero reaction — the old logic only ever checked the first word of the whole message · INSERT OR IGNORE into `promo_codes` · exports `getRecentCodes(n)` for future on-join use |
| `utils/titlePosts.js` / `utils/handlers/titlePostHandler.js` | Title post index behind `/titles`, same shape as `afkStages.js` · `titlePosts.js` is pure + db-handle-first (tested on in-memory DBs): `extractTitle` (`TITLE_RE`, anchored `[Title]` at the start), `ensureTitlePostSchema` (called from `db.js`), `savePost(h, post, title)` (upsert on `message_id` that changes only `title` and `message_url`, so an edit keeps the thread, author and date; a null title removes the row), `removePost`, `getTitlePosts(h, title)` (case-insensitive), `getKnownTitles(h)` · the handler watches every thread under the easter-eggs forum channel (`1376292444211118111`, `isTitleThreadMessage` = `message.channel.isThread() && parentId === forum ID`; forum threads fire normal message events, no `threadCreate` wiring needed) on `messageCreate` (saves + 💾), `messageUpdate` and `messageDelete` · a delete skips only when the channel is known to be elsewhere, since a partial deleted message's thread is often uncached (the delete by message id is a cheap no-op otherwise) · title itself is NOT unique: multiple messages can reference the same title, all kept as separate rows, `/titles` shows every one |
| `utils/handlers/reactionGate.js` | `dispatchReaction(reaction, user, handlers)` behind `index.js`'s `messageReactionAdd`/`Remove` · each handler entry is `{name, claims, run}`; `claims` is a cheap check on fields a partial reaction already has (relay: `isRelayChannel(channelId)`, glory: poll row by message id, ask: `isAskReply(id)` in memory, check-in: open row by message id), so a reaction nobody claims costs no REST call · the partial is fetched ONCE and only when claimed (it used to be fetched by up to three handlers before their own id checks) · a throwing claim or run never stops the others · the handlers keep their own user guards (relay skips only its own reactions, glory skips every bot) and their `if (reaction.partial)` fetch, a no-op after the gate · `messageUpdate` likewise fetches a partial only for the title and AFK stage channels (relay edit sync skips a partial-old edit anyway), and relay edit/delete sync run only for `isRelayChannel`, which keeps the `json_each` scan in `getRelayMessageByMessageId` off unrelated channels |
| `scripts/lib/withGuild.js` | `withGuild(intents, async ({client, guild}) => ...)` for every Discord script · loads `.env` from the repo root at require time, so require it FIRST (before anything that loads `utils/db`, whose fallback path is the production DB) · always destroys the client, returns the callback's result, sets `process.exitCode = 1` on failure (the admin panel's structure refresh reads the exit code) and never calls `process.exit`, so `onboard-guild.js` can still refresh snapshots afterwards · `fetchAllMessages(channel)` returns oldest first (the promo backfill relies on it: `INSERT OR IGNORE` keeps the first date) · backfills save through the handlers' exported channel ids and helpers (`postFrom`, `savePost`, `messageText`/`saveCodes`) |
| `scripts/build-test-db.js` | `node scripts/build-test-db.js <minerDir> <outFile>` (Python from `PYTHON`, default `python`) · runs the miner's `init_db()` against a NEW file, then loads `utils/db.js` with `GUILD_DB_PATH` pointing at it, so the file holds every table and no rows (two seeded `guilds` rows from `seedKnownGuilds`) · refuses an existing file, so it can never overwrite `guild.db` · used by CI (`.github/workflows/test.yml`, design `docs/superpowers/specs/2026-12-25-ci-design.md`); works locally too, e.g. `TEST_SOURCE_DB=<file> npm test` to run the suite without the real DB (measured 2026-12-25: all tests pass on it) |
| `.claude/hooks/guard-rules.js` / `.claude/settings.json` | Project Claude Code hook (2026-12-26, improvement B5), committed so the test worktree gets it after a merge · `PreToolUse` on `Bash\|PowerShell\|Edit\|Write\|MultiEdit`, run as `node "$CLAUDE_PROJECT_DIR/..."` (Node, never `python3`, which is the Microsoft Store stub here; `hookify` was rejected for that and because it reads only the Bash tool) · **blocks** (exit 2, reason on stderr): `node --test` without `--test-global-setup`; `npm install`/`i`/`ci`/`add` whose target is inside `admin/` or `stats/` (the hook input's `cwd`, any earlier `cd`/`Set-Location` in the command (a `( ... )` subshell restores it), or `--prefix`/`-C`; a dir counts when it is named admin/stats and both it and its parent hold a `package.json`; `-w admin` from the root passes); `npm test`/`npm run test`/`node --test` piped into grep, rg, tail, head, findstr, Select-String or Select-Object in the same pipeline; `pm2 restart\|start\|stop\|reload` · **warns** (exit 0, `hookSpecificOutput.additionalContext`, never `permissionDecision`, which would skip the normal permission prompt): an em dash in the new text of an Edit/Write (`new_string`/`content`, not the old text); a new `scripts/*.js` (not `lib/`, not `*.test.js`, file must not exist yet) whose first `require` is not withGuild; `process.exit(` in any `scripts/*.js` edit; `INSERT OR REPLACE` within 300 characters of `guild_duel_rankings` in a command or a non-`.md` edit · shell rules match only at a segment's command position (split on `;`, `&&`, `||`, `|`, `&`, newline outside quotes, with `2>&1` kept whole; bash heredoc and PowerShell here-string bodies are dropped first), so `grep "pm2 restart"` and commit messages pass · bad input or an internal error allows · `LIKE` vs `COLLATE NOCASE` and SQLite vs ISO timestamps stay prose rules (too fuzzy for a pattern) · shell edits (sed, heredocs) bypass the Edit/Write warnings · tests: `test/claude-hook.test.js` spawns the script with sample hook JSON |
| `utils/afkStages.js` / `utils/handlers/afkStagePostHandler.js` | AFK stage post index behind `/afkstage` · `afkStages.js` is pure + db-handle-first (tested on in-memory DBs): `extractLabels` (regex `[ (PA\|P\|A)? digits ]`, 1-4 digits, case-insensitive, ANYWHERE in the text, not just the start, unique labels in order of appearance, leading zeros stripped), `normalizeStageInput`, `ensureAfkStageSchema` (called from `db.js`), `savePost` (delete-then-insert in a transaction, so an edit replaces a message's labels and an empty label list removes it), `removePost`, `getStagePosts`, `getKnownLabels` · the handler gates on `message.channelId === AFK_STAGES_CHANNEL_ID` (hardcoded `1569578942585774151`, a plain text channel) and is wired into `index.js`'s `messageCreate` (saves + 💾 reaction), `messageUpdate` (re-reads labels) and `messageDelete` (removes rows, works on a partial message since a partial delete still carries `id` and `channelId`, and is gated on the AFK stages channel like the other two) · one post mentioning several labels gets one row per label · `scripts/backfill-afk-stage-posts.js` indexes posts made before the bot was watching (re-runnable) |
| `utils/handlers/translationRelayHandler.js` | `messageCreate` handler · relays messages across a small fixed group of Discord channels (2-4), each with one configured language · messages BATCH by author within a relay group before translating: a same-author, non-reply message joins the open batch for that author+channel; a different author's message or ANY reply flushes whatever's open immediately and starts a fresh batch; a same-author message from a DIFFERENT source channel also flushes (else the combined batch would be translated/routed using the first message's channel/language) · every open batch waits its full configured timeout (`translation_relay_batch_timeout_seconds`, admin-panel editable) before flushing, unless force-flushed early by one of the above · one Claude Haiku 5.5 call per BATCH (not per message) — response is now a JSON object keyed by target language, each value an ARRAY of translated lines (one per batched message, in order), not a single string (enforced by the structured-output schema from `translationSchema(targetLanguages)`: each target language a required array of strings, `additionalProperties: false`; the line-count check stays in code because a schema cannot express it) · posts via per-channel webhook so the relay appears as the original author (`User X (app)` badge) · loop guard is `message.author.bot` (covers our own relay webhooks + any other bot), checked first · replies use a quoted-text prefix (`truncateQuote()`, 100 chars + `…`) since webhooks cannot carry a native Discord reply reference (verified via live probe, not assumed) · on translation failure relays untranslated + reacts with the target channel's flag emoji (fallback for an existing flag-reaction translate bot) · **long posts** (2026-10-28, after three 3-4k character Nitro posts relayed clipped to 2000 and untranslated): a relayed copy over Discord's 2000-char limit is split by `chunkBody()` (`utils/relayLimits.js` `splitForDiscord`: paragraph break, then line break, then space, then a hard cut that never lands inside a `<@id>`/`<:emoji:id>`, max 5 chunks with a trailing `…` on the last) and sent as consecutive webhook messages · the FIRST chunk is the copy's anchor: it carries the reply quote and the attachments and its id is the row's `message_id`, so reaction sync (mirrors onto each sibling's first chunk) and reply lookup keep working unchanged · later chunk ids live in `extra_message_ids`, and `getRelayMessageByMessageId` matches them too, so a reply to ANY chunk resolves to the right group, and a reaction on a later chunk still mirrors to the other copies' first posts (the reaction itself stays on the chunk it was made on) · delete sync deletes every chunk · when edit or delete sync hits `10015 Unknown Webhook`, `forgetDeadWebhook()` clears that channel's cached webhook so the next relay recreates it, with no retry, because a webhook can only edit or delete its own messages and the old copies are unreachable once Discord deleted it (send has its own recreate-and-retry) · edit sync goes through `syncCopyChunks()`: edits the chunks that still exist, appends new ones (they land at the bottom of the channel, so they can be out of place if people posted since), deletes leftovers · the source is never split (it is one Discord message) · the Claude output cap is `outputTokenBudget()` (scales with text length, ~0.8 tokens per char per language, floor 1024, plus a 2048-token thinking allowance since Haiku 5.5 thinks adaptively and any thinking counts against the cap, ceiling 20000 because the SDK refuses non-streaming requests above 21,333; measured 2026-12-25: Cyrillic is 0.46 tokens per char on both Haiku 4.5 and 5.5, Spanish and English rose about 35-45% on 5.5 but stay below Cyrillic); the old cap (`max(1024, 512 + lines x languages x 128)`) cut a 3k+ char reply off mid-JSON, the parse failed, and the relay fell back to untranslated text with a flag reaction · `enqueueRelay()` serializes processing per `relay_group` (in-memory Promise chain) so concurrent batches relay in arrival order · every relayed copy of a batch (incl. the source) gets a `translation_relay_messages` row sharing one `relay_group_message_id`, used to resolve reply quoting · **attachments**: `message.attachments` passed straight into the webhook `files` payload on send · attachments are NOT persisted anywhere (only live on the in-memory batch entry, read once at send time) and `resyncRelayGroup` (edit/delete sync) has no attachment data at all, so editing/deleting a line with an image re-flows the text but cannot re-attach or explicitly retain the image · confirmed via live test (2026-08-09) that Discord's `editMessage` without a `files` key DOES leave an existing attachment alone (discord.js's docstring was correct; a linked discord-api-docs issue #5170 claiming v10 clears attachments regardless did not reproduce here) · no re-hosting, DB storage, or size handling beyond Discord's own enforcement — persisted per-message attachment metadata is a follow-up task, not shipped in this wave · **reaction sync** (`handleTranslationReactionSync`, wired to `messageReactionAdd`/`Remove`): mirrors a reaction bidirectionally across all copies of a relay group via the bot's own client — webhooks have no react method, so this always goes through the bot account, not a reproduction of the real per-user reaction; loop-guarded on `user.id === client.user.id`, and a custom emoji from a server the bot is not in (Discord error 10014 Unknown Emoji, e.g. a Nitro member's `:JAMrat:`) is skipped silently since the bot cannot use it; every other sync failure is still logged · **edit/delete sync** (`handleTranslationEditSync`/`handleTranslationDeleteSync`, wired to `messageUpdate`/`messageDelete`): re-translates and edits (or deletes) every relayed copy when the SOURCE message changes, using `batch_message_ids`' per-message `{messageId,text}[]` shape (see schema entry below) to rebuild the batch minus/with the changed line · both handlers only ever act on a batch's ANCHOR (first) message — `row.message_id` is always `messages[0].messageId`, so editing/deleting a non-first line of an already-relayed batch is a **known, documented no-op**, not a bug (ruled a safety improvement over silent corruption, not a regression, by two independent re-reviewers) · confirmed live (2026-08-09): after the anchor is deleted (survivors re-flow the relayed copy per the above), the remaining lines stay permanently un-editable/undeletable too — the row's `message_id` never repoints to a new anchor, so this isn't a one-off edge case but a durable state a batch can land in · accepted as low-priority (deletes are rare); non-anchor edit/delete support would need its own small task (a source-row-only DB lookup, e.g. `AND id = relay_group_message_id`, not a guard relaxation — this exact lookup path has caused 3 of this feature's 4 serious bugs, see project memory) rather than a quick patch to this branch · `row.id !== row.relay_group_message_id` guards both handlers against ever acting on a relayed COPY row instead of the source (copies aren't directly editable via Discord anyway — webhook-token-only — but the guard closes the same class of gap symmetrically) · shared `resyncRelayGroup()` rebuilds the quote-prefix (if the edited/deleted message was itself a reply) and chunks the new text with `chunkBody()` and syncs the copy's messages through `syncCopyChunks()`, matching the original send path · edit/delete work is routed through `enqueueRelay()` keyed by the row's actual `relay_group` string (derived via `db.getRelayChannelByChannelId(row.channel_id).relay_group`, NOT the numeric `relay_group_message_id`) so an edit and a delete on the same batch can't interleave |
| `utils/jobLog.js` | Shared helper · scheduled jobs call `logJobRun(name, late)` to record every run in `scheduler_log` (no dedup — see below) · also owns 90-day log retention (`pruneOldLogs()`, runs at most once per calendar day) |
| `utils/warnings.js` | Member warning logic · every function takes a better-sqlite3 handle first (tested on in-memory DBs) · `addWarning`/`editWarning`/`expireWarning`/`strikeWarning`, `listWarnings`, `countActive`, `pickerWarnings(h, memberId, mode)` (`edit`/`expire`/`strike`), `defaultExpiry` (3 calendar months), `parseExpiryDate` (`YYYY-MM-DD` to end of that UTC day, null for malformed or past), `warningStatus` (active/expired/ended, derived at read time, ended wins) · `strikeWarning` DELETES the row and blanks `detail` on every earlier `warning_log` row for that warning (edit rows hold old and new reason text), so a struck warning's text lives nowhere · `recordOfflineWarnings(h, rows, {thresholdDays, now})` makes the automatic warning, deduped per absence streak: a member is skipped unless they have no `auto_add` row in `warning_log` or their current `last_seen_approx` is later than the last `auto_add` `at` (NOT a later-snapshot check: the miner keeps ONE snapshot row per week and overwrites it each scan, so past snapshots cannot show a return · reading `warning_log` not `member_warnings` means striking an automatic warning does not bring it back while the member stays offline) · `listWarnings` also returns `endNote` (the `/warn expire` note) |
| `utils/warningReport.js` | Pure formatting for `/warn list` and `/warn report` · `buildReport` (members with an active warning ranked by active count then latest warning; `includeExpired` also keeps fully lapsed members), `reportLines`, `historyLines`, `chunkLines` (greedy, never splits a line, keeps embeds under Discord's limit) |
| `slash-commands/warn.js` | `/warn add`, `edit`, `expire`, `strike`, `list`, `report` · `setDefaultMemberPermissions(ManageGuild)` + `enforcePermissions('warn', sub)` · every reply ephemeral · command logic lives in `addCommand`/`editCommand`/`expireCommand`/`strikePrompt` (take a db handle, tested in memory), `execute` is thin · `member`/`warning` options autocomplete (warning value = id, scoped to the chosen member and the subcommand's picker mode) · autocomplete runs `evaluatePermissions` (the silent half of `enforcePermissions`, in `utils/permissions.js`) first and answers nothing when the caller would be refused, since warning labels show reasons · `commandLogger.js` replaces `/warn`'s `reason` and `note` with `[hidden]` in the audit embed · `help.js` marks `/warn` `perm: 'configured'`: `/help` shows it (and its details) to members holding one of the roles saved for `warn` on the admin Permissions tab (`configuredAccess` in `utils/permissions.js`, role rules on any subcommand, channel rules ignored), falling back to Manage Server when no role rule exists, and prints no "Requires" banner for it |
| `utils/handlers/warnStrikeButtonHandler.js` | Handles `warn_strike:<warningId>:<userId>:<issuedAtMs>` and `warn_strike_cancel:<userId>` on `index.js`'s shared `isButton()` chain (after the glory cancel handler) · only the invoker may answer, a confirm older than 60s is refused, permission re-checked as `warn`/`strike` · on confirm strikes, replaces the message, and posts a one-line notice to `COMMAND_LOG_CHANNEL_ID` · `commandLogger` logs the invocation not the outcome, so this notice and the `strike` log row are the record of an actual strike · takes injected deps (`h`, `enforce`, `now`, `logChannelId`) for tests |
| `slash-commands/glory.js` | `/glory cta`/`confirm`/`count` · single file, three subcommands, share the `glorycta_polls` table (see Database Tables) · `cta` picks 2 random emoji from `utils/glorycta.js`'s `EMOJI_POOL`, posts a pinned timed vote with a Cancel Vote button, one-shot `scheduled_jobs` tally job · `confirm` posts an untimed fixed ✅/❌/🤔 availability check, no timer/tally, row never auto-cleaned · `count` parses a pasted message link and tallies live reactions on either kind, posting results in that post's own channel — votes are never persisted to the DB, only read live off Discord's own reaction state |
| `utils/glorycta.js` | Pure helpers for `/glory` · `pickPollEmoji()` (2 distinct random emoji from a 40-entry pool, excludes flags + skin-tone modifiers, never fixed/admin-set) · `nextOccurrenceUtc(hhmm, fromDate)` (next UTC instant matching that clock time, rolls to tomorrow independently per call) · `tallyPollReactions(message, pairs, ingameNameFor)` is the one vote tally, shared by `/glory count` and the scheduled tally job (`/glory count` used to look reactions up with an exact `cache.get`, which reads a VS16 mismatch as no votes) |
| `utils/handlers/gloryctaReactionGuard.js` | `messageReactionAdd` handler · strips any reaction on a tracked `glorycta_polls` message that isn't one of its own valid emoji, silently, no DM · `stripVariationSelectors()` (in `utils/emoji.js`, with `findPollReaction`, also used by the check-in handler and the tally) normalizes VS15/VS16 before comparing (Discord's gateway doesn't guarantee echoing them consistently; a naive `===` risks false-negative-deleting a *legitimate* vote) · on `kind='confirm'` posts only, reacting with a second valid emoji swaps the vote (old one auto-removed) — `cta` is exempt since holding both its emoji is a real "either time works" signal |
| `utils/handlers/gloryctaCancelButtonHandler.js` | Handles `custom_id` prefix `glorycta_cancel:` on `index.js`'s shared `isButton()` branch (chained after `transferButtonHandler`) · re-checks `enforcePermissions(interaction, 'glory', 'cta')`, same gate as the command · deletes the message + `scheduled_jobs` row + `glorycta_polls` row |
| `utils/handlers/askHandler.js` | Not a slash command · `messageCreate` handler for DMs (`message.guild === null`, requires `GatewayIntentBits.DirectMessages` — see Environment Notes) AND for a typed `@MeerBot` in a server channel (`handleChannelMention`, 2026-11-13: public reply, no personal permission summary, no history, `allowedMentions: { parse: [] }`, no report tracking; replying to someone's question with a bare mention answers THAT question; a matching `message_reactions` rule always wins via `messageReactions.matchesReactionRule`, ignoring cooldown, and the "Hello MeerBot" rule is a pure-greeting regex so "hello @MeerBot how do I..." is answered; design written in conversation, no spec file), answers plain-language questions about what the bot can do · anyone can DM it — no slash-command-level auth — so the only real gate is a server-membership check: `guild.members.fetch({user, force: true})` (force bypasses the cache so a member who left is never mistaken for a current one) resolves to `null` for a non-member, who gets one brief "guild members only" reply (guild names come from the `guilds` table via `formatGuildNames`, as does the system prompt's guild list) then is silenced (no reply at all) for 24h via an in-memory `nonMemberSilence` Map (`isSilencedNonMember`/`silenceNonMember`, capped at 500 like `replyLookup` — both cleared by a restart) — this runs before the rate limit and before any Claude call, so a stranger never costs either · system prompt = `help.js`'s `COMMANDS` + `docs/bot-guide.md` (short model-facing doc, NOT README/ARCHITECTURE — those produced documentation-styled answers, see project memory) + a personalized capability summary from `askCapabilities.js` + a channel guide from `askChannelGuide.js` (omitted entirely when empty) · one Claude Haiku call per DM, last 3 answered exchanges kept as conversation history (same in-memory `Map` and rolling-hour window as the 10/hour/user rate limit — `isRateLimited()` counts every attempt, `recordExchange()` fills in the in-flight entry once answered; a FLAGGED (off-topic/refused) answer is deliberately NOT recorded, because the model copies its own earlier answers and one refusal would otherwise repeat for every follow-up that hour, confirmed by replaying a real question, see `askHandler.flow.test.js`) · the prompt tells the model to answer in the language the member wrote in (it had no language rule and invented "I only speak English"; the guild has English/Spanish/Russian relay channels) · logs token usage to `claude_usage` (`feature='ask'`) · replies through the `ASK_SCHEMA` structured output `{reply, flagged}` (it replaced `parseAskResponse`, which existed because follow-ups wrote prose before the JSON and the raw blob was posted to the member; a failure now sends the canned line instead of raw model text; a reply is cut with `...` so it plus the report hint fits Discord's 2000 characters) · the prompt forbids inferring what a game mode IS from the command names, and `docs/bot-guide.md` has a "Game terms the bot can explain" section holding the only game facts it may state (anything not listed there gets a plain "I only know the commands") (add real definitions there, in your own words, to let it explain more) · falls back to a static `/help` pointer on any failure |
| `utils/handlers/askCapabilities.js` | Pure helper for `askHandler.js` · `buildCapabilitySummary(member, commands)` reads `command_permissions` through `permissions.js`'s exported `ruleRows(command, subcommand, type)`, the same lookup `enforcePermissions` uses to describe what a specific member can run and where — read-only, never calls `enforcePermissions` itself · judged PER SUBCOMMAND (the second word of each `help.js` entry; a trailing-colon token is an option, not a subcommand) and applies a command's Discord default permission (`setDefaultMemberPermissions`, read off `slash-commands/<name>.js`, e.g. `/guildduel` = Manage Server) · `visibleCommands(member, COMMANDS)` drops subcommands the member cannot run so `askHandler.js` never shows them in that member's command list (channel limits do not hide a command) · the code-level `scanUser` gate (`/scan`, `/review`, in `SCAN_USER_ONLY`) hides those commands from everyone but `SCAN_AUTHORIZED_USER` · NOT covered: Discord Integrations-tab overrides (the bot cannot read them; kept only as a backup on `link`/`scan`) |
| `utils/askChannelGuide.js` | Pure-ish helper for `askHandler.js` · `getChannelGuideText(guild)` scans `guild.channels.cache` (already gateway-populated, no REST call) for text channels whose `topic` contains the literal marker `[meerbot]` ANYWHERE in the string (not just at the start — leadership naturally writes a human description first and tacks `[meerbot] keyword, list` on a line after, confirmed live 2026-09-09 when a `startsWith`-only check silently excluded exactly that shape) and formats each as `<#id> — <full topic text>`, marker included, nothing stripped, so both the prose and the keyword line stay available for the model to match against · leadership opts a channel in just by putting that marker anywhere in its Discord channel topic — no admin panel field, no DB row · result cached in-module for 24h (rebuild-avoidance only, not an API-cost concern — the real per-DM token cost is the channel guide text itself, which is why the marker convention exists, to keep only deliberately-described channels in the prompt) · `buildChannelGuideText(channels)` is the pure, directly-testable half |
| `utils/checkinContent.js` | Pure constants for the day-4 inactivity check-in DM · `CHECKIN_MESSAGE` (the DM template) and `CHECKIN_REACTIONS` (`{emoji: meaningText}`, 4 entries: 👍 still playing/🔽 wants to step down/💤 taking a break/👋 done playing) · shared by `scan.js` (sending) and `checkinResponseHandler.js` (relaying), so the meaning text is defined exactly once |
| `utils/handlers/checkinResponseHandler.js` | Owns both halves of check-in response capture · `handleCheckinReaction` (async, `messageReactionAdd`) matches a reaction's message against a `pending` or `returned` `member_checkin_dms` row (`getOpenCheckinByMessageId`; `returned` = the member was seen active again before answering, see Database Tables), ignores anything that isn't one of the 4 valid emoji · `resolveCheckinReply` (**synchronous, no `await`**, called directly — not awaited — from `index.js`'s `messageCreate` listener BEFORE any async handler starts) looks up and updates the row only, returning it or `null` · this split exists because `index.js` fires `handleTranslationRelay`/`handleAsk` as unawaited promises back-to-back, so an async check-in handler in that same list would race `askHandler.js`'s own guard-check read against this handler's DB write, both starting at effectively the same instant · `postCheckinRelayAndConfirm(row, {user, responseLine})` posts the relay embed (to `CHECKIN_RELAY_CHANNEL_ID`) and sends the confirmation DM · the member mention/name (`checkinDisplayName`, internal) always goes in the embed **description**, never the title — Discord does not render mentions or markdown inside embed titles, confirmed live (a mention placed in `setTitle()` showed as literal raw text) · confirmed live: reacting immediately after the bot's own rapid-fire self-reactions (4 emoji added in a tight loop when the DM sends) can silently fail to register the first human reaction — a real member reading the DM first before reacting won't hit this in practice, not code-fixed |
| `admin/server.js` | Express admin panel server (binds 127.0.0.1:3001) · PM2 process `meerbot-admin` · all `/api/*` gated by `auth.js` · serves the Vite build from `admin/dist/` (static + `*` SPA fallback) · exports `app` (listens only when run directly) · routes throw and one final `errorHandler` from `admin/errors.js` answers in JSON (4xx status kept, UNIQUE = 400 with the route's sentence via `unique(message, fn)`, bad JSON = 400, unknown `/api` = 404, else 500 with the message and no stack) · Express 5 passes async rejections to the error handler (no wrapper) · `discordGet` (throws 502 on a non-2xx) and `runScript` (promise over `exec` from the repo root) · request checks in `admin/validate.js` (`validateTextJob(body, {partial})`, `validateReactionRule` on the stored row merged with the body, `validateRecurrence`) · tested over HTTP in `admin/server.test.js` · both sites' session stores are `utils/webSession.js` `UnrefSqliteStore`, which unrefs the library's cleanup timer (it otherwise kept test processes alive) |
| `admin/auth.js` | Admin panel auth/RBAC · Discord OAuth2 login, session, three tiers (read/manage/local), CSRF, audit · `OPERATIONS` registry maps each editable action to a tab + default tier (override via `panel_op_access`) · `panel_roles` = role->tier · new tabs add an `OPERATIONS` entry so they appear in the Access tab automatically |
| `admin/permissionRules.js` | `replacePermGroup(h, {deleteIds, command, subcommand, roleIds, channelIds})` behind `PUT /api/permissions/group` · the Permissions tab's Save (edit) and Remove both go through it, so old rules are deleted and new ones added in one transaction (a failure partway used to leave the old rules gone and the command open to everyone) · skips a rule that already exists, including whole-command rules, which the table's UNIQUE misses because NULL subcommands never collide |
| `admin/REMOTE_ACCESS.md` | How to expose the panel via Cloudflare Tunnel (`admin.meerbot.dev`) + OAuth setup · for going beyond localhost |
| `admin/` Vite app | Vite + Tailwind v4 + DaisyUI v5 build (mirrors `stats/`) · own `package.json` (an npm workspace of the root since 2026-12-25: one root `npm install`, one lock file, packages hoisted to the root `node_modules`) + `vite.config.mjs` (`root: src`, `outDir: ../dist`, `publicDir: ../public`) · build with `npm run build -w admin` (or root `npm run build`) · `admin/public/` is now image-only (publicDir); old inline `index.html`/`style.css`/`theme-demo.html` deleted in the migration |
| `admin/src/index.html` | Admin UI markup · **Commands** tab (command/event channel settings · the old "Channels" tab, renamed; job-owned channels are NOT here) + thresholds + **Members** tab (rename/link/merge/approve/warband) + **Warbands** tab (add/rename/archive · per-warband guild assignment, leader role, member role · a Guild Override Roles table for transfer-approval-bypass roles per guild) + **Server Structure** tab (category > channel > role permission tree, read-only + a "Refresh from Discord" button · local tier) + **Access** tab (local-only · per-op tiers, role->tier, audit log) + **Scheduled Jobs** tab (collapsible tiles, one per job — system `script_job` or panel-authored `text_job` — each job-owned channel renders as a "Posts to" select in its expanded card · `JOB_CHANNEL_KEY` map · monthly recurrence with day-of-month set to "Last day of month" reveals a Before/On offset row (N days before the last day) · a "Create Job" form at the top makes new text jobs with no code/deploy) + **Translation Relay** tab (add/remove channels in the relay, each with a language + flag emoji, plus a batch-timeout field (`translation_relay_batch_timeout_seconds`, 1-15s) controlling how long a same-author batch waits before flushing · GET response allowlists safe fields only, webhook credentials never reach the frontend) + **Permissions** tab (mount points for the shared chip-picker widget, populated by `permissions.js`) · login overlay + tier-gated controls · responsive ≤768px: hamburger drawer nav (header utilities relocate into it via matchMedia), Members table reflows to cards, other tables scroll · keeps inline FOUC theme-init `<script>` in `<head>` + `<script type=module src=./main.js>` |
| `admin/src/main.js` | Admin entry point · imports `../../shared/theme.css` + `./style.css` + all tab modules · AUTH/CSRF fetch override, `applyAccess`/`lockTiers`, theme system, config-tab rendering, bootstrap · wires the static HTML's buttons with `addEventListener` (CSP blocks inline handlers) · tabs are one list (config categories + `EXTRA_TABS`) keyed by `data-tab` · roles, channels and bot status load with a fallback so a Discord outage never blanks the page · fetch override skips the global "Client Errors" panel for 400-status `/api/*` responses (those surface as inline field errors instead, see `jobs.js`) |
| `admin/src/chipPicker.js` | Shared dropdown+chip-collection widget · `createChipPicker({ options, initial, placeholder, onChange })` returns `{ el, getSelected() }`, and `makeChip(label, onRemove)` is the one chip · used by the Scheduled Jobs mentions picker, the Permissions tab's role/channel pickers and rule chips, and the Warbands tab's Guild Override Roles so neither lists every option as a standing chip |
| `admin/src/*.js` | Tab modules split from the old inline script: `jobs.js` `reactions.js` `members.js` `seasons.js` `permissions.js` `access.js` `serverStructure.js` `translationRelay.js` `chipPicker.js` · shared mutable state in `state.js` (allConfig/channelList/roleList/COMMAND_SUBS) · `utils.js` = `escHtml` (re-exported from `shared/dom.js`, the one escape for both sites), `utcToLocal`, `api(url, {method, body})` (the one JSON call: global fetch at call time so the CSRF/401 override applies, throws the server's message on non-2xx), `act(label, url, opts)` (api + alert, resolves null on failure), `fillChannelSelect(sel, {selected, blank, keepFirst, label})` (builds options with `new Option`, never innerHTML) and `filterSelect` (never hides the blank option) · the Reactions tab's channel Refresh only re-reads the live lists (the old `POST /api/refresh-discord-data` ran `list-channels`/`list-roles`, whose `data/` snapshots the panel never reads; refresh those by hand or through onboarding) |
| `admin/src/serverStructure.js` | Server Structure tab · fetches `/api/server-structure` (reads `data/discord-structure.json`, written by `scripts/show-server-structure.js`) · "Refresh from Discord" button hits `POST /api/server-structure/refresh` (re-runs the script) · per channel: `synced` via discord.js `permissionsLocked` (deep-compares overwrites vs. parent category, NOT "zero overwrites" -- a synced channel under a category WITH overwrites still carries them copied down) · `everyoneCanView` via `permissionsFor(everyone)` (fully resolved chain: channel > category > base, not just the channel's own @everyone overwrite) |
| `admin/src/style.css` | Tailwind v4 + DaisyUI v5 entry (`@import "tailwindcss"; @plugin "daisyui";`, themes come from `shared/theme.css`) + all admin layout overrides · borders use `var(--color-base-300)` (DaisyUI's `--border` is a width, not a color) |
| `shared/theme.css` | `@import` index for all 7 per-theme files + `:root` block (hover-bg, rarity vars, radius, Discord/warband vars) + `[data-theme="autumn"]` light-mode overrides + `.theme-picker` CSS · adding a new theme = new file + import + entry in `shared/themes.js` + FOUC map in `admin/src/index.html` |
| `shared/themes/*.css` | One file per palette (caramellatte/autumn/fantasy/abyss/ocean/synthwave/aqua) · each is a single `@plugin "daisyui/theme"` block with ALL DaisyUI `--color-*` vars incl. all `-content` pairs -- paste from DaisyUI generator as-is · do NOT define `--border-color` or `--card-shadow` here (removed) · borders use `var(--color-base-300)` directly |
| `shared/themes.js` | Theme registry -- `THEMES` array (value/label/mode) + `themeMode(value)` helper · imported by both sites for dropdown and mode lookup |
| `shared/dom.js` | Frontend code both sites share · `escHtml` (all five characters, `'` included; each site's `utils.js` re-exports it) and `presenceHtml(data)` (the "Viewing" avatar stack, escapes names and avatar urls) · the presence CSS lives in `shared/components.css`, outside its `@layer` · tested in `shared/dom.test.mjs` |
| `utils/webSession.js` | Server code both sites share · `UnrefSqliteStore` (the session store with its cleanup timer unref'd), `avatarUrl(user, member, guildId)`, and db-handle-first `markPresence(h, site, user)` / `activePresence(h, site)` · admin's wrapper adds the "Local (this PC)" viewer, stats passes the session user · the library ignores a `tableName` option and always uses `sessions`, so both sites share that table (separate cookies, random ids) |
| `stats/src/style.css` | Tailwind v4 + DaisyUI v5 entry · `@import "tailwindcss"; @plugin "daisyui";` · layout + component overrides |
| `stats/src/index.html` | Public stats UI · DaisyUI component classes (`btn`, `badge`, `table`, `stat`, `card`) · Theme Preview tab shows all vars/components in active theme, removed from the DOM by `main.js` unless the address has `?preview` · `#my-stats-btn` in the header, shown only when `/auth/me` returns a `memberId` (set at login from an active `members` row with that `discord_id`, so Black Bulls visitors never get one) |
| `stats/src/urlState.mjs` | Tab and filter state in the query string, pure and tested (`urlState.test.mjs`) · `parseUrl`/`buildUrl` for `?tab=<tab>&name=<member>&<selectId>=<value>&preview` (`tab`, `name`, `preview` are reserved; empty values dropped; values `encodeURIComponent`ed so `_`, `+`, `&`, `%`, accents and CJK round-trip; `preview` is a bare flag kept on every rewrite) · `pickOption` ignores a stale value the select no longer offers (seasons self-prune) · `rememberUrl`/`takeRememberedUrl` (sessionStorage key `meerbot-stats-url`) keep a logged-out link, `preview` included, through the OAuth round trip, since `/auth/callback` redirects to `/` · `main.js` rewrites the address with `replaceState` on tab and select changes and restores selects after a tab's first init · editing the query reloads the page, so there is no `hashchange`-style listener · was a `#tab/name` fragment for one day (2026-12-26), switched before any link was shared · only `<select>` controls are in the address; multi-member checkbox pickers stay out
| `stats/src/charts/member.js` | Member tab · `initMember(me, {name, season})` (keeps its promise; `whenReady()` lets My Stats wait for the roster), `showMember(name, season)`, `memberUrl()`, `myName()` (looks the viewer up by `memberId`, so a rename after login still finds them) · season and name resolution live in `stats/src/memberPick.mjs` (tested: only seasons with `hasData` are offered, `all` = All seasons, anything else falls back to the active season; exact case-insensitive name match) · the address is written only while the tab is visible, and the request counter is bumped before the not-found return so a slow earlier reply cannot overwrite it · its selects use classes (`.member-pick`, `.member-season`, `.member-boss`), not ids, so the generic select writer skips them and this module owns `?tab=member&name=<name>&season=<id|all>` (`all` = All seasons; a missing season means the active one) · picker is `/api/members`, a name is matched case-insensitively and exactly, else "No stats for that member" · fetches `/api/member/:id`, drops stale replies by a request counter · four tiles, five history cards each with the member line and a dashed top-10 average line (rank axes reversed and starting at #1), a rankings table plus AFK Stages, and a full-width Snapshot history table (scrolls inside its card, sticky header, gains green and drops red) · charts are created once and updated in place with a `_recolor` hook |
| `utils/memberPage.js` | Data for the stats member page, pure functions over a db handle (tested on an in-memory DB) · `memberPageData(h, id, {seasonId})` returns null for an inactive or pending member, else `{season, member, tiles, power, crests, damage, supremeArena, dreamRealm[], rankings, history}` · `history` is one row per scan newest first (`date, power, change, rank, lastActive`; change is against the scan before, null for the first; rank counts everyone in that scan with more power, so ties share a rank) · the power tile's rank uses the same tie rule over active, non-pending members of the latest scan · history series are `{labels, member, top10}` where `top10` is `top10Average` of that date's 10 best (power and crests highest, ranks lowest) · `seasonWindow` turns a season into a date range: from its first snapshot to the day before the next season's first snapshot (by date, not id), open-ended for the newest season, so daily Dream Realm scans after the last roster scan still count (the week window is `weekStartOf(from)..to`) · Dream Realm boss order uses `MIN(sort_order)` by name because a boss can be listed in two seasons (joining on name double-counted scores) · the reply's `season` is the season actually applied (null when the id has no snapshots) · the Rankings top-10 counts only active, non-pending members · `seasonsWithData` feeds `hasData` on `/api/seasons` · crests filter `crests IS NOT NULL`, damage `damage > 0` · `latestRankings` is shared with `/member` (checked identical against the old queries for every active member) · no notes, warnings, check-ins or AFK reasons, by design |
| `utils/statsLinks.js` | `statsUrl(query, host = STATS_PUBLIC_HOST)` (strips scheme and trailing slash, null when unset), `memberStatsUrl(name)` (`?tab=member&name=<encoded name>`), `statsLinkRow(label, url)` (an ActionRow with one Link button, or null) · used by `/member` ("Full stats") and the weekly summary |
| `GET /api/member/:id` (stats) | `memberRoute` in `stats/server.js` (exported for a direct handler test) · 400 for a non-positive-integer id, 404 `{error:'No stats for that member'}` when `memberPageData` is null, `?season=` parsed as a positive integer or ignored · behind `requireMember` like every `/api` route |
| `stats/src/charts/guildDuel.js` + `guildDuelDamage.mjs` | Stats Guild Duel tab · crests line chart plus a damage bar chart (same Warband/Period/Members selectors) and a Damage column in the Had Crests table · `/api/guild-duel` = `crestReport` + `damageReport` (`utils/guildDuelRows.js`, weeks with 10+ damage rows only, AFK via `utils/duelWeeks.js`) · pure display rules in `guildDuelDamage.mjs` (No damage / AFK / blank) · charts must update in place, never destroy and recreate in `_recolor`, or the theme-recolor loop throws · needs `pm2 restart meerbot-stats --update-env` since `stats/server.js` changed |
| `ecosystem.config.js` | PM2 multi-process config · defines `meerbot` (bot, `index.js`), `meerbot-admin` (`admin/server.js`), `meerbot-stats` (`stats/server.js`), `meerbot-test` (bot only, from the separate `DiscordBotAfkJ-test` checkout · not started by default, see Test Bot) |

### Slash Commands
| Command | Notes |
|---|---|
| `/ping` | Latency check with tiered quips · tiers in config.js |
| `/scan` | **Since 2026-12-25 (Phase 3, design `docs/superpowers/specs/2026-12-25-scan-runs-handoff-design.md`):** the bot inserts a `scan_runs` row (`createDiscordRun`, status `launching`, channel + requester), runs the adb check, then starts the scraper through `cmd.exe /d /c start "" /b <python> <script> [--guild] <mode flags> --run-id <id>` (`launchSpec`, detached, stdio ignored). The `cmd` parent exits at once, so PM2's restart (`taskkill /T` on the bot's tree) never reaches the scan; a plain `detached: true` child keeps the bot as parent and dies with it (spiked). The bot never reads stdout. The miner's `run_guard.begin_run` adopts the row (`running`, pid, log file, `run_started_at` shared with `scan_timings`), a stdout observer collects snapshot id, member count, review names, mode result lines, the aborted mode and a 15-line tail, and `finish_run` writes the outcome on every exit path (normal end, an escaped exception via `sys.excepthook`, a watchdog's `record_abort`, a busy exit). Status: `busy`, `failed`, `partial` (stopped after the snapshot or a saved mode), `complete`; the bot adds `lost` for a `launching` row older than 5 min or a `running` row older than 2 min whose pid is gone, or any `running` row older than 3 h (pid reuse after a reboot) (`staleRuns`, `isAlive` via `process.kill(pid, 0)`). The miner retries its row writes while another writer holds the DB lock (`_db_write`), never touches a row the bot already ended, and records a nonzero `sys.exit` from argument parsing as failed (`record_system_exit`). `utils/scanReporter.js` polls every 30 s and at startup, claims each finished Discord row once (`UPDATE ... WHERE reported_at IS NULL`, act on `changes === 1`: a restart mid-report loses that report rather than posting twice), posts it with the Phase 1 builders (a channel fetch that fails leaves the row unclaimed for the next poll, until 10 min after it ended, then the follow-ups run without a post) (`scanReport`, `failureReport`, `clashfrontsReviewPing`) via `rowToReport`, and runs `runPostScanSteps` when `snapshot_id` is set and the status is partial or complete, even if posting failed. Terminal runs get an `origin='terminal'` row and nothing else. `guild:false` (a boolean option) skips the roster scan only; modes still follow `resolveModeFlags`; nothing resolved = ephemeral refusal. Earlier behaviour (kept for history): replies before the adb check · each scan mode is also an optional boolean option (`horn_rally:`, `arena:`, ...): unset keeps the admin Scan Modes default, `true` adds it to this run, `false` skips it (`resolveModeFlags`) · the output is read once by `readScanOutput` and judged by `scanOutcome`: `SCAN_BUSY` (another scan holds the miner's `scan.lock`) = "already running", no saved snapshot = failure with the output tail, a watchdog stop after the snapshot saved (`MODE_ABORTED: <mode>`) = partial success that names the stopped mode and still runs every follow-up, failed and partial replies point at the run's `logs/scan-*.log` (`LOG_FILE:`) · the report is split under Discord's 2000-char limit (`chunkLines`), and the follow-ups below run after it whether or not the report sent, in their own try/catch that posts one line if they fail · the optional Guild Duel Damage mode (`SCAN_GUILD_DUEL_DAMAGE`, off by default, admin Scan Modes tab) runs `--guild-duel-damage`: Saturday to Sunday UTC only, reads each member's total damage from the Total Duel Merit Rankings list and saves it as `damage` on that week's `guild_duel_rankings` row, which the Monday Battle Report scan later fills with crests and rank (design: `docs/superpowers/specs/2026-10-24-guild-duel-damage-scan-design.md` in the miner repo) · the optional Horn Rally mode (`SCAN_HORN_RALLY`, off by default, admin Scan Modes tab) runs `--horn-rally`: Battle Modes > Events > Horn Rally > Rankings, reads only the names on the Member Damage Rankings list (guild-only, no filter) and records each matched member as present for that UTC date in `horn_rally_attendance`, skipped when no horn is open · then logs an automatic `Offline 3+ days` warning (`recordOfflineWarnings`, once per absence streak, linked to Discord or not, see `/warn`) for each member the inactivity alert will list, then posts inactivity alert (active members only, AFK excluded) · then tags still-pending check-ins whose member has played since the DM (`last_seen_approx` later than `sent_at`) as `returned` (`db.markReturnedCheckins`), then sends day-4 check-in DMs (one day past the alert threshold, once per absence streak — see `member_checkin_dms`) · authorized user only |
| `/member` | Member stats + power growth line chart (QuickChart POST → short URL, via `utils/quickchart.js`; the stats still post without the chart if QuickChart fails) · Guild Duel Crests and Guild Duel Damage fields come from `latestDuelWeek` (the latest week with crests and that same week's damage, `utils/guildDuelRows.js`): damage reads `567B`, `No damage` when the week has damage data (`weekHasDamageData`, 10+ members with damage) and the member has none, `·` for a week from before damage capture, and `AFK` in both fields when the member was AFK that week (`isMemberAfkForWeek`, same rule as the recap; numbers are kept with ` · AFK` when an AFK member still attacked); the AF AFK field now also says `Yes · no return date` for an open-ended AFK · the 🎺 Horn Rally field (`utils/hornRally.js`) shows the latest horn on record as `2026-11-06 · Participated`, or `Missed` (tagged `· AFK` if they are AFK now) with a `last attended` line, or `·` when no horn has been scanned |
| `/invasion` | Alert the Homestead role that a homestead is being invaded · optional `name` (in-game, autocomplete) or `user` (linked Discord) · defaults to caller · posts an embed + role ping to `HOMESTEAD_CHANNEL_ID` |
| `/guild chart` | Multi-line power growth for all members (QuickChart POST → short URL via `utils/quickchart.js`, which checks the response and returns null on failure) |
| `/guild unlinked` | Active members with no Discord account linked |
| `/guild seasongrowth season:` | Every active member ranked by power growth descending, per-member start = their own first `member_snapshots` row tagged with that season, end = their own last row tagged with that season · a member with only one tagged snapshot shows `+0`, never excluded · output chunked 50 members per embed (Discord embed/message size limits) |
| `/guild seasontonow season:` | Same start as `seasongrowth`, but end = that member's single most recent snapshot overall, any season tag · lets an in-progress season show growth-so-far past its own last tagged scan |
| `/afk set/clear/list` | AFK management · set_by stores Discord user ID (not username) |
| `/link` | Links a Discord user to an in-game name · overwrites: an account already linked to another member is moved (that member is unlinked) and a name linked to another account is replaced, the reply says what moved · the admin panel's link does the same (`linkDiscord` in `utils/members.js`) · an unknown name adds a new member row with a spelling warning |
| `/rename` | Corrects an in-game name · merges into the target via `mergeMembers` if that name already exists |
| `/review` | list / approve / merge / remove / return · manage `pending` members + mark members left (`remove` → inactive) or reactivate (`return`) · scan user only |
| `/note` | Adds/views notes on a member |
| `/promocodes` | Lists the last 10 promo codes saved by `promoCodeHandler` (code + posted date) with a link to the promo codes channel · ephemeral · `enforcePermissions('promocodes')` gated since 2026-11-16, so it is open to everyone until a rule is saved on the admin Permissions tab |
| `/titles titlename:` | Look up a title earned via an easter-eggs forum post · autocomplete over known titles · ephemeral embed with a jump link to every message referencing that title (multiple links when more than one member posted about it) · `enforcePermissions` gated |
| `/afkstage stage:` | Look up an AFK stage from the AFK stages channel (`1569578942585774151`, a plain text channel, not a forum) · label = number with optional `P`/`A`/`PA` prefix, each a separate stage (`127` does not match `P127`) · `stage` accepts `127`, `p127`, `[PA127]` (case-insensitive, brackets optional, leading zeros stripped) · autocomplete over known labels with post counts, sorted by number then prefix · ephemeral embed with a jump link per post · `enforcePermissions('afkstage')` gated · posts are indexed by `utils/handlers/afkStagePostHandler.js` (`afk_stage_posts`, see Database Tables) · design written in conversation, no spec file |
| `/birthday` | Birthday registration (register / list / remove) |
| `/anniversary` | list / upcoming / set · upcoming guild anniversaries (ephemeral) · `set` overrides a member's first_seen date |
| `/wishlist` | add / list / remove · guild feature wishlist · permissions managed via Discord |
| `/season` | add / activate / inactivate / allyadd / allyremove / allylist · ally season + server management |
| `/recruitment` | add / list / update / remove · prospect tracking · 2-day follow-up reminder via job scheduler |
| `/newsletter note add/list/remove` | Capture notes/events between issues for the next newsletter |
| `/newsletter generate` | Claude-drafted newsletter using notes + DB context (new members, anniversaries, season) since last newsletter |
| `/newsletter seed` | Import past newsletters from the Discord newsletter channel into DB (re-runnable) |
| `/clashfronts signedup` | List members who signed up for Clashfronts, with selected/unselected status · ephemeral |
| `/clashfronts notsigned` | Active, non-AFK members not yet in `clashfronts_signups` · ephemeral |
| `/clashfronts remind` | Posts to `CLASHFRONTS_REMINDER_CHANNEL_ID`, `@mention`s every not-signed-up linked member (chunked in batches of 50 for Discord's content/mention limits), lists unlinked members separately · no code-level permission gate |
| `/hornrally list participated: date:` | Lists who did (`yes`) or did not (`no`) take part in one Horn Rally, from `horn_rally_attendance` (see `/scan`'s Horn Rally mode) · `date` autocompletes the recorded event dates with head counts, empty = latest, a date with no data is refused with the recorded ones · `no` = active, non-pending members with no row for that date, AFK members tagged (not excluded, the point is to see everyone who did not show) · `setDefaultMemberPermissions(ManageGuild)` + `enforcePermissions('hornrally', sub)` · ephemeral · queries in `utils/hornRally.js` (take a db handle, tested in memory) |
| `/guildduel low` | **Damage context (2026-10-26):** a 🚩 section (`zeroSection` in `utils/guildDuelLowFormat.js`) lists active, non-AFK members who earned at least one hit's worth of crests (200) but have no damage recorded in a week that has damage data (10+ members with damage); each flagged member also gets a `↳ damage:` note = share of crests spent (their damage per crest earned against that week's guild mean damage per hit, averaged over the lookback weeks that have damage data, shown as `100%+` from 100) and whether it is at or above `GUILDDUEL_HIT_FLOOR` percent of the mean hit; damage never adds a flag by itself, weeks without damage data accuse nobody, AFK weeks are skipped, and the footer warns that a missed scan read can show a false zero ·  Members falling short on guild activity · pure logic in `utils/guildDuelLow.js` (`evaluate`, tested), command only loads rows and renders an ephemeral embed · no spender list, deliberately (a median barely moves for a few high spenders, and they can only land on the high side) · **flagged if** (a) crests are more than 1,000 under that week's guild median in 3+ of the last 8 weeks that have crest data (4+ weeks of data), OR (b) any complete week in the last 8 CALENDAR weeks has activeness under 500 · the crest gap is additive, not a percentage, because collective quests (~150/day) and vanguard wins (up to ~300/day) shift everyone equally, so a guild-wide dip cancels out · a crest total is only ~200/day personal quests, the rest is collective, vanguard, AFK/DR rank (power-driven) and spending, so a low gap can mean rank/power rather than effort · still flagged on purpose (low crests cost the guild rewards either way, and it informs whether to take on more active players) · the stats-site activeness chart draws its red dashed "Low activeness threshold" line from this same `GUILDDUEL_ACTIVENESS_MIN` setting (`/api/activeness-history` returns it as `threshold`, `stats/src/charts/activeness.js` falls back to 500), so the chart and the command always agree, and the stats site needs a rebuild plus `pm2 restart meerbot-stats` to pick up changes to that wiring · activeness only counts weeks whose final scan landed Fri 18:00 UTC or later (`db.py` `save_snapshot` overwrites one row per week, so an early last scan under-reads everyone) · activeness uses a calendar window because one bad week triggers it, crests use the last 8 weeks with data because crest scans have gaps and the rule needs a pattern · any week overlapping an AFK period (`member_afk_history` spans + current `member_afk` rows, open-ended if no return date) is skipped for that member in both checks and left out of the weekly median, footer notes how many members had weeks skipped · all six numbers are editable in the admin panel Config tab under Thresholds (`GUILDDUEL_ACTIVENESS_MIN`, `GUILDDUEL_CREST_GAP` entered as a positive number of crests under the median, `GUILDDUEL_FLAG_WEEKS`, `GUILDDUEL_LOOKBACK_WEEKS`, `GUILDDUEL_MIN_WEEKS`, `GUILDDUEL_HIT_FLOOR` = Damage Floor as a percent of the guild mean hit, default 50), covered by the existing `config.thresholds` access op · `thresholdsFromConfig` in the module reads them per run and falls back to `THRESHOLDS` on blank/zero/negative/non-numeric input, and a test pins the `CONFIG_META` defaults to `THRESHOLDS` so they cannot drift · the Config tab draws them in their own bordered "Guild Duel" box (generic mechanism: a `CONFIG_META` entry with `group` is split out of the plain table into a titled box, titles/notes in `GROUP_INFO` in `admin/src/main.js`, and an optional `hint` renders as a small note under the description) · values are read from the DB on every command run, so a change applies to the next `/guildduel low` with no restart (the tab's global "changes take effect after bot restart" banner does not apply to these) |
| `/guildduel recap date:` | Public embed, numbers only, no names · `utils/guildDuelRecap.js` (pure, takes a db handle, tested in `guildDuelRecap.test.js`) · `date` = any day in the Mon-Sun UTC duel week, autocomplete lists finished weeks with data (a week has data when 10+ members have damage AND crests), empty = latest finished · replies ephemerally for an invalid date, a week before our first damage data (2026-10-19, "we weren't capturing data"), the in-progress week ("check again next week"), a future week, a week with damage but no crests yet ("after Monday's scan"), or a gap week · numbers: hits = crests/200, average = total damage / total hits over non-AFK dealers, yardstick = the guild MEAN damage per hit (total damage / total hits, changed from the median on 2026-10-26 to match `/guildduel low`), group 1 = crests (at least 200) but no damage, group 2 = dealers under the shared `GUILDDUEL_HIT_FLOOR` share of the mean hit (default half, adjustable on the admin Config tab, shared with `/guildduel low`), unspent damage estimated at the mean hit · AFK rule: excluded if a CURRENT `member_afk` record started before the week ended (and its return date was not before the week), or an `member_afk_history` row overlaps the week; AFK that began after the week does not exclude · same `/guildduel` permission rules (Manage Server default, adjust on the admin Permissions tab) · design `docs/superpowers/specs/2026-10-26-guildduel-recap-design.md` |
| `/guildduel missing type:damage` | Optional `type` (`crests` default / `damage`) · `damage` lists active, non-pending members with no `damage > 0` row for the CURRENT duel week (`weekStartOf(today)`, not the minus-7 period the crests check uses), AFK members tagged `· AFK` not hidden, plus when the damage scan last ran · the weekend scan only stores members it read on the list (no zero rows exist), so "no hit yet" = no row · refuses until the week has damage data (10+ members, `weekHasDamageData`) so a pre-scan week never lists everyone · a missed scan read can show a false zero · query is `noDamageForWeek` in `utils/guildDuelRows.js` · ephemeral |
| `/guildduel missing` | Active, non-pending members with no `guild_duel_rankings` row with crests for the current Battle Report week · ephemeral · same list the miner's scan prints after a Guild Duel run · a row is only 'done' once it has crests: the weekend damage scan can create a damage-only row (`damage` set, `crests`/`rank` NULL) that the Monday Battle Report scan later fills, so every reader of `guild_duel_rankings` filters `crests IS NOT NULL` (shared SQL in `utils/guildDuelRows.js`, used by this command, `/member`, `/guildduel add` and the stats `/api/guild-duel`) |
| `/guildduel add name: crests: rank:` | rank is OPTIONAL since 2026-10-26 (the ornate rank glyph is almost never captured and only crests matter): leaving it out inserts an empty rank and never overwrites an existing one (`COALESCE(excluded.rank, rank)` in `upsertCrests`) ·  Writes one `guild_duel_rankings` row (UPSERT on member+period that sets only rank, crests and scanned_at, so a weekend `damage` value survives) for the current week · name autocompletes active members · `setDefaultMemberPermissions(ManageGuild)` since unconfigured commands are otherwise open to everyone · period via `utils/guildDuel.js` `guildDuelPeriodKey()`, a JS port of the miner's `guild_duel_period_key` (Monday of the current week minus 7 days, UTC) · keep the two in sync |
| `/warn add member: reason: expires:` | Adds a warning · free-text reason (max 500), `expires` is `YYYY-MM-DD` (end of that UTC day, must be a real future date), default 3 months · replies with how many are now active · Manage Server by default |
| `/warn edit member: warning: reason: expires:` | Amends only the fields given · created_by/created_at never change · log row keeps old and new values · picker = the member's newest 25 warnings, active first · Manage Server by default |
| `/warn expire member: warning: note:` | Ends a warning now (`ended_at`/`ended_by`), keeps it in history · picker = active only · optional note goes in the log row · Manage Server by default |
| `/warn strike member: warning:` | Deletes a warning permanently behind a confirm button (see `warnStrikeButtonHandler.js`) · only a `strike` log row remains (who, which member, when, no contents) · Manage Server by default |
| `/warn list member:` | One member's whole history, active count first, then every warning (active, expired, ended early) newest first with `#id`, who added it, dates and edit lines · chunked across ephemeral embeds · NOT surfaced in `/member` (open to everyone) · Manage Server by default |
| `/warn report include_expired:` | `/guildduel low`-style report: members with 1+ active warning ranked by active count, with the latest warning's date and truncated reason (no per-kind grouping, warnings have no type) · `include_expired` also lists fully lapsed members with all-time totals · Manage Server by default |
| `/glory cta time1: time2: duration:` | Clash of Glory battle-time vote · two UTC HH:MM options, 2 distinct random emoji per run from `utils/glorycta.js`'s 40-entry `EMOJI_POOL` (never fixed/admin-set) · `<t:UNIX:t>` Local + UTC per option, independent "next occurrence" rollover · non-pool reactions silently stripped, both-emoji counts in both tally columns · one-shot `scheduled_jobs` tally job auto-posts results + unpins + strips its own Cancel Vote button after `duration` hours · post/react/pin/DB-write failures clean up the partial message + job row so nothing orphans |
| `/glory confirm time:` | Untimed yes/no/maybe (✅/❌/🤔, fixed not randomized) availability check for a decided UTC time (Local + UTC shown, same as `cta`) · one vote per person (reacting with a different option swaps it, doesn't stack) · no timer, no auto-tally, `glorycta_polls` row never auto-cleaned |
| `/glory count message:` | Tally live reactions on a `/glory cta` or `/glory confirm` post via a pasted Discord message link · posts results in that post's own channel · votes are never persisted to the DB, only read live off the Discord message's own reactions |

### Database Tables (key ones)

Schema ownership: the miner (`AFKDataMining/src/db.py`) owns the shared scan/identity tables (members, snapshots, member_snapshots, name_corrections, member_name_history); the bot owns everything else, including `guilds`/`warbands` (Discord role/membership management is a bot concern, even though the miner still reads `warbands` to resolve OCR'd names during scanning). CREATE statements always reflect the current shape · schema changes are ALTERed once against guild.db then folded into the owner's CREATE, no migration trail on startup.
- `members` · ingame_name (canonical, UNIQUE), discord_id, first_seen, `active` (latest-scan-only · 1 iff read in the most recent scan, else 0 · re-found = auto-reactivated), `last_scanned_at` (when last actually read by a scan), `pending` (scanner couldn't match read → awaiting /review), `warband_id` (current warband · synced from scan, manually overridable)
- `guilds` · top-level guild (RKF RiffRaff, RKF Black Bulls (renamed from RKF Frop 2026-11-16, the name is a code key in guildRegistry.js KNOWN_GUILDS and guildEntries.js LEGACY_WELCOME_KEYS), RKF Frop (a NEW, different guild created after the rename, deliberately not seeded anywhere in code, so its ids are set by onboarding or by hand), plus any onboarded with `scripts/onboard-guild.js`) · id, name UNIQUE, `override_role_ids` (JSON array of Discord role IDs that bypass transfer approval for this guild, e.g. Riff/Raff), `guild_role_id`, `leader_role_id`, `category_id`, `main_channel_id` (Discord ids, all TEXT, nullable)
- `guild_channels` · id, guild_id (FK), kind (`channel` | `shared_grant`), key, discord_id · UNIQUE(guild_id, kind, discord_id) · `channel` rows are the four non-main channels (`battledrills`, `guildduel`, `clashofglory`, `clashfronts`); `shared_grant` rows are the existing categories/channels the guild role was granted access to, plus one sentinel row with key `grants_complete` written when the grant phase finishes (onboarding treats a guild as complete only once it exists, so a failed grant is resumable)
- `warbands` · sub-unit within a guild (id, name UNIQUE, sort_order, archived, `guild_id` FK, `leader_role_id` · must approve transfers into/out of this warband, `member_role_id` · granted/removed on transfer) · rename here propagates everywhere
- `snapshots` · one row per scan run
- `member_snapshots` · power/activeness per member per snapshot · `season_id` (nullable FK → `ally_seasons.id`, added 2026-09-23) · stamped with whichever season is currently `active` at scan time (`_active_season_id()` in the miner's `db.py`), on every write path of `save_snapshot()` · every pre-existing row was backfilled flat to `season_id = 1` — NOT inferred per historical scan date, so "earliest snapshot tagged with season 1" is the oldest scan in the whole DB, not a meaningful season-1 start date · used by `/guild seasongrowth`/`seasontonow`
- `member_afk` · active AFK records · return_date is YYYY-MM-DD
- `member_afk_history` · member_id, started_at, ended_at, return_date, reason · one row per finished AFK period, written by `utils/afkHistory.js` (`archiveEnded` on `/afk clear` and when `/afk set` replaces an existing row, `archiveExpired` in `afkExpiry.js` with ended_at = end of the return day) · history starts the day this shipped, earlier AFKs were deleted unrecorded · read by `/guildduel low` to exempt AFK weeks
- `guild_duel_rankings` · member_id, period_start (Monday of the week measured), rank, crests, scanned_at, `damage` (INTEGER, raw units: `567B` is 567000000000), damage_scanned_at · PK (member_id, period_start) · owned by the miner · two independently scanned halves of one week: crests/rank from the Monday Battle Report scan (`scanned_at`), damage from the Saturday-Sunday damage scan (`damage_scanned_at`), so a row can be damage-only, crests-only or both · anything meaning 'has crests' filters `crests IS NOT NULL` (`utils/guildDuelRows.js`) · both writers are UPSERTs that touch only their own columns, never `INSERT OR REPLACE` · `mergeMembers` combines overlapping weeks field by field
- `horn_rally_attendance` · member_id, event_date (the horn's date, `YYYY-MM-DD`, always a Friday: the miner maps a late scan to the most recent Friday on or before its UTC date), scanned_at · PK (member_id, event_date) · owned by the miner · a row means the member was on that day's Horn Rally Member Damage Rankings list, so presence is the only signal and absence is simply no row · one horn runs a single day: a re-scan for the same Friday only adds newcomers and refreshes scanned_at, a later date starts new rows, nothing is ever deleted · `mergeMembers` collapses overlapping dates and repoints the rest · meant to feed participation reporting later
- `scheduled_jobs` · unified job queue · id, type (`script_job`/`text_job`/`remindme`/`recruitment_followup`/`glorycta_tally`), fire_at, recurrence (`daily:N`/`weekly:N`), enabled, `last_day_offset` (nullable, meaningful only when `day_of_month=-1`: N = fire N days before the last day of the month; NULL/0 = on the last day)
- `text_jobs` · sub-table for type='text_job', FK `job_id` → scheduled_jobs · name, channel_id, title, body, mentions (JSON array), days_of_week (comma-separated ISO 1-7, NULL = every day), log_name (UNIQUE) · fully panel-authored, no code file needed
- `glorycta_polls` · one row per open `/glory cta` or `/glory confirm` post · `kind` (`cta`/`confirm`), `job_id` (nullable FK → scheduled_jobs, ON DELETE CASCADE · set for cta's one-shot tally job, NULL for confirm which has no timer), `message_id` (UNIQUE, the lookup key for the reaction guard + `/glory count`), `channel_id`, `emoji_a`/`emoji_b`/`emoji_c` (emoji_c nullable, only used by confirm's third "maybe" option), `label_a`/`label_b`/`label_c`, `fire_at_a`/`fire_at_b` (nullable, cta only) · confirm rows are never auto-deleted (no cleanup mechanism, accumulates by design); cta rows are deleted by the tally handler once it fires
- `scheduler_log` · one row per job execution, no uniqueness constraint · every fire logs, including an accidental same-day double-fire — that's deliberate, so duplicates are visible instead of hidden · pruned to 90 days by `jobLog.js`
- `name_corrections` · OCR correction map
- `bot_config` · key/value admin overrides · precedence: DB > ENV > hardcoded default
- `wishlist` · id, item, priority (high/medium/low), submitted_by (Discord user ID), submitted_at
- `ally_seasons` · id, name UNIQUE, active (0/1) · multiple can be inactive; seasons prepped before going active
- `ally_servers` · id, server_number, season_id · UNIQUE(server_number, season_id) · cascades on season delete
- `recruitment` · id, name, power, server_id, dr_rank, sup_arena_rank, lab_rank, dual_rank, interest, response, status (scouting/invited/joined/declined · default scouting), contacted_at, created_by, created_at
- `recruitment_followups` · id, job_id (→ scheduled_jobs), user_id, recruitment_id, channel_id · 2-day follow-up reminder
- `panel_roles` · role_id (PK), tier (read/manage/local) · maps Discord roles to admin-panel access tiers · seeded Riff/Raff→manage, RiffRaffians→read
- `panel_audit` · id, discord_id, action, target, at, `site` (default `admin`) · one row per successful admin-panel mutation (actor = Discord ID, or `local`) · shared with the stats site (`site='stats'`), which only ever writes a `LOGIN` row (no mutations to audit there) · `admin/auth.js` `recentAudit(limit, site='admin')` filters by site
- `panel_op_access` · op_key (PK), tier · per-operation tier override (set via the Access tab) · absent = use the code default in `auth.js` `OPERATIONS`
- `panel_presence` · PK (`site`, `discord_id`) · site defaults `admin` · name, avatar, last_seen · heartbeat for "who's actively viewing" each site independently (same Discord user can show present on both at once, composite key prevents collision) · each page polls its own `GET /api/presence` every 45s, active = seen within 2 min · header shows other active viewers as a hover-fanning avatar stack · logins also write a `LOGIN` row to `panel_audit` tagged with that site
- `sessions` · auto-created/managed by `better-sqlite3-session-store` for admin-panel logins
- `promo_codes` · code (UNIQUE), posted_at (ISO datetime), message_id · auto-populated by `promoCodeHandler` on every new message in the promo codes channel · seeded via `scripts/backfill-promo-codes.js` · use `getRecentCodes(n)` from the handler for the planned on-join welcome feature
- `title_posts` · id, title (NOT unique — multiple messages can reference the same title), message_id (UNIQUE — an edit upserts the existing row rather than duplicating), thread_id, message_url, posted_by, posted_at · schema owned by `titlePosts.js` `ensureTitlePostSchema`, auto-populated by `titlePostHandler` from `[Title]`-prefixed replies inside easter-eggs forum threads (and removed when the post is deleted) · seeded via `scripts/backfill-title-posts.js` (2026-09-17: 21 real posts across 4 threads; one older thread, "Echoes of Dissent", uses a pre-bracket numbered-list format and was deliberately left unscanned — see gotcha below)
- `afk_stage_posts` · id, label (normalized `127`/`P127`/`A127`/`PA127`, each its own stage), message_id, message_url, posted_by, posted_at · UNIQUE(message_id, label), so one message can sit under several labels · schema owned by `afkStages.js` `ensureAfkStageSchema`, auto-populated by `afkStagePostHandler` from the AFK stages channel, read by `/afkstage`
- `translation_relay_channels` · id, channel_id (UNIQUE), language, flag_emoji, relay_group (default `'default'` · schema supports multiple independent relay groups, v1 only uses one), webhook_id/webhook_token (cached per-channel webhook creds · **never** exposed via `GET /api/translation-relay`, which allowlists only id/channel_id/language/flag_emoji — the webhook token is a non-expiring bearer credential) · admin-panel managed via the Translation Relay tab
- `translation_relay_messages` · one row per relayed copy of a BATCH, INCLUDING the source (not one row per message — a batch of several same-author messages collapses to a single row per channel) · id, relay_group_message_id (shared across every copy of the same logical batch — the source row's own `id`, so `row.id === row.relay_group_message_id` is the source-vs-copy discriminator used by edit/delete sync), channel_id, message_id (UNIQUE · the batch's first/ANCHOR message id for the source row, the sent webhook message id for target rows), author_id, author_display_name, language, text (all batched lines joined, never includes a reply's quote-prefix — that's send-time-only, added by `processTranslationRelay`/`resyncRelayGroup` on top of the stored text), `batch_message_ids` (`{messageId, text}[]` as of the attachments/edit/delete-sync feature — was a flat `string[]` of message ids only before; the richer shape lets edit/delete sync resolve and rebuild one line of a multi-message batch precisely, not just quote-lookup any line · every row is in the object shape, the old flat rows were rewritten and the startup rewrite removed 2026-12-25 · a flat string entry would make `json_extract` in `getRelayMessageByMessageId` throw for every lookup, so never write one), `last_line_text` (just the final batched line, translated for that row's language · used for reply-quote prefixes so a multi-line batch quotes only its last line, not the whole batch) · `extra_message_ids` (JSON array of string ids, default `'[]'`: the 2nd..Nth message of a copy that was split for Discord's 2000-char limit, `message_id` stays the first/anchor · empty on source rows and on copies that fit in one message) · used to resolve reply-quoting (look up what a reply references, then find that logical batch's copy in the replying channel's own language)
- `claude_usage` · id, feature (`'translation'` | `'ask'` | `'newsletter'` | `'anniversary'`), ref_id (feature-specific — source message_id for translation batches and their edit/delete re-translations, asking user's Discord id for ask, issue number for newsletter, in-game name for the OG anniversary message), input_tokens, output_tokens, target_count (nullable, translation-only — languages in that batch), created_at · one row per Claude API call that returns (a refused, cut-off or empty reply is recorded before `complete()` throws), written by `utils/claude.js` `complete()` (the only way the bot calls Claude, and it refuses a call with no feature), so a reply that then fails to parse is still counted, since it was billed · not logged when the API call itself fails · rows before 2026-12-23 miss the OG messages and relay edit/delete re-translations · was two separate tables (`translation_usage`, `ask_usage`) until 2026-08-15, consolidated into one so total or per-feature cost is a single query instead of unioning by hand · `/newsletter generate` uses `claude-sonnet-5-6` (not Haiku like translation/ask), so its cost-per-token is different — don't assume a flat rate across features when totaling cost
- `member_checkin_dms` · one row per day-4 inactivity check-in DM sent · member_id, discord_id, `dm_message_id` (matches a later reaction back to this row — `NULL` only for a `dm_failed` row, since no message was ever sent), sent_at, days_inactive_at_send, `status` (`pending`/`responded_text`/`responded_reaction`/`dm_failed`/`returned`), response_text, response_emoji, responded_at, `returned_at` · `returned` (added 2026-10-25) means the member played again (a `member_snapshots` row whose `last_seen_approx` is later than the DM's `sent_at`, the same test the eligibility query uses) before they answered: set by `db.markReturnedCheckins()` right before `sendInactivityCheckins` in `/scan`'s post-scan block, records when they were first seen back, and never sets `responded_at` (they logged in, they did not answer) · a reaction on the specific DM still counts for a `returned` row (`getOpenCheckinByMessageId`, pending or returned) but a typed DM does not (`getPendingCheckinByDiscordId` stays pending-only), so a returned member's later DMs reach Ask MeerBot instead of being swallowed as a stale check-in reply · a member can have many rows over time (one per absence streak, not collapsed) — the eligibility query (`db.getMembersEligibleForCheckin`) treats a member as freshly eligible again once their `last_seen_approx` is later than their latest DM's `sent_at`, even if an older row already resolved (the miner keeps ONE snapshot row per week and overwrites it each scan, so "a later snapshot shows them active" cannot see most returns; changed 2026-11-02, same signal the `/warn` automatic warning uses) · repointed (not collision-collapsed) by `mergeMembers`, same shape as `member_notes`/`member_name_history`
- `member_warnings` · id, member_id (FK), reason (free text), created_by (Discord id, or `bot` for the automatic one), created_at, expires_at (ISO), ended_at/ended_by (set by `/warn expire`) · active = not ended and not past expiry, derived at read time, no background job · a record, nothing happens automatically because a warning exists · repointed by `mergeMembers`
- `warning_log` · id, warning_id (NO FK, the row may be deleted), member_id, action (`add`/`edit`/`expire`/`strike`/`auto_add`), actor (Discord id or `bot`), at, detail · `edit` detail = JSON of old/new values, `expire` detail = the note, `auto_add` detail = `{"days_inactive":N}`, `strike` detail is always empty AND a strike blanks `detail` on all earlier rows for that warning · also the dedup source for automatic warnings · repointed by `mergeMembers`

### Scheduled Messages
Everything runs through `utils/jobScheduler.js` (the old `scheduledMessages.js` array and `dailyReset.js` are gone).

**System script jobs** · the five posts that need code-computed content (`scanReminder`, `weeklySummary`, `anniversaryCheck`, `afkExpiry`, `birthdayCheck`, all in `utils/handlers/`) are listed in `SYSTEM_JOBS` in `jobScheduler.js`, which inserts a `script_job` row for each on startup if it is missing. Their time and channel are then edited from the admin panel's Scheduled Jobs tab. A new one needs a handler file plus a `SYSTEM_JOBS` entry.

**Panel-authored text jobs (preferred for plain recurring text)** · a `text_job` row, created and fully edited from the Scheduled Jobs tab: name, fire date/time, repeat interval, day-of-week filter, channel, title, body, mentions. No code file or deploy. The Daily Reset weekday (crest-earning) and weekend (boss-attack) reminders are two of these, with different `days_of_week` and body text.

Recurring jobs share one lateness model: `MAX_LATE_MINUTES` = 120 (skip sending entirely if the bot was down longer than this), and a global `LATE_WARNING_MINUTES` threshold in `bot_config` (default 30 min, editable via admin panel) that adds a "late" flag/footer without skipping the send.

### Environment Notes
- Node.js 24.19.0 LTS · upgraded 2026-08-08 from Node 21.7.1 (EOL) · better-sqlite3 13 (2026-12-25) is an N-API module with prebuilt binaries shipped in the package, so a Node upgrade no longer needs a native rebuild; npm cannot replace its `.node` file while PM2 processes hold it, so stop `meerbot`, `meerbot-admin` and `meerbot-stats` before reinstalling it
- No nvm/version-manager rollback path currently exists on this machine · nvm-windows was attempted during the upgrade but caused an incident (it removed the existing Node install, and the reinstall step went unapproved due to a hidden installer window), so Node 24 was installed directly via the official nodejs.org .msi installer instead and nvm-windows was abandoned · a future clean nvm-windows install would need to start from a state where Node is NOT already installed via a separate MSI, to avoid it trying to migrate/remove an existing install
- `ADMIN_PORT` env var · port for admin panel server (default `3001`)
- `STATS_PUBLIC_HOST` · the stats site's public hostname · the stats server adds it to its allowed hosts, and the bot builds the Full stats link buttons from it (`utils/statsLinks.js`), so the bot process needs it too; unset means no buttons
- Admin panel remote access (optional · only when exposed past localhost): `ADMIN_PUBLIC_HOST`, `ADMIN_OAUTH_REDIRECT`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `SESSION_SECRET` · full setup in `admin/REMOTE_ACCESS.md`. Local browser to 127.0.0.1 is always the `local` tier (no login); remote requires Discord OAuth2 and a Riff/Raff/RiffRaffian role.
- Channel IDs and timing values are now DB-backed via `bot_config` · env vars still work as fallbacks but prefer editing via admin panel
- `GENERAL_CHANNEL_ID` env var · general channel (1229548159081123893) · now only the fallback for the Translation role instructions when a member has DMs off · editable on the admin Commands tab
- `COMMAND_LOG_CHANNEL_ID` env var · bot-chatter channel for command audit log (1343099233045184594)
- `ANNIVERSARY_CHANNEL_ID` env var · riffraff guild channel for anniversary posts (1303421884687192174)
- `ANNIVERSARY_TIME` env var · `HH:MM` UTC for anniversary post time (default `18:00` = 2pm EDT / 1pm EST)
- `ANTHROPIC_API_KEY` · required by the **bot process itself** now, not just `/newsletter generate` · `translationRelayHandler.js` makes one Claude Haiku 5.5 call per BATCH of messages posted in a configured relay channel (not per message — see the Key Files entry)

### Key Decisions Made
- `set_by` fields store Discord user ID, displayed as `<@id> / ingame_name`
- Historical power values stored as `"86329K"` text + `float(86329 * 1000)` numeric
- Charts use QuickChart.io · both `/member` and `/guild chart` POST to /chart/create through `utils/quickchart.js` `createChartUrl` (null on an error status, a missing url or a network failure)
- Rate limit is global sliding window (all users combined), not per-user
- AFK expiry checked daily at midnight UTC · date-only return_date means no finer precision needed
- `GatewayIntentBits.GuildMembers` is enabled (privileged · must also be on in Discord Dev Portal → Bot → Server Members Intent) · required for `guildMemberUpdate` events
- `GatewayIntentBits.GuildMessageReactions` + `partials: [Partials.Message, Partials.Reaction]` are enabled · required for translation relay's reaction sync (`messageReactionAdd`/`Remove` events don't fire at all without the intent, and reactions on uncached messages arrive partial without `Partials.Reaction`) · edit sync's `messageUpdate` listener also fetches a partial `newMessage` before reading its content, and explicitly skips (does not re-translate) when `oldMessage` itself is partial — its content can't be compared reliably, so treating that case as a real edit risks a spurious, billed Claude re-translation on a no-op embed-load update
- `GatewayIntentBits.DirectMessages` + `Partials.Channel` are enabled (not privileged, no Dev Portal toggle) · required for `askHandler.js` — `GuildMessages` does NOT cover DMs, they're a separate intent · without it a DM to the bot produces zero error anywhere, `messageCreate` simply never fires for that message · nothing needed this before `askHandler.js` since `transferButtonHandler.js`'s DM flow is button interactions (`INTERACTION_CREATE`), a different gateway event
- Both slash command interactions and autocomplete drop silently if `interaction.guildId !== GUILD_ID` (foreign guild guard in index.js)
- `/scan` pings crysallis (member id 6) directly if a Clashfronts scan leaves `REVIEW_NAMES` unresolved — higher stakes than other modes' unmatched names, since an unresolved signed-up member is silently absent from `clashfronts_signups` and `/clashfronts remind` would otherwise publicly ping someone who already signed up. Not persisted state — a scan-time check in `scan.js`'s execFile callback, gated on `modeFlags.includes("--clashfronts")`, same reviewNames already parsed for the general review note
- `enforcePermissions` fails closed on DB error · returns false + "temporarily unavailable" message · never fails open
- `enforcePermissions` treats a `command_permissions` row saved with `subcommand=NULL` (the admin panel's "whole command" option) as applying to every subcommand that has no more specific rule of its own · precedence decided independently per constraint type (role, channel), never once for the whole lookup — a subcommand-specific role rule must not silently suppress a command-wide channel rule, or vice versa · fixed 2026-08-14 (e4edaac): the lookup previously matched `subcommand` exactly only, so every command-wide rule anyone had ever saved via the admin panel was a silent no-op for all 13 multi-subcommand commands (`guild`/`glory`/`afk`/`anniversary`/`note`/`review`/`roster`/`remindme`/`recruitment`/`season`/`wishlist`/`newsletter`/`birthday`) — discovered live when `/guild power` ran successfully in a channel not on `/guild`'s configured allowlist · regression-tested in `utils/permissions.test.js`
- Translation role (`1516271538217943131`) is a one-shot trigger · bot DMs the member then removes the role immediately · not a persistent role
- Discord webhooks cannot send native replies · verified via a live probe (not assumed): `discord.js`'s `WebhookMessageCreateOptions.reply` throws, and a raw REST call with `message_reference` in the webhook-execute body is silently accepted (200 OK) but never attaches as a visible reply — no arrow, no jump link, a true no-op on that endpoint · `translationRelayHandler.js`'s reply handling uses a quoted-text prefix instead, by design, not as a fallback-of-convenience
- Translation relay loop guard is `message.author.bot`, not a webhookId-against-table lookup · functionally equivalent (Discord sets `bot: true` on every webhook-authored message in the gateway payload) and simpler · confirmed airtight in both code review and live multi-message testing
- `translation_relay_batch_timeout_seconds` is stored via `botConfig` (default 10, max 15, seconds) but is deliberately NOT registered in `botConfig.js`'s `CONFIG_META` — this keeps it off the generic admin Config tab; it's only editable from the dedicated Translation Relay tab. Do not "fix" this by adding it to `CONFIG_META`.
- Admin panel `local` tier is granted by request ORIGIN, not by any role · a request is local iff Host is loopback AND no Cloudflare headers (`cf-connecting-ip`/`cf-ray`) · cloudflared also connects from 127.0.0.1, so the Host (not remoteAddress) is the real discriminator · do NOT "simplify" the Host guard or the local check to just an IP test, it would either lock out the local PC or leak reserved ops to the tunnel
- Admin panel server-side authorization (`admin/auth.js` `authorize`) is the real enforcement · the frontend `lockTiers()` only DISABLES controls it never hides them (read = all edits disabled except `.view-ok` filters + tab nav; manage = `.needs-local` controls disabled; local = nothing) · a MutationObserver re-runs `lockTiers()` after every dynamic re-render · every `/api/*` mutation still re-checks tier + CSRF and fails closed
- Admin panel access is data-driven: `OPERATIONS` registry (code defaults, grouped by tab) + `panel_op_access` (UI overrides) decide each action's tier · `/api/access*` is hardwired local-only and non-overridable (no remote lockout) · a role can be granted `read`/`manage` only, never `local` (local = origin), and a remote session is clamped to `manage` even if a role is mis-mapped · default op tiers: restart/refresh/scan-modes/scan-auth-user = local, everything else editable = manage, all GETs = read · CONVENTION: every new admin tab registers its mutations in `OPERATIONS` so they show up in the Access tab
- Theme system: DaisyUI v5 + Tailwind v4 · BOTH sites have a full Vite build pipeline · 7 themes: caramellatte (dark, default), autumn (light), fantasy, abyss, ocean, synthwave, aqua · theme files are clean DaisyUI generator dumps -- paste any new theme straight in, no manual var mapping needed · admin CSP keeps `'unsafe-inline'` in scriptSrc only for the FOUC theme-init `<script>` in `<head>`
- DaisyUI base var convention: `base-100`=lightest/raised cards+header+inputs · `base-200`=page background (body) · `base-300`=borders/dividers ONLY, never a fill · always pair surface+content: primary+primary-content, base-100+base-content etc. · `--border-color` custom var REMOVED -- use `var(--color-base-300)` directly
- Adding a new theme: create `shared/themes/X.css` with `@plugin "daisyui/theme"` block (paste DaisyUI generator output, keep `--radius-*` `--size-*` `--border` `--depth` `--noise`, strip `--border-color`/`--card-shadow` if pasted from old theme) · import in `shared/theme.css` · add entry to `shared/themes.js` THEMES array · add to FOUC `THEME_MODES` map in `admin/src/index.html` · if light theme add `[data-theme="X"]` override in `theme.css` for `--hover-bg`, `--hard`, `--epic`, `--common`
- `cssVarRgba()` in stats JS handles both hex and OKLCH via `color-mix` fallback (ec7d0ef) · Canvas 2D supports `color-mix` in Chrome 111+ / FF 113+ / Safari 16.2+
- `askHandler.js`'s system prompt is grounded in `docs/bot-guide.md`, not README.md/ARCHITECTURE.md — those were tried first and produced documentation-styled DM answers (bold section banners, "Usage"/"How it works" headers, heavy bullets, emoji) because the model pattern-matched the markdown-heavy style of docs written for developers setting up the bot, not members using it. A vague "keep it conversational" prompt instruction wasn't enough to override that on its own — fixing it took both explicit negative formatting instructions AND swapping the actual source content for a short doc purpose-written to be read by the model. General lesson: what an LLM is grounded in biases output *style*, not just content, even with separate tone instructions in the same prompt
- Check-in DM response capture (`checkinResponseHandler.js`'s `resolveCheckinReply`) is deliberately SYNCHRONOUS and called before any async handler starts in `index.js`'s `messageCreate` listener — `handleTranslationRelay`/`handleAsk` are fired as unawaited promises back-to-back there, so an async check-in handler in that same list would race `askHandler.js`'s own guard-check read against this handler's DB write, both starting at effectively the same instant. Do not "clean this up" into another `.catch()`-wrapped async call in that list — it would reintroduce the race.
- Discord embed **titles** do not render mentions or markdown — only the description and field values do. A member mention placed in `setTitle()` shows as literal raw text (`<@123...>`) instead of a clickable ping, confirmed live 2026-08-25 building the check-in feature. Any future embed needing a mention/formatted content must put it in the description or a field, never the title.
- SQLite `datetime('now')` (space-separated: `YYYY-MM-DD HH:MM:SS`) and JS `new Date().toISOString()` (T-separated with milliseconds: `YYYY-MM-DDTHH:MM:SS.sssZ`) are NOT safely comparable via a plain string `>`/`<` in SQL — the character difference at the separator (space, ASCII 32, sorts before `T`, ASCII 84) can make a genuinely later `datetime('now')` timestamp compare as *earlier* than an ISO one. Real production timestamps here are consistent (the miner's `scraped_at` and the bot's own `sent_at`/`responded_at` are all written via `toISOString()`-family calls), so this only bit a synthetic test snapshot inserted via `datetime('now')` while verifying `getMembersEligibleForCheckin`'s new-absence rule — but it's a real trap for any future ad-hoc test data or manual DB insert that mixes the two formats.

### Roster Transfer Approval (2026-07)
`/roster transfer` moves a member between **warbands**, not guilds (guild is now the
top-level container — RKF RiffRaff merged Riffraff/Kingdom/Sobaquitos into one 90-member
guild with those as warbands inside it; RKF Black Bulls is a separate, second guild with its own
warbands). `add`/`remove` stay guild-level, unchanged.

A transfer needs sign-off from whichever side (source or destination warband) did **not**
initiate it, unless the initiator holds a guild-level override role (`guilds.override_role_ids`
— Riff/Raff for RKF RiffRaff, Queen of the Frogs for RKF Black Bulls) or leads both warbands
themselves (no one else would have standing to approve). See `resolveApprover()` in
`utils/transferApproval.js` for the full precedence order.

Approval only changes Discord roles — `guild.db`'s `members.warband_id` is left for the next
mining scan to resolve via OCR, since the in-game move is a separate human action that may not
happen at the same time as the Discord-side approval.

This is the bot's first button-interaction flow (`utils/handlers/transferButtonHandler.js`,
new `interaction.isButton()` branch in `index.js`). Buttons are clickable from either the
channel post (`the-not-so-round-table`, configurable via `TRANSFER_APPROVAL_CHANNEL_ID`) or a
DM — a DM interaction has no `interaction.guild`, so the handler resolves the bot's one managed
guild explicitly via `GUILD_ID` rather than relying on interaction context. Authorization checks
`transfer_approval_eligibility` (who was recorded eligible at request time) instead of
re-deriving role membership at click time — found live-testing-adjacent during build: the
vacant-leader-role fallback can make several different guild-override-role holders all eligible,
but only one role id is stored on `transfer_approvals.approving_role_id`, so a live role
re-check would incorrectly reject some of the people actually DM'd. `interaction.deferUpdate()`
fires immediately after the eligibility/status gates, before any role edits — `applyTransferRoles()`
plus several member/user REST fetches can exceed Discord's 3s ack deadline.

`guilds`/`warbands` schema ownership moved from the miner to the bot as part of this feature
(Discord role/membership management is a bot concern) — see Database Tables above and the
miner's own CLAUDE.md.

### Test Bot

A second bot process, `meerbot-test`, runs the bot only (no admin/stats) against a separate
Discord application + test server + isolated DB, for trying changes before they reach the real
guild. It runs from its own git worktree checkout at `C:\vscode\DiscordBotAfkJ-test` (branch
`test-bot` by default, `main` as the fork point) with its own `.env` — **not** PM2's `env_file`
option, which was tried first and confirmed unreliable (`pm2 env` showed nothing injected,
which briefly caused the test process to load the real `.env` and log in as the real bot). A
separate checkout means `index.js`'s plain `require('dotenv').config()` resolves the right file
automatically by `cwd`, no PM2 env-injection dependency at all.

Workflow: branch off `main` inside `DiscordBotAfkJ-test`, commit there, `pm2 restart meerbot-test`
to pick up changes, test live in the test Discord server. When it's good, merge/PR into `main`,
then `git pull` + `pm2 restart meerbot --update-env` in the real checkout.

```
pm2 start ecosystem.config.js --only meerbot-test   # not started by default
pm2 restart meerbot-test
pm2 logs meerbot-test --lines 20 --nostream
```

Test env vars (`GUILD_DB_PATH=...guild.test.db`, `DEV_REGISTER=true`, distinct `DISCORD_TOKEN`/
`APPLICATION_ID`/`GUILD_ID`) live only in the test checkout's `.env`, gitignored. `guild.test.db`
was seeded as a one-time `VACUUM INTO` snapshot of the real `guild.db` and diverges independently
from there.
