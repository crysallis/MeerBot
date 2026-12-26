# Improvements Plan · 2026-12-25

From `docs/superpowers/specs/2026-12-25-improvement-review.md`. The item numbers (A1, B7, ...) are the review's. Same rules as the consolidation plan: each phase passes the tests of both repos, is committed directly to main, and is pushed when done. Starting the next phase needs a go-ahead.

Phase 1 is written out task by task. The later phases are outlined, and each gets its own task list when it starts, since earlier phases will change what they touch.

## Phase 1 · Scan follow-ups, logs and guards (A1, A3, A4, A5, B7)

Goal: a scan that partly fails still sends the day's follow-ups, every scan keeps its own log, two scans cannot run at once, `/scan` answers Discord in time, and the admin panel stops asking for needless restarts.

Spans both repos. The miner changes come first, because the bot reads their output.

### Task 1 · Miner: per-run log files (A3)

`src/scraper.py` opens `scraper.log` in `'w'` mode at import time, so any test that imports it erases the last scan's log, and each scan erases the one before.

- Move the log setup (the `_Tee` on stdout/stderr and `logging.basicConfig`) into `setup_run_logging(log_dir, now)`.
- Call it from a module-level `if __name__ == "__main__":` block placed **before** the `from ocr import ...` line, so RapidOCR's start-up output is still captured. Importing the module then does no logging setup and touches no file.
- Each run writes `logs/scan-YYYYMMDD-HHMMSS.log` (UTC). The function prints `LOG_FILE: <name>` as its first line, so the bot can name the file when a scan fails.
- `prune_logs(log_dir, keep=30)` deletes the oldest `scan-*.log` files beyond 30. It runs at the start of each run and never touches other files.
- `.gitignore`: add `logs/`, keep the `scraper.log` line so an old file stays ignored.
- Update the `scraper.log` mentions in `src/nav.py`'s docstring, the miner's CLAUDE.md and ARCHITECTURE.md.
- **Tests** (`test_run_logging.py`, temp directories only):
  - importing `scraper` creates and changes no file in the log folder;
  - `prune_logs` keeps the newest 30 and ignores other files;
  - `setup_run_logging` creates the folder, writes to the new file and prints `LOG_FILE:`.

### Task 2 · Miner: one scan at a time (A4)

- `acquire_scan_lock(path)` writes `scan.lock` (repo root, gitignored) with the PID and start time.
- If the lock exists and its PID is alive and is running `scraper.py` (checked with `psutil`), it prints `SCAN_BUSY: another scan (pid N) started <time>` and exits with code 4.
- A lock whose process is gone, or is something else, counts as stale and is replaced. A watchdog's `os._exit` skips cleanup, so stale locks will happen, and that is fine.
- Never use `os.kill(pid, 0)` to test for a live process: on Windows it **terminates** the process. Use `psutil.pid_exists` plus `psutil.Process(pid).cmdline()`.
- Release the lock in a `finally` around the whole run (normal exit and exceptions).
- **Tests** (`test_scan_lock.py`, temp directory): a free lock is acquired; a lock held by this test's own live process is refused; a lock with a dead PID is replaced; a lock whose PID is alive but not a scraper is replaced; release removes the file.

### Task 3 · Miner: a stuck mode reports itself (A1, miner half)

Today both watchdogs end the process with `os._exit(1)` and say nothing about which mode was running. The aborted mode gets no `scan_timings` row.

- `run_modes` records the current mode and its start time in a module-level value before each mode.
- `_record_abort(reason)` prints `MODE_ABORTED: <mode> (<reason>)` and writes a `scan_timings` row with status `aborted` (free-text column, no schema change). Both watchdogs call it, in either loop, before `os._exit(1)`. During the guild scan the mode is `guild`.
- Exit codes stay as they are. The bot decides from the output, not the exit code, because a watchdog can also fire after the guild snapshot is saved (during the ID capture pass).
- **Tests** (`test_mode_abort.py`, temp DB): with a current mode set, `_record_abort` prints the line and writes one `aborted` row with a duration; with no mode set it reports `guild`.

### Task 4 · Bot: read the scan output in one place (A1, A4, bot half)

`/scan`'s `execFile` callback mixes output parsing, messages and follow-ups, and returns early on any error.

