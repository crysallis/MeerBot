# Code Consolidation Review · 2026-12-22

A full read of the bot repo (about 20,700 lines of non-test code in 132 files, plus 55 test files), looking for places where features were bolted on without reusing what already existed.

Six reviewers each read one area in full: slash commands, core utils, handlers plus scripts, the admin panel, the stats site plus tests, and a cross-cutting hunt for unadopted helpers. Findings reported by more than one reviewer are merged below, and the count of reviewers who found each one independently is noted as a confidence signal.

**Verified** means I checked the claim against the code or the live DB myself. **Claim** means a reviewer read it and cited lines, but I have not re-checked it.

Priority = (impact + risk) × (6 − effort), each scored 1-5.

## Verdict

"None" is not the answer, but the cleanup is not a rewrite either. Most of the value sits in three places:

1. **About a dozen real bugs.** One already affects a live job, and several are one-line fixes.
2. **Test isolation.** `npm test` runs against the production `guild.db`, because `.env` has no `GUILD_DB_PATH`. Every bot restart also runs seven test files inside the live process. Fixing this comes first, because every later cleanup phase depends on running the suite safely.
3. **About six small shared modules** that absorb most of the duplication: `members`, `discordText`, `format`, `claude`, `emoji`/glory tally, and Guild Duel constants.

The core architecture is sound:

- the db-handle-first convention
- `enforcePermissions` failing closed
- the admin panel's Host-based local tier with CSRF and an audit trail
- `jobScheduler` as the single scheduler (the legacy scheduled modules have already been folded into it)

The bigger rewrites are optional and marked that way below: the admin jobs form builder, a stats `charts/common.js`, and a shared auth factory for admin and stats.

## Live checks run during the review

| Check | Result |
|---|---|
| Monthly offset job | "reminder shop reset" (job 14) is set to fire 2 days before month end, but its `fire_at` is `2026-12-31`, not the 29th. **It is affected now.** |
| Leftover test rows in the live relay | None. Group `default` holds only the 3 real channels (Russian, Spanish, English). |
| Fixture-named active members | None. 92 active members. |
| `Date.parse('2026-02-31')` | Returns 2026-03-03. V8 rolls over, so it never returns NaN. |
| OG `>=` repeat | No member reaches 3 years before April 2027 (oldest `first_seen` is 2024-04-15). It is a question to decide, not a current bug. |
| `GUILD_DB_PATH` in `.env` | Not set. The bot, admin, stats and `npm test` all fall back to `C:\vscode\AFKDataMining\guild.db`. |

## A. Bugs

