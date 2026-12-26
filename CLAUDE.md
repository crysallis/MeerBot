# Discord Bot · MeerBot

## Connected Repo

This bot is one half of a two-repo system. The other half is the Python scraper at `C:\vscode\AFKDataMining`.
They share `C:\vscode\AFKDataMining\guild.db`. Neither repo is standalone.
See global context at `C:\Users\crysa\.claude\CLAUDE.md`.

## Session Start

1. `mempalace wake-up` (global CLAUDE.md step 1) loads recent context.
2. Search `afkdatamining/gotchas` -- always, every session. These are the landmine rooms: hard-won constraints that silently break things when missed.
3. Search recent updates to the afkdatamining and discordbotafkj wings, each new session so you are up on the last few things discussed, back 2 days should be good enough.
3. Give a brief what's-done / what's-pending summary before starting the task.

Project knowledge: `afkdatamining` wing (rooms: status, src, decisions, gotchas, pending) · `discordbotafkj` wing (rooms: data, general, admin, scripts, slash_commands, gotchas, pending). Search `src` for mode-scan parser internals, `pending` for blocked/deferred work.

Non-trivial features are designed via `docs/superpowers/specs/YYYY-MM-DD-<topic>-design.md` (brainstormed design doc) then `docs/superpowers/plans/YYYY-MM-DD-<topic>.md` (task-by-task implementation plan) before code changes · check both directories for prior/related work before starting a new feature, since a spec or plan may already exist.

## Where the detail lives

This file is rules, landmines and a one-line map. The full write-up for every file, command, table and past decision is in `ARCHITECTURE.md`, section "Reference detail" (Key Files, Slash Commands, Database Tables, Scheduled Messages, Environment Notes, Key Decisions Made, Roster Transfer Approval), plus the older per-module sections above it. **Before changing a file, command or table, grep ARCHITECTURE.md for its name and read its entry.** Do not `@`-import ARCHITECTURE.md here: it would load 180 KB every session.

Keeping it small: a new file, command or table gets ONE short line here (only if a session would otherwise miss it) and its full write-up in ARCHITECTURE.md. A new rule that silently breaks things when missed goes under Landmines. Doc roles: README = what members/admins see and set up · ARCHITECTURE = design detail · CLAUDE.md = what a working session must not miss.

## Stack, tests, release

discord.js v14 · better-sqlite3 (WAL) · Express 5 · Vite + Tailwind v4 + DaisyUI v5 (admin and stats sites) · PM2 · Node 24 LTS (installed from the nodejs.org MSI; no nvm, an nvm-windows attempt once removed Node)

- **Tests:** `npm test` (`node --test --test-global-setup=./test/setup.mjs`). The global setup copies the source DB (`TEST_SOURCE_DB`, else `GUILD_DB_PATH`, else `../AFKDataMining/guild.db`) to a temp file with `VACUUM INTO`, blanks relay webhook credentials, sets placeholder `ANTHROPIC_API_KEY`/`DISCORD_TOKEN`, and deletes the copy afterwards, so the suite never touches the live DB, Claude or Discord (`test/isolation.test.js` guards this). One file: `npm test -- path/to/file.test.js`. The setup flag must be `--test-global-setup`, not `--import` (on Node 24 `--import` runs only in each child). Judge tests on the exit code.
- **Guard hook:** `.claude/hooks/guard-rules.js` (wired in `.claude/settings.json`) blocks bare `node --test`, `npm install` inside `admin/`/`stats/`, test output piped into a filter, and `pm2 restart|start|stop`; it warns on em dashes, new scripts without `withGuild` first or with `process.exit`, and `INSERT OR REPLACE` near `guild_duel_rankings`. Shell edits (sed, heredocs) skip its Edit/Write warnings, so the prose rules still stand. Detail in ARCHITECTURE.md.
- **CI:** `.github/workflows/test.yml` (Windows, Node 24, Python 3.14) runs on each push to main and each PR: checks out the miner, builds a schema-only DB with `scripts/build-test-db.js <minerDir> <out>` (miner `init_db()` plus `utils/db.js`, no rows, refuses an existing file), runs `npm test` on it, then builds both sites. No secrets in GitHub. Tests must therefore pass on an empty DB: never depend on real rows.
- **Pre-push hook:** `githooks/pre-push` runs `npm test` and blocks a failing push. Enable once per clone with `git config core.hooksPath githooks`. It sets `TEST_SOURCE_DB` to the real `guild.db`, because `guild.test.db` in the test checkout lacks newer miner columns.
- **Release:** the `release` project skill (`.claude/skills/release`) runs tests, builds, docs check, commit, push. `node scripts/release-check.js [base]` prints the builds and PM2 restarts the changed paths need.
- **Installs:** `admin/` and `stats/` are npm workspaces: one `npm install` at the root (`-w admin` to add to one), one `package-lock.json`. The root keeps `daisyui` because `shared/themes/*.css` resolves it from there.
- **Builds:** `npm run build:admin` / `npm run build:stats` (root `npm run build` does both). A rebuilt dist is served on the next page load without a restart.
- **Commits:** direct to `main` (branch only for big features). Message via a file and `git commit -F`, blank line before the `Co-Authored-By` trailer. Update the docs a change touches in the same commit (help.js for commands, this file for landmines, ARCHITECTURE.md for detail, README for user-facing behaviour).

