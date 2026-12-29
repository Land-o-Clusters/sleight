import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { startStatePlan, startStateSession, startStateHookArgs, startStateConfig, captureFirstTool, validateState, buildStartStateHelper, nativeStateCall, FINDER } from '../bench/glf5-start-state.mjs';

const bank = t => { const dir = mkdtempSync(join(tmpdir(), 'glf5-state-test-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const state = (plan, running = false, front = FINDER) => ({ at: 1, frontmostBundleId: front, finderFixtureWindowCount: 0,
  targets: plan.bundles.map(bundle => ({ bundle, running: bundle === FINDER || running, windowCount: running ? 1 : 0 })) });
test('all nine tasks have a fixed background and front plan, including both apps in the cross-app task', () => {
  for (const task of ['calculator-click', 'calculator-menu', 'textedit-save', 'textedit-drag', 'finder-move', 'preview-read', 'textedit-calculator', 'word-edit', 'excel-edit']) {
    const background = startStatePlan(task), front = startStatePlan(task, 'front');
    assert.equal(background.frontmostBundleId, FINDER);
    assert.equal(front.frontmostBundleId, front.targetBundleId);
    assert.ok(background.actions.every(action => action.action !== 'launch'));
    assert.ok(front.actions.every(action => action.action !== 'quit' || action.bundle !== FINDER));
    assert.ok(front.actions.some(action => action.action === 'launch') || task === 'finder-move');
  }
  assert.equal(startStatePlan('textedit-calculator').actions.filter(action => action.action === 'quit').length, 2);
  assert.throws(() => startStatePlan('unknown'), /TASK_UNKNOWN/);
  assert.throws(() => startStatePlan('word-edit', 'random'), /START_STATE_INVALID/);
  assert.equal(startStateConfig({}), undefined);
});
test('state validation refuses wrong focus, missing targets, stale Finder fixtures and an incomplete cold reset', () => {
  const plan = startStatePlan('word-edit');
  assert.equal(validateState(state(plan), plan, { reset: true }).targetRunning, false);
  for (const broken of [{ ...state(plan), frontmostBundleId: plan.targetBundleId }, { ...state(plan), targets: [] },
    { ...state(plan), finderFixtureWindowCount: 1 }, state(plan, true)])
    assert.throws(() => validateState(broken, plan, { reset: true }), /UNVERIFIED/);
});
test('background resets cold, re-pins Finder after setup, then records actual first-tool focus without rewriting the reset', async t => {
  const dir = bank(t), config = { dir, receipt: join(dir, 'state.json'), task: 'textedit-calculator', mode: 'background' };
  const plan = startStatePlan(config.task), commands = [];
  let current = state(plan);
  const session = startStateSession(config, { call: async request => {
    commands.push(request);
    if (request.action === 'snapshot') return structuredClone(current);
    if (request.action === 'quit') current.targets.find(item => item.bundle === request.bundle).running = false;
    if (request.action === 'quit') current.targets.find(item => item.bundle === request.bundle).windowCount = 0;
    if (request.action === 'activate') current.frontmostBundleId = request.bundle;
    return { ok: true };
  } });
  await session.beforeTask();
  current = state(plan, true, plan.targetBundleId); // Fixture setup launches its apps.
  await session.beforeDrive();
  current.frontmostBundleId = 'org.fixture.unexpected';
  await session.firstToolCall(); await session.firstToolCall();
  const saved = JSON.parse(readFileSync(config.receipt));
  assert.deepEqual([saved.beforeTask.frontmostBundleId, saved.beforeTask.targetRunning, saved.beforeTask.targetWindowCount], [FINDER, false, 0]);
  assert.deepEqual([saved.firstToolCall.frontmostBundleId, saved.firstToolCall.targetRunning, saved.firstToolCall.targetWindowCount], ['org.fixture.unexpected', true, 1]);
  assert.equal(commands.filter(request => request.action === 'quit').length, 0);
  assert.equal(commands.filter(request => request.action === 'snapshot').length, 4, 'first tool sampled exactly once');
  mkdirSync(join(dir, 'first-tool.lock'));
  current = state(plan);
  await session.beforeTask();
  assert.equal(existsSync(join(dir, 'first-tool.lock')), false, 'a confirmed hold retry arms a fresh first-tool sample');
  assert.equal(JSON.parse(readFileSync(config.receipt)).firstToolCall, undefined);
});
test('front mode keeps setup cold and records the launched fixture at the drive boundary without reopening it', async t => {
  const dir = bank(t), config = { dir, receipt: join(dir, 'state.json'), task: 'word-edit', mode: 'front' };
  const plan = startStatePlan(config.task), commands = [];
  let current = state(plan);
  const session = startStateSession(config, { call: async request => {
    commands.push(request); if (request.action === 'snapshot') return structuredClone(current);
    if (request.action === 'activate') current.frontmostBundleId = request.bundle;
    return { ok: true };
  } });
  await session.beforeTask(); current = state(plan, true); await session.beforeDrive(); await session.firstToolCall();
  const saved = JSON.parse(readFileSync(config.receipt));
  assert.equal(saved.beforeSetup.targetRunning, false);
  assert.equal(saved.beforeTask.frontmostBundleId, plan.targetBundleId); assert.equal(saved.beforeTask.targetRunning, true);
  assert.equal(saved.firstToolCall.frontmostBundleId, plan.targetBundleId);
  assert.equal(commands.some(command => command.action === 'launch'), false);
});
test('a stale fixture or application dialog stops before Quit or activation', async t => {
  for (const flags of [{ targetDialog: true }, { finderFixtureWindowCount: 1 }]) {
    const dir = bank(t), requests = [];
    const session = startStateSession({ dir, receipt: join(dir, 'state.json'), task: 'word-edit' }, { call: async request => {
      requests.push(request); return { ...state(startStatePlan('word-edit')), ...flags };
    } });
    await assert.rejects(session.beforeTask(), /FIXTURE_OR_DIALOG/);
    assert.deepEqual(requests.map(request => request.action), ['snapshot']);
  }
});
test('the real blocking hook preserves other hooks and samples once through its bounded native-client path', async t => {
  const dir = bank(t), plan = startStatePlan('word-edit'), settings = join(dir, 'settings.json'), binary = join(dir, "snapshot's helper");
  const count = join(dir, 'count');
  writeFileSync(binary, `#!${process.execPath}\nconst fs = require('node:fs'); fs.appendFileSync(${JSON.stringify(count)}, 'x'); console.log(${JSON.stringify(JSON.stringify(state(plan, true)))});\n`);
  chmodSync(binary, 0o700);
  writeFileSync(settings, JSON.stringify({ permissions: { deny: ['Bash'] }, hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [] }], Stop: [{ hooks: [] }] } }));
  const config = { dir, task: 'word-edit', mode: 'background', binary, receipt: join(dir, 'state.json') };
  writeFileSync(config.receipt, JSON.stringify({ mode: 'background', beforeTask: { targetRunning: false } }));
  const args = startStateHookArgs(['--settings', settings, '-p', 'fixture'], config);
  const hooked = JSON.parse(readFileSync(args[1]));
  assert.deepEqual(hooked.permissions, { deny: ['Bash'] }); assert.equal(hooked.hooks.Stop.length, 1);
  assert.equal(hooked.hooks.PreToolUse.length, 2);
  const command = hooked.hooks.PreToolUse[1].hooks[0].command;
  for (let i = 0; i < 2; i++) {
    const result = spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
    assert.equal(result.status, 0, result.stderr);
  }
  assert.equal(readFileSync(count, 'utf8'), 'x');
  assert.equal(JSON.parse(readFileSync(config.receipt)).firstToolCall.targetWindowCount, 1);
  writeFileSync(config.receipt, JSON.stringify({ mode: 'background' }));
  await assert.rejects(captureFirstTool(config, { timeoutMs: 1 }), /FIRST_TOOL_UNVERIFIED/);
  const pending = captureFirstTool(config, { timeoutMs: 1000 });
  setTimeout(() => writeFileSync(config.receipt, JSON.stringify({ firstToolCall: { targetRunning: true } })), 30);
  await pending; // A concurrent first tool waits for the existing capture without sampling again.
  assert.equal(readFileSync(count, 'utf8'), 'x');
});
test('compiler and native client fail closed on timeout, cancellation or uncollected children', async () => {
  for (const result of [{ groupClean: false, exit: { code: 0 } }, { groupClean: true, timedOut: true, exit: { code: 0 } },
    { groupClean: true, cancelled: true, exit: { code: 0 } }, { groupClean: true, exit: { code: 1 } }]) {
    await assert.rejects(buildStartStateHelper({ bank: '/fixture', run: async () => result }), /BUILD_FAILED/);
    await assert.rejects(nativeStateCall('/fixture', {}, { run: async () => result }), /START_STATE_FAILED/);
  }
});
test('native helper compiles and refuses invalid stdin-free requests without inspecting or opening apps', { skip: process.platform !== 'darwin' }, async t => {
  const dir = bank(t), binary = await buildStartStateHelper({ bank: dir });
  const selftest = spawnSync(binary, ['--selftest'], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
  assert.equal(selftest.status, 0, selftest.stderr); assert.deepEqual(JSON.parse(selftest.stdout), { passed: 6 });
  for (const request of ['invalid-json', JSON.stringify({ action: 'snapshot', bundles: ['invalid'] }), JSON.stringify({ action: 'invalid' }), JSON.stringify({ action: 'quit', bundle: 'com.microsoft.Word' })]) {
    const result = spawnSync(binary, [request], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Invalid/);
  }
});

test('running owner targets refuse by app name before any Quit, launch or focus change', async t => {
  for (const task of ['textedit-save', 'preview-read', 'word-edit', 'excel-edit', 'calculator-click']) {
    const dir = bank(t), plan = startStatePlan(task), requests = [];
    const session = startStateSession({ dir, task, receipt: join(dir, 'state.json') }, { call: async request => {
      requests.push(request); return state(plan, true);
    } });
    await assert.rejects(session.beforeTask(), /PRECONDITION_APP_RUNNING: (TextEdit|Preview|Microsoft Word|Microsoft Excel|Calculator)/);
    assert.deepEqual(requests.map(row => row.action), ['snapshot']);
  }
});
test('only recorded cold-launch fixture identities may quit, with saved documents and no Save sheet', async t => {
  const dir = bank(t), task = 'word-edit', plan = startStatePlan(task), requests = [];
  const identity = { bundle: plan.targetBundleId, pid: 101, processStartedAtMs: 1000 };
  let current = state(plan); current.targets[0].processes = [];
  const session = startStateSession({ dir, task, receipt: join(dir, 'state.json') }, { call: async request => {
    requests.push(request);
    if (request.action === 'snapshot') return structuredClone(current);
    if (request.action === 'quit') { current = state(plan); current.targets[0].processes = []; }
    return { ok: true };
  } });
  await session.beforeTask();
  const running = () => { current = state(plan, true); current.targets[0].processes = [{ ...identity, documentsSaved: true }]; };
  running(); await session.beforeDrive({ windowLeases: [{ ...identity, running: false, launched: true, setupCase: 'cold-launch' }] });
  current.targets[0].processes[0].documentsSaved = false;
  await assert.rejects(session.beforeTask(), /START_STATE_UNSAVED_DOCUMENTS: Microsoft Word/);
  assert.equal(requests.filter(row => row.action === 'quit').length, 0);
  current.targetDialog = true;
  await assert.rejects(session.beforeTask(), /START_STATE_SAVE_SHEET: Microsoft Word/);
  current.targetDialog = false; current.targets[0].processes[0].documentsSaved = true;
  await session.beforeTask();
  assert.deepEqual(requests.filter(row => row.action === 'quit'), [{ action: 'quit', ...identity }]);
  running(); current.targets[0].processes[0].processStartedAtMs = 2000;
  await assert.rejects(session.beforeTask(), /PRECONDITION_APP_RUNNING: Microsoft Word/);
  assert.equal(requests.filter(row => row.action === 'quit').length, 1, 'PID reuse grants no ownership');
});

test('cold-launch identity compares numeric start times within one millisecond, retaining PID and bundle guards', async t => {
  for (const delta of [-0.5, 0.5, -1, 1, 2, null]) {
    const dir = bank(t), task = 'word-edit', plan = startStatePlan(task);
    const identity = { bundle: plan.targetBundleId, pid: 101, processStartedAtMs: 1000 };
    let current = state(plan);
    const quits = [];
    const session = startStateSession({ dir, task, receipt: join(dir, 'state.json') }, { call: async request => {
      if (request.action === 'snapshot') return structuredClone(current);
      if (request.action === 'quit') { quits.push(request); current = state(plan); }
      return { ok: true };
    } });
    await session.beforeTask();
    current = state(plan, true);
    current.targets[0].processes = [{ ...identity, processStartedAtMs: delta === null ? null : 1000 + delta, documentsSaved: true }];
    await session.beforeDrive({ windowLeases: [{ ...identity, running: false, launched: true, setupCase: 'cold-launch' }] });
    if (delta !== null && Math.abs(delta) < 1) { await session.beforeTask(); assert.equal(quits.length, 1); }
    else { await assert.rejects(session.beforeTask(), /PRECONDITION_APP_RUNNING/); assert.equal(quits.length, 0); }
  }
});
