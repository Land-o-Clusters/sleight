# sleight

A Claude Code plugin (MCP server, relay and mod) that drives Mac apps through the computer-use engine
bundled with the ChatGPT desktop app. See README.md for how it fits together.

## Checks

Commits that change code run `npm run check:fast`: the fast Node tier, `claude plugin validate`
and the mod's tests. The fast tier pins all 724 safety-tagged files from the TSA1 audit, plus
identity, shell-guard and newer safety files, in `tests/tiers/must-run-fast.txt` (751 files).
Run the tests for each changed module alongside the fixed selection of 1,192 out of 1,311 check files.
Merges and releases run `npm run check`, which adds the 119 files in
`tests/tiers/full-only.txt`. A commit that changes only docs runs `npm run lint:prose`
(owner, 2026-10-30). The other 47 bench and harness files are in `tests/tiers/bench.txt`;
some guard only bench tools. Run `npm run test:bench` when plugins/, bench/ or scripts/ change
and before a bench bank (owner, 2026-11-10).
`npm run typecheck` needs the types Claude Code writes when it loads the mod.
Both checks wait while `/tmp/sleight-hold` exists, which marks another project's timed window
on this Mac (`SLEIGHT_IGNORE_HOLD=1` skips the wait). Live probes stop while it exists too.
On a heavily loaded Mac, two tests can fail on timing: `tests/preapproved-process.test.mjs` (timeout
collects a process group) and the stuck-probe restart in app-health. At load averages of 102 to 107
(2026-10-10), the first failed 1 of 3 runs alone and both failed in a full check. At load 23 the
full check passed.

## Writing

Docs, skills, commit messages and anything else people read go through the same bar:

- Run `npm run lint:prose` (Vale with the ai-tells pack) on any doc you change, and fix what it flags
  rather than suppressing it. Add files to the script as the docs grow.
- For a larger rewrite, use the humanizer skill in `.claude/skills/humanizer/`.
- State facts we measured, with the number. Write "12/12 on four tasks", not "works reliably".
- Put limitations in `docs/known-problems.md` as soon as we find them, and say plainly what we don't know.
- Use commas, periods and parentheses where an em dash would go. Start list items with the point
  itself, without a bold label. State a claim directly, without first denying something nobody said.
- Write less. The plugin is about 5,700 lines of code (2026-10-09), and the docs shouldn't outweigh it.