## Deploy
```
pm2 restart meerbot --update-env
pm2 logs meerbot --lines 20 --nostream
```
`DEV_REGISTER=true` in .env auto-registers slash commands on every startup. PM2 needs elevation: hand the user the command.

Start bot + admin panel + stats (first time or after `ecosystem.config.js` changes):
```
pm2 start ecosystem.config.js
pm2 save
```
Processes: `meerbot` (bot, `index.js`) · `meerbot-admin` (`admin/server.js`, `http://localhost:3001`, never needs `--update-env`, reads config from the DB) · `meerbot-stats` (`stats/server.js`) · `meerbot-test` (see below). `utils/` changes affect all three (admin and stats load `utils/db.js`, `botConfig`, `webSession`). Each app loads `.env` itself through dotenv by `cwd`; PM2's `env_file` was unreliable and is not used.

## Test Bot

`meerbot-test` runs the bot only against a separate Discord application, test server and `guild.test.db`, from its own git worktree `C:\vscode\DiscordBotAfkJ-test` (branch `test-bot`) with its own gitignored `.env`. A separate checkout means `require('dotenv').config()` finds the right `.env` by `cwd`. Workflow: branch there, commit, `pm2 restart meerbot-test`, test in the test server, then merge into `main`, `git pull` here and restart `meerbot`. Small changes are fine to check live in bot-chatter instead; use the test bot for big ones.
```
pm2 start ecosystem.config.js --only meerbot-test   # not started by default
pm2 restart meerbot-test
pm2 logs meerbot-test --lines 20 --nostream
```
Loading `utils/db.js` from the test checkout runs `seedKnownGuilds`, which fills NULL guild ids in the test DB with the real server's ids.

## Landmines

Rules that silently break things when missed. Full background for each is in ARCHITECTURE.md "Key Decisions Made" or the file's entry.

**Data and schema**
- Schema ownership: the miner's `src/db.py` owns the shared scan/identity tables (members, snapshots, member_snapshots, name_corrections, member_name_history and the ranking tables); the bot owns everything else, including `guilds`/`warbands`. Schema changes: ALTER guild.db (and guild.test.db) once, then fold into the owner's CREATE. No startup migrations.
- The miner keeps ONE `member_snapshots` row per member per week and overwrites it each scan, so past snapshots cannot show a return. Detect a return with `last_seen_approx` later than the event (`recordOfflineWarnings`, check-in eligibility, `markReturnedCheckins`).
- `guild_duel_rankings` rows can be damage-only: anything meaning "has crests" filters `crests IS NOT NULL` (shared SQL in `utils/guildDuelRows.js`). Both writers UPSERT only their own columns, never `INSERT OR REPLACE`.
- Never compare SQLite `datetime('now')` text with ISO `toISOString()` text in SQL: the space sorts before `T`. Production writes ISO; watch ad-hoc inserts and test fixtures. `utils/discordText.js` `ts()` reads zoneless SQLite text as UTC.
- Member name lookups are exact `COLLATE NOCASE`, never `LIKE` (names contain `_`). Autocomplete reads `members.ingame_name` (`memberNames`), never snapshot `ms.name`. `ingame_id` can be `''` as well as NULL.
- `translation_relay_messages.batch_message_ids` is always the `{messageId, text}[]` shape. A flat string entry makes `json_extract` in `getRelayMessageByMessageId` throw for every lookup.
- `mergeMembers` (and `renameMember`, the one rename path) must repoint or merge every member-linked table, and reactivates the kept row. A new member-linked table needs adding there.
- Guild names are code keys: `RKF RiffRaff` and `RKF Black Bulls` in `guildRegistry.js` `KNOWN_GUILDS` and `guildEntries.js` `LEGACY_WELCOME_KEYS`. Renaming a guild row breaks seeding. `seedKnownGuilds` deliberately does not seed `main_channel_id` (the admin `ROSTER_WELCOME_*` settings stay authoritative). Warbands are never seeded, and the newer RKF Frop guild (a different guild from the old Frop, now Black Bulls) is deliberately seeded nowhere in code.
- Tests must not read or write live-looking rows: use isolated keys and exact-id cleanup in `afterEach`, never `LIKE` or date-range deletes. Tests must not depend on live `command_permissions`.
- Every `member_snapshots` row from before 2026-09-23 was backfilled flat to `season_id = 1`, so the earliest season-1 snapshot is simply the oldest scan, not a real season start.
- `members.id` gaps come from test fixtures burning AUTOINCREMENT on the real DB in the past; leave them alone.

