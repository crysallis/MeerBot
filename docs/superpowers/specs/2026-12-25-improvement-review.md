# Improvement Review · 2026-12-25

Scope: everything. The bot, the admin panel, the stats site, the miner, the dependencies, the Claude API use, the Claude Code setup and the day-to-day workflow. This follows the consolidation plan (`2026-12-22-code-consolidation.md`, finished 2026-12-25), so it does not repeat duplication findings. It asks a different question: given how the system is actually used, what would be better done differently?

Status: **Verified** = checked in code, data or a live run during this review. **Claim** = a strong reading that still needs confirming before acting on it.

## Verdict

The code is in good shape after the consolidation. The remaining wins are not in the code's tidiness. They are in four places:

1. **The scan handoff** between the bot and the miner. It is the most fragile part of the system and where most of your time goes.
2. **Session cost when working with Claude Code.** The bot's CLAUDE.md alone is about 26,000 tokens, loaded every session.
3. **Releases and safety nets.** There is no CI, no git hook in the bot repo, and the restart commands are worked out by hand every time.
4. **A handful of overdue upgrades**, some of which remove code (Express 5, built-in Node features, structured outputs).

The data is small: 128 members, about 3,000 snapshot rows, around 400 Claude calls a month costing roughly $0.25. Database speed, page weight and API cost are therefore **not** worth optimizing for their own sake, and this review says so where it applies.

## What was measured

- **Scans:** 30 days of `scan_timings` show about 64 mode runs succeeding and 11 failing. The guild roster averages 8.5 minutes (range 3 to 17), Guild Duel 12 minutes, and a full run 20 to 45 minutes, every 2 to 3 days.
- **Claude:** in 30 days, 394 translation calls (80k input, 29k output tokens) and 2 Ask MeerBot calls. No newsletter or anniversary calls in that window.
- **Websites:** the stats site logged 1 to 6 logins a month from at most 5 people. Logins undercount visits, since sessions last, but this is light use. The admin panel's audit shows 1 to 2 people, mostly permission, job and warband edits in Oct to Nov.
- **Security:** `npm audit` is clean in all three package sets except `minimatch`, which comes in only through `nodemon` (dev).

## A. The scan pipeline (highest value)