| # | Finding | Where | Found by | Status | I/R/E | Priority |
|---|---|---|---|---|---|---|
| A1 | Monthly "N days before last day" offset is dropped after the first fire. The tick SELECT omits `sj.last_day_offset`, so `nextFire` passes `undefined` and defaults to 0. | `utils/jobScheduler.js:282`, `:60` | 1 | **Verified, live** | 4/5/1 | 45 |
| A2 | `/help` with no argument throws for anyone who can see more than 24 commands. One field per visible command plus `/help` exceeds Discord's 25-field cap, and it replies publicly "There was an error". 324e3fc fixed the same cap for autocomplete only. | `slash-commands/help.js:341-352` | 1 | **Verified** (27 COMMANDS entries, no cap) | 4/4/1 | 40 |
| A3 | Editing a permission group DELETEs the old rows first, then POSTs new ones one at a time without checking the DELETE results. A failure partway leaves a command with fewer restrictions, or open to everyone. | `admin/src/permissions.js:136-153` | 1 | **Verified** | 4/4/2 | 32 |
| A4 | `/api/text-jobs` matches no OPERATIONS entry. Raising "Edit scheduled jobs" to `local` leaves create/edit/delete of text jobs at `manage`, and text jobs are the ones that can ping `@everyone`. | `admin/auth.js:65` | 1 | **Verified** | 3/3/1 | 30 |
| A5 | `scripts/backfill-frop-guild-role.js` would now grant the **Black Bulls** guild role to every member of the new Frop guild if run with `--apply`. Its role ids predate the rename. | `scripts/backfill-frop-guild-role.js:21-25` | 1 | **Verified** | 3/4/1 | 35 |
| A6 | `sync-join-dates.js` reads `DB_PATH`, not `GUILD_DB_PATH`. It is part of `npm run refresh`, and run from the test checkout it writes `first_seen` into production. It also crashes when `first_seen` is null (`.slice` on null). `audit-warband-roles.js` reads `DB_PATH` too, and `merge-dupes.js` skips dotenv. | `scripts/sync-join-dates.js:14,23,65-70` | 2 | **Verified** | 3/4/1 | 35 |
| A7 | In `index.js`, if any synchronous handler (`handlePromoCode`, `handleTitlePost`, `handleAfkStagePost` and their edit/delete twins) throws, for example on SQLITE_BUSY while the miner writes, the rest of the listener is skipped. That includes the translation relay, Ask, and the check-in relay post for a reply that `resolveCheckinReply` has already marked answered. `handleAfkStageDelete` also runs a DELETE for every deleted message in every channel. | `index.js:82-96`, `:126-136` | 1 | **Verified** | 3/3/1 | 30 |
| A8 | The command loader `require`s `slash-commands/*.test.js`, so the live bot runs seven test files on every start. | `index.js:59` | 3 | **Verified** | 3/3/1 | 30 |
| A9 | `/glory count` uses `message.reactions.cache.get(emoji)`, the exact lookup the scheduler's comment says undercounts VS15/VS16 emoji, and the reason `findPollReaction` exists. The voter-resolve and formatting code is copy-pasted from the tally job. | `slash-commands/glory.js:12-25` vs `utils/jobScheduler.js:184-237` | 3 | **Verified** | 3/3/2 | 24 |
| A10 | `/recruitment list` never shows ranks. The SELECT omits `dr_rank`, `sup_arena_rank`, `lab_rank` and `dual_rank`, which the formatter reads. | `slash-commands/recruitment.js:211-215` vs `:258-262` | 1 | **Verified** | 3/2/1 | 25 |
| A11 | `/recruitment remove` leaves the 2-day follow-up job. It later pings "first contact with **Unknown**". `/help` says it cancels it. The add reply also claims a follow-up was scheduled when status is not `scouting`. | `slash-commands/recruitment.js:342-347`, `:184-195`, `help.js:200` | 1 | **Verified** | 2/2/1 | 20 |
| A12 | Switching an existing text job to monthly keeps its old day-of-week filter. `shouldFireToday` still applies it, so the job silently skips months whose date lands on an excluded weekday. The POST route clears it; the PUT route does not. Text-job PUT also validates mentions and name less strictly than POST. | `admin/server.js:485-488` vs `:518-541` | 1 | Claim | 3/3/1 | 30 |
| A13 | `/afk` and `/anniversary set` validate dates with a regex plus `Date.parse`, so `2026-02-31` is accepted and stored as March 3. `duelWeeks.parseUtcDate` already rejects it. | `afk.js:60`, `anniversary.js:183` | 2 | **Verified** (rollover confirmed) | 2/2/1 | 20 |
| A14 | Member-name autocomplete in `/member`, `/afk`, `/note` and `/invasion` offers the latest snapshot's `ms.name`, but the lookup reads `members.ingame_name`, and `/rename` never updates snapshot names. After a rename, those commands offer a name the lookup cannot find until the next scan. Four lookups also use `LIKE`, so `_` acts as a wildcard (EMT_Ray, John_Doe, Mn_Joker, Tare_Ameli and csurka491_AE all contain one). | see cluster B1 | 2 | Claim | 3/3/2 | 24 |
| A15 | Relay edit/delete sync calls `getOrCreateWebhook` directly, so unlike `sendViaWebhook` it gets no `10015 Unknown Webhook` recovery. | `translationRelayHandler.js:514`, `:623` | 1 | Claim | 2/2/2 | 16 |
| A16 | Every reaction anywhere in the server costs up to three REST fetches (each handler fetches the partial before its cheap id check). Relay reaction, edit and delete sync also run a `json_each` scan over all 6,083 unpruned `translation_relay_messages` rows for events in unrelated channels. | `index.js:98-120`, `db.js:946-963` | 1 | Claim | 3/3/2 | 24 |
| A17 | Two Claude calls never write `claude_usage`: the OG anniversary message, and relay edit/delete re-translation (`resyncRelayGroup` discards `usage`). Recorded cost undercounts. | `anniversaryCheck.js:58`, `translationRelayHandler.js:481` | 3 | Claim | 2/2/1 | 20 |
| A18 | Smaller admin bugs: Dream Realm boss `season`/`sort_order` cannot be cleared (`!= null ? … : undefined` skips the UPDATE); the panel Link action nulls `discord_name`; `GENERAL_CHANNEL_ID` cannot be edited anywhere (three hand-synced maps hide it); `CHECKIN_TEST_MODE_DISCORD_ID` has no OPERATIONS entry; `/api/client-error` is not rate limited and reachable through the tunnel; two strings go into `innerHTML` unescaped (`jobs.js:735`, `permissions.js:90`); the reaction preview renders `__underline__` wrong. | `admin/` | 1 | Claim | 2/2/1 | 20 |
| A19 | `birthdayCheck`: `fmtPower` prints negative growth as `-2000K`, and `lastYearPower` builds strings like `2025-12--11`, which collapse the window to the calendar month. | `utils/handlers/birthdayCheck.js:20,32-33` | 2 | Claim | 1/2/1 | 15 |
| A20 | QuickChart POST in `/member` and `/guild chart` never checks `res.ok`, so a failed response gives `setImage(undefined)` after `deferReply`. member.js also leaves a debug `console.log`. | `member.js:226-233`, `guild.js:563-568` | 1 | Claim | 2/2/1 | 20 |
| A21 | `/help` and CLAUDE.md drift: `/reactions` is missing from `/help`, as are `/anniversary set` and `/wishlist update`; `/afk set` says the reason is optional but it is required; CLAUDE.md says `/member` uses a QuickChart GET URL, but the code POSTs. | `help.js`, `CLAUDE.md` | 1 | Claim | 2/1/1 | 15 |

