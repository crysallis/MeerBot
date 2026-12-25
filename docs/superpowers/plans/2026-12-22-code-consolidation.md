# Code Consolidation Plan · 2026-12-22

Plan for the findings in `docs/superpowers/specs/2026-12-22-code-consolidation-review.md`. IDs (A1, B4, …) refer to that document.

## Ground rules

- Each phase is one or more commits straight to `main`, and each phase ships and restarts on its own, so this can run between feature work.
- Gate every commit on the `npm test` exit code, never on grepping its output.
- Since Phase 1, `npm test` runs on a temp copy of the DB and is the gate. Run single files with `npm test -- <file>`. Never use bare `node --test <file>`: it skips the setup and hits the live DB.
- Every phase that changes code behind a slash command updates `help.js`, CLAUDE.md and README/ARCHITECTURE in the same commit.
- Restart cost by area:
  - bot code: `pm2 restart meerbot --update-env`
  - `admin/`: `npm run build --prefix admin` + `pm2 restart meerbot-admin`
  - `stats/`: `cd stats && npm run build` + `pm2 restart meerbot-stats --update-env`

## Phase 0 · Live bugs (DONE 2026-12-22, commits 0886655..87cade3, plus the OG fix 37ee55d)

Small, independent fixes. One commit each, or batched, with a test for each where the code is testable.

