import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { ringPlan, ringDryRun, RING_RULE, scoreRingAB, ringMarkdown, makeHandConfig, handEvidence, trialEvidence, runRingAB, ringSourceDigest } from '../bench/hand/glide-ab.mjs';
import { RING_TASKS, loadHandBench, handBenchDescriptor } from '../bench/hand/glide-ab-config.mjs';
import { privateHandOptions } from '../bench/hand/glide-ab-server.mjs';
import { parseArgs, attemptName, TASK_NEEDS } from '../scripts/glf5-turn-count.mjs';
import { proofCommand } from '../scripts/glc1-runtime-proof.mjs';
import { startStatePlan } from '../bench/glf5-start-state.mjs';
import { runtimeBuild } from '../bench/runtime-arm.mjs';

const temp = t => registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'sleight-ring-ab-test-'))));
const conditions = task => ({ suite: 'world', arm: 'sleight', task, runs: 1, auth: 'login', ownerAway: true });
const passing = (ring = 10, off = 10) => ringPlan().map(row => ({ ...row, passed: true, verified: true, seconds: row.cursorArm === 'ring' ? ring : off }));
test('fixed plan has 30 trials with unique paths, Glide and ABBA order per task', () => {
  const plan = ringPlan();
  assert.equal(plan.length, 30); assert.equal(new Set(plan.map(attemptName)).size, 30);
  for (const task of RING_TASKS) {
    const rows = plan.filter(row => row.task === task);
    assert.deepEqual(rows.map(row => row.cursorArm), ['ring', 'off', 'off', 'ring', 'ring', 'off', 'off', 'ring', 'ring', 'off']);
    assert.ok(rows.every(row => row.runtime === 'own'));
    assert.deepEqual(TASK_NEEDS[task].closed, [task === 'calculator-menu' ? 'Calculator' : 'TextEdit']);
    assert.equal(startStatePlan(task).frontmostBundleId, 'com.apple.finder');
  }
  assert.equal(RING_RULE.maxMedianSlowdownPercent, 20); assert.equal(RING_RULE.maxLostPasses, 0);
});
test('ring CLI rejects plan drift and reuses the existing proof command', () => {
  const options = parseArgs(['--ring-ab', '--dry-run']); assert.equal(options.ringAB, true);
  for (const args of [['--runs', '3'], ['--tasks', 'textedit-drag'], ['--runtimes', 'engine'], ['--start-state', 'front'], ['--suite', 'native']])
    assert.throws(() => parseArgs(['--ring-ab', '--dry-run', ...args]), /RING_AB_FIXED_PLAN/);
  const plan = ringDryRun(); assert.equal(plan.plan.length, 30);
  assert.deepEqual(plan.rule, RING_RULE);
  const handConfig = join(tmpdir(), 'config.json');
  const command = proofCommand({ ...ringPlan()[0], handConfig }, { env: {} });
  assert.equal(command.env.SLEIGHT_RUNTIME, 'own'); assert.equal(command.env.SLEIGHT_BENCH_HAND, '1');
  assert.equal(command.args[0].endsWith('bench/run.mjs'), true);
  assert.ok(command.args.includes('claude-haiku-5-5')); assert.ok(command.args.includes('high'));
  assert.deepEqual(command.args.slice(-2), ['--hand-config', handConfig]);
});
test('settings for each arm stay private and pass through the real setting reader', t => {
  const bank = temp(t), paths = [];
  for (const row of ringPlan()) {
    const path = makeHandConfig(bank, row); paths.push(path);
    const config = loadHandBench(path, conditions(row.task));
    const policy = privateHandOptions(config), setting = policy.setting();
    assert.equal(setting.enabled, row.cursorArm === 'ring'); assert.equal(setting.reason, 'user');
    assert.equal(setting.style, 'ring'); assert.equal(setting.capture, 'hidden');
    assert.equal(handBenchDescriptor(config, '/checkout').args[0], '/checkout/bench/hand/glide-ab-server.mjs');
    assert.throws(() => loadHandBench(path, { ...conditions(row.task), runs: 2 }), /REQUIRES/);
    chmodSync(path, 0o644); assert.throws(() => loadHandBench(path, conditions(row.task)), /INVALID/); chmodSync(path, 0o600);
  }
  assert.equal(new Set(paths.map(dirname)).size, 30);
});
test('temporary hand config still refuses file links, parent links and mismatched arm settings paths', t => {
  const bank = temp(t), row = ringPlan()[0], path = makeHandConfig(bank, row);
  const fileLink = join(bank, 'linked.json'), parentLink = join(bank, 'linked-parent');
  symlinkSync(path, fileLink); symlinkSync(dirname(path), parentLink);
  for (const linked of [fileLink, join(parentLink, 'bench-config.json')])
    assert.throws(() => loadHandBench(linked, conditions(row.task)), /HAND_BENCH_CONFIG_INVALID/);
  const config = JSON.parse(readFileSync(path, 'utf8'));
  for (const change of [{ schema: 'wrong' }, { cursorArm: 'glove' }, { hand: join(bank, 'hand.json') }]) {
    writeFileSync(path, JSON.stringify({ ...config, ...change }));
    assert.throws(() => loadHandBench(path, conditions(row.task)), /HAND_BENCH_CONFIG_INVALID/);
  }
});
test('pass rule accepts exactly 20%, rejects a slower task and any lost pass', () => {
  assert.equal(scoreRingAB(ringPlan(), passing(12, 10)).passed, true);
  assert.equal(scoreRingAB(ringPlan(), passing(12.001, 10)).passed, false);
  const rows = passing(); rows[0].passed = false;
  assert.equal(scoreRingAB(ringPlan(), rows).passed, false);
  rows[1].passed = false; assert.equal(scoreRingAB(ringPlan(), rows).passed, true);
  const score = scoreRingAB(ringPlan(), rows); assert.deepEqual(score.tasks[0].ring.range, [10, 10]);
  assert.match(ringMarkdown(score), /Ring median s/); assert.match(ringMarkdown(score), /Off range s/);
});
test('bank refuses missing, duplicate and unverified trials, all-failed tasks and safety stops', () => {
  for (const change of [rows => rows.pop(), rows => rows.push(rows[0]), rows => { rows[0].verified = false; },
    rows => { rows[0].seconds = NaN; }, rows => rows.forEach(row => { row.passed = false; })]) {
    const rows = passing(); change(rows); assert.equal(scoreRingAB(ringPlan(), rows).passed, false);
  }
  assert.equal(scoreRingAB(ringPlan(), passing(), { stopped: 'PERMISSION_PROMPT' }).passed, false);
});
test('host evidence requires settings, collection and real ring act traffic', t => {
  const root = temp(t), servers = join(root, 'servers'); mkdirSync(servers);
  const receipt = { setting: { enabled: true, style: 'ring', capture: 'hidden' }, frames: 1,
    collected: true, hosts: [{ collected: true, code: 0 }], starts: [{ cursorStyle: 'ring', capture: 'hidden' }] };
  const save = value => writeFileSync(join(servers, '123.json'), JSON.stringify(value));
  save(receipt); assert.equal(handEvidence(root, 'ring').verified, true);
  for (const changes of [{ frames: 0 }, { collected: false }, { hosts: [{ collected: false }] }, { starts: [{ cursorStyle: 'glove' }] }]) {
    save({ ...receipt, ...changes }); assert.equal(handEvidence(root, 'ring').verified, false);
  }
  save({ ...receipt, frames: 0, setting: { ...receipt.setting, enabled: false } });
  assert.equal(handEvidence(root, 'off').verified, true);
});
test('trial admission uses world result fields and requires model, load, build and start state', () => {
  // World result schema: glf5-turn-count summarizeAttempt and glide-preflight.glideBuildCheck.
  // These fixtures describe receipts, not Accessibility windows or trees.
  const record = { ...ringPlan()[0], code: 0,
    startState: { mode: 'background', beforeTask: { frontmostBundleId: 'com.apple.finder' }, firstToolCall: { frontmostBundleId: 'com.apple.finder' } },
    result: { auth: 'login', model: RING_RULE.model, effort: 'high', ghostHand: 'on', results: [{
      task: RING_TASKS[0], sleightCommit: 'abc', sleightDirty: false, runtimeReceiptStatus: { status: 'verified' }, glideBuildCheck: { status: 'match' },
      passed: true, seconds: 10, models: [RING_RULE.model], loadStart: [1, 1, 1], loadEnd: [2, 2, 2], loadCores: 8 }] } };
  const hand = { verified: true };
  assert.equal(trialEvidence(record, hand, 'abc').verified, true);
  for (const changes of [{ models: [] }, { runtimeReceiptStatus: { status: 'unverified' } }, { loadEnd: null }, { glideBuildCheck: { status: 'unverified' } }, { seconds: -1 }]) {
    const bad = structuredClone(record); Object.assign(bad.result.results[0], changes);
    assert.equal(trialEvidence(bad, hand, 'abc').verified, false);
  }
  assert.equal(trialEvidence(record, { verified: false }, 'abc').verified, false);
});
test('dry-run performs no source read, preflight, compile or live action', async t => {
  const out = join(temp(t), 'unused');
  const old = console.log; let output;
  console.log = text => { output = text; };
  try { await runRingAB({ dryRun: true, out }, new Proxy({}, { get() { assert.fail('dry-run accessed live dependency'); } })); }
  finally { console.log = old; }
  assert.equal(JSON.parse(output).plan.length, 30); assert.equal(existsSync(out), false);
});

