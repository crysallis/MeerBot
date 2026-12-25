# Scan runs hand-off Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `/scan` finishes its whole job (results message and follow-ups) even if the bot restarts while it runs; terminal runs stay silent.

**Architecture:** The bot inserts a `scan_runs` row and launches the scraper detached from its own process tree, passing `--run-id`. The miner fills that row in as it runs and finishes it on every exit path (terminal runs insert their own row). The bot polls for finished, unreported Discord rows, claims each once, posts the report and runs the follow-ups.

**Tech Stack:** Node 24, discord.js v14, better-sqlite3 (bot) · Python 3, sqlite3, psutil (miner) · PM2 on Windows.

**Spec:** `docs/superpowers/specs/2026-12-25-scan-runs-handoff-design.md`

## Global Constraints

- Terminal runs must never post, DM, warn or tag anything; they still get a `scan_runs` row (`origin='terminal'`, `reported_at` stays NULL).
- A run is never reported twice: claim with `UPDATE ... SET reported_at=? WHERE id=? AND reported_at IS NULL`, act only when `changes === 1`.
- Follow-ups (`runPostScanSteps`) run only when `snapshot_id` is set and status is `partial` or `complete`.
- Status values: `launching` (bot inserted, miner not started), `running`, `busy`, `failed`, `partial`, `complete`, `lost`.
- Early stop is `partial` if the snapshot saved OR at least one mode finished, else `failed`. `MODE_FAILED` lines alone leave a run `complete`.
- `guild:false` only skips the roster scan; modes still come from `resolveModeFlags` unchanged. No roster and no modes resolved: ephemeral "nothing to run", nothing launched.
- The scraper's printed lines stay unchanged (they are the terminal's results).
- No `scan_runs` write may raise out of the recorder or block a watchdog's exit.
- Schema: the bot owns the CREATE (`utils/db.js`, like `scan_timings`); the miner only writes. List `scan_runs` in both CLAUDE.md files.
- No em dashes; commits end with the `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` trailer after a blank line.

**Plan call (not in the spec):** the bot inserts the Discord row itself before launching and passes `--run-id <id>` instead of `--report-channel`/`--requested-by`. Then a scraper that never starts (bad `SCRAPER_PYTHON`, crash on import) still leaves a row the bot can report as lost, which a miner-inserted row cannot.

## Review Focus

1. Bot restarts in the middle of posting a report: the row is already claimed, so the next poll does not post it again (Task 4 test `claimRun returns false the second time`).
2. Scraper never starts (bad path): a `launching` row older than 5 minutes becomes `lost` with a "never started" line (Task 4 test `a launching row older than 5 minutes is lost`).
3. Scraper killed by hand: a `running` row whose pid is gone and that is older than 2 minutes becomes `lost`; a fresh one is left alone (Task 4 tests).
4. Second `/scan` while one runs: the second row is finished as `busy` by the miner and reported as "already running" (Task 3 busy test, Task 4 report test).
5. The DB is locked when the miner finishes the row: the scan still exits with its normal code and the terminal output is complete (Task 3 test `finish_run swallows a DB error`).

---

