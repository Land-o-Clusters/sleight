import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as runner from '../scripts/glf5-turn-count.mjs';
import { turnPlan, measurementPlan, HELD_OUT_TASKS } from '../bench/glide-speed-plan.mjs';
import { scoreSpeedBank } from '../bench/glide-speed-score.mjs';
import { ENGINE, SOURCE, OWN_BUILD, DRIVER, metadata, receipt, engineReceipt, processEvidence, step1Report } from './runtime-gate-fixtures.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const context = { engine: ENGINE, sleightCommit: SOURCE.sleightCommit, build: OWN_BUILD, driverIdentity: DRIVER };
const temp = () => trackTemp(mkdtempSync(join(tmpdir(), 'gsp6b-')));
const json = file => JSON.parse(readFileSync(file, 'utf8'));
function record(row) {
  return { ...row, code: 0, sessionId: 'speed-session', buildStart: metadata(row.runtime), buildEnd: metadata(row.runtime),
    processEvidence: processEvidence(row.runtime), result: { auth: 'login', model: 'claude-haiku-5-5', effort: 'high',
      armMetadata: { sleight: { claudeVersion: '2.1.289' } }, engine: { changed: false,
        start: { version: ENGINE.version, chatgptBuild: ENGINE.build }, end: { version: ENGINE.version, chatgptBuild: ENGINE.build } },
      results: [{ task: row.task, passed: true, groupClean: true, seconds: row.run * 10, turns: row.run + 2,
        models: ['claude-haiku-5-5'], sleightCommit: SOURCE.sleightCommit,
        ...(row.runtime === 'own' ? { runtimeReceipt: receipt(row.runNonce) } : { engineReceipt: engineReceipt() }) }] } };
}
function host(overrides = {}) {
  return { sourceRead: () => SOURCE, engineRead: () => ENGINE, runtimeBuild: (_root, side) => side === 'own' ? OWN_BUILD : { kind: 'engine', version: ENGINE.version },
    preflight: () => {}, prepare: async () => ({ status: 'ready', compileCount: 0 }), rowCheck: () => {},
    attempt: async (row, out) => { mkdirSync(join(out, runner.attemptName(row))); return record(row); }, ...overrides };
}
const args = (out, more = []) => ['--tasks', 'textedit-edit,cc-list-native', '--runs', '3', '--owner-away-file', join(out, 'away'), '--out', out, ...more];
async function main(argv, deps) {
  const exit = process.exitCode;
  try { return await runner.main(argv, deps); } finally { process.exitCode = exit; }
}

test('execute wrapper keeps every safety cause ahead of missing model, engine and changed bank identity', async () => {
  for (const [flag, cause] of [['appDialog', 'APP_DIALOG'], ['permissionPrompt', 'PERMISSION_PROMPT'], ['cleanupError', 'CLEANUP_ERROR']]) {
    const parent = temp(), out = join(parent, 'bank'); let after = 0, reads = 0;
    const deps = host({ engineRead: () => ++reads > 3 ? { ...ENGINE, build: 'changed' } : ENGINE,
      rowCheck: (_row, phase) => { if (phase === 'after') after++; },
      attempt: async (row, bankOut) => { mkdirSync(join(bankOut, runner.attemptName(row))); const r = record(row);
        r.result.results[0][flag] = true; r.result.results[0].models = []; delete r.result.engine; return r; } });
    await main(args(out), deps);
    const name = 'r1-engine-textedit-edit', stop = json(join(out, name, 'stop.json'));
    assert.equal(stop.cause, cause); assert.ok(stop.findings.some(reason => /ENGINE_BUILD_CHANGED/.test(reason)));
    assert.equal(json(join(out, 'report.json')).stopped, cause); assert.equal(after, 1);
    await assert.rejects(main(args(out, ['--resume']), host()), /RESUME_BLOCKED.*--cleared/);
    await assert.rejects(main(args(out, ['--resume', '--exclude', 'textedit-edit=unavailable']), host()), /RESUME_BLOCKED/);
    await main(args(out, ['--resume', '--cleared', name]), host());
    assert.equal(json(join(out, 'summary.json')).ran, 12);
  }
});