test('scoring uses the stored slowdown and lost-pass limits', () => {
  const rows = passing(11, 10);
  assert.equal(scoreRingAB(ringPlan(), rows, { rule: { ...RING_RULE, maxMedianSlowdownPercent: 5 } }).passed, false);
  rows[0].passed = false;
  assert.equal(scoreRingAB(ringPlan(), rows, { rule: { ...RING_RULE, maxLostPasses: 1 } }).passed, true);
  const shortPlan = ringPlan().filter(row => row.run <= 4);
  assert.equal(scoreRingAB(shortPlan, passing().filter(row => row.run <= 4), {
    rule: { ...RING_RULE, runsPerSide: 4 } }).passed, true);
});

test('summarize refuses rule, commit, source digest, dirty source and build drift after trial one', async t => {
  const out = temp(t), path = join(out, 'ring-bank.json');
  const bank = { rule: RING_RULE, commit: 'pinned', sourceSha256: ringSourceDigest(),
    build: runtimeBuild(new URL('../', import.meta.url).pathname, 'own'), plan: ringPlan(), trials: passing().slice(0, 1) };
  const deps = { sourceIdentity: () => ({ sleightCommit: 'pinned', sleightDirty: false }) };
  const old = console.log; const output = []; console.log = value => output.push(value);
  try {
    for (const change of [
      { rule: { ...RING_RULE, maxMedianSlowdownPercent: 21 } },
      { rule: { ...RING_RULE, runsPerSide: 4 } }, { commit: 'different' },
      { sourceSha256: 'b'.repeat(64) }, { sourceSha256: undefined }, { build: { kind: 'own', sourceSha256: 'stale' } },
    ]) {
      writeFileSync(path, JSON.stringify({ ...bank, ...change }));
      await assert.rejects(runRingAB({ summarize: out }, deps), /RING_AB_IDENTITY_CHANGED/);
    }
    writeFileSync(path, JSON.stringify(bank));
    await assert.rejects(runRingAB({ summarize: out }, { ...deps,
      sourceIdentity: () => ({ sleightCommit: 'pinned', sleightDirty: true }) }), /CLEAN_COMMIT_REQUIRED/);
    assert.equal(output.length, 0);
    await runRingAB({ summarize: out }, deps);
    assert.match(output[0], /incomplete or fail/);
  } finally { console.log = old; }
});

