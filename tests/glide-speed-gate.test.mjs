import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { checkedRuns, turnPlan, measurementPlan, HELD_OUT_TASKS, CLAIM_TASKS, APP_TASKS, NATIVE_TASKS } from '../bench/glide-speed-plan.mjs';
import { scoreSpeedBank } from '../bench/glide-speed-score.mjs';
import { parseArgs, dryRun, checkBankIdentity, checkBankAttempt, checkResumeBank, evidenceDir } from '../scripts/glf5-turn-count.mjs';
import { ENGINE, SOURCE, OWN_BUILD, DRIVER, metadata, receipt, engineReceipt, processEvidence } from './runtime-gate-fixtures.mjs';

test('native dry run prints the section 4 task sets, runs, order, controls and duration', () => {
  const script = fileURLToPath(new URL('../scripts/glf5-turn-count.mjs', import.meta.url));
  const plan = JSON.parse(execFileSync(process.execPath, [script, '--dry-run'], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' }));
  assert.equal(plan.tasks.length, 23);
  assert.equal(new Set(plan.tasks).size, 23);
  assert.deepEqual(plan.taskSets, { heldOut: HELD_OUT_TASKS, ccNative: ['cc-list-native'], claim: CLAIM_TASKS, apps: APP_TASKS });
  assert.deepEqual([plan.runsPerSide, plan.attempts, plan.expectedMinutes], [5, 230, 180]);
  assert.deepEqual(plan.componentMinutesPerSide, { heldOut: 9.7, ccNative: 1, claim: 5.5, apps: 2 });
  assert.deepEqual(plan.fullBank, { nativeMinutes: 180, browserMinutes: 231, totalHours: 6.8, budgetHours: [8, 10], ownerAwayWindows: [2, 3], nativeBudgetHours: [3, 3.5] });
  assert.equal(plan.conditionalBrowserBlock.ownerDecisionRequired, true);
  assert.equal(plan.conditionalBrowserBlock.runsPerSide, 3);
  assert.match(plan.order, /A B B A per task/);
  assert.match(plan.statistic, /lower medians of passing wall seconds/);
  for (const task of NATIVE_TASKS) {
    const trials = plan.plan.filter(row => row.task === task);
    assert.deepEqual(trials.map(row => row.runtime), ['engine', 'own', 'own', 'engine', 'engine', 'own', 'own', 'engine', 'engine', 'own']);
    assert.deepEqual(trials.map(row => row.run), [1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
    for (const row of trials) {
      assert.ok(row.command.includes(task));
      assert.equal(row.command[row.command.indexOf('--runs') + 1], '1', 'outer runner owns repetition');
    }
  }
  assert.deepEqual(plan.plan.filter(row => row.task === 'word-memo')[0].needs, { closed: ['Microsoft Word'] });
  assert.deepEqual(plan.plan.filter(row => row.task === 'cc-list-native')[0].needs, { finderWindows: true });
});

test('baseline is 36 attempts, two a side, ABBA per claim task, about 22 minutes', () => {
  const plan = dryRun(parseArgs(['--dry-run', '--suite', 'baseline']));
  assert.deepEqual([plan.tasks.length, plan.runsPerSide, plan.attempts, plan.expectedMinutes], [9, 2, 36, 22]);
  assert.deepEqual(plan.plan.slice(0, 4).map(row => row.runtime), ['engine', 'own', 'own', 'engine']);
  assert.equal(dryRun(parseArgs(['--dry-run', '--runs', '3'])).plan.length, 138);
  for (const n of [0, -1, 1.2, '2x', '02', 101, '', Infinity, Number.MAX_SAFE_INTEGER]) assert.throws(() => checkedRuns(n), /RUNS_INVALID/);
  for (const args of [['--runs'], ['--runs', '0'], ['--suite', 'browser']]) assert.throws(() => parseArgs(['--dry-run', ...args]));
  assert.throws(() => turnPlan({ tasks: ['unknown'] }), /TASK_PLAN_INVALID/);
  assert.throws(() => turnPlan({ runtimes: ['own', 'own'] }), /RUNTIMES_INVALID/);
  assert.deepEqual(turnPlan({ tasks: ['word-edit'], runs: 2, runtimes: ['own', 'engine'] }).map(row => row.runtime), ['engine', 'own', 'own', 'engine']);
  assert.equal(turnPlan({ tasks: ['word-edit'], runs: 3, runtimes: ['engine'] }).length, 3);
});

test('held-out IDs match the release audit and each command stays on the world runner', () => {
  const source = readFileSync(new URL('../bench/validation/audit-140.mjs', import.meta.url), 'utf8');
  assert.ok(source.includes(HELD_OUT_TASKS.join(',')));
  for (const row of dryRun(parseArgs(['--dry-run'])).plan) assert.deepEqual(row.command.slice(0, 4), ['--suite', 'world', '--arm', 'sleight']);
});

test('outer round five finds the inner run-one transcript and latest hold evidence', () => {
  const result = { stamp: '2026-11-11T03-00-00-000Z', results: [{ run: 1 }] };
  const path = evidenceDir(result, { task: 'word-memo', run: 5 }, { home: '/synthetic',
    list: () => ['sleight-word-memo-1', 'sleight-word-memo-1-hold-2', 'sleight-word-memo-1-hold-3', 'sleight-word-memo-5'] });
  assert.equal(path, '/synthetic/evidence/2026-11-11T03-00-00-000Z/sleight-word-memo-1-hold-3');
});

const context = { engine: ENGINE, sleightCommit: SOURCE.sleightCommit, build: OWN_BUILD, driverIdentity: DRIVER };
function attempts(plan) {
  return plan.map(row => ({ record: { ...row, sessionId: 'speed-session', buildStart: metadata(row.runtime), buildEnd: metadata(row.runtime),
    processEvidence: processEvidence(row.runtime), result: { results: [{ task: row.task, passed: true,
      seconds: row.run * 10, turns: row.run + 2,
      ...(row.runtime === 'own' ? { runtimeReceipt: receipt(row.runNonce) } : { engineReceipt: engineReceipt() }) }] } } }));
}
test('the real release scorer uses passing lower medians and sums only the held-out release group', () => {
  const plan = turnPlan({ tasks: [HELD_OUT_TASKS[0], HELD_OUT_TASKS[1], 'cc-list-native', CLAIM_TASKS[0], APP_TASKS[0]], runs: 4 });
  const rows = attempts(plan);
  // Failed 10-second run must not become a median. Remaining passes: 20, 30, 40, lower median 30.
  for (const row of rows.filter(entry => entry.record.run === 1)) row.record.result.results[0].passed = false;
  const score = scoreSpeedBank(plan, rows, { context, sessionId: 'speed-session' });
  assert.equal(score.passed, false, 'native bank cannot certify all eight release groups');
  assert.ok(score.reasons.includes('release groups incomplete'));
  assert.deepEqual(score.release.groups, [
    { id: 'native-haiku', engineSeconds: 60, ownSeconds: 60, enginePasses: 6, ownPasses: 6 },
    { id: 'cc-haiku', engineSeconds: 30, ownSeconds: 30, enginePasses: 3, ownPasses: 3 },
  ]);
  assert.deepEqual(score.cohorts.heldOut[0].own, { runs: 4, passes: 3, lowerMedianSeconds: 30, lowerMedianTurns: 5 });
  assert.equal(score.cohorts.claim.length, 1);
  assert.equal(score.cohorts.apps.length, 1);
  assert.equal(score.groups.flatMap(group => group.runs).length, 24, 'tuned tasks stay apart');
});

test('broken order, receipts, identity, lost passes and a 20 percent slowdown retain scorer refusals', () => {
  const plan = turnPlan({ tasks: [HELD_OUT_TASKS[0]], runs: 3 });
  const score = rows => scoreSpeedBank(plan, rows, { context });
  for (const [change, refusal] of [
    [rows => { delete rows[1].record.processEvidence; }, /per-run runtime evidence incomplete/],
    [rows => { rows[1].record.buildEnd.sleightCommit = 'changed'; }, /per-run runtime evidence incomplete/],
    [rows => { rows[1].record.result.results[0].runtimeReceipt.runNonce = 'forged'; }, /per-run runtime evidence incomplete/],
    [rows => { rows[1].record.sessionId = 'another'; }, /same release session unproved/],
    [rows => { for (const row of rows.filter(entry => entry.record.runtime === 'own')) row.record.result.results[0].seconds *= 1.21; }, /exceeds 20%/],
    [rows => { rows[1].record.result.results[0].passed = false; rows[2].record.result.results[0].passed = false; }, /loses at least 2 passes/],
    [rows => { rows[0].stop = 'CLEANUP_ERROR'; }, /attempt incomplete/],
    [rows => { rows[0].record.result.results[0].task = 'another-task'; }, /attempt incomplete/],
  ]) {
    const rows = attempts(plan); change(rows);
    assert.match(score(rows).reasons.join('\n'), refusal);
    assert.equal(score(rows).passed, false);
  }
  const swapped = [plan[1], plan[0], ...plan.slice(2)];
  assert.match(scoreSpeedBank(swapped, attempts(swapped), { context }).reasons.join('\n'), /ABBA order incomplete/);
  assert.equal(scoreSpeedBank(plan, [], { context }).passed, false);
  assert.match(scoreSpeedBank(plan, attempts(plan), { context, stopped: 'ENGINE_BUILD_CHANGED' }).reasons.join('\n'), /bank stopped/);
});

test('commit and engine updates end the bank, and resume cannot change its fixed plan', () => {
  const bank = { context, commit: SOURCE.sleightCommit, plan: turnPlan({ runs: 2 }) };
  assert.doesNotThrow(() => checkBankIdentity(bank, { engine: ENGINE, source: SOURCE }));
  for (const engine of [{ ...ENGINE, version: 'next' }, { ...ENGINE, build: 'next' }, {}])
    assert.throws(() => checkBankIdentity(bank, { engine, source: SOURCE }), /ENGINE_BUILD_CHANGED/);
  for (const source of [{ ...SOURCE, sleightDirty: true }, { ...SOURCE, sleightCommit: 'next' }])
    assert.throws(() => checkBankIdentity(bank, { engine: ENGINE, source }), /SOURCE_CHANGED/);
  assert.doesNotThrow(() => checkResumeBank(bank, turnPlan({ runs: 2, noncePrefix: 'new-session' })));
  for (const plan of [turnPlan({ runs: 3 }), turnPlan({ tasks: CLAIM_TASKS, runs: 2 }), [...bank.plan].reverse()])
    assert.throws(() => checkResumeBank(bank, plan), /RESUME_PLAN_CHANGED/);
});

test('bank checks event model IDs and both engine endpoints without launching a model', () => {
  const bank = { context };
  const record = () => ({ result: { engine: { changed: false, start: { version: ENGINE.version, chatgptBuild: ENGINE.build },
    end: { version: ENGINE.version, chatgptBuild: ENGINE.build } }, model: 'claude-haiku-5-5', effort: 'high',
    armMetadata: { sleight: { claudeVersion: '2.1.289' } }, results: [{ models: ['claude-haiku-5-5'] }] } });
  assert.doesNotThrow(() => checkBankAttempt(record(), bank));
  for (const [change, refusal] of [
    [row => { row.result.engine.changed = true; }, /ENGINE_BUILD_CHANGED/],
    [row => { row.result.engine.end.chatgptBuild = 'next'; }, /ENGINE_BUILD_CHANGED/],
    [row => { row.result.armMetadata.sleight.claudeVersion = 'next'; }, /CLAUDE_VERSION_CHANGED/],
    [row => { row.result.results[0].models = ['different']; }, /MODEL_UNVERIFIED/],
    [row => { row.result.results[0].models = []; }, /MODEL_UNVERIFIED/],
  ]) { const row = record(); change(row); assert.throws(() => checkBankAttempt(row, bank), refusal); }
});
