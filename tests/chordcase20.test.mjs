import assert from 'node:assert/strict';
import test from 'node:test';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { keyPlan, parseKeyChord } from '../plugins/sleight/lib/mac-driver/keys.mjs';

// Capture the real driver client's wire. No native event is posted.
async function keys(t) {
  const f = await parityRuntime(t, { nativeRequest(method, params, window) {
    if (method === 'pressKey' || method === 'typeText')
      return { window, delivery: 'sent-unverified', retry: 'read-first', personTookOver: false };
  } });
  return async code => {
    const start = f.calls.length;
    const { result } = await f.call('js', { code });
    assert.equal(result.isError, false, plain(result));
    return f.calls.slice(start).filter(row => ['pressKey', 'typeText'].includes(row.method)).map(row => row.params.args[0]);
  };
}

test('Command+Q reaches the driver as Command and q alone and the reference planner still refuses quit', { skip: replWorkerSkip }, async t => {
  const run = await keys(t);
  const sent = await run('const app = await cua.getApp("TextEdit"); await app.pressKey("Command+Q")');
  assert.deepEqual(sent, ['Command+q']);
  assert.deepEqual(parseKeyChord(sent[0]), { modifiers: ['meta'], key: 'q' });
  assert.throws(() => keyPlan(sent[0], new Map([['q', { keyCode: 12, modifiers: [] }]])), { code: 'ACTION_UNSUPPORTED' });
});

test('computed keys, batches and app.run agree on shortcut case and leave text alone', { skip: replWorkerSkip }, async t => {
  const run = await keys(t);
  const sent = await run('const app = await cua.getApp({windowId:"101"}); const key = "Command+T"; ' +
    'await app.pressKey(key); await app.pressKey("Shift+Command+T"); await app.pressKey("T"); await app.typeText("T")');
  const plan = await run('await app.run([{pressKey:"Command+S"}, {pressKey:"Command+W"}])');
  assert.deepEqual({ sent, plan }, { sent: ['Command+t', 'Shift+Command+t', 'T', 'T'], plan: ['Command+s', 'Command+w'] });
});