| # | Finding | Status | Value | Effort |
|---|---|---|---|---|
| A1 | **A watchdog exit skips the member follow-ups.** When either watchdog fires, the scraper ends with `os._exit(1)`. `/scan` treats any non-zero exit as "Scan failed" and returns before the offline warnings, the inactivity alert and the check-in DMs. The guild snapshot was already saved by then, so the follow-ups had what they needed. One watchdog also covers the whole mode loop, so a stuck mode 3 also ends modes 4 to 10. | **Verified** | high | small |
| A2 | **The scan result lives only in the bot process.** Everything after a scan (results post, review names, warnings, alert, check-ins) runs inside one `execFile` callback that parses stdout. A bot restart during a 20 to 45 minute scan loses all of it. PM2 kills the process tree on restart by default, so the scan itself likely dies too, which fits the `3221225786` (Ctrl-C) exit seen this week. Better shape: the miner writes a `scan_runs` row (start, end, exit status, review names, per-mode results; it already writes `scan_timings` directly), and the bot acts on the finished row. Then a restart, or a scan started outside Discord, still gets its follow-ups. | **Verified** (callback) / Claim (PM2 kills the child) | high | medium |
| A3 | **One log, wiped by tests and by every scan.** `scraper.py` opens `scraper.log` in `'w'` mode **at import time**. Any test that imports it erases the last real scan's log (the current file is test output), and each scan erases the one before. Write one log file per run (`logs/scan-<timestamp>.log`, keep about 30) and set up logging in `main()`, not on import. This is what you need when asking "why was Tuesday's scan slow". | **Verified** | high | small |
| A4 | **No guard against two scans at once.** Neither `/scan` nor the scraper checks for a running scan. Two scans would drive the same emulator at the same time. Only one person can run `/scan`, so it is rare, but it costs one lock file to prevent. | **Verified** | low | small |
| A5 | **`adb devices` runs before the reply.** `/scan` awaits `adb devices` (and possibly `adb connect`) before `interaction.reply`. Discord requires a reply within 3 seconds, so a slow adb can make the command fail with "The application did not respond". Defer the reply first. | **Verified** | medium | small |
| A6 | **Replaced (2026-12-25)** by per-run `/scan` mode options, since the open days vary. **Skips that navigate first.** Horn Rally (about 30 seconds) and Clashfronts (about 40 seconds) navigate into the game on every scan only to find nothing open. Supreme Arena checks the date first and skips in milliseconds. Clashfronts has been skipped every scan this month. A date check (horn days, Clashfronts cycle) saves about a minute a run. First confirm how long the horn stays visible after its Friday. | **Verified** (timings) / Claim (horn window) | low | small |
| A7 | **The guild scan's spread (3 to 17 minutes)** suggests retries or restarts, not steady reading speed. It cannot be diagnosed today because of A3. Once per-run logs exist, look at the slow runs before changing anything. The 2026-11 scan-speed work still has an open RankStripCache decision. | Claim | medium | after A3 |
| A8 | **Three OCR engines.** The main reader is the old `rapidocr_onnxruntime` package, and PP-OCRv5 Chinese and Cyrillic come from the newer `rapidocr`. Only the damage scan uses the Cyrillic reader, but the roster scan is where Cyrillic names keep being misread into review. Worth an `ocr_lab` experiment: try the Cyrillic second pass on low-confidence roster names, then consider moving the main reader to `rapidocr` v3. Measure first; OCR changes are easy to regress. | Claim | medium | medium |
| A9 | **Miner environment drift.** `requirements.txt` pins both OCR packages, and the venv holds packages that are not in it (`aiohttp`, `omegaconf`, ...). Rebuild the venv from the requirements and confirm the tests pass. Optionally move to `uv` with a lock file for exact rebuilds. | **Verified** | low | small |

## B. Workflow and the Claude Code setup