- New pure `readScanOutput(stdout, exitCode)` in `slash-commands/scan.js`, exported and tested. It returns:
  - `snapshotSaved`: the `Saved to DB as snapshot` line is present;
  - `busy`: a `SCAN_BUSY:` line;
  - `aborted`: the modes from `MODE_ABORTED:` lines;
  - `failedModes`: from `MODE_FAILED:` lines;
  - `reviewNames`, `modeResults` (the existing rules), and `logFile` (from `LOG_FILE:`).
- The callback then follows these rules:
  - **busy:** post "A scan is already running" and stop. No follow-ups.
  - **snapshot saved, clean exit:** today's success message.
  - **snapshot saved, non-zero exit:** post a "partly done" message naming the aborted mode, saying the modes after it did not run, and naming the log file. Then still run the follow-ups.
  - **no snapshot:** today's failure message plus the log file name. No follow-ups, since they need a fresh snapshot.
- The follow-ups (offline warnings, inactivity alert, returned check-ins, check-in DMs) move into one `runPostScanSteps(client)` with its own try/catch. A failure there is logged and posted as one line, instead of being an unhandled rejection in the callback.
- **Tests** (`scan.test.js`): `readScanOutput` on a clean run, a busy run, a watchdog abort after the snapshot, an abort before it, a `MODE_FAILED` run, and output without a `LOG_FILE:` line. Plus a test that the follow-ups run exactly when `snapshotSaved` is true, with the steps stubbed.

### Task 5 · Bot: answer Discord before adb (A5)

- Move `interaction.reply("⏳ Scan started ...")` above the `adb devices` / `adb connect` check, which can take longer than Discord's 3-second limit.
- No other change to the adb step.

### Task 6 · Admin: correct the restart notice (B7)

- Checked in code: every `CONFIG_META` setting is read through `botConfig.get` when it is used, inside functions, and nothing keeps a value from startup. So saved settings apply right away.
- Change the Config tab's notice from "Changes take effect after bot restart" to say settings apply at once and the Restart button is only for code updates. Remove the now-redundant "No restart needed" sentence in the Guild Duel group note.
- Rebuild the admin dist.
- **Live check:** change one harmless setting (for example `AUTO_DELETE_SECONDS`) on the panel, confirm the next command uses it without a restart, then set it back.

### Task 8 · Bot: per-run mode options (replaces A6)

- Horn Rally and Clashfronts open on days that vary, so a date check would guess wrong. Instead the admin Scan Modes toggles stay the defaults and `/scan` gets one optional boolean per mode (`horn_rally`, `arena`, ...): unset keeps the admin setting, `true` adds the mode to this run, `false` skips it.
- `resolveModeFlags(getConfig, picks)` in `scan.js`, tested in `scan.test.js`. The started reply lists the modes this run will do.

### Task 7 · Verify, docs, commit, push

- **Miner:** every `test_*.py` exits 0.
- **Bot:** `npm test` exits 0, and the admin build succeeds.
- **Live:** one real `/scan` from Discord, then confirm:
  - the new log file exists and the old `scraper.log` stays untouched;
  - the reply came before adb;
  - the follow-ups ran.
  - Optional: a deliberate second `/scan` while the first runs, to confirm `SCAN_BUSY`.
- **Docs:**
  - bot CLAUDE.md `/scan` row: the partial-success rule, `SCAN_BUSY`, the log file;
  - miner CLAUDE.md and ARCHITECTURE.md: logs, lock, `MODE_ABORTED`, the `aborted` status;
  - this plan: a "Done" block.
- **Commit and push:** commit each repo, then push both.
- **Restart:** `pm2 restart meerbot --update-env` and `pm2 restart meerbot-admin`. The miner needs no restart, since each scan starts it fresh.