**Open question (not counted as a bug):** the OG anniversary announcement fires on every anniversary at 2 years or more (`years >= OG_THRESHOLD_YEARS`). If it should only fire once, at exactly 2 years, change it to `===`. The first member it would repeat for hits 3 years in April 2027.

## B. Duplication and unadopted helpers (by cluster)

| # | Cluster | Sites | Found by | Target | I/R/E | Priority |
|---|---|---|---|---|---|---|
| B1 | **Member lookup and autocomplete.** Five name-matching rules (`LIKE` ×4, `= COLLATE NOCASE` ×2, exact `=` ×3), four autocomplete sources, about 20 copies of the filter → `slice(0,25)` → respond block, and inline lookups by Discord id even though `memberLeaveHandler.findMemberByDiscordId` exists. `warn.js`'s `findMember`/`memberChoices` are already handle-first and are the natural base. | afk, note, invasion, member, rename, review, anniversary, link, guildduel, warn, plus about 10 more autocompletes | 3 | `utils/members.js` (`findMemberByName`, `findMemberByDiscordId`, `activeMemberNames`) + `utils/autocomplete.js` (`respondFiltered`) | 4/4/3 | 24 |
| B2 | **Fitting text into embeds.** `fitLines` copied twice, `chunkLines` stuck in `warningReport.js`, fixed-count chunking ×2, raw `.slice(0,4000)` ×5 (cuts mid-line or mid-`<@id>`), and about 10 lists with no guard (the `/guild inactive` description is already near 3,600 of 4,096 chars). Also `plural()` ×3 and inline `<t:…>` builders. | guildduel, hornrally, clashfronts, guild, pearlbazaar, warn, scan, anniversary, afk, review, birthday, remindme | 3 | `utils/discordText.js` (`chunkLines`, `fitLines`, `truncate`, `plural`, `ts`, `buildPagedEmbeds`) | 3/3/2 | 24 |
| B3 | **Claude calls.** `new Anthropic()` ×4; model id `claude-haiku-4-5` ×3 vs `claude-haiku-4-5-20251001` ×1; two different JSON-recovery strategies (relay brace-matching vs ask `lastIndexOf('{"reply"')`); askHandler imports `stripCodeFence` from the relay handler module; DM and @mention paths in askHandler repeat the whole call-parse-reply block; three one-line `insert*Usage` wrappers. Fixes A17 along the way. | relay, ask, anniversaryCheck, newsletter | 3 | `utils/claude.js` (one client, model constants, `extractJson`, `complete({feature, refId, …})` that always logs usage) | 3/3/2 | 24 |
| B4 | **Guild Duel math.** Monday week-start ×4 (`weekStartOf`, `weekStartUtc`, `guildDuelPeriodKey`, guild.js `currentWeekStart`); the AFK-overlap rule ×2; "week has damage data" defined two ways (`COUNT(damage) >= 10` vs `damage > 0`); `200` crests per hit ×3, the 10-row minimum ×4, hit floor `0.5` vs `50`; damage formatters ×4, of which stats (`1,234B`) and `/member` (`1234B`) already disagree. Recap re-exports duelWeeks helpers that two commands then import through it. | duelWeeks, guildDuel, guildDuelLow, guildDuelLowFormat, guildDuelRecap, guildDuelRows, guild.js, stats guildDuelDamage.mjs | 4 | `duelWeeks.js` owns dates and AFK; `utils/guildDuelConstants.js`; one damage formatter (shared ESM, or two copies plus a parity test) | 2/3/2 | 20 |
| B5 | **Rename and link.** The rename-or-merge sequence is written in `admin/server.js:785-797`, `rename.js:37-53`, `merge-dupes.js` and inside `mergeMembers`, never in a transaction. Linking is an UPSERT in `link.js` but refuses duplicates in the admin panel. | admin, rename, link, db | 3 | `db.renameMember(id, newName, source)` in a transaction; one link rule | 3/3/2 | 24 |
| B6 | **`fmtPower`** ×6 with different empty values (`'0'`, `'·'`, `'—'`, `null`) and rounding. The em-dash defaults also break house style. | guild, member, recruitment, birthdayCheck, weeklySummary, stats overview | 3 | `utils/format.js` `fmtPower(val, empty = '·')` using `Math.abs` (the stats copy can stay) | 2/2/1 | 20 |
| B7 | **Anniversary math.** `milestoneFor`/`isNMonthsLater` copied verbatim into newsletter.js (anniversary.js already imports them), plus a third clamp in `nextAnniversary` that does not clamp Feb 29 in the yearly branch. | newsletter.js:16-39, anniversary.js:12-38, anniversaryCheck.js:12-38 | 3 | `utils/anniversaryMath.js` | 3/2/2 | 20 |
| B8 | **Emoji and glory tally.** `stripVariationSelectors` lives in a handler but is imported by `jobScheduler` and `checkinResponseHandler`. The tally is duplicated (see A9). | gloryctaReactionGuard, jobScheduler, checkinResponseHandler, glory.js | 3 | `utils/emoji.js` + `tallyPollReactions` in `utils/glorycta.js` | 3/3/2 | 24 |
| B9 | **Inactive-member query** copied between `db.getMembersEligibleForCheckin` and `scan.js loadInactiveRows`, down to the same `/^(\d+)d\s*ago$/i` regex. `INACTIVITY_DAYS` is read three times in scan.js. | db.js:1100-1117, scan.js:39-61 | 1 | handle-first `loadInactiveRows(h, days)` reused by both | 3/2/2 | 20 |
| B10 | **Scraper launch.** `PYTHON`/`SCRAPER` constants, adb-connect promise, missing-script reply and failure-tail formatter are copied between `/scan` and `/pearlbazaar`. | scan.js, pearlbazaar.js | 1 | `utils/scraperRunner.js` | 2/2/2 | 16 |
| B11 | **guild.js ranked lists.** power, top, inactive, activeness and nogrowth are copies of one handler (warband filter, SELECT, badges, embed, footer), plus a repeated growth-string ternary. | guild.js:177-494 | 1 | one table-driven `rankedList()`, about −100 lines | 3/1/2 | 16 |
| B12 | **Guild and warband helpers** split between `db.js` (module db) and `guildRegistry.js` (handle-first). `override_role_ids` JSON is parsed three ways, one with no guard (`admin/server.js:966`). `SEED_GUILDS` duplicates `KNOWN_GUILDS`. `SEED_WARBANDS` would bring a renamed warband back on restart (`INSERT OR IGNORE` by name). | db.js:67-81, :801-829; guildRegistry.js | 2 | guildRegistry owns all guild/warband helpers, with one `parseOverrideRoles`; delete `SEED_WARBANDS` | 2/3/2 | 20 |
| B13 | **Handler and script plumbing.** Partial-reaction fetch ×3; channel ids, upsert SQL and the `fetchAllMessages` paginator re-declared in backfill scripts (×4) instead of exported by the handlers (`backfill-afk-stage-posts` already does it right); 14 scripts repeat the Discord connect boilerplate; `titlePostHandler` repeats its payload, is not handle-first, and never removes rows for deleted posts. | handlers, scripts | 1 | one reaction gate in `index.js`; handler-owned `save*`/`remove*`; `scripts/lib/withGuild.js` | 2/2/2 | 16 |
| B14 | **Admin server boilerplate.** `res.status(500).json({error: err.message})` ×55; UNIQUE-to-400 mapping ×6; a few routes with no try fall through to Express's default handler and return stack traces (no `NODE_ENV`); POST/PUT validation copied for text jobs and message reactions; Discord-fetch and exec helpers repeated. | admin/server.js | 1 | final error middleware plus `validate*` helpers, about −150 lines | 3/2/2 | 20 |
| B15 | **Admin frontend.** 32 hand-built JSON fetches with three result-checking styles, 6 unchecked (`permissions.js` ignores failures); 5 channel-select builders; chip code ×3, and `members.js` hand-builds the picker `createChipPicker` was written for; command/subcommand dropdowns copied; the tab list written twice and matched by DOM index. | admin/src/* | 1 | `api()`, `fillChannelSelect`, `filterSelect` in `utils.js`; reuse `createChipPicker` | 3/2/2 | 20 |
| B16 | **Admin/stats shared web code.** OAuth callback, session middleware, `avatarUrl`, `renderDenied`, presence (admin's already takes `site`, stats keeps a copy), Host/Origin guard, helmet config, frontend `loadPresence`/theme code and presence CSS, and two different `escHtml` (admin escapes `'`, stats does not). | admin/auth.js, stats/auth.js, both servers, both src/main.js | 3 | at minimum: stats imports admin's site-aware presence helpers, and one `escHtml`. Optional: shared auth/host-guard factory | 3/3/3 | 18 |
| B17 | **Stats chart helpers.** `memberColors` ×4, `muteHsl` ×3, `makeCheckItem` ×3, member dropdown ×3, `rankBadge` ×4, inline axis/legend options ×5; power.js and activeness.js are near-twins. | stats/src/charts/* | 1 | optional `charts/common.js` | 3/2/3 | 15 |
| B18 | **Scheduler.** `nextDailyAt` duplicates `glorycta.nextOccurrenceUtc`; recruitment follow-ups alone skip `logJobRun`; `tick` has no re-entry guard, so a one-shot handler over 30s could run twice. | jobScheduler.js | 1 | Claim | 2/2/1 | 20 |
| B19 | **`askCapabilities`** re-writes the permission-row SQL from `permissions.js`, and computes defaults twice per DM. | askCapabilities.js:32-44 | 1 | export `ruleRows` from permissions.js | 2/1/1 | 15 |

## C. Dead code and leftovers

| # | Item | Status | I/R/E | Priority |
|---|---|---|---|---|
| C1 | Startup migrations in `db.js` that have already run (warbands ALTER loop, relay ALTERs, `last_day_offset`, glorycta rebuild, `runRelayMessageMigration` re-parsing 6,083 rows every boot, `migrateCheckinReturned`, `claude_usage` consolidation), plus `guildRegistry`'s ALTERs and the `dream_realm_bosses` ALTER in `admin/server.js`. This breaks CLAUDE.md's "no migration trail on startup" rule. A reviewer confirmed the live DB needs none of them. | Claim | 3/2/2 | 20 |
| C2 | Obsolete scripts: `backfill-frop-guild-role` (A5), `mine-promo-codes`, `merge-dupes`, `audit-warband-roles` (stale role names), `show-role-members` (stale leader names), and possibly `show-category-perms`/`show-channel-perms` (covered by `show-server-structure` and the Server Structure tab; your call). | Claim | 2/2/1 | 20 |
| C3 | Admin dead code: 25 unused imports in `main.js` from the `window.*` era; the snapshot-file `fetched_at` path and a Refresh button whose exec does nothing the panel reads; the `timing` category branch; `POST /api/message-reactions/reload`; `channelOptions`; unused query params; `escHtml`/`escapeHtml` exported under two names. | Claim | 1/1/1 | 10 |
| C4 | Utils dead code: `__testRawDb`, `PERMS.scanOrAdmin`, `messageReactions.reloadCache`, `latestCrestsRow`, `evaluateRecap`'s duplicate `avgPerHit`. | Claim | 1/1/1 | 10 |
| C5 | Stats dead code: `cssVarRgba` imported but unused ×4, an unused `?boss_id` filter, CSS selectors that match nothing; `/api/members` sends every member's `discord_id` to the browser though nothing reads it; `/api/arena` fetched twice; `stats/index.html` uses the removed `--border-color` var and `bg-base-300` as a fill; dreamrealm.js escapes `tier` in one place but not the other. | Claim | 1/2/1 | 15 |
| C6 | Small command leftovers: per-command try/catch in `ping`/`link` that duplicates `index.js` (link's catch overwrites its own warning), `link.js` hand-rolling `ManageGuild` instead of `getPerm('admin')`, `newsletter.js` reading `NEWSLETTER_CHANNEL_ID` from `process.env` instead of `botConfig`, `note.js` storing a username instead of a Discord id, `/anniversary upcoming` running its query up to 365 times. | Claim | 1/1/1 | 10 |
| C7 | Stale worktree `.claude/worktrees/node-22-upgrade` (Node 24 has shipped). | **Verified** | 1/1/1 | 10 |

## D. Test debt

| # | Finding | Status | I/R/E | Priority |
|---|---|---|---|---|
| D1 | **No DB isolation.** `.env` has no `GUILD_DB_PATH`, and `utils/db.js` runs pragmas, DDL, seeds and migrations at require time, so `npm test` writes to the production DB the bot, admin and stats are using. | **Verified** | 5/4/3 | 27 |
| D2 | **Billed network calls in tests.** `translationEditSync.test.js:460` ("real Claude call") and `translationDeleteSync.test.js:60` call Claude on every run. A third test (`translationEditSync.test.js:321`) sends a real webhook request to Discord with a fake token, and passes only because the error is swallowed. | **Verified** (Claude) / Claim (webhook) | 4/4/1 | 40 |
| D3 | **Tests write into the live relay group.** Several tests call `addRelayChannel` with no group, which lands in `'default'`. A relay during a test run would add fake languages to a real Claude call. No leftovers were found today. | **Verified** | 4/4/1 | 40 |
| D4 | **Tests read live settings.** `askCapabilities.test.js:106-117` reads live `command_permissions` and `SCAN_AUTHORIZED_USER` (against the recorded gotcha), and `db.test.js:11-14` asserts live `AUTO_DELETE_SECONDS === '30'`. | Claim | 3/3/2 | 24 |
| D5 | Cleanup not in `finally`/`afterEach` (translationRelay, askHandler tests), and LIKE-pattern deletes against the exact-id gotcha. | Claim | 2/3/1 | 25 |
| D6 | Fixture DDL drift: `CREATE TABLE members` is written 10 times with different columns, and the warnings schema 3 times; relay stubs are hand-patched 27 times though `translationRelayChunks.test.js` already has helpers; autocomplete tests pass vacuously on empty live data. | Claim | 3/3/3 | 18 |

## E. Documentation drift

- CLAUDE.md describes `utils/scheduledMessages.js` and a "two paths" scheduled-message model. The file does not exist, and everything runs through `jobScheduler`.
- CLAUDE.md lists `afkExpiry`, `anniversaryCheck`, `weeklySummary`, `scanReminder` and `birthdayCheck` under `utils/`. They live in `utils/handlers/`.
- CLAUDE.md's `admin/src/main.js` entry says it assigns handlers to `window.*`. It does not.
- The `style.css` entry describes `themes: false`, but the file has a plain `@plugin "daisyui";`.
- `GENERAL_CHANNEL_ID`'s `botConfig` description still says "daily reset messages".
- `stats/auth.js:14` comment says "RKF Frop" for the Black Bulls role.
- The README and ARCHITECTURE files mention `merge-dupes`.

## What is deliberately not on this list

These were checked and left alone because CLAUDE.md records them as decisions:

- `translation_relay_batch_timeout_seconds` absent from `CONFIG_META`
- `resolveCheckinReply` being synchronous
- relay edit/delete acting only on a batch's anchor
- `stats/auth.js`'s own role literals
- chart recolor updating in place
- the Host-based local check
- `'unsafe-inline'` for the FOUC script
- `members.id` gaps from tests

The phased plan is in `docs/superpowers/plans/2026-12-22-code-consolidation.md`.
