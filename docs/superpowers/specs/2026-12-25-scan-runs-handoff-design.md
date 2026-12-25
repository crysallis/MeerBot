# Scan runs handed over through the DB · design

Date: 2026-12-25 · Plan item A2 (Phase 3 of `docs/superpowers/plans/2026-12-25-improvements.md`) · touches both repos.

## Why

Everything that happens after a `/scan` lives in the bot's `execFile` callback, which parses the scraper's stdout: the results message, the name-review note, the Clashfronts reviewer ping, the offline warnings, the inactivity alert, check-in tagging and the check-in DMs. A scan takes 20 to 45 minutes. If the bot restarts in that window (a deploy, a crash, a PM2 restart), all of that is lost. The scan itself very likely dies too, because PM2 kills the whole process tree on restart and the scraper is the bot's child.

Goal: a `/scan` finishes its whole job even if the bot restarts while it runs.

## Decisions made with Daniel

- **Where a scan starts decides where it reports.** A `/scan` reports to Discord: the results message in the channel it was run from, plus every follow-up. A terminal run stays in the terminal: it prints its results there and triggers nothing in Discord or the bot. That means no results message, no inactivity alert, no check-in DMs, no check-in tagging and no offline warnings. Terminal runs are mostly tests, and today they cause no noise. That must stay true.
- **Approach 1** (below): the miner records each run in the DB, the bot launches the scraper so that it is not the bot's child, and the bot reports finished Discord runs from the DB.
- **`/scan` gets a `guild` option** (boolean, default true). `guild:false` means exactly what it says: skip the roster scan. Nothing else changes: the modes still come from the admin Scan Modes defaults with the run's own options overriding them, as on a normal `/scan` (`resolveModeFlags` unchanged). So to run one mode alone, Daniel sets the other enabled modes to false on that run, or turns them off in the panel. Daniel chose this over "guild:false runs only the named modes" because the option's name should describe what it does. Not being able to skip the roster scan was the main reason for terminal runs. A run without the roster scan saves no snapshot, so it gets the results message but no follow-ups (the follow-ups read the latest snapshot).

## Goals

- A bot restart during a Discord scan neither kills the scan nor loses its report or follow-ups.
- Same report content as today (Phase 1): busy / failed / partial / complete, mode lines, stopped mode, name review, the Clashfronts reviewer ping, and the log file on failed and partial runs.
- Follow-ups run exactly when they do today: a Discord scan that saved a roster snapshot.
- Every run, terminal or Discord, leaves a `scan_runs` row as a record.

## Non-goals

- No scan queue or scheduling. One scan at a time stays enforced by the miner's `scan.lock`.
- No resuming a scan that really died (power loss, killed by hand). It gets reported as lost, not restarted.
- No change to what the follow-ups do.
- No viewer for `scan_runs` (the admin panel or stats site could show it later).

## Anti-goals

- A terminal run must never post, DM, warn or tag anything.
- A run must never be reported twice, including when the bot restarts in the middle of reporting it.
- A run that finished while the bot was down must not be silently dropped.

## Approaches considered

1. **The miner records the run, and the scan is independent of the bot (chosen).** The miner writes a `scan_runs` row. The bot launches the scraper detached from its own process tree and polls for finished Discord rows it hasn't reported. This is the only option where a restart costs nothing.
2. **The same row, but the bot stays the scan's parent.** On startup the bot handles finished, unreported runs. Smaller, but a restart still kills the scan, so it only helps when the scan happened to finish while the bot was down. Rejected.
3. **Bot-only bookkeeping.** The bot writes the row and still reads stdout. Nothing survives a restart. Rejected.

## Design

### The `scan_runs` table

- **Ownership:** the bot owns the CREATE in `utils/db.js`, like `scan_timings`. The bot creates it at startup, so it always exists before a scan. The miner only writes rows.
- **Name:** must be added to both CLAUDE.md files. The miner's pre-commit hook checks table names in its CLAUDE.md against new CREATEs in `db.py` only, so it won't fire, but list it anyway, as `scan_timings` is.
- **Columns** (builder may adjust names):