| # | Finding | Status | Value | Effort |
|---|---|---|---|---|
| B1 | **CLAUDE.md size.** The bot's CLAUDE.md is 104 KB (about 26k tokens), the miner's 56 KB, and the memory index 17 KB, all loaded at session start. ARCHITECTURE.md (88 KB) repeats much of the bot file. Most CLAUDE.md rows are full design write-ups. Slim CLAUDE.md to rules, gotchas, commands and a short file map (aim for 15 to 20 KB), and move the per-file history into ARCHITECTURE.md. Every session gets cheaper and more focused, and the "update three docs on every commit" step shrinks. | **Verified** | high | medium |
| B2 | **No CI in either repo.** Both repos are public, so GitHub Actions is free. The blocker: the bot's test setup copies the real `guild.db`, which CI does not have. CI needs a schema-only test DB built from the miner's `init_db` plus the bot's `db.js`, which Phase 11 made possible, since every bot table is now created from its CREATE alone. The miner's pure tests (parsers, fold, period maths) can run as they are. | **Verified** | high | medium |
| B3 | **No git hook in the bot repo.** A `pre-push` hook running `npm test` enforces the "gate commits on the test exit code" rule that today relies on memory. | **Verified** | medium | small |
| B4 | **A `/ship` (or `/deploy`) project skill.** Each phase ended with the same hand-worked steps: run the tests, build whichever dist changed, work out which PM2 processes need restarting from the changed paths, and print the commands. That is mechanical and a good fit for a project skill. | **Verified** (pattern) | medium | small |
| B5 | **Rules as hooks, not prose.** Many CLAUDE.md lines are "never do X" rules: run single tests with the global setup flag, no em dashes, require `withGuild` first in scripts. The `hookify` plugin turns rules like these into hooks that block the mistake, which also lets CLAUDE.md shrink (B1). | Claim | medium | small |
| B6 | **Plugins worth trying** (plugins installed for other work stay; this only lists additions). `github` (official GitHub MCP: Dependabot, PRs and issues without the off-PATH `gh.exe`), `security-guidance` (both repos are public and the admin panel is reachable through the tunnel), `session-report` (measures what sessions cost, useful to confirm B1's saving). `context7` is installed but not authenticated, so it is doing nothing now. | Claim | medium | trivial |
| B7 | **The admin "restart needed" notice is mostly wrong.** `botConfig.get` reads the DB on every call, and no module keeps a setting from startup, so most settings apply at once. The notice pushes needless restarts, and a restart during a scan kills it (A2). Mark only the settings that really need a restart. | **Verified** (code) / confirm per setting | medium | small |
| B8 | **Leftover PM2 option.** `ecosystem.config.js` still sets `env_file: '.env'` on the three live apps, though CLAUDE.md records it as unreliable. Harmless, since each app loads `.env` itself, but misleading. | **Verified** | low | trivial |

## C. Claude API

Cost is not a reason to change anything here (about $0.25 a month). Reliability and model age are.

| # | Finding | Status | Value | Effort |
|---|---|---|---|---|
| C1 | **Models a generation behind.** `claude-haiku-4-5` (relay, ask, OG message) becomes `claude-haiku-5-5`, and `claude-sonnet-4-6` (newsletter) becomes `claude-sonnet-5-6`. Both are cheaper and newer. It is **not** a one-line swap: both newer models think by default, and thinking tokens count against `max_tokens`. The 300-token anniversary cap, the 1024 default and the relay's `outputTokenBudget` could truncate output. Set `output_config.effort: "low"` for the relay and the OG message, and re-check the caps. | **Verified** (code) | medium | small |
| C2 | **Structured outputs for the relay and ask JSON.** `output_config.format` with a JSON schema makes the model return valid JSON in the right shape. That replaces the fence stripping, the balanced-object scan and the "raw reply starts" fallback that exist because Haiku sometimes adds prose. | **Verified** (code) | medium | small |
| C3 | **SDK 0.100 to 1.x** is a major version. Use `/claude-api upgrade`, and do it together with C1 and C2, since the request shape changes there anyway. | Claim | low | small |
| C4 | **Prompt caching: not worth it.** Ask runs about twice a month, and relay prompts are short. | **Verified** | none | n/a |

## D. Dependency and platform upgrades

| # | Item | Why | Status |
|---|---|---|---|
| D1 | **Express 4 to 5** (admin, stats) | Express 5 catches rejected async handlers itself, so `admin/errors.js` `wrap()` goes away, and `express.json()` replaces the separate `body-parser`. Breaking: the `app.get('*')` SPA fallbacks need the new path syntax (`'/{*splat}'`). | Claim (changelog check needed) |
| D2 | **`nodemon` to `node --watch`** | Built into Node 24. Removes the only remaining audit finding (`minimatch`) and a dependency. | **Verified** |
| D3 | **Vite 6 to 8**, Tailwind 4.3.5, DaisyUI 5.8, Chart.js 4.6 | Routine. Do it with a build plus a click-through of both sites. | **Verified** (outdated) |
| D4 | **discord.js 14.29** (minor), **better-sqlite3 13** (major) | 14.x minors are safe. better-sqlite3 13 needs a rebuild in the test worktree too (recorded gotcha). | **Verified** (outdated) |
| D5 | **npm workspaces** | Root, admin and stats are three installs with three lock files and duplicated Tailwind and DaisyUI. One workspace means one install, one audit and one Dependabot target. Optional. | Claim |
| D6 | `dotenv` to Node's `--env-file` / `process.loadEnvFile` | Possible. Both keep an already-set variable, which the test setup relies on. Low value, so skip unless touching startup anyway. | Claim |
| D7 | Miner: `opencv-python` 5, `rapidocr` 3.10, `onnxruntime` 1.32 | Only alongside A8's OCR lab work, never blind. | **Verified** (outdated) |

## E. The websites

The stats site has a handful of logins a month, so effort should go into getting members there and showing data that exists nowhere else, not into polish.

| # | Finding | Status | Value |
|---|---|---|---|
| E1 | **A member page.** `/member` in Discord shows power growth, Guild Duel crests and damage, Horn Rally and AFK. The site has no per-member view. A `/member/<name>` page with full history (and a link to it from the `/member` reply) gives members a reason to visit. | **Verified** (no such page) | high |
| E2 | **Horn Rally attendance has no viewer.** 243 rows of attendance exist and are only reachable one date at a time through `/hornrally list`. A participation tab (per member, per week) is the natural next tab. | **Verified** | medium |
| E3 | **Getting members there.** Nothing in Discord points members to the site. Ideas: a link in `/member` and `/guild` replies, a line in the weekly summary, a pinned post. | Claim | high |
| E4 | **Shareable links.** Tabs and filters are not in the URL, so a view cannot be linked in Discord. Put the tab and selectors in the URL hash. | Claim | medium |
| E5 | **"Theme Preview" is a developer tab on the member site.** Move it behind a query flag or into the admin panel. | **Verified** | low |
| E6 | **Admin on a phone.** At 390px the Config tables show Setting and Description but push the value control off-screen, and the banner image takes a third of the first screen. The sidebar navigation idea and the Scheduled Jobs form redesign (both in memory, not built) cover the rest. | **Verified** (screenshot) | low to medium |
| E7 | **Stats bundle** is 249 KB of JS, mostly Chart.js. Registering only the chart types used, or loading charts per tab, would trim it. Not worth doing at this traffic. | **Verified** | low |

## F. Smaller code items

| # | Finding | Status | Value |
|---|---|---|---|
| F1 | **The relay table grows forever.** 6,167 rows with no retention, and lookups that miss on `message_id` scan `json_each` over every row. Edit, delete and reply sync only matter for recent messages. Prune rows older than about 30 days in the daily job. | **Verified** | low |
| F2 | **`/help` has no drift check.** `help.js` `COMMANDS` (86 entries) is hand-written apart from the command builders, and also feeds Ask MeerBot. A test that every builder subcommand appears in `COMMANDS` (and the reverse) catches a forgotten entry. Cheaper than generating the help. | **Verified** | medium |
| F3 | **`db.js` is still one 895-line module** that creates every bot table and holds the queries for half the features. The admin and stats processes also run all that DDL and seeding when they start. Splitting it into a schema module (run by the bot) and per-feature query modules would help, but it is a large move for modest gain. Do it only when touching those areas anyway. | **Verified** | low |
| F4 | **`// @ts-check` with JSDoc** on the shared utils, checked by the already-installed `typescript-lsp` or `tsc --noEmit` in CI, would catch the type bugs found before (string vs number offset, `undefined` DB path) without a TypeScript migration. | Claim | medium |

## Checked, leave alone

- **SQLite concurrency:** both sides use WAL with a 5 second busy timeout. Four processes on one file is fine at this size.
- **The 1 MB `execFile` output limit:** scan output is far below it.
- **The 15-minute interaction token:** `/scan` posts results with `channel.send`, not the interaction, so long scans are fine.
- **DB indexes and query speed:** too little data to matter.
- **Prompt caching:** see C4.
- **The deferred consolidation items** (shared test fixture helper, OAuth factory, chart helpers): no new evidence changes their value.
- **Quiet features** (`remindme`, `/note`, recruitment, wishlist): low row counts, but one-shot rows are deleted after firing, so counts are not usage. They "look quiet, confirm" rather than "remove".

## Suggested order

| Phase | Items | Why first |
|---|---|---|
| 1 | A1, A3, A4, A5, B7 | Small, and each stops lost follow-ups or lost logs today |
| 2 | B1, B3, B8, B4 | Cheaper sessions and a safer release step, before more feature work |
| 3 | A2 | The `scan_runs` handoff, the one medium structural change, done with A3's logs in hand |
| 4 | C1, C2, C3 | One pass over the Claude code |
| 5 | D1, D2, D3, D4 (D5 optional) | Upgrades, each with tests, a build and a click-through |
| 6 | B2 (plus F4 if wanted) | CI with a schema-only test DB |
| 7 | E1, E3, E2, E4, E5 | Website, member page first |
| later | A7, A8, A9, F1, F2, E6, E7, B5, B6 | Opportunistic, or after the logs (A7) and the OCR lab (A8) |
