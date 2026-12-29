import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as glf5 from '../scripts/glf5-turn-count.mjs';
import { PassThrough } from 'node:stream';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { runProof } from '../scripts/glc1-runtime-proof.mjs';

const script = fileURLToPath(new URL('../scripts/glf5-turn-count.mjs', import.meta.url));
const fixtures = fileURLToPath(new URL('./fixtures/glf5-turn-count/', import.meta.url));
const prepare = async () => ({ status: 'ready', origin: 'source', compileMs: 0, elapsedMs: 1 });
const ok = (extra = {}) => ({ code: 0, result: { auth: 'login', results: [{ passed: true, groupClean: true, ...extra }] } });
const CLAIM = ['calculator-click', 'calculator-menu', 'textedit-save', 'textedit-drag', 'finder-move', 'preview-read',
  'textedit-calculator', 'word-edit', 'excel-edit'];

const claimPlan = (options = {}) => glf5.turnPlan({ tasks: CLAIM, runtimes: ['own'], runs: 1, ...options });

// Real relay client path, with an in-memory engine transport. No native app is contacted.
function relayTrace(result = { content: [{ type: 'text', text: '[]' }] }) {
  const events = [], clientIn = new PassThrough(), clientOut = new PassThrough(), serverIn = new PassThrough(), serverOut = new PassThrough();
  const relay = createRelay({ clientIn, clientOut, serverIn, serverOut, changeReview: false,
    trace: (direction, msg) => events.push(JSON.parse(JSON.stringify({ direction, msg }))) });
  const call = { id: 1, method: 'tools/call', params: { name: 'js', arguments: { code: 'await cua.listApps()' } } };
  clientIn.write(JSON.stringify(call) + '\n');
  serverOut.write(JSON.stringify({ id: 1, result }) + '\n');
  relay.dispose();
  return events;
}
test('the default plan is one own-runtime attempt of each of the nine claim tasks, in claim order', () => {
  assert.deepEqual(glf5.CLAIM_TASKS, CLAIM);
  const plan = claimPlan();
  assert.deepEqual(plan.map(row => row.task), CLAIM);
  assert.ok(plan.every(row => row.run === 1 && row.runtime === 'own' && row.runNonce === `glf5-r1-own-${row.task}`));
  assert.deepEqual(claimPlan({ tasks: ['word-edit'], runtimes: ['own', 'engine'] }).map(r => r.runtime), ['engine', 'own']);
});
test('--tasks and --runtimes parse comma lists and refuse unknown, repeated or empty entries', () => {
  assert.deepEqual(glf5.parseTasks(' word-edit, excel-edit '), ['word-edit', 'excel-edit']);
  for (const [text, code] of [['', /TASKS_EMPTY/], ['word-edit,chess-drag', /TASK_UNKNOWN: chess-drag/], ['word-edit,word-edit', /TASK_REPEATED/]])
    assert.throws(() => glf5.parseTasks(text), code);
  assert.deepEqual(glf5.parseRuntimes('own'), ['own']);
  for (const text of ['', 'glide', 'own,own']) assert.throws(() => glf5.parseRuntimes(text), /RUNTIMES_INVALID/);
  const options = glf5.parseArgs(['--tasks', 'finder-move,preview-read', '--resume', '--owner-away-file', 'away', '--out', 'o']);
  assert.deepEqual(options.tasks, ['finder-move', 'preview-read']); assert.equal(options.resume, true);
  assert.deepEqual(options.runtimes, ['engine', 'own']);
  assert.equal(glf5.parseArgs(['--dry-run']).tasks.length, 23);
  for (const argv of [['--out', 'o'], ['--owner-away-file', 'a'], ['--tasks'], ['--tasks', '--dry-run'], ['--bogus'],
    ['--dry-run', '--summarize', 'x'], ['--preflight']]) assert.throws(() => glf5.parseArgs(argv));
});
test('start state defaults to background and pairing accepts only the failure-driven own plan', () => {
  assert.equal(glf5.parseArgs(['--dry-run']).startState, 'background');
  assert.equal(glf5.parseArgs(['--dry-run']).stateStudy, false);
  assert.equal(glf5.parseArgs(['--dry-run', '--start-state', 'background']).tasks.length, 9);
  assert.equal(glf5.turnPlan({ tasks: ['word-edit'], runs: 2, pairEngine: true }).length, 4);
  assert.equal(glf5.parseArgs(['--dry-run', '--start-state', 'front', '--pair-engine']).pairEngine, true);
  assert.throws(() => glf5.parseArgs(['--dry-run', '--start-state', 'random']), /START_STATE_INVALID/);
  assert.throws(() => glf5.parseArgs(['--dry-run', '--pair-engine', '--runtimes', 'own,engine']), /PAIR_ENGINE_REQUIRES_OWN/);
  const rows = glf5.dryRun(glf5.parseArgs(['--dry-run', '--pair-engine']));
  assert.equal(rows.length, 18); assert.equal(rows.filter(row => row.pairOnly).length, 9);
  assert.ok(rows.filter(row => row.pairOnly).every(row => row.env.SLEIGHT_RUNTIME === 'engine' && row.when.includes('failed')));
});
test('a failed Glide task pairs once before the next task, while passes do not pair and preparation is shared', async () => {
  const plan = glf5.turnPlan({ tasks: ['calculator-click', 'word-edit', 'excel-edit'], pairEngine: true });
  const seen = []; let preparations = 0;
  const report = await glf5.runTurnProof({ plan, startState: 'background' }, { preflight() {},
    prepare: async () => { preparations++; return prepare(); }, execute: row => {
      seen.push(`${row.runtime}/${row.task}`); return ok({ passed: row.task !== 'word-edit' });
    } });
  assert.deepEqual(seen, ['own/calculator-click', 'own/word-edit', 'engine/word-edit', 'own/excel-edit']);
  assert.equal(preparations, 1); assert.equal(report.stopped, undefined); assert.equal(report.startState, 'background');
});
test('pairing resumes an existing failed Glide row and runs only its missing engine attempt', async () => {
  const plan = glf5.turnPlan({ tasks: ['word-edit'], pairEngine: true }), seen = [];
  const report = await glf5.runTurnProof({ plan }, { preflight() {}, prepare,
    completed: row => row.runtime === 'own' ? { ...row, ...ok({ passed: false }) } : undefined,
    execute: row => { seen.push(row.runtime); return ok(); } });
  assert.deepEqual(seen, ['engine']); assert.equal(report.results[0].resumed, true);
});
test('pairing preserves permission, cleanup and cancellation stops and never retries a safety failure', async () => {
  for (const extra of [{ permissionPrompt: true }, { cleanupError: true }, { groupClean: false }, { cancelled: true }]) {
    const seen = [], plan = glf5.turnPlan({ tasks: ['word-edit', 'excel-edit'], pairEngine: true });
    const report = await glf5.runTurnProof({ plan }, { preflight() {}, prepare,
      execute: row => { seen.push(row.runtime); return ok({ passed: false, ...extra }); } });
    assert.equal(seen.length, 1); assert.ok(report.stopped);
  }
});
test('a failed engine preflight stops with an unavailable pair instead of silently moving to another task', async () => {
  const plan = glf5.turnPlan({ tasks: ['word-edit', 'excel-edit'], pairEngine: true }); let checks = 0;
  const report = await glf5.runTurnProof({ plan }, { preflight() { if (++checks === 3) throw Error('ENGINE_UNAVAILABLE'); }, prepare,
    execute: row => ({ ...row, ...ok({ passed: false }) }) });
  assert.equal(report.results.length, 1); assert.equal(report.stopped, 'ENGINE_UNAVAILABLE');
});
test('summary pairs failures side by side, labels all three gaps, and retains both start observations', t => {
  const plan = glf5.turnPlan({ tasks: ['word-edit', 'excel-edit', 'preview-read', 'calculator-click'], pairEngine: true });
  const observations = { mode: 'background', beforeTask: { frontmostBundleId: 'com.apple.finder', targetRunning: false, targetWindowCount: 0 },
    firstToolCall: { frontmostBundleId: 'com.apple.finder', targetRunning: true, targetWindowCount: 1 } };
  const attempts = plan.filter(row => !row.pairOnly || ['word-edit', 'excel-edit'].includes(row.task)).map(row => [glf5.attemptName(row),
    completedRecord(row, { startState: observations }, { passed: row.task === 'calculator-click' || row.task === 'word-edit' && row.runtime === 'engine', seconds: 4 })]);
  const home = mkdtempSync(join(tmpdir(), 'gss1b-pair-evidence-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const stamp = '2026-11-11T00-00-00-000Z';
  for (const [, record] of attempts) if (record.runtime === 'engine') {
    record.result.stamp = stamp;
    const evidence = join(home, 'evidence', stamp, `sleight-${record.task}-1`); mkdirSync(evidence, { recursive: true });
    writeFileSync(join(evidence, 'trace-1.jsonl'), relayTrace().map(event => JSON.stringify(event)).join('\n'));
  }
  const out = earlierSitting(attempts); t.after(() => rmSync(out, { recursive: true, force: true }));
  const summary = glf5.buildSummary(out, plan, { startState: 'background' }, { home });
  assert.deepEqual(summary.pairs.map(row => row.gap), ['glide-only', 'both', 'engine-unavailable']);
  assert.deepEqual(summary.tasks[0].startState, observations);
  assert.equal(summary.planned, 4, 'only Glide tasks count in the headline');
  assert.equal(summary.engine.planned, 3, 'the engine row for a passing Glide task is omitted');
  const markdown = glf5.summaryMarkdown(summary);
  assert.match(markdown.split('\n')[0], /start state: background/);
  assert.match(markdown, /\| word-edit \| no \| 4 \| yes \| 4 \| glide-only \|/);
  assert.match(markdown, /\| excel-edit \| no \| 4 \| no \| 4 \| both \|/);
  assert.match(markdown, /\| preview-read \| no \| 4 \| unavailable \| - \| engine-unavailable \|/);
});
test('resume refuses to mix unrecorded or different start states even with --force', () => {
  const plan = glf5.turnPlan({ tasks: ['word-edit'] });
  const out = earlierSitting([[glf5.attemptName(plan[0]), completedRecord(plan[0], { startState: { mode: 'front' } })]]);
  assert.throws(() => glf5.resumePlan(plan, out, { commit: COMMIT, startState: 'background', force: true }), /RESUME_START_STATE_MISMATCH/);
  assert.equal(glf5.resumePlan(plan, out, { commit: COMMIT, startState: 'front' }).size, 1);
});
test('--dry-run prints the plan with each run.mjs command and fixture needs, starting nothing', () => {
  const rows = JSON.parse(execFileSync(process.execPath, [script, '--dry-run', '--runs', '1', '--runtimes', 'own', '--tasks', 'calculator-click,word-edit,finder-move'], { encoding: 'utf8',
    timeout: 30000, killSignal: 'SIGKILL' })).plan;
  assert.deepEqual(rows.map(row => row.dir), ['r1-own-calculator-click', 'r1-own-word-edit', 'r1-own-finder-move']);
  for (const row of rows) {
    assert.deepEqual(row.command, ['--suite', 'world', '--arm', 'sleight', '--tasks', row.task, '--runs', '1', '--model', 'claude-haiku-5-5',
      '--effort', 'high', '--auth', 'login', '--clean-arms', '--owner-away', '--no-hub']);
  }
  assert.deepEqual(rows[0].needs, { closed: ['Calculator'] });
  assert.deepEqual(rows[1].needs, { closed: ['Microsoft Word'] });
  assert.deepEqual(rows[2].needs, { finderWindows: true });
});

test('a failed task is recorded and the sitting continues through every row', async () => {
  const seen = [];
  const report = await runProof({ plan: claimPlan() }, { preflight: () => {}, prepare,
    execute: row => { seen.push(row.task); return row.task === 'textedit-drag'
      ? { code: 1, result: { auth: 'login', results: [{ passed: false, groupClean: true, reason: 'WORLD_TEXT_MISMATCH' }] } } : ok(); } });
  assert.deepEqual(seen, CLAIM); assert.equal(report.stopped, undefined); assert.equal(report.results.length, 9);
});
test('the owner-away file vanishing stops before the next row', async () => {
  let calls = 0;
  const report = await runProof({ plan: claimPlan() }, { prepare, execute: () => ok(),
    preflight: () => { if (++calls > 3) throw Error('OWNER_AWAY_REQUIRED'); } });
  assert.equal(report.stopped, 'OWNER_AWAY_REQUIRED'); assert.equal(report.results.length, 2);
});
// An out directory as an earlier sitting left it: report.json plus one attempt directory per entry.
const COMMIT = 'c'.repeat(40);
const completedRecord = (row, extra = {}, rowExtra = {}) => ({ ...row, code: 0, signal: null, cancelled: false,
  result: { auth: 'login', sleight: { commit: COMMIT }, results: [{ passed: true, groupClean: true, sleightCommit: COMMIT, ...rowExtra }] }, ...extra });
function earlierSitting(attempts, { report = true } = {}) {
  const out = mkdtempSync(join(tmpdir(), 'glf5-resume-'));
  if (report) writeFileSync(join(out, 'report.json'), '{}');
  for (const [name, record, stop] of attempts) {
    mkdirSync(join(out, name));
    if (record) writeFileSync(join(out, name, 'attempt.json'), JSON.stringify(record));
    else writeFileSync(join(out, name, 'command.log'), 'interrupted');
    if (stop) writeFileSync(join(out, name, 'stop.json'), JSON.stringify({ cause: stop }));
  }
  return out;
}
async function resume(out, plan, options = {}) {
  const decisions = glf5.resumePlan(plan, out, { commit: COMMIT, ...options }), ran = [];
  const report = await runProof({ out, plan }, { preflight: () => {}, prepare, completed: glf5.resumeHook(decisions, out, { now: () => 7 }),
    execute: row => { ran.push(row.task); assert.equal(existsSync(join(out, glf5.attemptName(row))), false, 'set aside before the rerun'); return ok(); } });
  return { report, ran };
}
test('resume keeps completed attempts and reruns interrupted, cancelled, signalled and incomplete ones', async () => {
  const plan = claimPlan({ tasks: ['calculator-click', 'calculator-menu', 'textedit-save', 'textedit-drag', 'finder-move', 'preview-read', 'word-edit'] });
  const out = earlierSitting([
    ['r1-own-calculator-click', completedRecord(plan[0])],
    ['r1-own-calculator-menu'],
    ['r1-own-textedit-save', completedRecord(plan[2], { cancelled: true, code: 1 })],
    ['r1-own-textedit-drag', completedRecord(plan[3], { signal: 'SIGINT', code: null })],
    ['r1-own-finder-move', completedRecord(plan[4], { code: 2 })],
    ['r1-own-preview-read', { ...plan[5], code: 1, signal: null, cancelled: false }],
    ['r1-own-word-edit', completedRecord(plan[6], {}, { passed: false, reason: 'WORLD_OFFICE_MISMATCH' })],
  ]);
  const { report, ran } = await resume(out, plan);
  assert.deepEqual(ran, ['calculator-menu', 'textedit-save', 'textedit-drag', 'finder-move', 'preview-read']);
  assert.deepEqual(report.results.filter(r => r.resumed).map(r => r.task), ['calculator-click', 'word-edit'], 'a failed task that completed is kept');
  const names = readdirSync(out);
  for (const name of ['r1-own-calculator-menu.interrupted-7', 'r1-own-textedit-save.stopped-7', 'r1-own-textedit-drag.stopped-7',
    'r1-own-finder-move.stopped-7', 'r1-own-preview-read.stopped-7']) assert.ok(names.includes(name), name);
});
test('resume refuses to pass a safety or cleanup stop until --cleared names the row, which then reruns', async () => {
  const plan = claimPlan({ tasks: ['finder-move', 'word-edit', 'excel-edit'] });
  const attempts = () => [
    ['r1-own-finder-move', completedRecord(plan[0]), 'CLEANUP_ERROR: FINDER_FIXTURE_LEFT_OPEN: Files-x-0123456789abcdef'],
    ['r1-own-word-edit', completedRecord(plan[1], {}, { appDialog: true })],
  ];
  assert.throws(() => glf5.resumePlan(plan, earlierSitting(attempts()), { commit: COMMIT }),
    error => /RESUME_BLOCKED: r1-own-finder-move stopped with CLEANUP_ERROR/.test(error.message) &&
      /RESUME_BLOCKED: r1-own-word-edit stopped with APP_DIALOG/.test(error.message));
  assert.throws(() => glf5.resumePlan(plan, earlierSitting(attempts()), { commit: COMMIT, cleared: ['r1-own-finder-move'] }), /r1-own-word-edit/);
  const { ran } = await resume(earlierSitting(attempts()), plan, { cleared: ['r1-own-finder-move', 'r1-own-word-edit'] });
  assert.deepEqual(ran, ['finder-move', 'word-edit', 'excel-edit']);
});
test('resume refuses another commit\'s rows unless forced, and the summary labels each row with its own commit', async () => {
  const plan = claimPlan({ tasks: ['calculator-click', 'calculator-menu'] });
  const other = completedRecord(plan[0], { result: { auth: 'login', results: [{ passed: true, groupClean: true, sleightCommit: 'd'.repeat(40) }] } });
  assert.throws(() => glf5.resumePlan(plan, earlierSitting([['r1-own-calculator-click', other]]), { commit: COMMIT }),
    /RESUME_COMMIT_MISMATCH: r1-own-calculator-click ran on d{40}, this is c{40}; pass --force/);
  const out = earlierSitting([['r1-own-calculator-click', other]]);
  const { ran } = await resume(out, plan, { force: true });
  assert.deepEqual(ran, ['calculator-menu']);
  mkdirSync(join(out, 'r1-own-calculator-menu'));
  writeFileSync(join(out, 'r1-own-calculator-menu', 'attempt.json'), JSON.stringify(completedRecord(plan[1])));
  const summary = glf5.buildSummary(out, plan, { commit: COMMIT }, { home: fixtures });
  assert.deepEqual(summary.tasks.map(t => t.commit), ['d'.repeat(40), COMMIT]);
  assert.deepEqual(summary.commits, ['d'.repeat(40), COMMIT]);
});
test('resume refuses an out directory whose sitting has not written report.json, unless forced', () => {
  const plan = claimPlan({ tasks: ['calculator-click'] });
  assert.throws(() => glf5.resumePlan(plan, earlierSitting([], { report: false }), { commit: COMMIT }), /RESUME_UNFINISHED_SITTING/);
  assert.equal(glf5.resumePlan(plan, earlierSitting([], { report: false }), { commit: COMMIT, force: true }).size, 0);
});
test('one sitting per out directory: a live lock holder refuses, a dead one is replaced, release removes only its own lock', () => {
  const out = mkdtempSync(join(tmpdir(), 'glf5-lock-'));
  const release = glf5.lockOut(out, { pid: 101, alive: () => true });
  assert.throws(() => glf5.lockOut(out, { pid: 202, alive: pid => pid === 101 }), /OUT_IN_USE: pid 101/);
  const second = glf5.lockOut(out, { pid: 202, alive: () => false });
  release();
  assert.equal(JSON.parse(readFileSync(join(out, 'sitting.lock'), 'utf8')).pid, 202, 'the stale holder cannot remove the new lock');
  second(); assert.equal(existsSync(join(out, 'sitting.lock')), false);
});
test('an attempt that stops the sitting gets stop.json, and the summary lists it as stopped, not ran', async () => {
  const out = mkdtempSync(join(tmpdir(), 'glf5-stop-')), plan = claimPlan({ tasks: ['finder-move', 'preview-read'] });
  const report = await runProof({ out, plan }, { preflight: () => {}, prepare,
    rowCheck: (_row, phase) => phase === 'after' ? 'FINDER_FIXTURE_LEFT_OPEN: Files-x-0123456789abcdef' : undefined,
    onStop: (row, _record, cause) => writeFileSync(join(out, glf5.attemptName(row), 'stop.json'), JSON.stringify({ cause })),
    execute: row => { const record = { ...completedRecord(row), ...ok() }; mkdirSync(join(out, glf5.attemptName(row)));
      writeFileSync(join(out, glf5.attemptName(row), 'attempt.json'), JSON.stringify(record)); return record; } });
  assert.equal(report.stopped, 'CLEANUP_ERROR: FINDER_FIXTURE_LEFT_OPEN: Files-x-0123456789abcdef');
  const summary = glf5.buildSummary(out, plan, report, { home: fixtures });
  assert.equal(summary.tasks[0].stopped, report.stopped);
  assert.deepEqual([summary.ran, summary.stoppedAttempts, summary.notRun, summary.totals.turns], [0, 1, 1, 0]);
  const cancelled = mkdtempSync(join(tmpdir(), 'glf5-cancel-'));
  mkdirSync(join(cancelled, 'r1-own-finder-move'));
  writeFileSync(join(cancelled, 'r1-own-finder-move', 'attempt.json'), JSON.stringify(completedRecord(plan[0], { cancelled: true }, { turns: 9 })));
  const partial = glf5.buildSummary(cancelled, plan, {}, { home: fixtures });
  assert.equal(partial.tasks[0].stopped, 'CANCELLED'); assert.equal(partial.ran, 0); assert.equal(partial.totals.turns, 0);
});
test('the Finder snapshot helper builds at nice 20, and an untitled on-screen Finder window fails the fixture check', async () => {
  const commands = [];
  await assert.rejects(glf5.windowControlNiced({ run: async (command, args) => { commands.push([command, ...args]); throw Error('stop here'); } }), /stop here/);
  assert.deepEqual(commands[0], ['/usr/bin/nice', '-n', '20', '/usr/bin/xcrun', 'swiftc', '--version']);
  const check = glf5.taskChecker({ run: async () => ({ groupClean: true, exit: { code: 1 } }),
    windowControl: async () => ({ snapshot: async () => ({ windows: [{ bundle: 'com.apple.finder', onScreen: true, id: 4 },
      { bundle: 'com.apple.finder', onScreen: false, id: 5 }] }) }) });
  assert.equal(await check({ task: 'finder-move' }, 'before'), 'PRECONDITION_FINDER_TITLES_UNREADABLE: 1 on-screen Finder window(s) without a title');
  assert.equal(await check({ task: 'finder-move' }, 'after'), 'FINDER_TITLES_UNREADABLE: 1 on-screen Finder window(s) without a title');
  await assert.rejects(glf5.taskChecker({ run: async () => ({ groupClean: true, exit: { code: 1 } }) })({ task: 'finder-move' }, 'before'),
    /no window snapshot helper was built/);
});
test('a fixture precondition refuses that one task with its reason and the sitting continues', async () => {
  const running = new Set(['Microsoft Word', 'Calculator']), ran = [];
  const run = async (_command, [, name]) => ({ groupClean: true, exit: { code: running.has(name) ? 0 : 1 } });
  const snapshot = async () => ({ apps: [], windows: [] });
  const rowCheck = glf5.taskChecker({ run, windowControl: async () => ({ snapshot }) });
  const report = await runProof({ plan: claimPlan() }, { preflight: () => {}, prepare, rowCheck,
    execute: row => { ran.push(row.task); return ok(); } });
  assert.deepEqual(ran, ['textedit-save', 'textedit-drag', 'finder-move', 'preview-read', 'excel-edit']);
  assert.deepEqual(report.refused.map(row => row.task), ['calculator-click', 'calculator-menu', 'textedit-calculator', 'word-edit']);
  assert.match(report.refused[3].reason, /^PRECONDITION_APP_RUNNING: Microsoft Word must be closed before word-edit setup$/);
  assert.equal(report.stopped, undefined);
});
test('Office checks use only the process list, never an Apple event', async () => {
  const commands = [];
  const check = glf5.taskChecker({ run: async (command, args) => { commands.push([command, ...args]); return { groupClean: true, exit: { code: 1 } }; },
    windowControl: () => assert.fail('no window snapshot for Office') });
  assert.equal(await check({ task: 'word-edit' }, 'before'), undefined);
  assert.equal(await check({ task: 'excel-edit' }, 'before'), undefined);
  assert.deepEqual(commands, [['/usr/bin/pgrep', '-x', 'Microsoft Word'], ['/usr/bin/pgrep', '-x', 'Microsoft Excel']]);
  await assert.rejects(glf5.taskChecker({ run: async () => ({ groupClean: false, exit: { code: 1 } }) })({ task: 'word-edit' }, 'before'),
    /PRECONDITION_CHECK_FAILED/);
});
test('a Finder fixture window refuses finder-move before it and stops the sitting when left after it', async () => {
  const fixture = { bundle: 'com.apple.finder', title: 'Files-ab12-0123456789abcdef', id: 9 };
  let windows = [fixture];
  const rowCheck = glf5.taskChecker({ run: async () => ({ groupClean: true, exit: { code: 1 } }),
    windowControl: async () => ({ snapshot: async () => ({ apps: [], windows: [...windows, { bundle: 'com.apple.finder', title: 'Downloads', id: 3 }] }) }) });
  const plan = claimPlan({ tasks: ['finder-move', 'preview-read'] });
  let report = await runProof({ plan }, { preflight: () => {}, prepare, rowCheck, execute: () => ok() });
  assert.match(report.refused[0].reason, /^PRECONDITION_FINDER_FIXTURE_OPEN: Files-ab12-0123456789abcdef$/);
  assert.equal(report.results.length, 1, 'preview-read still ran');
  windows = [];
  report = await runProof({ plan }, { preflight: () => {}, prepare, rowCheck, execute: () => { windows = [fixture]; return ok(); } });
  assert.equal(report.stopped, 'CLEANUP_ERROR: FINDER_FIXTURE_LEFT_OPEN: Files-ab12-0123456789abcdef');
  assert.equal(report.results.length, 1);
});
test('a leftover fixture Calculator window still stops as a cleanup error', async () => {
  const report = await runProof({ plan: claimPlan() }, { preflight: () => {}, prepare,
    execute: () => ({ code: 0, result: { auth: 'login',
      results: [{ passed: true, groupClean: true, fixtureDiagnostics: [{ bundle: 'com.apple.calculator' }] }],
      leftWindows: [{ bundle: 'com.apple.calculator', pid: 1, id: 2 }] } }) });
  assert.equal(report.stopped, 'CLEANUP_ERROR'); assert.equal(report.results.length, 1);
});

test('transcript stats count tools, refusal codes and tree-read bytes from a recorded Glide transcript', () => {
  const text = readFileSync(join(fixtures, 'evidence/2026-11-08T07-28-30-413Z/sleight-calculator-menu-1/transcript.jsonl'), 'utf8');
  assert.deepEqual(glf5.transcriptStats(text), { toolCalls: 8, tools: { getApp_placeholder: 1, js: 7 }, errors: 6,
    refusals: { TOOL_USE_ERROR: 1, ACTION_UNSUPPORTED: 1, STALE_READ: 4 }, resultBytes: 3852, readCalls: 2, readBytes: 1738, images: 0 });
  assert.deepEqual(glf5.refusalCodes('IDENTITY_UNVERIFIED', true), ['IDENTITY_UNVERIFIED']);
  assert.deepEqual(glf5.refusalCodes('sleight: action 1 click: STALE_READ: old', true), ['STALE_READ']);
  assert.deepEqual(glf5.refusalCodes('Window: "Calculator" refused', false), []);
  assert.deepEqual(glf5.refusalCodes('call failed\nJSON parse error', true), ['ERROR'], 'a bare code counts only on the first line');
  assert.deepEqual(glf5.refusalCodes('note\nsleight: action 2 key: KEY_FOCUS_UNAVAILABLE: x', true), ['KEY_FOCUS_UNAVAILABLE']);
});
test('the summary reads recorded GLC1 attempts, with and without evidence, and lists refused and unrun rows', () => {
  const out = mkdtempSync(join(tmpdir(), 'glf5-summary-'));
  cpSync(join(fixtures, 'out'), out, { recursive: true });
  const plan = [{ task: 'calculator-menu', run: 1, runtime: 'own' }, { task: 'calculator-click', run: 3, runtime: 'own' },
    { task: 'word-edit', run: 1, runtime: 'own' }, { task: 'excel-edit', run: 1, runtime: 'own' }];
  const summary = glf5.writeSummary(out, plan, { commit: 'abc', refused: [{ ...plan[2], reason: 'PRECONDITION_APP_RUNNING: Microsoft Word' }] },
    { home: fixtures });
  const [menu, click, word, excel] = summary.tasks;
  assert.equal(menu.passed, true); assert.equal(menu.wallSeconds, 97.7); assert.equal(menu.turns, 33);
  assert.equal(menu.transcriptToolCalls, 8); assert.equal(menu.relayCalls, 31); assert.equal(menu.commit, 'bbe567e83717c039f5572f44407daaf5ae9436a3'); assert.deepEqual(menu.tools, { getApp_placeholder: 1, js: 7 });
  assert.deepEqual(menu.refusals, { TOOL_USE_ERROR: 1, ACTION_UNSUPPORTED: 1, STALE_READ: 4 });
  assert.equal(menu.readBytes, 1738);
  assert.equal(menu.glide.actions, 11); assert.equal(menu.glide.failures, 3);
  assert.equal(menu.glide.phaseSumsMs.totalMs, 9562.1); assert.equal(menu.glide.perActionMs.totalMs, 869.3);
  assert.equal(menu.glide.perActionMs.admissionReadMs, 452.1);
  assert.equal(menu.evidence.dir, join(fixtures, 'evidence/2026-11-08T07-28-30-413Z/sleight-calculator-menu-1'));
  assert.ok(menu.evidence.transcript.endsWith('transcript.jsonl'));
  assert.equal(click.turns, 11); assert.equal(click.wallSeconds, 30.1); assert.equal(click.transcriptToolCalls, null, 'no transcript, no model count');
  assert.equal(click.relayCalls, 10);
  assert.equal(click.glide.actions, 7); assert.equal(click.glide.perActionMs.totalMs, 1149.5);
  assert.equal(click.evidence.dir, undefined); assert.ok(click.evidence.result.endsWith('r3-own-calculator-click/result.json'));
  assert.equal(word.refused, 'PRECONDITION_APP_RUNNING: Microsoft Word'); assert.equal(excel.notRun, true);
  assert.deepEqual([summary.ran, summary.passed, summary.refused, summary.notRun], [2, 2, 1, 1]);
  assert.deepEqual(summary.totals, { wallSeconds: 127.8, turns: 44, transcriptToolCalls: 8, transcriptMissing: 1, relayCalls: 41, readBytes: 1738 });
  const markdown = readFileSync(join(out, 'summary.md'), 'utf8');
  assert.match(markdown, /\| calculator-menu \| own \| bbe567e83 \| yes \| 97\.7 \| 33 \| 8 \| 31 \| js 7, getApp_placeholder 1 \| STALE_READ 4, /);
  assert.match(markdown, /\| word-edit \| own \| \| refused: PRECONDITION_APP_RUNNING: Microsoft Word \|/);
  assert.match(markdown, /8 model tool calls \(1 without a transcript\), 41 relay calls/);
  assert.deepEqual(JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8')), JSON.parse(JSON.stringify(summary)));
});
test('--summarize rebuilds the summary of an existing out directory', () => {
  const out = mkdtempSync(join(tmpdir(), 'glf5-summarize-'));
  cpSync(join(fixtures, 'out'), out, { recursive: true });
  writeFileSync(join(out, 'report.json'), JSON.stringify({ plan: [{ task: 'calculator-click', run: 3, runtime: 'own' }] }));
  const printed = JSON.parse(execFileSync(process.execPath, [script, '--summarize', out], { encoding: 'utf8',
    timeout: 30000, killSignal: 'SIGKILL',
    env: { ...process.env, BENCH_ARM_HOME: fixtures } }));
  assert.deepEqual([printed.ran, printed.planned], [1, 1]);
  assert.match(readFileSync(join(out, 'summary.md'), 'utf8'), /\| calculator-click \| own \| bbe567e83 \| yes \| 30\.1 \| 11 \|/);
});
test('without a report the summary plan comes from the newest earlier report, else the attempt directories', () => {
  const out = mkdtempSync(join(tmpdir(), 'glf5-outplan-'));
  cpSync(join(fixtures, 'out'), out, { recursive: true });
  mkdirSync(join(out, 'r1-own-calculator-menu.stopped-7'));
  assert.deepEqual(glf5.outPlan(out).sort((a, b) => a.task.localeCompare(b.task)),
    [{ task: 'calculator-click', run: 3, runtime: 'own' }, { task: 'calculator-menu', run: 1, runtime: 'own' }]);
  writeFileSync(join(out, 'report-1.json'), JSON.stringify({ plan: [{ task: 'word-edit', run: 1, runtime: 'own' }] }));
  writeFileSync(join(out, 'report-2.json'), JSON.stringify({ plan: [{ task: 'excel-edit', run: 1, runtime: 'own' }] }));
  assert.deepEqual(glf5.outPlan(out), [{ task: 'excel-edit', run: 1, runtime: 'own' }]);
});

// These cases exercise main's real sitting and row checker with offline process/window observations.
test('main builds its snapshot helper up front and enforces every row boundary, including the final engine pair', async t => {
  assert.equal(typeof glf5.main, 'function');
  for (const unreadable of [false, true]) {
    const out = mkdtempSync(join(tmpdir(), 'gss1b-main-'));
    t.after(() => rmSync(out, { recursive: true, force: true }));
    const seen = []; let afterPair = false;
    const status = process.exitCode;
    try {
      await glf5.main(['--tasks', 'word-edit,finder-move', '--pair-engine', '--owner-away-file', 'away', '--out', out, '--resume', '--force'], {
        sourceIdentity: () => ({ sleightCommit: COMMIT, sleightDirty: false }),
        preflight: async () => {}, prepare,
        temporaryRoot: out,
        buildStartStateHelper: async () => 'offline-state-helper',
        windowControl: async () => { seen.push('build snapshot'); return { snapshot: async () => ({ windows: afterPair ?
          [{ bundle: 'com.apple.finder', onScreen: true, ...(unreadable ? {} : { title: 'Files-ab12-0123456789abcdef' }) }] : [] }) }; },
        run: async (_cmd, args) => ({ groupClean: true, exit: { code: args[1] === 'Microsoft Word' ? 0 : 1 } }),
        execute: row => { seen.push(row.runtime + '/' + row.task); afterPair = row.runtime === 'engine';
          const record = completedRecord(row, {}, { passed: false }); const dir = join(out, glf5.attemptName(row)); mkdirSync(dir);
          writeFileSync(join(dir, 'attempt.json'), JSON.stringify(record)); return record; },
      });
    } finally { process.exitCode = status; }
    assert.deepEqual(seen, ['build snapshot', 'own/finder-move', 'engine/finder-move']);
    const report = JSON.parse(readFileSync(join(out, 'report.json')));
    assert.match(report.refused[0].reason, /PRECONDITION_APP_RUNNING: Microsoft Word/);
    assert.match(report.stopped, unreadable ? /FINDER_TITLES_UNREADABLE/ : /FINDER_FIXTURE_LEFT_OPEN/);
    assert.equal(report.results.length, 2);
  }
});
test('engine passes have separate counts and totals, and Markdown exposes focus drift and missing samples', t => {
  const plan = glf5.turnPlan({ tasks: ['word-edit', 'excel-edit'], pairEngine: true });
  const startState = { mode: 'background', beforeTask: { frontmostBundleId: 'com.apple.finder' }, firstToolCall: { frontmostBundleId: 'com.microsoft.Word' } };
  const attempts = plan.map(row => [glf5.attemptName(row), completedRecord(row, { startState: row.task === 'word-edit' ? startState : { mode: 'background' } },
    { passed: row.runtime === 'engine', seconds: row.runtime === 'engine' ? 99 : 4, turns: 3, timing: { calls: 2 } })]);
  const out = earlierSitting(attempts); t.after(() => rmSync(out, { recursive: true, force: true }));
  const summary = glf5.buildSummary(out, plan);
  assert.deepEqual([summary.planned, summary.ran, summary.passed, summary.tasks.length], [2, 2, 0, 2]);
  assert.deepEqual([summary.totals.wallSeconds, summary.totals.turns, summary.totals.relayCalls], [8, 6, 4]);
  assert.deepEqual([summary.engine.planned, summary.engine.ran, summary.engine.passed, summary.engine.totals.wallSeconds], [2, 2, 2, 198]);
  const markdown = glf5.summaryMarkdown(summary);
  assert.match(markdown, /Before task frontmost/); assert.match(markdown, /First tool call frontmost/);
  assert.match(markdown, /com.apple.finder.*com.microsoft.Word.*drift/);
  assert.match(markdown, /unobserved/); assert.match(markdown, /Engine pairs/); assert.match(markdown, /gap/);
  assert.match(markdown, /engine-unavailable/, 'an engine pass without serving evidence still cannot classify the gap');
});
test('engine classification requires a complete relay round trip and successful serving without an own-driver receipt', t => {
  // Wire fields mirror tests/fixtures/glf5-turn-count/evidence traces: direction, msg.id, params.name, result.content.
  const dir = mkdtempSync(join(tmpdir(), 'gss1b-engine-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const call = { id: 1, method: 'tools/call', params: { name: 'js', arguments: {} } };
  const reply = { id: 1, result: { content: [{ type: 'text', text: 'Window: "Fixture"' }] } };
  const events = [{ direction: 'call-received', msg: call }, { direction: 'to-server', msg: call },
    { direction: 'from-server', msg: reply }, { direction: 'to-client', msg: reply }];
  assert.equal(typeof glf5.engineTraceReceipt, 'function');
  const file = join(dir, 'trace-1.jsonl');
  const verify = rows => { writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n')); return glf5.engineTraceReceipt([file]); };
  assert.equal(verify(events).status, 'verified');
  assert.equal(verify(relayTrace()).status, 'verified', 'real relay trace redacts from-server results');
  const failedFirst = relayTrace({ isError: true, content: [{ type: 'text', text: 'script failed' }] });
  const servedLater = relayTrace().map(row => ({ ...row, msg: { ...row.msg, ...(row.msg?.id !== undefined && { id: 2 }) } }));
  assert.equal(verify([...failedFirst, ...servedLater]).status, 'verified', 'a later served call suffices after an initial script error');
  assert.equal(verify(relayTrace({ isError: true, content: [{ type: 'text', text: 'Engine connection unavailable' }] })).status, 'unverified');
  assert.equal(verify(relayTrace({ runtimeReceipt: {}, content: [{ type: 'text', text: '[]' }] })).status, 'unverified');
  for (const broken of [events.slice(1), events.filter(row => row.direction !== 'from-server'),
    events.map(row => row.direction === 'to-client' ? { ...row, msg: { id: 1, result: { ...reply.result, runtimeReceipt: {} } } } : row),
    events.map(row => row.direction === 'to-client' ? { ...row, msg: { id: 1, result: { isError: true, content: [{ type: 'text', text: 'Engine connection unavailable' }] } } } : row)])
    assert.equal(verify(broken).status, 'unverified');
  writeFileSync(file, '{bad json'); assert.equal(glf5.engineTraceReceipt([file]).status, 'unverified');
  assert.equal(glf5.engineTraceReceipt([]).status, 'unverified');
});

test('Markdown alone shows each task focus at both boundaries and marks missing first calls', () => {
  const summary = { commits: [], ran: 2, planned: 2, passed: 0, refused: 0, stoppedAttempts: 0, notRun: 0,
    totals: { wallSeconds: 0, turns: 0, transcriptToolCalls: 0, transcriptMissing: 0, relayCalls: 0 },
    tasks: [{ task: 'word-edit', runtime: 'own', startState: { beforeTask: { frontmostBundleId: 'com.apple.finder' },
      firstToolCall: { frontmostBundleId: 'com.microsoft.Word' } } }, { task: 'excel-edit', runtime: 'own' }] };
  const markdown = glf5.summaryMarkdown(summary);
  assert.match(markdown, /Before task frontmost/); assert.match(markdown, /First tool call frontmost/);
  assert.match(markdown, /com.apple.finder \| com.microsoft.Word \| drift/);
  assert.match(markdown, /unobserved \| unobserved \| unobserved/);
});
test('every non-Finder target refuses a running app in the row checker', async () => {
  const check = glf5.taskChecker({ run: async () => ({ groupClean: true, exit: { code: 0 } }) });
  for (const task of CLAIM.filter(task => task !== 'finder-move')) {
    assert.match(await check({ task }, 'before'), /^PRECONDITION_APP_RUNNING: /, task);
  }
});