| Column | Meaning |
|---|---|
| `id` | primary key |
| `run_started_at` | the same ISO string the run's `scan_timings` rows carry, so they join |
| `ended_at` | ISO, null while running |
| `pid` | the scraper's process id |
| `origin` | `discord` or `terminal` |
| `channel_id` | Discord channel to report to (discord runs only) |
| `requested_by` | Discord user id (discord runs only) |
| `modes` | JSON array of what was asked for, including `guild` if the roster scan ran |
| `status` | `running`, then one of `busy`, `failed`, `partial`, `complete`, `lost` (same meanings as Phase 1's `scanOutcome`; `lost` is set by the bot, see below) |
| `exit_code` | the process exit code where known |
| `snapshot_id` | set when the roster snapshot saved, else null |
| `review_names` | JSON array |
| `mode_results` | JSON array of the `MODE:` result lines, in order |
| `aborted` | the `MODE_ABORTED` text, if a watchdog stopped the run |
| `error` | the exception text for a failed run, truncated |
| `output_tail` | last ~15 non-empty output lines, for the failure message |
| `log_file` | the run's `logs/scan-*.log` name |
| `reported_at` | set by the bot once the report and follow-ups are done; null for terminal runs |

### Miner

- **New CLI flags:** `--report-channel <id>` and `--requested-by <id>`. A run with `--report-channel` is `origin=discord`, otherwise `terminal`.
- **Insert first:** the row is inserted (status `running`) at the start of `__main__`, right after logging is set up.
- **Busy runs get a row too:** today a busy run exits before logging. It should still insert a row with status `busy` and end it immediately, so a Discord user is told "already running." The holder's pid and start time go in `error` or a column of the builder's choosing.
- **What the row learns:** snapshot id, review names, mode result lines and the aborted text all come from the existing output lines. The cleanest way is for `run_guard` to collect them as they're printed: the Tee already sees every line. A dedicated recorder object called at the print sites would also work. Builder's call; the existing stdout lines must stay unchanged, since they're the terminal's results.
- **Finishing the row on every exit path:**
  - normal end (`complete`);
  - an exception that escapes `__main__` (`failed`, with the error text);
  - `sys.exit` (busy, exit 4);
  - a watchdog's `os._exit` (`record_abort` already runs first; it must also finish the row as `partial` if a snapshot saved, else `failed`).
- **Status after a stop:** a run that stops early is `partial` if anything saved (the roster snapshot, or at least one mode that finished, which matters for `guild:false` runs), else `failed`. *(Builder-check call, not discussed with Daniel: Phase 1's rule only counted the snapshot, which would report a `guild:false` run that saved two modes as plain "failed" and hide what saved.)* A `partial` report lists the modes that saved and the one that stopped. `MODE_FAILED` lines alone do not make a run partial; they leave it `complete` with the lines listed. Follow-ups still require `snapshot_id`, whatever the status.
- **Never raise from the recorder.** Every `scan_runs` write is wrapped like `record_abort`'s DB write. A recorder failure must not stop a scan or block a watchdog's exit.

### Bot

- **Launch:**
  - `/scan` replies first, as now.
  - It then starts the scraper detached from the bot's process tree, passing `--report-channel <channel id>`, `--requested-by <user id>`, `--guild` unless `guild:false`, and the mode flags.
  - Stdout is not read; it already goes to the run's log file.
  - With `guild:false` and no modes resolved (none on in the panel and none switched on for this run), refuse with an ephemeral "nothing to run". The miner runs the roster scan when given no flags, so this must be caught in the bot.
- **The detached launch must be proven first.** It has to survive `pm2 restart meerbot` on Windows: PM2 kills the process tree, and on Windows the tree follows parent pids. Candidates: `spawn` with `detached: true`, `windowsHide`, `stdio: 'ignore'` and `unref()`; or launching through `cmd /c start` so the immediate parent exits. The first plan task is a spike that starts a dummy long-running process both ways, restarts `meerbot-test` (or a throwaway PM2 app), and checks whether the process survives. If neither survives, stop and bring it back to Daniel before building the rest.
- **Reporter:**
  - The bot checks for `scan_runs` rows with `origin='discord'`, `ended_at` set and `reported_at` null.
  - This runs on the job scheduler's 30-second tick or its own interval (builder's call), and once at startup.
  - For each row it rebuilds the report with the Phase 1 functions (`scanReport`, `failureReport`, the busy message, the Clashfronts ping) from the row instead of stdout. Those functions take a parsed-output shape today; adapt them to read the row, or map the row to that shape.
  - Follow-ups (`runPostScanSteps`) run when `snapshot_id` is set and the status is `partial` or `complete`.
  - Then it sets `reported_at`.
- **No double reports:**
  - Claim the row before posting: `UPDATE ... SET reported_at = now WHERE id = ? AND reported_at IS NULL`, and act only if one row changed.
  - The trade-off is deliberate. If the bot dies mid-report after claiming, that report is lost rather than sent twice. Posting twice, especially check-in DMs, is worse than missing one message.
  - The follow-ups have their own dedup anyway (check-ins once per absence streak, warnings once per streak).
- **Lost runs:**
  - A Discord row still `running` whose pid is no longer alive is a scan that died without finishing its row (killed by hand, power loss).
  - Node's `process.kill(pid, 0)` checks existence without killing on Windows. A guard on age (e.g. at least a few minutes old) avoids racing a scan that's just starting.
  - The bot sets status `lost`, posts one line to its channel ("the scan stopped without finishing; log: ...") and marks it reported.
  - Pids can be reused. Also require the row to be older than the longest plausible scan (e.g. 3 hours), or check that the pid's command line is the scraper, as `run_guard` does. Builder's call.
- **Old runs:** at first deploy there are no rows. Terminal rows are never reported. No backfill.
- **`readScanOutput` and stdout parsing** are no longer used for Discord runs. Remove them, or keep any piece the reporter reuses. `MODE_OUTPUT_RE` stays meaningful for the miner-side line collection, so keep the two lists of result prefixes in sync, or have the miner record exactly the lines that match the same prefixes.

### Settings

None new. `SCAN_*` admin toggles stay the per-mode defaults, and the per-run options still override them. `guild` has no admin setting: it defaults to true.

## Testing

- **Miner:** subprocess tests in the style of `test_run_guard.py` against a temp DB with a `scan_runs` table. Cover:
  - a normal run;
  - an exception;
  - a busy exit;
  - a watchdog abort after a snapshot;
  - that a terminal run writes `origin=terminal`;
  - that output lines are unchanged.
- **Bot:** db-handle-first tests on an in-memory DB for the reporter. It should:
  - pick only discord, ended, unreported rows;
  - claim each row once;
  - run follow-ups only with a snapshot;
  - mark lost runs;
  - send nothing for terminal rows.
- **Live:**
  - one `/scan` with `guild:false` and one mode;
  - one full `/scan` with a `pm2 restart meerbot` during it, which should still report;
  - one terminal run, which should post nothing.

## Left to the builder

- Column names and the exact JSON shapes.
- How the miner collects result lines (Tee observer or explicit calls).
- The reporter's interval mechanism, and the lost-run age threshold and pid check.
- Whether the Phase 1 report functions take the row directly or a mapped shape.
- The detached-launch mechanism, chosen by the spike.