test('bank pins its rule and source digest before trial one and refuses a later rule edit on resume', async t => {
  const temporaryRoot = temp(t), out = join(temporaryRoot, 'bank'), bankFile = join(out, 'ring-bank.json');
  let preflights = 0;
  const deps = { temporaryRoot, sourceIdentity: () => ({ sleightCommit: 'pinned', sleightDirty: false }),
    preflight: async () => { preflights++; throw Error('FIXTURE_STOP_BEFORE_LIVE'); } };
  await assert.rejects(runRingAB({ out }, deps), /FIXTURE_STOP_BEFORE_LIVE/);
  const bank = JSON.parse(readFileSync(bankFile, 'utf8'));
  registerTemp(t, bank.privateRoot);
  assert.deepEqual(bank.rule, RING_RULE);
  assert.equal(bank.sourceSha256, ringSourceDigest());
  assert.match(bank.sourceSha256, /^[a-f0-9]{64}$/);
  bank.trials = passing().slice(0, 1);
  bank.rule.maxMedianSlowdownPercent = 21;
  writeFileSync(bankFile, JSON.stringify(bank));
  await assert.rejects(runRingAB({ out, resume: true }, deps), /RING_AB_IDENTITY_CHANGED/);
  await assert.rejects(runRingAB({ summarize: out }, deps), /RING_AB_IDENTITY_CHANGED/);
  assert.equal(preflights, 1);
});