**Bot runtime**
- `enforcePermissions(interaction, command, sub)` is the first gate in a command and fails closed on a DB error. A `command_permissions` row with `subcommand=NULL` applies to every subcommand without its own rule, decided separately for role and channel rules. Unconfigured commands are open to everyone, so sensitive commands also set `setDefaultMemberPermissions`.
- `index.js` `messageCreate`: `resolveCheckinReply` is deliberately SYNCHRONOUS and runs before the unawaited async handlers. Making it async reintroduces a race with `askHandler`.
- Discord embed titles do not render mentions or markdown: put them in the description or a field.
- Webhooks cannot send native replies (verified): the relay uses a quoted-text prefix by design. The relay loop guard is `message.author.bot`. Relay edit/delete sync acts only on a batch's anchor (first) message; non-anchor edits are a known, documented no-op.
- Every Claude call goes through `utils/claude.js` `complete({feature, ...})`, which logs `claude_usage`. Tests stub `messages.create` on the SDK prototype.
- Intents and partials: `GuildMembers` (privileged, also on in the Dev Portal), `GuildMessageReactions` + `Partials.Message`/`Reaction`, `DirectMessages` + `Partials.Channel` (without it a DM fires nothing, no error), `Partials.GuildMember` plus a `guild.members.fetch()` cache warm for the leave post.
- Slash commands and autocomplete from any guild other than `GUILD_ID` are dropped silently.
- Autocomplete is capped at 25 choices: use `utils/autocomplete.js` `respondFiltered`. Lists that grow with the roster use `buildPagedEmbeds`; never a raw `.slice(0, 4000)`.
- Any hardcoded Discord role id in a `.js` file must be in the roles table below (guild role ids live in `guilds.guild_role_id`; `stats/auth.js` keeps two literals on purpose).
- Discord scripts: require `scripts/lib/withGuild.js` FIRST (it loads `.env` before `utils/db` falls back to the production DB), and never `process.exit`. Ad-hoc `node -e` skips `.env`, so check which DB file it opened.
- The Ask MeerBot prompt is grounded in `docs/bot-guide.md` (read once at startup, restart after editing it), not README/ARCHITECTURE, whose style leaked into answers. Game facts it may state live only in that file's "Game terms" section.
- `/scan` never reads the scraper's output. It inserts a `scan_runs` row (`launching`) and starts the scraper through `cmd /c start` with `--run-id` (`launchSpec`), so a PM2 restart (`taskkill /T`) cannot kill it; plain `detached: true` does NOT survive on Windows. The miner fills in and finishes the row; `utils/scanReporter.js` (30 s poll + startup) claims each finished Discord row once (`claimRun`, then post) and runs follow-ups only when `snapshot_id` is set. Terminal runs (`origin='terminal'`) are never reported. Miner timestamps are zoneless UTC: read them with `scanRuns.parseUtc`, never `Date.parse`. Each mode is a per-run boolean over the admin default; `guild:false` only skips the roster scan.
- Guild Duel dates and AFK weeks go through `utils/duelWeeks.js` only. `utils/guildDuel.js` `guildDuelPeriodKey` is a port of the miner's `guild_duel_period_key`: keep the two in sync.