1. **A1 monthly offset.**
   - Fix: add `sj.last_day_offset` to the tick SELECT in `utils/jobScheduler.js`.
   - Test: run the real tick query against an in-memory DB, so the column cannot be dropped silently again.
   - Data: correct job 14's `fire_at` by computing it with the module's own `computeMonthlyNext` (offset 2, the job's time of day), not by hand-typing a timestamp. Then check whether the admin create path computes the first fire correctly, or only the tick path was broken.
2. **A2 `/help` 25-field cap.** Render the top-level list as description lines (or split into two embeds). Add a test that counts fields for a member who can see every command.
3. **A3 permission edit.** Add `PUT /api/permissions/group {command, subcommand, roleIds, channelIds}` doing delete + insert in one `db.transaction`. Use it for both edit and remove-group in `admin/src/permissions.js`. Register it in `OPERATIONS`.
4. **A4 + A18 (OPERATIONS part).** Change the `scheduled_jobs` op match to `/^\/api\/(scheduled|text)-jobs/`. Add a `config.permissions` op for `CHECKIN_TEST_MODE_DISCORD_ID`.
5. **A5.** Delete `scripts/backfill-frop-guild-role.js`.
6. **A6.** `sync-join-dates.js` uses `require('../utils/db')` after dotenv, treats null `first_seen` as "update", and gets a header comment that says it is a refresh step, not a one-off.
7. **A7.**
   - Wrap each handler call in `index.js`'s `messageCreate`/`messageUpdate`/`messageDelete` in a small `safe(name, fn)` so one throw cannot skip the rest.
   - Keep `resolveCheckinReply` first and synchronous, as documented.
   - Gate `handleAfkStageDelete` on the AFK stages channel id.
8. **A8.** Change the loader filter to `f.endsWith('.js') && !f.endsWith('.test.js')`.
9. **A12.** Text-job PUT clears `days_of_week` when the unit is monthly, and shares the POST validators.

Restarts: bot + admin build/restart.

## Phase 1 · Test isolation (DONE 2026-12-22)

Done notes:

- Shipped as `--test-global-setup`, not `--import`. The canary showed that on Node 24 `--import` runs only in each per-file child, so every file made its own copy and could not delete it on exit (Windows file lock). The global setup runs once in the parent, children inherit its env, and teardown deletes the copy after they exit.
- Backstops beyond the plan: the setup also blanks the copy's relay webhook credentials and sets placeholder `ANTHROPIC_API_KEY`/`DISCORD_TOKEN`, all asserted by `test/isolation.test.js`.
- Verified: a full run (578 pass) left the real DB identical (every table's row count, the `members` AUTOINCREMENT sequence, `claude_usage`, relay channels).
- D4 partial, on purpose: `SCAN_AUTHORIZED_USER` and the auto-delete default no longer read live settings, but the scan-user test in `askCapabilities.test.js` still builds its role list from the copy's `command_permissions` rows. It no longer reads the live DB, and it is self-consistent (the member gets exactly the roles the rows require). Inserting or deleting those rows instead would race other test files on the shared copy.
- D5 partial, on purpose: the remaining LIKE deletes match a timestamp plus random token, so they cannot hit a real row, and leftover rows from a failed test now die with the temp copy. The inline-cleanup to `finally` refactor was not worth the churn once the suite stopped touching the real DB.
- The worktree's branch was fully merged and on origin; only August Playwright logs were untracked, so it was removed with `--force` and the branch kept.

1. **Test DB setup hook (D1).**
   - Add `test/setup.mjs` that sets `GUILD_DB_PATH` to a temp file created with `VACUUM INTO` from the real DB at the start of the run. Use the real DB, not `guild.test.db`, which lacks miner columns. dotenv does not override a variable that is already set, so presetting it works.
   - Change the `test` script to `node --test --import ./test/setup.mjs`.
   - **Verify** that `--import` reaches the per-file test subprocesses, for example with a canary test that asserts `GUILD_DB_PATH` points at the temp file, before relying on it.
   - Then confirm a full run leaves the real DB unchanged: compare row counts, `claude_usage` and `translation_relay_channels` before and after.
2. **D2.** Stub `callClaude` in `translationEditSync.test.js:460` and `translationDeleteSync.test.js:60`, and stub `WebhookClient.prototype.send` in the `fitContent` test (renaming both tests to the current chunking behaviour). If a live Claude check is still wanted, put it behind `LIVE_CLAUDE=1`.
3. **D3.** Every `addRelayChannel` call in tests passes a unique `relayGroup`, using `setupGroup` from `translationRelayChunks.test.js`.
4. **D4/D5.** Inject config and permission rows into `askCapabilities.test.js` and `db.test.js`. Move cleanup into `afterEach`/`finally` with exact-id deletes.
5. Delete the stale `.claude/worktrees/node-22-upgrade` worktree (C7), with `git worktree remove`.

No restart needed (tests only).

## Phase 2 · Remaining bugs (DONE 2026-12-22, commits b2e1185, 6ba516d and the admin commit after them)

Done notes:

- A15 differs from the plan: no retry inside edit or delete sync. A webhook can only edit or delete its own messages, so after Discord deletes it a fresh webhook cannot reach the old copies. `forgetDeadWebhook()` clears the cached credentials on 10015 so the next relay recreates it, and logs why the copies were not synced.
- A18 link: `discord_name` is kept only when the same Discord id is re-linked; a different id clears it, since the old name would belong to someone else.
- A18 boss: `sort_order` had the same `!= null` bug as `season` and was fixed with it; a non-number now returns 400.
- A20: shared `utils/quickchart.js` `createChartUrl`. `/member` still posts its stats without the chart; `/guild chart` replies that the chart failed.
- Admin route fixes were smoke-tested against a throwaway DB copy on port 3098.

- **A9 + B8.**
  - Move `stripVariationSelectors` and `findPollReaction` into `utils/emoji.js`.
  - Add `tallyPollReactions(message, pairs)` to `utils/glorycta.js`, used by both `/glory count` and the tally job.
  - Repoint `checkinResponseHandler`'s import.
- **A10.** Add the four rank columns to the `/recruitment list` SELECT.
- **A11.** `/recruitment remove` deletes the follow-up job (`DELETE FROM scheduled_jobs WHERE id IN (SELECT job_id FROM recruitment_followups WHERE recruitment_id = ?)`). The add reply only claims a follow-up when one was inserted.
- **A13.** `/afk` and `/anniversary set` use `duelWeeks.parseUtcDate`.
- **A15.** Put the `10015 Unknown Webhook` recovery inside `getOrCreateWebhook` (or a `withWebhook` wrapper) so edit and delete sync get it.
- **A18 (rest).**
  - Dream Realm boss clearing: use `'season' in req.body`.
  - Link keeps `discord_name` unless it is sent.
  - Make `GENERAL_CHANNEL_ID` editable and fix its description.
  - Rate-limit and cap `/api/client-error`.
  - Escape `jobs.js:735` and `permissions.js:90`.
  - Swap the underline/italic replaces.
- **A19.** `birthdayCheck` uses `Math.abs` in power formatting (or picks it up from B6) and builds its date window with `Date` arithmetic.
- **A20.** QuickChart callers check `res.ok`. Remove the debug `console.log`.
- **A21.** Fix `/help` gaps and CLAUDE.md's `/member` chart note.
- ~~OG announcement `>=` vs `===`~~ decided: once, at exactly 2 years. Shipped in Phase 0 (37ee55d).

## Phase 3 · `utils/members.js` + `utils/autocomplete.js` (B1, A14, B5) (DONE 2026-12-23)

Done notes:

- Link rule decided: **overwrite**. `/link` is limited to leadership roles, and Daniel only links people he has checked. `linkDiscord` clears the account off any other member in the same transaction, and both `/link` and the admin panel report what moved. `/link`'s `confirm` option is gone. The old insert path's `ON CONFLICT(discord_id) DO UPDATE SET ingame_name` (which renamed the previously linked member) is gone too.
- `memberNames(h, {active, pending})` replaced the per-command name lists; every member autocomplete reads `members.ingame_name`.
- `mergeMembers` was left alone: it never renames (it deletes the dropped row), so it does not go through `renameMember`. `merge-dupes.js` is left for Phase 8 (C2 deletes it).
- `respondFiltered` covers the plain string lists (season, titles, guild, roster, recruitment, and all the member ones). Autocompletes with their own matching or labels (afkstage, hornrally, newsletter, guildduel dates, help, warn warnings) keep their code.
- `birthdayCheck`'s Discord-id query joins snapshots for the power rank, so it stays inline.

- `findMemberByName(h, name)`: exact match, `COLLATE NOCASE`, `pending = 0`. Lift it from `warn.js`.
- Move `findMemberByDiscordId` out of `memberLeaveHandler`. Add `activeMemberNames(h, {includePending})`.
- Add `respondFiltered(interaction, items, toChoice)`, which does the lowercase includes, the 25 cap and the map.
- Convert every command's lookup and autocomplete to these. Decide one deliberate source per command (`ingame_name`, not snapshot `ms.name`, which fixes A14).
- Add `db.renameMember(id, newName, source)` in a transaction, used by `/rename`, the admin panel and `mergeMembers`. Decide one link rule (UPSERT vs refuse).

## Phase 4 · `utils/discordText.js` + `utils/format.js` (B2, B6, B7) (DONE 2026-12-23)

Done notes:

- `buildPagedEmbeds` keeps everything in ONE message (several embeds, under the 6000-char total) rather than follow-ups, because command auto-delete only removes the first reply. Past the budget it ends with `...and N more`. Real data: `/guild inactive` is about 3,750 chars for 94 members, so it still fits in one embed today.
- `/warn` keeps its follow-up pages (ephemeral, never auto-deleted, and a warning history can be longer than one message allows); it now takes `chunkLines` and `truncate` from `discordText`.
- `fitLines` ends with `...and N more` instead of a bare `...`.
- Side fixes found on the way: the weekly summary showed a power loss as `+0`; newsletter note times were read as local time (SQLite stores them zoneless) and the "since" date sat in the embed title, where `<t:>` does not render; a Feb 29 join date never got a yearly post in a non-leap year (the daily post) and showed as Mar 1 (`/anniversary list`). Two em dashes in posted text (birthday, weekly summary) became `·`.
- Left alone: `pearlbazaar`'s own chunking (the command has since been removed), `roster`'s short result embed, `promocodes` (10 rows), and the stats site's chart formatter.

- `discordText.js`: `chunkLines` (moved from `warningReport.js`), `fitLines`, `truncate`, `plural`, `ts(date, style)`, and `buildPagedEmbeds({title, footer, chunks})`.
- Replace the raw `.slice(0, 4000)` cuts and add chunking to the unguarded lists (`/guild inactive` first, since it is closest to the limit).
- `format.js`: one `fmtPower(val, empty = '·')`, which also removes the em-dash defaults.
- `utils/anniversaryMath.js`: `milestoneFor`, `isNMonthsLater` and a clamped `nextAnniversary`. Delete the newsletter copy.

## Phase 5 · `utils/claude.js` (B3, A17) (DONE 2026-12-23)

Done notes:

- Usage is now recorded whenever the API answers, including when the reply then fails to parse (those tokens were billed). Before, translation only logged after a successful parse.
- The OG message logs as `feature='anniversary'`, `ref_id` = the in-game name. Relay edit/delete re-translations log as `translation` under the source anchor's message id.
- The OG message moved from the dated `claude-haiku-4-5-20251001` id to the `claude-haiku-4-5` alias the other Haiku calls already used.
- `parseTranslationJson`/`stripCodeFence` stay exported from the relay handler as aliases of the `claude.js` versions, so callers and tests did not move.

- One client, model id constants, and `extractJson` (brace matching, which replaces ask's `lastIndexOf`).
- `complete({feature, refId, model, system, messages, maxTokens, targetCount})` always writes `claude_usage`. That fixes the OG and `resyncRelayGroup` gaps.
- Migrate relay, ask (both paths share one `answer()`), the anniversary module and newsletter.
- Drop the three `insert*Usage` wrappers.

## Phase 6 · Guild Duel consolidation (B4) (DONE 2026-12-23)

Done notes:

- `duelWeeks.js` gained `loadAfkSpans(h)` and `spanOverlapsWeek(span, weekStart)`. `afkMemberIdsForWeek` and `/guildduel low`'s AFK check both use them (same rule as before: history rows, plus current records running to the end of their return day).
- One unit for the floor: `evaluateRecap` takes a percent (50) like every other reader of `GUILDDUEL_HIT_FLOOR`, and no longer a fraction.
- "Has damage data" means 10+ rows with `damage > 0` everywhere. The recap used `COUNT(damage)`; this gives the same result today, since no row stores 0.
- `utils/format.js` `formatDamage` is the bot's damage formatter (the `/member` field, `/guildduel low` and the recap). The stats `.mjs` keeps its own copy, and a parity test in `format.test.js` imports both. The recap's per-hit average now reads `52B` instead of `52.0B`. The recap footer keeps its two-decimal mean on purpose.
- Real-data check before and after: same recap weeks, same `/guildduel low` flags, same period key.

- `duelWeeks.js` is the only date and AFK module:
  - `guildDuelPeriodKey` becomes `addDays(weekStartOf(isoDate(now)), -7)` (keep its miner-sync note and test)
  - `guildDuelLow` imports `weekStartOf` and uses one span loader and overlap check
  - `guild.js` drops `currentWeekStart`
- `utils/guildDuelConstants.js`: `HIT_CRESTS`, `DAMAGE_MIN_ROWS`, `DEFAULT_HIT_FLOOR` (one unit). The recap uses `weekHasDamageData`.
- One damage formatter for Discord output. For the stats site, either a shared dependency-free ESM file (check the Vite CJS gotcha) or a parity test between the two copies.
- Drop recap's re-exports.

## Phase 7 · Smaller consolidations (B9-B12, B18, B19) (DONE 2026-12-23)

Done notes:

- `utils/inactivity.js` holds `loadInactiveRows(h, days)` and `inactivityDays(get)`. `/scan` reads the threshold once and passes it to the warnings, the alert and the check-ins (days + 1). `getMembersEligibleForCheckin` builds on the same query.
- `guild.js`: power, top, inactive and activeness are one `RANKED_LISTS` table plus `handleRankedList`. `nogrowth` keeps its two-snapshot query but shares `rankedLines`. Real-data output was byte-identical before and after for all six lists checked.
- `guildRegistry.js` owns the guild and warband helpers. `db.js` keeps one-line module-db wrappers, so callers did not move. `parseOverrideRoles` is the one guarded JSON reader (the admin `/api/guilds` route had none). `SEED_GUILDS` and `SEED_WARBANDS` are gone: `seedKnownGuilds` creates the two known guilds.
- Scheduler: `nextDailyAt` is `nextOccurrenceUtc`, recruitment follow-ups log to `scheduler_log` as `recruitment_followup_<id>`, and `tick` skips a run that would overlap the previous one.
- `permissions.js` exports `ruleRows(command, subcommand, type)`. `evaluatePermissions` and `askCapabilities` both use it, and `askCapabilities` caches the Discord default permissions per command list.

- Make `loadInactiveRows(h, days)` handle-first and shared by `scan.js` and `getMembersEligibleForCheckin`.
- ~~Add `utils/scraperRunner.js` for `/scan` and `/pearlbazaar`.~~ Dropped 2026-12-23: Pearl Bazaar was removed from both repos, so `/scan` is the only caller.
- Make guild.js's ranked lists table-driven.
- `guildRegistry` owns guild and warband helpers plus `parseOverrideRoles`. Delete `SEED_WARBANDS`. Seed guilds from `KNOWN_GUILD_NAMES`.
- Scheduler:
  - `nextDailyAt` reuses `nextOccurrenceUtc`
  - recruitment follow-ups call `logJobRun`
  - `tick` gets a re-entry guard
- `permissions.js` exports `ruleRows` for `askCapabilities`.

## Phase 8 · Handlers, event gating and scripts (A16, B13, C2)

- One reaction gate in `index.js`: cheap id and channel checks first, then fetch the partial once, only when a handler claims it. Gate relay edit and delete on the channel before the `json_each` scan.
- `titlePostHandler` moves to the `afkStages` shape (handle-first save/remove) and gets a delete handler.
- Handlers export channel ids and save helpers, and backfill scripts use them.
- Add `scripts/lib/withGuild.js`.
- Delete the obsolete scripts in C2 (you decide on the `show-*-perms` pair). Update README/ARCHITECTURE.

**Done (2026-12-23):**
- The gate is `utils/handlers/reactionGate.js` (tested). `index.js` lists `{name, claims, run}` per handler. Handlers keep their own user guards and partial guards (a no-op after the gate). Relay edit/delete use `isRelayChannel` at the call site, so the handlers and their tests are unchanged. `messageUpdate` fetches a partial only for the title and AFK stage channels.
- `utils/titlePosts.js` owns the schema and handle-first helpers; the handler gained `handleTitlePostDelete`. The tests moved to an in-memory DB, retiring the `TEST_` prefix workaround.
- Promo handler exports `PROMO_CHANNEL_ID`, `messageText` and `saveCodes`; both post handlers export `postFrom`.
- All 10 remaining Discord scripts use `scripts/lib/withGuild.js`. A live `show-server-structure` run exited 0 on its own in 6s, and a missing token exits 1.
- Deleted: `show-category-perms` and `show-channel-perms` (checked: `show-server-structure` records the same overwrites and synced flag for every category and channel, plus `everyoneCanView`), `mine-promo-codes`, `merge-dupes`, `audit-warband-roles`, `show-role-members`. `backfill-frop-guild-role` was already gone (A5). Nothing required or ran any of them.

## Phase 9 · Admin panel (B14, B15, C3)

- **Server:** a final error middleware (UNIQUE becomes 400, everything else 500, no stack traces), `validate*` helpers for text jobs and message reactions, and `discordGet`/`runScript` helpers.
- **Frontend:**
  - `api()`, `fillChannelSelect` and `filterSelect` in `utils.js`
  - `members.js` uses `createChipPicker`
  - one command-dropdown helper
  - tabs keyed by `data-tab`
- **Dead code:** delete it, including the 25 unused imports and the snapshot-file refresh exec, and settle on one escape name.
- **Optional (effort 3):**
  - a shared `buildJobFields`/`readJobFields` for the jobs edit card and create form
  - resolved op tiers from `/auth/me` instead of static `needs-local` classes

**Done (2026-12-23):**
- **Server:** `admin/errors.js` holds `errorHandler`, `wrap` for async routes (Express 4 misses rejections), `badRequest`/`notFound`, and `unique(message, fn)`. That keeps the six friendly duplicate sentences, now detected by the error code instead of message text. Routes that meant every failure as a 400 (merge, warband rename, access) use `asBadRequest`, and `PermRuleError` carries status 400. `admin/validate.js` holds the text-job checks (full for create, partial for update) and the reaction-rule check, which runs on the stored row merged with the body. A blank name on update is now refused, and a `null` for a required column still means unchanged. `discordGet` throws a 502 on a Discord error (it used to fail later with `.filter is not a function`). `runScript` wraps `exec`. Text-job create now runs in a transaction. Unknown `/api` paths get a JSON 404. `admin/server.test.js` (10 tests over HTTP), `errors.test.js` and `validate.test.js` cover all of this.
- The session store's cleanup timer was never unref'd and kept any process that loaded the server alive. `auth.js` subclasses the store to unref it. The stats server has the same store (Phase 10), so the smoke test keeps its `setInterval` workaround for now.
- **Frontend:** `utils.js` has `api`, `act`, `fillChannelSelect` (`new Option`, so channel names are no longer put into innerHTML unescaped, as `jobs.js` did) and `filterSelect`. All 71 fetches go through `api`, including the ones that used to ignore failures in `permissions.js`, `reactions.js` and auto-delete. `members.js` uses `createChipPicker`, and `makeChip` is exported and used for the permission rule chips. The command dropdowns go through one pair of helpers. Tabs are one list keyed by `data-tab`. `init()` survives a Discord outage.
- **Dead code:** the 25 unused imports in `main.js`, 17 exports nothing imported, `POST /api/refresh-discord-data` (its `discord.refresh` op and `needs-local` button class went with it; Refresh now re-reads the live lists and is `view-ok`), `POST /api/message-reactions/reload`, `POST /api/permissions` (the panel only uses the group PUT), `?command=`, `channelOptions`, `channelsFetchedAt`, the `timing` branch and `escapeHtml`.
- Checked live on a DB copy (port 3099, relay webhook credentials blanked): every tab switches with one active, no client errors, a duplicate warband alerts the friendly sentence, guild override add and remove save through the picker, a permission rule adds and deletes, and an empty add shows the inline error.
- **Deferred:** both optional items. The reaction rule "Hello Meerbot!" has a 34-character regex, over the 30-character security cap (`e01d057`), so the panel cannot save edits to it. This was already true before this phase.

## Phase 10 · Stats site and shared web code (B16, C5)

- **Minimum:**
  - stats imports admin's site-aware `markPresence`/`activePresence`
  - one shared `escHtml` (the 5-character one)
  - trim `/api/members` to the fields `overview.js` reads (stops sending Discord ids)
  - escape `tier` in `dreamrealm.js:150`
  - fix the `--border-color` usages
  - delete the dead imports, filters and CSS
  - fix the `stats/auth.js` comment
- **Optional (effort 3):**
  - a shared OAuth/session/host-guard factory for admin and stats
  - `stats/src/charts/common.js` merging the copied chart helpers

**Done (2026-12-24):**
- **Presence and sessions:** stats did not import admin's helpers after all. Admin's `markPresence` shows any request from the PC as "Local (this PC)", which would have hidden a logged-in member viewing stats locally, and importing `admin/auth.js` drags in the whole OPERATIONS registry. Instead, `utils/webSession.js` holds `UnrefSqliteStore`, `avatarUrl` and db-handle-first `markPresence(h, site, user)`/`activePresence(h, site)` (tested in memory), and each site keeps a two-line wrapper. Stats' store is now unref'd too, so `index.smoke.test.js` dropped its global `setInterval` patch and forced exit, and still exits on its own.
- Found on the way: the session library ignores `tableName`, so stats' `tableName: 'stats_sessions'` never did anything and both sites have always shared `sessions` (separate cookies, random ids, no collision). The option is gone.
- **Frontend:** `shared/dom.js` has the one `escHtml` (five characters) and `presenceHtml`, which both `loadPresence` functions use. It now also escapes the avatar url. Both `utils.js` re-export `escHtml`, so no call site changed. The identical presence CSS moved to `shared/components.css`, unlayered, so it keeps its old priority.
- **Stats server:** `/api/members` sends only `id`, `ingame_name`, `warband_id` and `combat_power_value` (no Discord ids). `/api/arena` is split into `/api/arena` and `/api/supreme-arena`, so each tab fetches only its own data. The unused `?boss_id` filter is gone. The role comment says Black Bulls.
- **Stats dead code:** 4 unused `cssVarRgba` imports (`main.js`, `activeness.js`, `power.js`, `supremeArena.js`), the `.header-title` rule (the `dmg-*` rules looked dead but are built at runtime), `escHtml` on the chart heading `tier` in `dreamrealm.js`, and the preview tab's `--border-color` and `bg-base-300` fill.
- Checked live on a DB copy (stats server on port 3099 with a throwaway `SESSION_SECRET` and a planted session): the API returns the trimmed fields and 401 without a cookie, all 9 tabs render with no console errors, and a planted viewer named `<b>Other</b>` shows escaped with the shared CSS.
- **Deferred:** both optional items (a shared OAuth/host-guard factory, `charts/common.js`).

## Phase 11 · Dead code and docs (C1, C4, C6, D6, E)

- Delete the startup migrations that have already run (`db.js`, `guildRegistry.js`, `admin/server.js`) and the `value LIKE '{%'` legacy guard, along with the tests that cover only those migrations.
- Delete the utils dead code listed in C4.
- Fix the C6 command leftovers.
- Optional test cleanup (D6): a `memDb(tables)` helper built from the owning modules' CREATE strings, and shared relay test fixtures.
- Fix every CLAUDE.md/README/ARCHITECTURE drift item in section E.

**Done (2026-12-25):**
- **C1:** first checked that the live `guild.db` and the test bot's `guild.test.db` already have every shape the migrations produce (all columns, nullable glory `job_id`, `'returned'` in the check-in CHECK, no old usage tables, 0 flat `batch_message_ids` entries), and that the miner's `dream_realm_bosses` CREATE already has `sort_order`. Then removed from `db.js` the warbands ALTER loop, the relay and `last_day_offset` ALTERs, the glorycta rebuild, `runRelayMessageMigration`, `migrateCheckinReturned` and the `claude_usage` consolidation; the `value LIKE '{%'` guard; and the `dream_realm_bosses` ALTER in `admin/server.js`. `ensureGuildSchema` now holds the full `guilds` CREATE (`db.js` no longer defines it), so `guildRegistry.test.js` and `guildOnboarding.test.js` build the table through it instead of a hand-written 3-column copy that the old ALTER had to patch up. 7 tests that covered only the deleted code are gone (4 check-in migration tests, the relay rewrite, the legacy-row guard, `latestCrestsRow`), and `checkinReturned.test.js` now builds the current table shape.
- **C4:** removed `__testRawDb`, `PERMS.scanOrAdmin`, `messageReactions.reloadCache`, `latestCrestsRow`, and the recap's duplicate `avgPerHit` (the embed reads `meanPerHit`).
- **C6:** `ping` and `link` lost their own try/catch (`index.js` catches), and `index.js`'s fallback reply is now ephemeral, since link's catch had replied ephemerally. `link` uses `getPerm('admin')`. `NEWSLETTER_CHANNEL_ID` is a `CONFIG_META` channel setting (same default, so the env var still works as a fallback). `/note add` stores the Discord id and `/note view` shows it as a mention in the field value (field names do not render mentions); the table had no rows, so nothing to backfill. `/anniversary upcoming` loads members once instead of once per day.
- **E:** CLAUDE.md's Scheduled Messages section now describes `SYSTEM_JOBS` script jobs and text jobs (no `scheduledMessages.js`), the five handler rows point at `utils/handlers/`, both `style.css` entries match the plain `@plugin "daisyui";`, and the descriptions of the removed migrations are gone. ARCHITECTURE drops `scanOrAdmin`, `riffOrRaff` and `latestCrestsRow`; README's `GENERAL_CHANNEL_ID` row describes its current use. The `window.*`, botConfig `GENERAL_CHANNEL_ID`, `stats/auth.js` and `merge-dupes` items were already fixed by earlier phases.
- **Deferred:** D6 (a shared `memDb(tables)` helper and relay fixtures). The guilds fixture above is the one piece done.

## Suggested order and size

| Phase | Size | Notes |
|---|---|---|
| 0 | small | A1 by Dec 29 |
| 1 | medium | unblocks everything after it |
| 2 | small-medium | |
| 3-6 | medium each | the core consolidation; one module per phase |
| 7-8 | medium | |
| 9-10 | medium, larger with the optional items | |
| 11 | small | best done last, once the code it documents has settled |