test('after-row cleanup also outranks invalid model evidence and survives summarize', async () => {
  const out = join(temp(), 'bank');
  await main(args(out), host({ rowCheck: (_row, phase) => phase === 'after' ? 'fixture still open' : undefined,
    attempt: async (row, dir) => { mkdirSync(join(dir, runner.attemptName(row))); const r = record(row); r.result.results[0].models = []; return r; } }));
  assert.equal(json(join(out, 'r1-engine-textedit-edit', 'stop.json')).cause, 'CLEANUP_ERROR: fixture still open');
  await assert.rejects(main(args(out, ['--resume']), host()), /RESUME_BLOCKED/);
  const script = fileURLToPath(new URL('../scripts/glf5-turn-count.mjs', import.meta.url));
  execFileSync(process.execPath, [script, '--summarize', out], { timeout: 30000, killSignal: 'SIGKILL' });
  assert.equal(json(join(out, 'summary.json')).stoppedAttempts, 1);
});

test('bank context takes a verified step 1 driver and restores release group scoring', () => {
  const plan = turnPlan({ tasks: HELD_OUT_TASKS, runs: 5 });
  assert.equal(plan.length, 100);
  const rows = plan.map(row => ({ record: record(row) }));
  const missing = { ...context }; delete missing.driverIdentity;
  assert.deepEqual(scoreSpeedBank(plan, rows, { context: missing }).release.groups, []);
  const actual = runner.createBankContext({ engine: ENGINE, source: SOURCE, build: OWN_BUILD, step1: step1Report() });
  assert.deepEqual(actual.driverIdentity, DRIVER);
  const score = scoreSpeedBank(plan, rows, { context: actual });
  assert.equal(score.release.groups.length, 1);
  assert.deepEqual(score.descriptive.total, { engineSeconds: 300, ownSeconds: 300, deltaPercent: 0, lostPasses: 0, withinLimit: true });
  assert.equal(score.descriptive.groups[0].limitPercent, 20);
  assert.equal(score.descriptive.groups[0].deltaPercent, 0);
  assert.equal(score.passed, false);
  const broken = step1Report(); broken.cells[0].trialsData[0].runtimeReceipt.driverBuild = '0'.repeat(64);
  assert.throws(() => runner.createBankContext({ engine: ENGINE, source: SOURCE, build: OWN_BUILD, step1: broken }), /STEP1_REQUIRED/);
  const descriptive = scoreSpeedBank(plan, rows, { context: missing });
  assert.equal(descriptive.descriptive.total.engineSeconds, 300);
});

test('exclusions persist on both sides, keep raw evidence, accept only the excluded task-list change and continue', async () => {
  const out = join(temp(), 'bank'), seen = [];
  await main(args(out), host({ rowCheck: row => row.task === 'cc-list-native' ? 'PRECONDITION_FINDER_FIXTURE_OPEN: fixture' : undefined,
    attempt: async (row, dir) => { seen.push(row.task); mkdirSync(join(dir, runner.attemptName(row))); return record(row); } }));
  assert.deepEqual(new Set(seen), new Set(['textedit-edit']));
  const bank = json(join(out, 'speed-bank.json'));
  assert.equal(bank.exclusions.length, 1); assert.equal(bank.exclusions[0].task, 'cc-list-native');
  assert.deepEqual(bank.exclusions[0].runtimes, ['engine', 'own']); assert.match(bank.exclusions[0].reason, /PRECONDITION/);
  assert.equal(json(join(out, 'summary.json')).score.reasons.some(reason => /cc-list-native.*incomplete/.test(reason)), false);
  await main(['--tasks', 'textedit-edit', '--runs', '3', '--resume', '--out', out, '--owner-away-file', 'away'], host({ attempt: () => assert.fail('must keep all six rows') }));
  assert.equal(json(join(out, 'summary.json')).ran, 6);
  assert.equal(json(join(out, 'summary.json')).excluded, 6);
  await assert.rejects(main(['--tasks', 'cc-list-native', '--runs', '3', '--resume', '--out', out, '--owner-away-file', 'away'], host()), /RESUME_PLAN_CHANGED/);
});