**Admin panel and stats site**
- Admin `local` tier is granted by origin: loopback Host AND no Cloudflare headers. Do not reduce it to an IP check (cloudflared also connects from 127.0.0.1).
- Server-side `admin/auth.js` `authorize` is the real enforcement; `lockTiers()` only disables controls. Every new admin mutation registers in `OPERATIONS` so it shows on the Access tab.
- Relay webhook credentials never leave the server (`GET /api/translation-relay` allowlists fields). `translation_relay_batch_timeout_seconds` is deliberately NOT in `CONFIG_META` (edited only on the Translation Relay tab).
- `botConfig.get(key)` reads DB, then env, then default, live on every call, so saved settings apply without a restart.
- CSP blocks inline event handlers: use `addEventListener`. Use `type=text`, not `type=url` (unstyled).
- DaisyUI: `base-200` = page, `base-100` = cards/header/inputs, `base-300` = borders only, never a fill; pair every surface with its `-content`. Theme files are raw DaisyUI generator dumps.
- Stats charts update in place on theme recolor; destroying and recreating throws.
- Vite bundles cannot import source-tree CJS: `formatDamage` in `stats/src/charts/guildDuelDamage.mjs` is a copy of `utils/format.js`'s, held equal by a parity test.
- `meerbot-admin` runs from the main checkout: test a worktree's admin by running its `admin/server.js` directly (stats manual tests: `STATS_PORT=3099`).
- Generated server maps (`data/discord-*.json`, permission maps) stay gitignored: the repo is public.

## File map (one line each · detail in ARCHITECTURE.md)

**Core:** `index.js` entry, command loader, rate limiter, event wiring · `config.js` static rate-limit/ping constants · `utils/db.js` connection, bot-owned CREATEs, `mergeMembers`, `renameMember` · `utils/botConfig.js` DB-backed settings (`CONFIG_META`) · `utils/permissions.js` `enforcePermissions`/`evaluatePermissions`/`configuredAccess` · `utils/commandLogger.js` audit embed per command · `utils/claude.js` the one Claude client (`MODELS.fast` Haiku 5.5, `MODELS.writer` Sonnet 5.6; throws on refusal, cut-off or empty replies)