**Done (2026-12-25).** Tasks 1 to 6 and 8 built. Miner: `src/run_guard.py` (per-run `logs/scan-*.log`, keep 30; `scan.lock` with `SCAN_BUSY` exit 4; `record_abort` prints `MODE_ABORTED` and writes an `aborted` `scan_timings` row), set up only under `__main__`, so tests that import scraper no longer wipe the log. Bot: `readScanOutput`/`scanOutcome`/`scanReport` in `scan.js` (busy, failed, partial, complete; follow-ups run whenever the snapshot saved, in their own try/catch), reply before adb, per-run mode options, admin notice corrected. Miner tests all exit 0 (`test_run_guard.py` 38 cases, including a piped watchdog-thread abort); `npm test` 645/645; scan reports are split under 2000 characters and the follow-ups run even if the report fails to send. Live checks (a real `/scan`, a setting change without restart) are left for after the restart.

## Phase 2 · Cheaper sessions and a safer release step (B1, B3, B8, B4)

- **B1:** cut the bot's CLAUDE.md to rules, gotchas, commands and a short file map (target 15 to 20 KB), with the design detail moved into ARCHITECTURE.md. Same treatment for the miner's CLAUDE.md. Check that nothing a session needs is lost, using the gotcha list in memory.
- **B3:** `pre-push` hook in the bot repo running `npm test` (through `core.hooksPath`, like the miner's `githooks/`).
- **B8:** drop `env_file` from the live apps in `ecosystem.config.js`.
- **B4:** a project skill that runs the tests, builds the changed dists and prints the PM2 restarts the changed paths need.

**Done (2026-12-25).** B8: `env_file` dropped from `ecosystem.config.js`. B3: `githooks/pre-push` runs `npm test` (enable with `git config core.hooksPath githooks`) and copies the real `guild.db` through the new `TEST_SOURCE_DB` override, so the test checkout gets main's result; verified it blocks a failing test and passed on its first real push. B4: `.claude/skills/release` plus `scripts/release-check.js` (changed paths to builds and PM2 restarts, 10 tests; `utils/` restarts all three, `docs/bot-guide.md` restarts the bot, command changes note the admin subcommand cache). B1: bot CLAUDE.md 105 KB to 23 KB, miner 56 KB to 20 KB, the write-ups moved verbatim into each ARCHITECTURE.md "Reference detail"; every backticked identifier from the old files is in one of the two, and every table is still named. The doc-role memories were updated so CLAUDE.md does not regrow.

## Phase 3 · Scan results handed over through the DB (A2)

- The miner writes a `scan_runs` row: start, end, exit status, snapshot id, review names, per-mode results, log file.
- The bot runs the follow-ups from a finished row, instead of from a live `execFile` callback. A bot restart mid-scan, or a scan started outside Discord, then still gets its follow-ups.
- Design doc first, since it changes the contract between the repos.

**Done (2026-12-25).** Design `docs/superpowers/specs/2026-12-25-scan-runs-handoff-design.md`, plan `docs/superpowers/plans/2026-12-25-scan-runs-handoff.md`. A `/scan` now survives a bot restart: the scraper runs outside the bot's process tree, records itself in `scan_runs`, and the bot reports finished Discord runs from the DB once. Terminal runs post nothing. `/scan guild:false` skips the roster scan.

## Phase 4 · Claude API (C1, C2, C3)

- Haiku 5.5 and Sonnet 5.6, with effort set and the `max_tokens` caps re-checked.
- Structured outputs for the relay and Ask JSON.
- SDK 1.x, in one pass.
- Design: `docs/superpowers/specs/2026-12-25-claude-api-upgrade-design.md`. Commits, each test-first with a green suite:
  1. `complete()` rejects refusal, `max_tokens`, `schema_enforcement_failed` and empty replies after recording usage.
  2. SDK 1.x (check the CommonJS require and the prototype stubs).
  3. Models, effort and caps together (effort errors on Haiku 4.5), with `outputTokenBudget` recalibrated.
  4. Schemas for the relay and Ask; then, after the live probe, remove the fence and scan helpers.
- One `pm2 restart meerbot` at the end.
- Done 2026-12-25: live probe 13 calls, all `end_turn`. The higher caps also got length guards: an Ask reply is cut to fit 2000 characters with the hint, and an OG message over 4096 uses the fallback. The relay schema dedupes languages.

## Phase 5 · Upgrades (D1 to D4, D5 optional)

- Express 5 (drop `wrap()` and `body-parser`, new SPA fallback paths), `node --watch` instead of `nodemon`, then Vite 8, Tailwind, DaisyUI, Chart.js, discord.js and better-sqlite3 13.
- Each with tests, a build and a click-through of both sites.
- Done early (2026-12-25): `node --watch` replaced `nodemon` (D2), clearing the minimatch Dependabot alerts.
- Done 2026-12-25: Express 5.3 (no `wrap()`, no `body-parser`, `/{*splat}` fallbacks, `req.body` defaulted to `{}`, a JSON error handler on the stats site that stopped a stack-trace page on bad JSON), helmet 9 and dotenv 18 (not in the plan, no behaviour change), Tailwind 4.3.5, DaisyUI 5.8, Chart.js 4.6, Vite 8.4 (no config changes), discord.js 14.29 (the undici override dropped, discord.js now requires the patched version itself) and better-sqlite3 13.2 (SQLite 3.54.1, N-API prebuilds). 685/685 tests. D5 (workspaces) not done.

## Phase 6 · CI (B2, F4 optional)

- A schema-only test DB built from the miner's `init_db` plus the bot's `db.js`, so `npm test` runs without the real `guild.db`.
- GitHub Actions for both repos.
- Done 2026-12-25: `scripts/build-test-db.js` + `.github/workflows/test.yml` in both repos (Windows runners); the miner's horn rally test no longer reads the real `guild.db`. F4 skipped. Design `docs/superpowers/specs/2026-12-25-ci-design.md`, plan `docs/superpowers/plans/2026-12-25-ci.md`.

## Phase 7 · Website (E1, E3, E2, E4, E5)

- A member page linked from `/member`, links from Discord, a Horn Rally tab, tabs and filters in the URL, and the Theme Preview tab out of the member site.
- Done 2026-12-26: member page and My Stats (E1), Full stats buttons on `/member` and the weekly summary (E3), tabs and filters in the URL (E4, moved from the hash to the query string the same day), Theme Preview behind `?preview` (E5). E2 (Horn Rally tab) dropped: a temporary event. Design `docs/superpowers/specs/2026-12-26-member-page-design.md`, plan `docs/superpowers/plans/2026-12-26-member-page.md`.

## Later

A7 (after Phase 1's logs), A8 and A9 (with the OCR lab), F1, F2, E6, E7.

## B6 · Plugins (done 2026-12-26)

- Installed `session-report` (and `session-analyzer`); `context7` authenticated. Skipped `security-guidance` (an Opus review on every turn and commit) and the GitHub MCP (needs a token; `gh.exe` covers it).

## B5 · Rules as hooks (done 2026-12-26)

- Built as `.claude/hooks/guard-rules.js` (Node) + committed `.claude/settings.json`, tests in `test/claude-hook.test.js` (59 cases). Verified live in both the Bash and PowerShell tools. Also blocks `pm2 reload` and covers `MultiEdit`. CLAUDE.md lost the "never bare `node --test`", "never through a pipe", and "never `npm install` inside them" prohibitions; the warn rules stay as prose because shell edits bypass Edit/Write. Detail in ARCHITECTURE.md Key Files.

Original design notes:

- Not `hookify`: it runs `python3`, which on this machine is the Microsoft Store placeholder, and it only reads the `Bash` tool, not `PowerShell`. Build a project hook instead, like `~/.claude/hooks/block-probe-commands.py`: a script in `.claude/hooks/`, wired in `.claude/settings.json` (committed, so the test worktree gets it), on `PreToolUse` for `Bash|PowerShell|Edit|Write`. Call `python` or `node` explicitly, never `python3`.
- Block: `node --test` without `--test-global-setup`; `npm install` inside `admin/` or `stats/`; `npm test` piped to `grep`/`tail`; `pm2 restart|start|stop`.
- Warn: an em dash in the new text of an Edit/Write (`new_string`/`content` only, not the old text); a new `scripts/*.js` whose first require is not `withGuild` or that calls `process.exit`; `INSERT OR REPLACE` near `guild_duel_rankings`.
- Too fuzzy for a pattern, stay as prose: `LIKE` vs `COLLATE NOCASE`, SQLite vs ISO timestamps.
- Test the script with `npm test` (a node test that pipes sample hook JSON in and checks the exit code), and drop the matching CLAUDE.md lines only where the hook fully covers them.