test('explicit exclusion requires a reason and retains old opposite-side attempts without counting them', async () => {
  const out = join(temp(), 'bank'); await main(args(out), host());
  await main(args(out, ['--resume', '--exclude', 'textedit-edit=fixture unavailable']), host({ attempt: () => assert.fail('completed rows kept') }));
  assert.ok(existsSync(join(out, 'r1-engine-textedit-edit', 'attempt.json')));
  const summary = json(join(out, 'summary.json'));
  assert.deepEqual([summary.ran, summary.excluded, summary.totals.wallSeconds], [6, 6, 120]);
  assert.equal(summary.score.groups.length, 1);
  assert.throws(() => runner.parseArgs(args(out, ['--resume', '--exclude', 'textedit-edit='])), /EXCLUSION_REASON_REQUIRED/);
  assert.throws(() => runner.parseArgs(args(out, ['--exclude', 'textedit-edit=reason'])), /only.*--resume/);
});

test('close-call top-up appends rounds four and five for the two closest groups once and resume keeps nonces', async () => {
  assert.match(measurementPlan().closeCall.rule, /two closest groups.*5.*final/);
  const out = join(temp(), 'bank'); await main(args(out), host());
  const before = json(join(out, 'speed-bank.json'));
  await main(args(out, ['--resume', '--top-up']), host());
  const bank = json(join(out, 'speed-bank.json'));
  assert.deepEqual(bank.topUp.groups.sort(), ['cc-haiku', 'native-haiku']);
  assert.deepEqual(bank.plan.slice(0, 12), before.plan);
  assert.equal(bank.plan.length, 20); assert.equal(new Set(bank.plan.map(row => row.runNonce)).size, 20);
  assert.equal(json(join(out, 'summary.json')).ran, 20);
  await main(args(out, ['--resume']), host({ attempt: () => assert.fail('must not count twice') }));
  assert.equal(json(join(out, 'summary.json')).ran, 20);
  await assert.rejects(main(args(out, ['--resume', '--top-up']), host()), /TOP_UP_ALREADY_USED/);
  assert.equal(readdirSync(out).filter(name => /^r\d+-/.test(name)).length, 20);
});

test('app tasks print preconditions and refuse already running apps without touching them', async () => {
  for (const [task, app] of [['vscode-edit', 'Code'], ['slack-post', 'Slack'], ['spotify-play', 'Spotify']]) {
    const needs = runner.dryRun(runner.parseArgs(['--dry-run', '--tasks', task])).plan[0].needs;
    assert.ok(needs.closed.includes(app));
    const commands = [], check = runner.taskChecker({ run: async (command, argv) => { commands.push([command, ...argv]); return { groupClean: true, exit: { code: 0 } }; } });
    assert.match(await check({ task }, 'before'), /PRECONDITION_APP_RUNNING/);
    assert.ok(commands.every(([command]) => command === '/usr/bin/pgrep'));
  }
});


test('main saves qualified driver context and summarize scores that same bank without host access', async () => {
  const parent = temp(), out = join(parent, 'bank'), proof = join(parent, 'step1.json');
  writeFileSync(proof, JSON.stringify(step1Report()));
  await main(args(out, ['--step1', proof]), host());
  assert.deepEqual(json(join(out, 'speed-bank.json')).context.driverIdentity, DRIVER);
  assert.equal(json(join(out, 'summary.json')).score.release.groups.length, 2);
  const before = json(join(out, 'summary.json'));
  await main(['--summarize', out], { sourceRead: () => assert.fail('summarize must be offline'), engineRead: () => assert.fail('no engine read') });
  assert.deepEqual(json(join(out, 'summary.json')).score, before.score);
  const markdown = readFileSync(join(out, 'summary.md'), 'utf8');
  assert.match(markdown, /Available groups total \| 40 \| 40 \| 0 \| 0 \| 0/);
  assert.equal(before.score.passed, false, 'all eight groups still required');
});

test('resume keeps the completed prefix and resumes the stopped step, then summarize counts each row once', async () => {
  const out = join(temp(), 'bank'); let n = 0;
  await main(args(out), host({ attempt: async (row, dir) => {
    mkdirSync(join(dir, runner.attemptName(row))); const r = record(row);
    if (++n === 4) r.result.results[0].appDialog = true;
    return r;
  } }));
  const before = json(join(out, 'speed-bank.json')), seen = [];
  await main(args(out, ['--resume', '--cleared', 'r2-engine-textedit-edit']), host({ attempt: async (row, dir) => {
    seen.push(runner.attemptName(row)); mkdirSync(join(dir, runner.attemptName(row))); return record(row);
  } }));
  assert.equal(seen[0], 'r2-engine-textedit-edit'); assert.equal(seen.length, 9);
  assert.deepEqual(json(join(out, 'speed-bank.json')).plan, before.plan);
  assert.equal(readdirSync(out).filter(name => name.includes('.stopped-')).length, 1);
  await main(['--summarize', out], {});
  const summary = json(join(out, 'summary.json'));
  assert.deepEqual([summary.ran, summary.totals.wallSeconds], [12, 240]);
});

