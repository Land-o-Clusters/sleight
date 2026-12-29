// Headless replay of the recorded tool call through the real relay and client.
// The desktop boundary is synthetic. It never starts a native helper or app.
// ggconvD (E1): Glide's same-window text move is one native gxw1-text-move
// request in "same" mode. drag.js and its osascript child never run for Glide,
// on success, on a native refusal or on a native failure. The native move's
// own behavior (edit order, spacing, formatting, secure fields, Shift settle)
// is covered by tests/ggconvd-text-move.test.mjs and the GXW1 fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

// Reintroduce the exact gsp4d regression, so the same recorded-call assertion
// must fail against its blanket string-endpoint refusal.
const hook = process.env.GSP4E_MUTANT !== 'text-refusal' ? undefined : registerHooks({ load(url, context, next) {
  const loaded = next(url, context);
  return url.endsWith('/mac-driver/number-drag.mjs') ? { ...loaded,
    source: execFileSync('/usr/bin/git', ['show', '757f73cfd:plugins/sleight/lib/mac-driver/number-drag.mjs'],
      { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' }) + '\nexport const glideTextDrag = () => false;' } : loaded;
} });
const { parityRuntime, plain } = await import('./fixtures/gpm7-runtime.mjs');
hook?.deregister();
const { resumeHelpers } = await import('../plugins/sleight/lib/launch.mjs');
const recording = JSON.parse(readFileSync(new URL('./fixtures/gsp4e-text-drag.json', import.meta.url)));

const verified = { ok: true, path: 'accessibility', windowId: '11', textChanged: true, spaceInserted: true, deliveryVerified: true };
async function textRuntime(t, { native = () => verified } = {}) {
  resumeHelpers();
  const scripts = [], moves = [], executor = [];
  const f = await parityRuntime(t, {
    nativeRequest: async (method, params) => {
      if (method === 'health') return { inputWitness: { state: 'listening' } };
      if (method === 'localTool' && params.args?.[0] === 'gxw1-text-move') {
        moves.push(structuredClone(params.args[1]));
        return native(params.args[1]);
      }
      return undefined;
    },
    localToolOptions: {
      dragExecutor: () => { executor.push('drag'); throw Error('Glide never starts the drag executor'); },
      runLocal: script => { scripts.push(script); throw Error(`Glide never runs ${script} for a text move`); },
    } });
  f.patch({ windowId: '11', pid: 7, processStart: '7:100', title: '11.txt',
    bounds: { x: 100, y: 100, width: 600, height: 400 } });
  const acquired = await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  return { ...f, acquired, scripts, moves, executor };
}
function noScript(f) {
  assert.deepEqual(f.scripts, [], 'no local script');
  assert.deepEqual(f.executor, [], 'no drag executor');
  assert.equal(f.calls.some(row => row.method === 'drag' || /paste|clipboard/i.test(row.method)), false);
}

// strip3 (D157) deleted the D109 same-window refusal: the recorded call is one native move again.
test('GSP4E recorded textedit-drag call is one native same-window move', { skip: replWorkerSkip }, async t => {
  const f = await textRuntime(t);
  assert.equal(f.acquired.result.isError, false, plain(f.acquired.result));
  assert.equal(recording.toolUseId, 'toolu_01QvRK1EqRbPatZtCyYfphmV');
  const result = await f.call('drag', recording.input);
  assert.notEqual(result.result.isError, true, plain(result.result));
  assert.equal(f.moves.length, 1);
  const [move] = f.moves;
  assert.equal(move.mode, 'same'); assert.equal(move.line, 1);
  assert.equal(move.source.windowId, '11'); assert.equal(move.source.processStart, '7:100');
  assert.equal(move.destination, undefined); assert.equal(move.destinationLease, undefined);
  assert.equal(typeof move.sourceLease?.token, 'string');
  noScript(f);
});

for (const [label, native, cause] of [
  ['native refusal', () => ({ ok: false, code: 'TARGET_CHANGED', path: 'accessibility', windowId: '11', edits: 0,
    textChanged: false, deliveryVerified: false, error: 'TARGET_CHANGED: the text move did not complete. Nothing was changed.' }), /TARGET_CHANGED/],
  ['partial native move', () => ({ ok: false, code: 'USER_STOPPED', path: 'accessibility', windowId: '11', edits: 1,
    textChanged: true, deliveryVerified: false, error: 'USER_STOPPED: the text move stopped after 1 of 2 edits. Press Cmd+Z in that window, then read it again before continuing.' }), /Cmd\+Z/],
  ['secure field', () => ({ ok: false, code: 'SECURE_FIELD', path: 'accessibility', windowId: '11', edits: 0,
    textChanged: false, deliveryVerified: false, error: 'SECURE_FIELD: the text move did not complete. Nothing was changed.' }), /SECURE_FIELD/],
  ['native failure', () => { throw Object.assign(Error('helper failed'), { code: 'ACTION_UNCONFIRMED' }); }, /DRIVER_IO|ACTION_UNCONFIRMED/],
]) test(`GSP4E ${label} is reported without a script or pointer fallback`, { skip: replWorkerSkip }, async t => {
  const f = await textRuntime(t, { native });
  const result = await f.call('drag', recording.input);
  assert.equal(result.result.isError, true, plain(result.result));
  assert.match(plain(result.result), cause);
  assert.equal(f.moves.length, 1, 'one native request, never retried by another path');
  noScript(f);
});

test('GSP4E a restarted helper preserves only the failed drag receipt', async () => {
  const { createMacSafety } = await import('../plugins/sleight/lib/mac-safety.mjs');
  const driver = { helperGeneration: 1, request: async () => ({ windows: [] }) };
  const safety = createMacSafety({ driver, ancestry: () => [], lease: { close() {} } });
  const move = (receipt, current) => safety.withLocalApproval('TextEdit', async decide => {
    assert.equal(await decide(async () => true), true);
    driver.helperGeneration++;
    return receipt;
  }, current);
  const failed = { isError: true, _sleightDragFailure: { code: 'DRIVER_IO', delivery: 'unknown' } };
  assert.equal(await move(failed), failed);
  await assert.rejects(move({ isError: false, content: [] }), { code: 'REPL_CELL_ENDED' });
  const prior = driver.helperGeneration;
  const stop = Object.assign(Error('USER_STOPPED'), { code: 'USER_STOPPED' });
  await assert.rejects(move(failed, () => {
    if (driver.helperGeneration !== prior) throw stop;
  }), error => error === stop);
});

test('GSP4E changed retained window refuses before the native move', { skip: replWorkerSkip }, async t => {
  const f = await textRuntime(t);
  f.patch({ title: 'Replaced window' });
  const result = await f.call('drag', recording.input);
  assert.equal(result.result.isError, true, plain(result.result));
  assert.match(plain(result.result), /IDENTITY_CHANGED|changed|differs/i);
  assert.deepEqual(f.moves, []); noScript(f);
});

test('GSP4E drag.js refuses its Glide mode outright', () => {
  const source = readFileSync(new URL('../plugins/sleight/lib/drag.js', import.meta.url), 'utf8');
  const guard = "if (accessibilityOnly) throw new Error('Glide text moves run in the native helper; drag.js sends no Glide input');";
  assert.equal(source.split(guard).length, 2, 'one Glide refusal in drag.js');
});

for (const [patch, code, shape] of [
  [{ from: 1 }, 'ACTION_UNSUPPORTED', 'mixed text/points'],
  [{ to: 1 }, 'ACTION_UNSUPPORTED', 'mixed text/points'],
  [{ from: [1, 2] }, 'ACTION_UNSUPPORTED', 'mixed text/points'],
  [{ to: [1, 2] }, 'ACTION_UNSUPPORTED', 'mixed text/points'],
  [{ from: 'alpha.txt', to: 'Archive' }, 'ACTION_UNSUPPORTED', 'text/file endpoints'],
  [{ holdMs: 500 }, 'ACTION_UNSUPPORTED', 'option holdMs'],
  [{ steps: 25 }, 'ACTION_UNSUPPORTED', 'option steps'],
  [{ windowId: 1.5 }, 'INVALID_PARAMS', 'windowId: positive safe integer'],
  [{ from: Number.MAX_SAFE_INTEGER + 1, to: 1 }, 'INVALID_PARAMS', 'use two numbers or points'],
]) test(`GSP4E refusal names shape ${JSON.stringify(patch)}`, async t => {
  const f = await textRuntime(t);
  const result = await f.call('drag', { ...recording.input, ...patch });
  assert.equal(plain(result.result), `Input lease: ${code}: ${shape}.`);
  assert.deepEqual(f.moves, []); noScript(f);
});
