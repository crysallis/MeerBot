---
name: release
description: Finish a change in MeerBot and/or the AFKDataMining miner. Runs the tests on their exit codes, builds the dists that changed, commits, pushes and prints the PM2 restarts the changed paths need. Use when a task or plan phase is done and ready to commit, push or deploy.
---

# Release a MeerBot change

Run each step in order and stop at the first failure. Report it with its output; never work around it.

## 1. Tests, judged on exit codes

- **Bot**, when the bot repo has changes: `npm test > "$TMP/npmtest.log" 2>&1; echo EXIT=$?`. Then grep the log for `^ℹ (tests|pass|fail)` and for `✖`. Never pipe `npm test` into grep or tail before reading the exit code, because the pipe hides it.
- **Miner**, when `C:\vscode\AFKDataMining` has changes: run every `test_*.py` with `venv/Scripts/python.exe`, read each exit code, and list any that fail. Afterwards confirm the run left no `scan.lock`.

## 2. Builds

From the bot repo root, run `node scripts/release-check.js` (diffs against the upstream branch plus the working tree; to diff against a commit, pass it as an argument). For each `Build:` line, run that command and confirm it ends with `built in`.

## 3. Docs

The house rule is that docs stay in sync on every commit. Check each one the change touches:
- `slash-commands/help.js` for a command change;
- `CLAUDE.md` for rules, gotchas and the file map;
- `ARCHITECTURE.md` for design detail;
- `README.md` for user-facing commands and settings;
- the plan's "Done" block when a plan phase finishes.

In the miner, a new table needs its name in its `CLAUDE.md` (the pre-commit hook enforces this). Write no em dashes; use `·` or `...` instead.

## 4. Commit and push

- Commit directly to `main`.
- Write the message to a file in the scratchpad and use `git commit -F`.
- Keep a blank line before the `Co-Authored-By` trailer.
- Never commit `.env`, `.claude/settings.local.json` or `data/*.json`.
- Push once tests pass. The bot repo's `pre-push` hook (`githooks/`, enabled with `git config core.hooksPath githooks`) runs `npm test` again and blocks a failing push.
- After pushing, run `git status -sb` and confirm the branch is not ahead of origin.

## 5. Hand over the restarts

PM2 needs elevation, so print the commands for the user to run; don't run them. Print exactly the `Restart:` lines from step 2's output, run before the push. If there are none, say no restart is needed. Note that each `/scan` starts the miner fresh, so the miner never needs a restart.

End with a short list of what to check live after the restart, and say plainly which checks have not been done yet.