**Done (2026-12-25).** Tasks 1 to 5 built natively (ledger in `.superpowers/sdd/2026-12-25-scan-runs-handoff/`). Spike: `cmd /c start` survives a `taskkill /T` of the parent, plain `detached` does not. Bot: `utils/scanRuns.js` (with `parseUtc` for the miner's zoneless timestamps), `utils/scanReporter.js`, `/scan` launch + `guild` option; miner: `run_guard.begin_run`/`finish_run`. `npm test` 678/678, `test_run_guard.py` 80/80, every miner test exits 0. Live checks (Task 6 Step 5) wait on the restart.

### Task 1: Spike · a detached launch survives a PM2 restart

Throwaway. Decides the launch mechanism; gate for the rest of the plan.

**Files:**
- Create (scratchpad, not committed): `spike-child.js` (writes its pid and a timestamp to a file every 2 s for 120 s), `spike-parent.js` (PM2 app that launches the child one way, then idles)

**Interfaces:**
- Produces: the chosen launch call for Task 5, recorded in this plan's Task 1 "Result" line.

- [ ] **Step 1:** Write `spike-parent.js` taking `MODE=detached|start` from env. `detached`: `spawn(process.execPath, [child], { detached: true, stdio: 'ignore', windowsHide: true }).unref()`. `start`: `spawn('cmd.exe', ['/c', 'start', '""', '/b', process.execPath, child], { detached: true, stdio: 'ignore', windowsHide: true }).unref()`.
- [ ] **Step 2:** `pm2 start spike-parent.js --name spike-scan` with `MODE=detached` (the user runs PM2 commands: hand them over). After the child's file shows ticks, `pm2 restart spike-scan`. Wait 10 s and check that the original child pid is still writing ticks.
- [ ] **Step 3:** Repeat with `MODE=start`.
- [ ] **Step 4:** `pm2 delete spike-scan`; kill any surviving child by its pid.
- [ ] **Step 5:** Record the result here as `Result: <mode> survives` (prefer `detached` if both do). If neither survives, stop and bring it to Daniel before Task 2.

Result: `start` survives (`cmd.exe /d /c start "" /b <python> <args>`, detached, stdio ignore, windowsHide). `detached: true` alone does NOT survive: the child keeps the bot as parent and `taskkill /T` kills it. Tested with a parent killed by `taskkill /T /F` (what PM2 runs on restart); the real PM2 restart is checked live in Task 6.

### Task 2: Bot · `scan_runs` table and row helpers

**Files:**
- Modify: `utils/db.js` (CREATE next to `scan_timings`, around line 212)
- Create: `utils/scanRuns.js`
- Test: `utils/scanRuns.test.js`

**Interfaces:**
- Produces (all db-handle-first, `h` = better-sqlite3 handle):
  - `ensureScanRunsSchema(h)` · the CREATE, also called from `utils/db.js`
  - `createDiscordRun(h, { channelId, requestedBy, modes, now }) -> id` · `origin='discord'`, `status='launching'`, `run_started_at=now`
  - `setRunPid(h, id, pid)`
  - `finishedUnreported(h) -> row[]` · `origin='discord' AND ended_at IS NOT NULL AND reported_at IS NULL`, oldest first
  - `claimRun(h, id, now) -> boolean`
  - `staleRuns(h, { now, isAlive }) -> row[]` · Discord, unreported, and either `launching` with `run_started_at` older than 5 min, or `running` older than 2 min whose `pid` fails `isAlive(pid)`
  - `markLost(h, id, now, reason)` · `status='lost'`, `ended_at=now`, `error=reason`
  - `rowToReport(row) -> { busy, snapshotSaved, done, aborted, logFile, reviewNames, modeResults, lines, error }` · the shape `scanReport`/`failureReport` read (Task 5)
- Columns: `id`, `run_started_at`, `ended_at`, `pid`, `origin`, `channel_id`, `requested_by`, `modes` (JSON), `status`, `exit_code`, `snapshot_id`, `member_count`, `review_names` (JSON, default `'[]'`), `mode_results` (JSON, default `'[]'`), `modes_finished` (INTEGER default 0), `aborted`, `error`, `output_tail`, `log_file`, `reported_at`.

- [ ] **Step 1: Write the failing tests** in `utils/scanRuns.test.js` on `new Database(':memory:')` + `ensureScanRunsSchema`:
  - `createDiscordRun stores a launching discord row`: status `launching`, origin `discord`, modes round-trip as JSON.
  - `finishedUnreported skips terminal, running and reported rows`: insert one of each plus one finished Discord row; only the last comes back.
  - `claimRun returns false the second time`: `true`, then `false`; `reported_at` set.
  - `a launching row older than 5 minutes is lost, a newer one is not`.
  - `a running row with a dead pid older than 2 minutes is stale, a live or fresh one is not`: `isAlive` stub.
  - `rowToReport maps a partial guild:false row`: `snapshot_id` NULL, `modes_finished` 2, `aborted` set; expect `snapshotSaved false`, `aborted` array of one, `modeResults` from JSON.
- [ ] **Step 2:** `npm test -- utils/scanRuns.test.js`; expect FAIL (module missing).
- [ ] **Step 3:** Implement `utils/scanRuns.js`; call `ensureScanRunsSchema(db)` from `utils/db.js`.
- [ ] **Step 4:** `npm test -- utils/scanRuns.test.js` passes; `npm test` exit 0.
- [ ] **Step 5:** Restart nothing yet. Commit: `feat: scan_runs table and row helpers`.

### Task 3: Miner · the run recorder

**Files:**
- Modify: `src/run_guard.py` (recorder, status rule, Tee observer, `record_abort` finishes the row)
- Modify: `src/scraper.py` (the early `__main__` block: pre-parse `--run-id`, start/adopt the row, busy row, `atexit`/`sys.excepthook` finish)
- Test: `test_run_guard.py` (new section), plus a temp-DB `scan_runs` CREATE copied from the bot's

**Interfaces:**
- Consumes: the `scan_runs` columns from Task 2.
- Produces:
  - `start_run(run_id: int | None, modes: list[str], log_file: str, pid: int, run_started_at: str) -> int | None` · with `run_id`, update that row to `running` and set pid, log file, `run_started_at`; without, insert `origin='terminal'`. Returns the id, or None on DB error.
  - `observe_line(line: str) -> None` · fed every printed line by the Tee. `Saved to DB as snapshot #N.` sets `snapshot_id`; `Done. Captured N members.` sets `member_count`; `REVIEW_NAMES:` extends review names (deduped); a line matching `RESULT_PREFIXES` (same list as the bot's `MODE_OUTPUT_RE`: `DREAM_REALM|AFK_STAGES|ARENA|SUPREME_ARENA|HONOR_DUEL|ARCANE_LAB|CLASHFRONTS|GUILD_DUEL|GUILD_DUEL_DAMAGE|HORN_RALLY|MODE_FAILED`) is appended to mode results; `MODE_ABORTED:` sets aborted; keeps the last 15 non-empty lines.
  - `mode_finished() -> None` · called by `_report_timing` on success, increments `modes_finished`.
  - `run_status(snapshot_saved: bool, modes_finished: int, stopped: bool) -> str` · `complete` if not stopped, else `partial` if `snapshot_saved or modes_finished`, else `failed`.
  - `finish_run(status: str | None = None, exit_code: int | None = None, error: str | None = None) -> None` · idempotent (first call wins); writes everything collected plus `ended_at`; status from `run_status` unless given; swallows every exception.
  - `record_abort(reason)` now ends with `finish_run(exit_code=1)` (stopped).
- Busy path: `acquire_scan_lock` fails → `start_run`, then `finish_run(status='busy', exit_code=4, error='another scan (pid N) started T')` before `sys.exit(4)`.

- [ ] **Step 1: Write the failing tests** (plain-script `check(...)` style, temp DB, subprocess children where an exit is involved):
  - `run_status`: `(True,0,False)->complete`, `(True,0,True)->partial`, `(False,2,True)->partial`, `(False,0,True)->failed`.
  - `observe_line` collects snapshot id 7, member count 87, review names deduped across two lines, mode results in order, aborted text, and a 15-line tail.
  - Child process, normal end with `--run-id` on a pre-inserted `launching` row: row becomes `complete`, pid set, `ended_at` set, `log_file` set.
  - Child process, terminal (no `--run-id`): a new row with `origin='terminal'`.
  - Child process raises after printing the snapshot line: row `partial`, `error` holds the exception text, exit code non-zero.
  - Child process, watchdog-thread `record_abort` then `os._exit(1)` after one finished mode and no snapshot: row `partial`, `modes_finished` 1.
  - Child process with a planted live lock: row `busy`, exit 4, `SCAN_BUSY` line still printed.
  - `finish_run swallows a DB error`: DB path pointing at a file with no `scan_runs` table; the child still exits with its normal code and prints its lines.
- [ ] **Step 2:** `venv/Scripts/python.exe test_run_guard.py`; expect FAIL.
- [ ] **Step 3:** Implement in `run_guard.py`; wire `scraper.py`'s early `__main__` block (pre-parse with `argparse.ArgumentParser(add_help=False).parse_known_args()` for `--run-id`; the main parser later must also accept `--run-id` so it does not error), `atexit.register(finish_run)` after `start_run`, and a `sys.excepthook` wrapper that calls `finish_run(error=..., exit_code=1)` before the default hook. `_report_timing` calls `mode_finished()` when status is not `failed`.
- [ ] **Step 4:** `test_run_guard.py` exits 0; every miner `test_*.py` exits 0; no `scan.lock` left behind.
- [ ] **Step 5:** Commit in the miner repo: `feat: scan_runs recorder (Phase 3)`.

### Task 4: Bot · the reporter

**Files:**
- Create: `utils/scanReporter.js`
- Modify: `index.js` (start it in the `clientReady` handler next to `initJobScheduler`)
- Test: `utils/scanReporter.test.js`

**Interfaces:**
- Consumes: Task 2 helpers; `scanReport`, `failureReport`, `runPostScanSteps` and the Clashfronts ping from `slash-commands/scan.js` (export `runPostScanSteps` and a `clashfrontsReviewPing(reviewNames, modes, reviewerId) -> string|null` from there, moving the inline ping logic).
- Produces:
  - `reportRun(row, { h, client, postScan, now, reviewerId }) -> Promise<'reported'|'skipped'>` · claims, fetches `row.channel_id` with `client.channels.fetch`, posts by status: `busy` → "⏳ A scan is already running (...) · this one did not start."; `failed` → `failureReport`; `lost` → "⚠️ The scan stopped without finishing" + log file when known; `partial`/`complete` → `scanReport` parts, then the Clashfronts ping when `modes` includes `clashfronts` and review names exist; then `postScan(client, channel)` when `snapshot_id` is set and status is `partial` or `complete`. Every send is in its own try/catch; follow-ups run even if a send fails.
  - `pollScanRuns({ h, client, postScan, now, isAlive }) -> Promise<number>` · marks stale rows lost, then reports every `finishedUnreported` row; returns how many it reported. One poll at a time (skip if the previous is still running).
  - `startScanReporter(client)` · runs `pollScanRuns` once now, then every 30 s.
- `isAlive(pid)`: `try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' }`.

- [ ] **Step 1: Write the failing tests** with an in-memory DB, a fake `client` whose channel records `send` calls, and a stub `postScan`:
  - `a complete row with a snapshot posts the report and runs follow-ups once`; a second `pollScanRuns` posts nothing.
  - `a partial guild:false row posts the saved modes and skips follow-ups` (no `snapshot_id`); text names the stopped mode.
  - `a busy row posts already running and no follow-ups`.
  - `a failed row posts the failure message under 2000 characters`.
  - `terminal rows are never posted`.
  - `a send that throws still runs the follow-ups`.
  - `a stale launching row is reported lost once`.
  - `clashfronts review names add the reviewer ping` (and none without clashfronts in `modes`).
- [ ] **Step 2:** `npm test -- utils/scanReporter.test.js`; expect FAIL.
- [ ] **Step 3:** Implement; call `startScanReporter(client)` in `index.js` `clientReady`.
- [ ] **Step 4:** Tests pass; `npm test` exit 0.
- [ ] **Step 5:** Commit: `feat: report scans from scan_runs`.

### Task 5: Bot · `/scan` launches detached, `guild` option

**Files:**
- Modify: `slash-commands/scan.js`
- Modify: `slash-commands/scan.test.js`, `slash-commands/help.js`

**Interfaces:**
- Consumes: Task 1's launch call, Task 2 `createDiscordRun`/`setRunPid`, `resolveModeFlags`.
- Produces: `scanArgs({ script, guild, modeFlags, runId }) -> string[]` · `[script, ...(guild ? ['--guild'] : []), ...modeFlags, '--run-id', String(runId)]`.

- [ ] **Step 1: Write the failing tests:**
  - `scanArgs includes --guild unless guild is false and always ends with the run id`.
  - `the guild option exists, is boolean and optional` (from `data.toJSON().options`; total options 11, all descriptions ≤ 100 chars).
  - `nothing to run`: a pure `nothingToRun(guild, modeFlags)` returns true only for `guild === false && modeFlags.length === 0`.
- [ ] **Step 2:** `npm test -- slash-commands/scan.test.js`; expect FAIL.
- [ ] **Step 3:** In `execute`: read `guild` (`getBoolean('guild') ?? true`), resolve modes, refuse ephemerally on `nothingToRun`, reply "⏳ Scan started (...)" listing `guild` only when it runs, run the existing adb check, `createDiscordRun`, launch with Task 1's call (`cwd` = the script's folder, `env: process.env`), `setRunPid` from the child pid, and on a spawn `error` event `markLost(h, id, now, err.message)` (the reporter then posts it). Remove the `execFile` callback, `scanOutcome` and `readScanOutput` unless Task 4 reuses them; keep `MODE_OUTPUT_RE` (the miner's `RESULT_PREFIXES` mirrors it). Help text: describe `guild:false`.
- [ ] **Step 4:** `npm test` exit 0.
- [ ] **Step 5:** Commit: `feat: /scan launches detached and reports from scan_runs; guild option`.

### Task 6: Docs, verify, push, live check

- [ ] **Step 1:** Docs. Bot CLAUDE.md: one line for `utils/scanRuns.js`/`scanReporter.js`, `scan_runs` in the table list, the `/scan` landmine updated (reports from `scan_runs`, claim-once). Bot ARCHITECTURE.md "Reference detail": the full write-up under Key Files and `/scan`. Miner CLAUDE.md: `run_guard.py` line mentions the recorder and `--run-id`; `scan_runs` named. README `/scan` row: `guild` option. This plan and the improvements plan: "Done" blocks.
- [ ] **Step 2:** All miner tests exit 0; `npm test` exit 0.
- [ ] **Step 3:** Commit and push both repos (the pre-push hook runs the suite again).
- [ ] **Step 4:** Hand Daniel `pm2 restart meerbot --update-env` (new option, reporter, schema).
- [ ] **Step 5: Live checks (Daniel):** `/scan guild:false horn_rally:true` (or any one open mode) reports in the channel with no follow-ups; a full `/scan` with `pm2 restart meerbot` during it still reports and runs the follow-ups; a terminal run posts nothing and leaves an `origin='terminal'` row; a second `/scan` during a run says already running.
