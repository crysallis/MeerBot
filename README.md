# MeerBot

[![tests](https://github.com/crysallis/MeerBot/actions/workflows/test.yml/badge.svg)](https://github.com/crysallis/MeerBot/actions/workflows/test.yml)

Discord bot for AFK Journey guild management. Reads from a shared SQLite database populated by the AFKDataMining scraper and exposes guild statistics, member lookups, and admin tools as Discord slash commands.

---

## Prerequisites

- **Node.js 24+** (LTS · upgraded 2026-08-08 from Node 21.7.1, which reached EOL)
- **PM2** for persistent process management (`npm install -g pm2`)
- The AFKDataMining scraper set up and having run at least one scan
- A Discord application with a bot token ([discord.com/developers](https://discord.com/developers))

---

## Setup

```powershell
npm install
```

Copy `.env.example` to `.env` and fill in all values (see Configuration below).

### Register slash commands and start

```powershell
# Start both the bot and admin panel via PM2
pm2 start ecosystem.config.js
pm2 save
pm2 startup
```

Admin panel runs at `http://localhost:3001` (binds `127.0.0.1`). On the host PC it opens with full access, no login. It can also be exposed to guild leadership remotely via a Cloudflare Tunnel + Discord login -- see [admin/REMOTE_ACCESS.md](admin/REMOTE_ACCESS.md). The UI is responsive: on phones/tablets the section tabs collapse into a hamburger drawer and wide tables reflow/scroll. A `/theme-demo` page previews all DaisyUI component classes in the active theme.

The stats site (`stats/`) is a separate Vite + Tailwind v4 + DaisyUI v5 app that exposes member stats publicly at `riffraff.meerbot.dev`. Both sites share the same modular theme files under `shared/themes/`.

- **Member page:** the Member tab shows one RiffRaff member's power, growth, last active and AFK, plus history charts (power, Guild Duel crests and damage, Supreme Arena, Dream Realm) next to the top-10 average, and their current Arena, Honor Duel, Arcane Lab and AFK Stages ranks. A Snapshot history table at the bottom lists every scan in the chosen season: power, change since the scan before, guild rank at that scan and last active. Leadership notes, warnings and check-ins never appear there.
- **My Stats:** a header button that opens your own page. It shows only for logged-in members whose Discord account is linked to a current RiffRaff member, so Black Bulls visitors see the guild charts and anyone's page but have no button.
- **Full stats buttons:** `/member` replies and the Monday weekly summary carry a link button to the site when `STATS_PUBLIC_HOST` is set.
- **Shareable links:** the open tab and its dropdowns live in the address (`?tab=power&power-season=8`, `?tab=member&name=<name>&season=8` or `season=all`), so a copied link opens the same view, and a link opened before logging in comes back after login. The Theme Preview tab only shows with `&preview` (or `?preview`) in the address.

### Updating after code changes

```powershell
pm2 restart meerbot --update-env
```

---

## Configuration

### Required .env values (secrets and paths -- must stay in .env)

| Variable | Description |
|---|---|
| `DISCORD_TOKEN` | Bot token from Discord Developer Portal |
| `APPLICATION_ID` | Your application/client ID |
| `GUILD_ID` | Discord server ID to register slash commands to |
| `DEV_REGISTER` | Set to `true` to auto-register slash commands on startup |
| `SCRAPER_PYTHON` | Full path to the venv Python executable |
| `SCRAPER_SCRIPT` | Full path to `scraper.py` |
| `GUILD_DB_PATH` | Full path to `guild.db` (optional, defaults to `../../AFKDataMining/guild.db`) |
| `ADMIN_PORT` | Port for the admin panel (optional, defaults to `3001`) |
| `ADMIN_PUBLIC_HOST` / `ADMIN_OAUTH_REDIRECT` / `DISCORD_CLIENT_SECRET` / `SESSION_SECRET` | Only needed to expose the admin panel remotely (Cloudflare Tunnel + Discord OAuth2). See [admin/REMOTE_ACCESS.md](admin/REMOTE_ACCESS.md) |

### Configurable via admin panel (or .env as fallback)

Channel IDs and thresholds are stored in the `bot_config` DB table and editable at `http://localhost:3001` without restarting. The .env values below act as fallbacks if no DB override exists.

**Job timing is not here** -- next fire time and repeat interval for each scheduled job are set directly in the admin panel's **Scheduled Jobs** tab and stored in the `scheduled_jobs` table.

| Variable | Description | Default |
|---|---|---|
| `SCAN_AUTHORIZED_USER` | Discord user ID allowed to run `/scan` | — |
| `SCAN_REMINDER_CHANNEL_ID` | Channel for daily scan reminders | — |
| `WEEKLY_SUMMARY_CHANNEL_ID` | Channel for Monday weekly summaries | — |
| `BIRTHDAY_CHANNEL_ID` | Channel for birthday messages | — |
| `ANNIVERSARY_CHANNEL_ID` | Channel for guild anniversary messages | — |
| `INACTIVITY_ALERT_CHANNEL_ID` | Channel for post-scan inactivity alerts | — |
| `CHECKIN_RELAY_CHANNEL_ID` | Channel for day-4 check-in DM responses (reply/reaction relayed here) | — |
| `GENERAL_CHANNEL_ID` | Fallback for the Translation role instructions when a member has DMs off | — |
| `COMMAND_LOG_CHANNEL_ID` | Channel for slash command audit log | — |
| `NEWSLETTER_CHANNEL_ID` | Channel to seed past newsletters from | `1303788137876684931` |

---

## Slash commands

### Public commands

| Command | Description |
|---|---|
| `/guild power` | All members ranked by combat power |
| `/guild top [number]` | Top N members by power (default 10, max 50) |
| `/guild inactive` | Members ranked by last active (longest offline first) |
| `/guild activeness` | Members ranked by activeness score (lowest first) |
| `/guild growth` | Top 5 members by power increase vs previous snapshot · shows `prev → current (+delta)` · excludes members with no prior record |
| `/guild nogrowth` | Members with zero or negative power growth |
| `/guild status` | Guild summary: member count, total power, active counts |
| `/guild newcomers` | Members not present in the previous snapshot |
| `/guild chart [number]` | Power growth line chart for current members over the last 10 scans |
| `/guild warbands` | All warbands with member counts, total power, and average activeness |
| `/guild unlinked` | Active members not yet linked to a Discord account |
| `/guild seasongrowth <season>` | All active members ranked by power growth within a season, each member's own first scan of that season vs their own last scan of that season |
| `/guild seasontonow <season>` | Same as `seasongrowth`, but growth runs from a season's start up to the most recent scan overall (useful for a season still in progress) |
| `/member name:` | Stats and up to 8 weeks of history for a member |
| `/member user:` | Same, but look up by @mention if the user is linked |
| `/invasion` | Alert the Homestead role of an invasion (optional `name:`/`user:`, defaults to you) |
| `/link ingame_name:` | Link your Discord account to your in-game name |
| `/birthday register` | Register your birthday (month/day) |
| `/birthday list` | List all registered birthdays |
| `/birthday remove` | Remove your birthday |
| `/remindme set time: message:` | Set a personal reminder (min 1h · max 90d). DM delivery, falls back to channel mention. |
| `/remindme list` | List your pending reminders with IDs and time remaining |
| `/remindme cancel id:` | Cancel a pending reminder by ID |
| `/ping` | Latency check with a tiered fun comment |
| `/help` | Show all commands (filtered by your permissions) |
| *(DM the bot directly)* | Ask MeerBot a plain-language question -- "how do I vote on Clash of Glory times", "can I run /season here", "where do I talk about crystal clash" -- and it answers using its own command list, a short guide, your real permissions, and a guide to any channels leadership has described. Not a slash command; just DM it. Rate limited to 10 questions/hour. |
| *(@MeerBot in a channel)* | The same Ask MeerBot, in any server channel the bot can read: type `@MeerBot` and a question, or reply to someone else's question with just `@MeerBot` and it answers that question. The answer is a public reply, so it is written for any member (no personal permission claims) and has no conversation memory. Answers in the language the question is written in. A bare `@MeerBot` greeting ("Hello @MeerBot") is the onboarding reaction rule and still DMs a welcome instead. Shares the 10 questions/hour limit with DMs. |
| `/anniversary list count:` | Next N upcoming guild anniversaries (default 5, ephemeral) |
| `/anniversary upcoming days:` | All anniversaries in the next N days (default 30, ephemeral) |
| `/anniversary set member: date:` | Override a member's join date (first_seen) in the DB |
| `/titles titlename:` | Find the easter-eggs forum post(s) explaining how to earn a title (autocomplete) |
| `/afkstage stage:` | Find the AFK stages channel post(s) for a stage: `127`, `P127`, `A127` or `PA127` (autocomplete) |

### Leader / admin commands

| Command | Description |
|---|---|
| `/glory cta time1: time2: duration:` | Post a Clash of Glory battle-time vote · two UTC HH:MM options (random emoji, non-pool reactions silently stripped, both-emoji counts as "either works"), auto-tallies and unpins after `duration` hours, has a Cancel Vote button |
| `/glory confirm time:` | Post the decided UTC HH:MM battle time (Local + UTC shown, same as `cta`) for yes/no/maybe (✅/❌/🤔) availability confirmation · one vote per person, no time limit, not auto-tallied |
| `/guildduel low` | Members falling short on guild activity · Guild Duel crests well under the weekly guild median in 3+ of the last 8 weeks, or any week with activeness under 500 · calls out members who earned crests but never attacked and adds a damage note (share of crests spent vs the guild mean hit, adjustable floor) · Manage Server by default |
| `/guildduel missing` | List active members the last Guild Duel scan didn't capture (current Battle Report week) |
| `/guildduel recap date:` | Public numbers-only recap of one finished Guild Duel week (damage, hits, unspent hits, no names) · Manage Server by default |
| `/guildduel add name: crests: rank:` | Add or correct one member's Guild Duel row by hand · rank is optional, an existing rank is kept · Manage Server by default |
| `/hornrally list participated: date:` | List who took part (yes) or did not (no) in a Horn Rally · date autocompletes from the recorded horns, empty = latest · AFK members tagged · Manage Server by default · only you see the reply |
| `/warn add member: reason: expires:` | Add a warning to a member · free-text reason · expires after 3 months unless a date is given · Manage Server by default |
| `/warn edit member: warning: reason: expires:` | Change a warning's reason or expiry · Manage Server by default |
| `/warn expire member: warning: note:` | End a warning now, keeping it in history · Manage Server by default |
| `/warn strike member: warning:` | Delete a warning permanently after a confirm button · Manage Server by default |
| `/warn list member:` | One member's full warning history · Manage Server by default |
| `/warn report include_expired:` | Members with active warnings, most first · Manage Server by default |
| `/glory count message:` | Count reactions on a `/glory cta` or `/glory confirm` post · pass a Discord message link |
| `/scan` | Trigger a live guild scrape (authorized user only) · always runs the roster scan; enabled mode scans run alongside, and each mode is an optional `true`/`false` option to add or skip it for one run · `guild:false` skips the roster scan for one run · the scan keeps running and still reports in the channel if the bot restarts mid-scan; scans started from the terminal post nothing · if a mode gets stuck after the snapshot saved, the report names it and the follow-ups still run · the Guild Duel Damage mode (off by default, toggle in the admin Scan Modes tab) reads each member's boss damage and only runs Saturday to Sunday UTC, before the Monday reset |
| `/roster add guild: user:` | Add a Discord member to a guild role · `guild` autocompletes over the guilds table · removes Who Dis? role · welcome post goes to that guild's main channel |
| `/roster remove guild: user:` | Remove a Discord member from a guild role |
| `/roster transfer user: to_warband:` | Request moving a member to a different warband (autocomplete) · executes immediately if the initiator leads both warbands or holds a guild override role, otherwise posts an Approve/Deny request to the other side's warband leader |
| `/rename old: new:` | Rename a member · merges into the target if that name already exists (dedupe) |
| `/review list` | List members the scanner flagged as new/unrecognized (`pending`) |
| `/review approve name:` | Confirm a pending member is real and correctly named |
| `/review merge pending_name: into_name:` | Merge a pending duplicate into an existing member |
| `/note add name: text:` | Add a note to a member |
| `/note view name:` | View all notes for a member |
| `/note delete id:` | Delete a note by ID |
| `/afk set name:` | Mark a member AFK, exempts from inactivity alerts |
| `/afk clear name:` | Remove AFK status |
| `/afk list` | List all currently AFK members |
| `/newsletter note add text: [category:]` | Log a note or event for the next newsletter |
| `/newsletter note list` | Show all notes since the last newsletter |
| `/newsletter note remove id:` | Delete a note by ID |
| `/newsletter generate` | Generate a draft newsletter via Claude. Returns a .txt with material summary + draft. No sign-off included. |
| `/newsletter seed` | Import past newsletters from the newsletter channel. Re-runnable after each new issue. |

> **Permissions:** All commands support DB-backed role and channel allowlists, configurable from the admin panel's **Permissions** tab without restarting. Rules are stored in `command_permissions` and checked at runtime by `enforcePermissions()`. A rule saved with no subcommand selected applies to the whole command (every subcommand), unless that subcommand has its own more specific rule of the same type (role/channel decided independently). `/review` also has a hardcoded code-level gate to the authorized scan user. Commands with no configured DB rules fall back to their built-in Discord permission level (`ManageGuild` for admin commands, public for everything else).

### Visual indicators

List commands show badges inline with member names:
- `🆕` · member joined this week (since Monday 00:00 UTC)
- `✈️` · member is currently marked AFK

---

## Automated tasks

| Task | Schedule | Description |
|---|---|---|
| Birthday check | Daily at midnight UTC (default) | Posts birthday embed for any member with a birthday today |
| Scan reminder | Daily at 20:00 UTC (default) | Reminds the authorized user to run a scan |
| Weekly summary | Every 7 days from Monday 09:00 UTC (default) | Posts power/growth summary · compares latest scan to oldest scan from the past 7 days |
| AFK expiry | Daily at midnight UTC (default) | Clears AFK records past their return date and notifies the inactivity channel |
| Anniversary check | Daily at 18:00 UTC (default) | Posts 1mo/3mo/6mo/yearly guild anniversaries for active members |

All tasks run through a single unified job scheduler (`utils/jobScheduler.js`) backed by the `scheduled_jobs` DB table. **Next fire time and repeat interval for each job are configurable from the admin panel's Scheduled Jobs tab** -- no restart needed for schedule changes. User reminders (`/remindme`) use the same queue as one-shot jobs. The scheduler polls every 30 seconds.

**Panel-authored text jobs:** beyond the code-backed tasks above, the admin panel's Scheduled Jobs tab can create fully self-contained recurring (or one-off) Discord posts -- name, fire date/time, repeat interval, day-of-week filter, channel, title, body, and mentions -- entirely from the UI, no code file or deploy required. The Daily Reset weekday/weekend split (different wording for the Guild Duel crest-earning phase vs. the boss-attack weekend) is built this way: two independent text jobs, not one job with branching logic. Skipped entirely if the bot was offline more than 2h past fire time; a smaller configurable threshold (`LATE_WARNING_MINUTES`, default 30 min) adds a "late" note without skipping the send.

### Translation relay

Unlike the scheduled tasks above, this is event-triggered, not timer-driven: posting in any admin-panel-configured channel relays a translated copy into every other channel in that relay group, via a per-channel webhook so the copy appears under the original author's real name/avatar. One Claude Haiku 5.5 call per batch of consecutive same-author messages (not per message), configurable batch window (default 10s, max 15s) so a quick multi-message burst becomes one combined, one-call translation instead of several. Reactions mirror bidirectionally across every copy of a message; editing or deleting the original message re-translates or removes the already-relayed copies to match. Attachments pass through unchanged. Configured entirely from the admin panel's Translation Relay tab -- no code change needed to add a language/channel to an existing relay group.

### Passive channel scans

Also event-triggered. Two lightweight handlers watch specific channels and index what gets posted, with no admin-panel configuration:

- **Promo codes:** any message in the promo codes channel is scanned for a redemption code (a standalone line of 7-20 alphanumeric characters, bold/backtick-wrapped or plain, or one sharing a line with a `code:` label) and saved for later lookup. Reacts 💾 on a newly saved code, 🔁 if it was already known.
- **Title posts:** any reply inside a thread under the easter-eggs forum channel that starts with `[TitleName]` is indexed for `/titles` to look up later. Editing the message updates or removes the indexed entry to match.
- **AFK stage posts:** any post in the AFK stages channel containing a bracketed stage label (`[127]`, `[P127]`, `[A127]`, `[PA127]`, anywhere in the text) is indexed for `/afkstage`, one entry per label. Editing re-reads the labels and deleting the post removes its entries. `node scripts/backfill-afk-stage-posts.js` indexes posts made before the bot was watching.

---

## Security

To report a vulnerability, use the [GitHub private advisory](https://github.com/crysallis/MeerBot/security/advisories/new). See [SECURITY.md](SECURITY.md) for scope and what to expect.

---

## Project structure

```
MeerBot/
    index.js                    Entry point. Loads commands, handles interactions, rate limiter.
    deploy-commands.js          Registers slash commands with Discord API.
    config.js                   Static parameters: rate limit, ping tiers.
    ecosystem.config.js         PM2 multi-process config (meerbot + meerbot-admin).
    shared/
        dom.js                  escHtml + the "who else is viewing" presence markup, used by both sites.
        components.css          Shared component styles (cards, reset, presence stack).
        theme.css               @import index for all per-theme files + compat aliases + theme controls.
        themes/
            caramellatte.css    Caramellatte palette (dark default).
            autumn.css          Autumn palette (light).
            fantasy.css         Fantasy palette.
            abyss.css           Abyss palette.
            ocean.css           Ocean palette.
            synthwave.css       Synthwave palette.
            aqua.css            Aqua palette.
    stats/                      Public stats site (Vite + Tailwind v4 + DaisyUI v5).
        src/
            index.html          Stats UI — guild stats, charts, member tables.
            main.js             Entry point, theme/login logic, chart init.
            style.css           Tailwind + DaisyUI import + layout overrides.
            charts/             Chart.js chart builders (overview, dreamrealm, arena, lab).
    admin/
        server.js               Express admin panel server (binds 127.0.0.1:3001).
        auth.js                 Discord OAuth2 + tiered RBAC (read/manage/local), CSRF, audit, presence.
        public/index.html       Plain HTML admin UI — edit config without touching code.
        public/theme-demo.html  DaisyUI component showcase — all themes × dark/light.
        public/style.css        Admin panel layout and component overrides.
        REMOTE_ACCESS.md        How to expose the panel via Cloudflare Tunnel + OAuth.
    slash-commands/
        guild.js                All /guild subcommands incl. chart, warbands, unlinked.
        newsletter.js           /newsletter note/generate/seed · Claude-drafted newsletters.
        member.js               /member lookup with autocomplete.
        invasion.js             /invasion Homestead invasion alert (role ping).
        link.js                 /link with autocomplete.
        scan.js                 /scan + post-scan inactivity alert + day-4 check-in DMs
                                (one day past the alert threshold, once per absence streak).
                                Always passes --guild.
        roster.js               /roster add/remove/transfer · Discord role management for
                                every guild in the guilds table (autocomplete). transfer moves between warbands,
                                requesting Approve/Deny from the other side's leader unless
                                the initiator leads both sides or holds a guild override role.
        rename.js               /rename with autocomplete · merges on name collision.
        review.js               /review list/approve/merge for scanner-flagged pending members.
        note.js                 /note add/view/delete.
        warn.js                 /warn add/edit/expire/strike/list/report · member warnings, plus an automatic one for the 3+ day offline callout.
        afk.js                  /afk set/clear/list.
        birthday.js             /birthday register/list/remove.
        help.js                 /help with permission-aware filtering.
        ping.js                 /ping health check with tiered quips.
        remindme.js             /remindme set / list / cancel personal reminders.
        anniversary.js          /anniversary list / upcoming / set (override first_seen).
        reactions.js            /reactions management for message-reaction rules.
        season.js               /season management.
        wishlist.js             /wishlist management.
        recruitment.js          /recruitment prospect tracking.
    utils/
        db.js                   SQLite connection + bot-only table creation. Miner owns the
                                scan/identity tables (members, snapshots, ...); bot owns
                                everything else, including guilds/warbands (Discord role
                                management is a bot concern) and transfer_approvals.
        transferApproval.js     /roster transfer resolution logic: who must approve a
                                warband move (or whether it bypasses), eligible-approver
                                lookup, and the shared approval embed builder.
        botConfig.js            DB-backed config store. get(key) reads DB > ENV > default.
        jobScheduler.js         Unified job queue. Single 30s poller dispatches all job types
                                (script_job, text_job, remindme, recruitment_followup).
        jobTemplate.js          Pure helpers for panel-authored text jobs: renderTemplate,
                                shouldFireToday (days_of_week filter), computeLateness,
                                buildMentions (structured mentions -> real Discord ping syntax).
        jobLog.js               Shared helper for scheduled jobs to record every run to
                                scheduler_log (no dedup -- repeat fires all log). Also owns
                                90-day log retention (pruneOldLogs()).
        commandLogger.js        Audit log for every slash command invocation.
        permissions.js          Permission rules + DB-backed runtime enforcement.
                                enforce() for code-level checks (scanUser, admin).
                                enforcePermissions() checks command_permissions table
                                (role + channel allowlists per command/subcommand).
        handlers/
            scanReminder.js     Daily scan reminder handler.
            weeklySummary.js    Monday weekly power summary handler.
            birthdayCheck.js    Daily birthday check handler + buildBirthdayEmbed() export.
            afkExpiry.js        Daily expired AFK record cleanup handler.
            anniversaryCheck.js Daily guild anniversary handler + milestoneFor() export.
            translationRoleHandler.js  guildMemberUpdate handler. Fires when a member
                                gains the translation role -- DMs a bilingual embed
                                with instructions, then removes the role. Falls back
                                to a general channel message if DMs are off.
            memberLeaveHandler.js  guildMemberRemove handler. Posts who left (Discord
                                name, in-game name, game id, warband, roles held) to
                                the command-log channel, only for members the bot has
                                linked. Read-only.
            transferButtonHandler.js  Button handler for transfer_approve:/transfer_deny:
                                clicks (channel post or DM -- resolves the bot's one
                                managed guild explicitly via GUILD_ID since a DM
                                interaction has no interaction.guild). Authorization is
                                by recorded eligibility, not a live role re-check, so
                                the DM'd set and the clickable set can never diverge.
    scripts/
        lib/withGuild.js        Shared by every Discord script: loads .env before utils/db,
                                connects, fetches the guild, always disconnects, exits
                                non-zero on failure. Also fetchAllMessages (oldest first).
        backfill-*.js           Re-runnable backfills for promo codes, title posts and AFK
                                stage posts, saving through the same helpers as the handlers.
        show-server-structure.js  Category > channel > role overwrite snapshot to
                                data/discord-structure.json (admin Server Structure tab).
        sync-join-dates.js      Moves first_seen back to the Discord join date when earlier
                                (part of npm run refresh, re-runnable).
        list-channels.js        Fetch all guild channels and dump to data/discord-channels.json.
        list-roles.js           Fetch all guild roles and dump to data/discord-roles.json.
        onboard-guild.js        Stand up a new Discord-only guild: guild role, leader role,
                                category, five channels, shared-category access, ids recorded
                                in the guilds table. Dry run unless --apply is passed:
                                node scripts/onboard-guild.js --name Bulls --leader-role "..." --emoji X
                                After --apply it refreshes the two data/ snapshots itself.
    data/
        birthday-wishes.json    Rotating birthday wish messages (editable without restart).
        discord-channels.json   Snapshot of all server channels (IDs, names, categories).
        discord-roles.json      Snapshot of all server roles (IDs, names, member counts).
    .env                        Environment variables (not committed to git).
```