test('top-up refuses an unfinished bank and an already-five-run bank', async () => {
  const out = join(temp(), 'bank');
  await main(args(out), host({ preflight: () => { throw Error('OWNER_AWAY_REQUIRED'); } }));
  await assert.rejects(main(args(out, ['--resume', '--top-up']), host()), /TOP_UP_INCOMPLETE_BANK/);
  const full = join(temp(), 'bank');
  const argv = args(full); argv[argv.indexOf('--runs') + 1] = '5';
  await main(argv, host());
  await assert.rejects(main([...argv, '--resume', '--top-up'], host()), /TOP_UP_NEEDS_TWO_THREE_RUN_GROUPS/);
});


test('resume records a new paired exclusion and removes only that task from the requested list in one step', async () => {
  const out = join(temp(), 'bank'); await main(args(out), host());
  await main(['--tasks', 'cc-list-native', '--runs', '3', '--resume', '--exclude', 'textedit-edit=fixture unavailable',
    '--out', out, '--owner-away-file', 'away'], host({ attempt: () => assert.fail('completed bank') }));
  assert.deepEqual(json(join(out, 'speed-bank.json')).exclusions.map(item => item.task), ['textedit-edit']);
  assert.deepEqual([json(join(out, 'summary.json')).ran, json(join(out, 'summary.json')).excluded], [6, 6]);
});

test('a legacy bank stop cannot mask the raw safety record on resume', () => {
  const out = temp(), row = turnPlan({ tasks: ['textedit-edit'], runs: 1 })[0], dir = join(out, runner.attemptName(row));
  mkdirSync(dir); writeFileSync(join(out, 'report.json'), '{}');
  const r = record(row); r.result.results[0].appDialog = true;
  writeFileSync(join(dir, 'attempt.json'), JSON.stringify(r));
  writeFileSync(join(dir, 'stop.json'), JSON.stringify({ cause: 'MODEL_UNVERIFIED' }));
  assert.equal(runner.loadAttempt(dir).stop, 'APP_DIALOG');
  assert.throws(() => runner.resumePlan([row], out, { commit: SOURCE.sleightCommit }), /RESUME_BLOCKED.*APP_DIALOG/);
});


test('GINT8 a missing planned release group suppresses the total', () => {
  const plan = turnPlan({ tasks: ['textedit-edit', 'cc-list-native'], runs: 3 });
  const attempts = plan.map(row => row.task === 'textedit-edit' ? { record: record(row) } : undefined);
  const score = scoreSpeedBank(plan, attempts, { context });
  assert.equal(score.descriptive.total, null);
  assert.deepEqual(score.descriptive.missingGroups, ['cc-haiku']);
  const summary = runner.buildSummary('/fixture/bank', plan, {}, { exists: () => false, read: () => assert.fail('no files exist') });
  const markdown = runner.summaryMarkdown(summary);
  assert.doesNotMatch(markdown, /Available groups total/);
  assert.match(markdown, /Total unavailable.*cc-haiku/);
});
test('GINT8 a paired exclusion prints its count and exits nonzero', async () => {
  const out = join(temp(), 'bank'), originalExit = process.exitCode, originalLog = console.log, lines = [];
  try {
    console.log = line => { lines.push(String(line)); };
    await runner.main(args(out), host({ rowCheck: row => row.task === 'cc-list-native' ? 'PRECONDITION_FINDER_FIXTURE_OPEN: fixture' : undefined }));
    assert.equal(process.exitCode, 1);
    const printed = lines.filter(line => line.startsWith('{')).map(JSON.parse).at(-1);
    assert.equal(printed.excluded, 6);
  } finally { process.exitCode = originalExit; console.log = originalLog; }
});
