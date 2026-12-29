import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runLiveStage } from '../bench/hand/stage-live.mjs';
import { readStagePartial } from '../bench/hand/stage-progress.mjs';
import { stops, collect, brokenModule, liveFake } from './fixtures/stage-resume.mjs';

test('CHR3 a display cover stops the cost probe before any unit, a transient one can clear', async t => {
  for (const persistent of [true, false]) {
    const f = liveFake(t), { snapshot } = f.probe;
    const bounds = { x: 0, y: 0, width: 1512, height: 982 };
    snapshot.backdrop.bounds = { ...bounds, y: 33, height: 949 };
    snapshot.windowServerPid = 610;
    snapshot.windows.unshift(
      { id: 2, owner: 'Window Server', layer: 2147483630, alpha: 1, pid: 610, bounds: { x: 1011, y: 627, width: 28, height: 40 } },
      { id: 22, owner: 'Notification Center', layer: 23, alpha: 1, pid: 1081, bounds });
    let waited = 0;
    f.runtime.pause = async ms => {
      waited += ms;
      assert.ok(waited <= 30000);
      if (!persistent) snapshot.windows.splice(1, 1);
    };
    if (persistent) {
      await assert.rejects(f.run(), /preflight.*Notification Center.*window 22/);
      assert.equal(f.events.includes('collect'), false);
      assert.deepEqual(f.outputFiles(), []);
    } else {
      await f.run();
      assert.ok(f.events.indexOf('collect') > f.events.indexOf('probe-close'));
    }
    assert.ok(waited > 0);
    assert.equal(f.events.filter(e => e === 'probe-close').length, 1);
    assert.equal(f.events.filter(e => e === 'unlock').length, 1);
  }
});

test('CHR3 the preflight honors a hold during the wait and never retries malformed observations', async t => {
  const f = liveFake(t);
  f.probe.snapshot.windows.unshift({ id: 22, pid: 1081, layer: 23, alpha: 1, bounds: f.probe.snapshot.backdrop.bounds });
  let held = false;
  f.runtime.isHeld = () => held;
  f.runtime.pause = async () => { held = true; };
  await assert.rejects(f.run(), /quiet window ended/);
  assert.equal(f.events.includes('collect'), false);
  assert.ok(f.events.includes('probe-close'));
  const invalid = liveFake(t);
  invalid.probe.snapshot.windows.length = 0;
  invalid.runtime.pause = async () => assert.fail('invalid metadata is not a transient cover');
  await assert.rejects(invalid.run(), /preflight.*invalid window list/);
  assert.equal(invalid.events.includes('collect'), false);
  assert.ok(invalid.events.includes('unlock'));
});

async function assertExistingRefusal(t, runner = runLiveStage) {
  for (const file of ['stage-cost.partial.json', 'stage-cost.json']) {
    const next = liveFake(t); writeFileSync(join(next.out, file), '{}');
    await assert.rejects(next.run(runner), /already contains evidence.*--resume/);
    assert.deepEqual(next.events, []);
    assert.equal(readFileSync(join(next.out, file), 'utf8'), '{}');
  }
}
test('CHV2Q runLiveStage refuses existing evidence without resume before acquiring a lock', t => assertExistingRefusal(t));
test('CHV2Q existing-evidence assertion rejects the overwrite variant', async t => {
  const broken = await brokenModule(t, source => source.replace('if (!opts.resume && (existsSync(', 'if (false && (existsSync('));
  await assert.rejects(assertExistingRefusal(t, broken.runLiveStage), { name: 'AssertionError' });
});

async function assertLiveSignals(t, runner = runLiveStage) {
  for (const [signalName, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
    const next = liveFake(t, { signalName });
    await assert.rejects(next.run(runner), new RegExp(signalName));
    const saved = readStagePartial(next.out);
    assert.match(saved.error, new RegExp(signalName));
    assert.equal(next.exitCode, code);
    assert.ok(next.controller.signal.aborted);
    assert.ok(next.events.indexOf('abort') < next.events.indexOf('guard-close'));
    assert.ok(next.events.indexOf('guard-close') < next.events.indexOf('unlock'));
    assert.equal(next.events.filter(event => event === 'unlock').length, 1);
    assert.ok(['SIGINT', 'SIGTERM', 'SIGHUP'].every(name => next.signals.listenerCount(name) === 0));
  }
}
test('CHV2Q runLiveStage signal handlers abort, checkpoint, clean up and preserve the exit code', t => assertLiveSignals(t));
test('CHV2Q signal assertion rejects a handler that ignores the interrupt', async t => {
  const broken = await brokenModule(t, source => source.replace('guard.abort(Error(`stage run interrupted by ${name}`));', '/* broken: ignore the signal */'));
  await assert.rejects(assertLiveSignals(t, broken.runLiveStage), { name: 'AssertionError' });
});

async function assertLivePreconditions(t, runner = runLiveStage) {
  const parentSignal = new AbortController(), parent = liveFake(t, { parentSignal });
  await assert.rejects(parent.run(runner), /offline parent stopped/);
  assert.ok(parent.controller.signal.aborted); assert.equal(parent.exitCode, undefined);
  for (const [opts, refusal] of [[{ held: true }, /sleight-hold exists/], [{ priorityError: true }, /nice 0 required/],
    [{ earlyExit: true }, /sleep assertion exited/]]) {
    const next = liveFake(t, opts); await assert.rejects(next.run(runner), refusal);
    if (opts.held) assert.ok(!next.events.includes('lock'));
    if (opts.priorityError) assert.ok(!next.events.includes('build'));
  }
}
test('CHV2Q runLiveStage parent abort and precondition failures never use real host dependencies', t => assertLivePreconditions(t));
test('CHV2Q precondition assertion rejects a variant ignoring the parent abort', async t => {
  const broken = await brokenModule(t, source => source.replace(
    "const parentAbort = () => guard.abort(signal.reason ?? Error('stage parent interrupted'));",
    'const parentAbort = () => {};'));
  await assert.rejects(assertLivePreconditions(t, broken.runLiveStage), { name: 'AssertionError' });
});