**Shared helpers:** `members.js` lookups/link/rename · `discordText.js` `buildPagedEmbeds`, `fitLines`, `chunkLines`, `truncate`, `plural`, `ts` · `format.js` `fmtPower`, `signedPower`, `formatDamage` · `autocomplete.js` · `inactivity.js` `loadInactiveRows` (the one inactive query) · `duelWeeks.js` + `guildDuelConstants.js` · `guildDuelRows.js` crest/damage SQL · `guildDuelLow.js`/`guildDuelLowFormat.js`/`guildDuelRecap.js` · `hornRally.js` · `anniversaryMath.js` · `warnings.js`/`warningReport.js` · `afkHistory.js` · `afkStages.js` · `titlePosts.js` · `glorycta.js` + `emoji.js` · `quickchart.js` · `relayLimits.js` · `guildRegistry.js` (owns `guilds`/`guild_channels` schema, `seedKnownGuilds`) · `guildEntries.js` · `guildOnboarding*.js` · `transferApproval.js` · `jobScheduler.js` (`SYSTEM_JOBS`, 30s tick) · `jobTemplate.js` (`buildMentions` is the only ping builder) · `jobLog.js` · `checkinContent.js` · `askChannelGuide.js` · `webSession.js` (both sites' session store and presence) · `scanRuns.js` (`scan_runs` schema + row helpers) · `scanReporter.js` (posts finished Discord scans) · `autoDelete.js` · `messageReactions.js` · `commandFiles.js` · `memberPage.js` (stats member page data, `latestRankings` shared with `/member`) · `statsLinks.js` (Full stats link buttons)

**Handlers (`utils/handlers/`):** scheduled: `afkExpiry`, `anniversaryCheck`, `weeklySummary`, `scanReminder`, `birthdayCheck` · events: `translationRelayHandler` (relay, batching, chunking, reaction/edit/delete sync), `askHandler` + `askCapabilities` (DM and @mention bot), `checkinResponseHandler`, `promoCodeHandler`, `titlePostHandler`, `afkStagePostHandler`, `translationRoleHandler`, `memberLeaveHandler`, `reactionGate` (claims before fetching partials) · buttons: `transferButtonHandler`, `gloryctaCancelButtonHandler`, `warnStrikeButtonHandler` · `gloryctaReactionGuard`

**Admin (`admin/`):** `server.js` routes (`errorHandler` from `errors.js`; Express 5 catches async rejections and leaves `req.body` undefined on a bodyless request, so a middleware defaults it to `{}`; SPA fallback is `/{*splat}`, checks in `validate.js`) · `auth.js` OAuth, tiers, CSRF, `OPERATIONS`, audit · `permissionRules.js` · `src/` Vite app (`main.js`, one module per tab, `utils.js` `api`/`act`, `chipPicker.js`) · `REMOTE_ACCESS.md` Cloudflare tunnel setup

**Stats (`stats/`):** `server.js` + `auth.js` (RiffRaff + Black Bulls only) · `src/` Vite app, charts in `src/charts/` (`member.js` owns the `?tab=member&name=` address), `src/urlState.mjs` tab and filter state in the query string · **Shared frontend:** `shared/theme.css`, `shared/themes/*.css`, `shared/themes.js`, `shared/dom.js`

**Scripts:** `scripts/lib/withGuild.js` · `onboard-guild.js` (dry run unless `--apply`) · `list-roles.js`/`list-channels.js`/`show-server-structure.js` (refresh the gitignored `data/` snapshots) · `backfill-*.js` · `release-check.js` · `check-updates.js`

## Commands (detail in ARCHITECTURE.md · member-facing text in `slash-commands/help.js`)

`/ping` · `/scan` (scan user only; per-run mode options) · `/member` · `/guild chart|unlinked|seasongrowth|seasontonow|...` · `/afk set|clear|list` · `/link` (overwrites existing links) · `/rename` · `/review` (scan user only) · `/note` · `/invasion` · `/promocodes` · `/titles` · `/afkstage` · `/birthday` · `/anniversary` · `/wishlist` · `/season` · `/recruitment` · `/newsletter note|generate|seed` · `/clashfronts signedup|notsigned|remind` · `/hornrally list` · `/guildduel low|recap|missing|add` · `/warn add|edit|expire|strike|list|report` (reasons hidden in the audit log) · `/glory cta|confirm|count` · `/roster add|remove|transfer` (transfers need the other warband's approval) · `/remindme` · `/reactions` · `/help`. Sensitive admin operations stay scripts, not commands.

## Tables (detail in ARCHITECTURE.md)

Miner-owned: `members`, `snapshots`, `member_snapshots` (`season_id`), `name_corrections`, `member_name_history`, `dream_realm_bosses`, `dream_realm_boss_aliases`, `dream_realm_scores`, `afk_stage_rankings`, `arena_rankings`, `supreme_arena_rankings`, `honor_duel_rankings`, `arcane_lab_rankings`, `guild_duel_rankings` (crests + damage halves), `horn_rally_attendance`, `clashfronts_signups`. Bot-owned: `guilds`, `guild_channels`, `warbands`, `member_afk`, `member_afk_history`, `member_notes`, `birthdays`, `newsletters`, `newsletter_notes`, `message_reactions`, `auto_delete_rules`, `ask_flags`, `scheduled_jobs`, `script_jobs`, `text_jobs`, `remindme_jobs`, `glorycta_polls`, `scheduler_log` (90-day prune, no dedup by design), `bot_config`, `command_permissions`, `wishlist`, `ally_seasons`, `ally_servers`, `recruitment`, `recruitment_followups`, `panel_roles`, `panel_audit`, `panel_op_access`, `panel_presence`, `sessions` (created by the session store), `promo_codes`, `title_posts`, `afk_stage_posts`, `translation_relay_channels`, `translation_relay_messages`, `claude_usage`, `member_checkin_dms`, `member_warnings`, `warning_log`, `scan_timings`, `scan_runs` (one row per scan run, miner writes, bot reports), `transfer_approvals`, `transfer_approval_eligibility`.

## Environment

Channel ids and timings live in `bot_config` (admin panel), with env vars as fallbacks. `ANTHROPIC_API_KEY` is needed by the bot process itself (relay, ask, newsletter, OG message). `SCRAPER_PYTHON`/`SCRAPER_SCRIPT` point `/scan` at the miner. Remote admin access env vars are in `admin/REMOTE_ACCESS.md`. `gh` is at `C:\Program Files\GitHub CLI\gh.exe` (not on PATH).

## Discord Roles Reference

Full role list (with IDs, member counts, hoist/managed flags) lives at `data/discord-roles.json`.
Refresh with `node scripts/list-roles.js` whenever roles change.
Local-only (gitignored) · the repo is public, server layout stays out of it.

Key roles for code references:

| ID | Name | Purpose |
|---|---|---|
| `1229572649651404830` | Riff | Top leader |
| `1229554049788018808` | Raff | Co-leaders |
| `1523580372208717964` | RKF RiffRaff (Guild) | Top-level guild role · `guilds.guild_role_id` (seeded by `guildRegistry.js`; `/roster` and `scripts/audit-guild-roles.js` read it from the DB) · also a literal in `stats/auth.js` (stats access is deliberately RiffRaff + Black Bulls only) |
| `1533951415633051688` | RKF Black Bulls (Guild) | Top-level guild role · `guilds.guild_role_id` · also a literal in `stats/auth.js` |
| `1401783863960666143` | RiffRaff (Warband) | Sub-unit within RKF RiffRaff |
| `1434417743616147557` | Kingdom (Warband) | Sub-unit within RKF RiffRaff |
| `1509752237193429104` | Sobaquitos (Warband) | Sub-unit within RKF RiffRaff |
| `1482484067965599846` | Penguins | Sub-unit within RKF Black Bulls |
| `1299596817402695680` | RKF Frop (Guild) | Top-level guild role of the NEW RKF Frop guild (a different guild from the old Frop, which became Black Bulls) · was the Frog warband role until 2026-11-16 (renamed in Discord and reused) · `guilds.guild_role_id` · the old Frog warband row is archived |
| `1571758016326406214` | RKF Black Bulls (leader) | Black Bulls leader · `guilds.leader_role_id`, the Black Bulls warband leader and its only override role (replaced Queen of the Frogs, `1303422881002426398`, 2026-11-16) |
| `1434423850858446872` | RKF Frop (leader) | Frop leader · `guilds.leader_role_id`, the Frop warband leader and its only override role (was Kingdom-Emperor) |
| `1330742760306638889` | Who Dis? | Stripped automatically on `/roster add` (`roster.js` `WHO_DIS_ROLE_ID`) |
| `1502845579661672478` | OG RiffRaff | Auto-granted at the 2-year anniversary, with a one-time OG announcement (exactly year 2, not repeated at year 3+) (`anniversaryCheck.js` `OG_ROLE_ID`) |
| `1403623545984127036` | Homestead | Pinged by `/invasion` (`invasion.js` `HOMESTEAD_ROLE_ID`) |
| `1269053193996996709` | Senior | Tenure tier |
| `1269053550156058634` | Junior | Tenure tier |
| `1269053789239771187` | Newbie | Tenure tier |
| `1269052266682519582` | AFK Forever | Inactive members |
| `1516271538217943131` | Translation | One-shot trigger · bot DMs instructions then removes it |

Any Discord role ID hardcoded in a `.js` file (as opposed to DB-backed via `guilds.override_role_ids`/`warbands.leader_role_id`/`warbands.member_role_id`/`command_permissions`) should be in this table. Guild role ids are the exception: they live in `guilds.guild_role_id` (read through `db.getGuilds()`), and `stats/auth.js` keeps its own two literals on purpose.

## Discord Channels Reference

Full channel list (with IDs, categories, types) lives at `data/discord-channels.json`.
Refresh with `node scripts/list-channels.js` whenever the server adds/renames channels.
Local-only (gitignored) · the repo is public, server layout stays out of it.

Channels referenced by env vars (snapshot · check the JSON for everything else):

| Env var | Channel name | ID |
|---|---|---|
| `BIRTHDAY_CHANNEL_ID` | riffraff | 1303421884687192174 |
| `INACTIVITY_ALERT_CHANNEL_ID` | *(set via admin panel)* | · |
| `CHECKIN_RELAY_CHANNEL_ID` | *(set via admin panel)* | · |
| `SCAN_REMINDER_CHANNEL_ID` | bot-chatter | 1343099233045184594 |
| `WEEKLY_SUMMARY_CHANNEL_ID` | bot-chatter | 1343099233045184594 |
| `COMMAND_LOG_CHANNEL_ID` | bot-chatter | 1343099233045184594 |
| `GENERAL_CHANNEL_ID` | general | 1229548159081123893 |
| `ANNIVERSARY_CHANNEL_ID` | riffraff | 1303421884687192174 |
| `RECRUITMENT_REMINDER_CHANNEL_ID` | *(set via admin panel)* | · |
| `HOMESTEAD_CHANNEL_ID` | homestead | 1403623893444329564 (default in CONFIG_META) |

