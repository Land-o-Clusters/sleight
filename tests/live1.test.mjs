import test from 'node:test';
import assert from 'node:assert/strict';
import { createIntentVerbs } from '../plugins/sleight/lib/repl/intent-verbs.mjs';
import { keyedRuntime as parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

test('waitFor reads on the first matching change, preserving the predicate and the remaining budget', async () => {
  let now = 0;
  const waits = [];
  const tree = label => 'Window: "Fixture", App: Fixture.\n0 standard window Fixture\n\t1 button ' + label;
  const verbs = createIntentVerbs({
    read: async () => tree('Saving'),
    readAfterChange: async ms => {
      waits.push(ms);
      now += 12;
      return tree(waits.length === 1 ? 'Unrelated' : 'Saved');
    },
    sleep: async ms => { now += ms; }, now: () => now,
    handles: async rows => rows.map(number => ({ number, handle: 'saved' })),
    scope: (_, __, work) => work(), write() {}, rearm() {},
  });
  const found = await verbs.waitFor({ role: 'button', label: 'Saved' }, 90);
  assert.deepEqual(waits, [90, 78]);
  assert.equal(found.waitedMs, 24);
});

test('waitFor can observe 80 changes before a hit or a timeout and keeps the explicit read', { skip: replWorkerSkip }, async t => {
  let id = 0, polls = 0, hit = true;
  const f = await parityRuntime(t, {
    liveEnd() {},
    nativeRequest(method, params, window) {
      if (method !== 'getAXState') return;
      if (params.liveWaitMs !== undefined) polls++;
      const status = !polls ? 'Before' : hit && polls > 80 ? 'Complete' : 'Progress ' + polls;
      return { window, text: 'Window: "Draft", App: TextEdit.\n0 standard window Draft\n\t1 text ' + status, readId: ++id, truncated: false };
    },
  });
  const js = async code => (await f.call('js', { code })).result;
  await js('let app = await cua.getApp("TextEdit");');
  const result = await js('const before = await app.getAXState({disableDiffing:true}); await app.waitFor("Complete",20000); ' +
    'nodeRepl.write("explicit=" + before.includes("1 text Before"));');
  assert.equal(result.isError, false, plain(result));
  assert.equal(polls, 81);
  assert.match(plain(result), /waitFor -> 1 match/);
  assert.match(plain(result), /explicit=true/);
  assert.match(plain(result), /1 text Complete/);
  assert.doesNotMatch(plain(result), /Progress \d+/);
  polls = 0; hit = false;
  const miss = await js('await app.waitFor("Complete",1000);');
  assert.equal(miss.isError, false, plain(miss));
  assert.match(plain(miss), /waitFor -> no match/);
});

test('only waitFor arms the native wait and the cell releases its source', { skip: replWorkerSkip }, async t => {
  const waits = [];
  let ends = 0, id = 0, saved = false;
  const f = await parityRuntime(t, {
    liveEnd() { ends++; },
    nativeRequest(method, params, window) {
      if (method !== 'getAXState') return;
      if (params.liveWaitMs !== undefined) waits.push(params.liveWaitMs);
      if (params.liveWaitMs > 0) saved = true;
      return { window, text: 'Window: "Draft", App: TextEdit.\n0 standard window Draft\n\t1 button ' +
        (saved ? 'Saved' : 'Saving'), readId: ++id, truncated: false };
    },
  });
  const js = async code => (await f.call('js', { code })).result;
  const acquired = await js('let app = await cua.getApp("TextEdit");');
  assert.equal(acquired.isError, false, plain(acquired));
  assert.deepEqual(waits, []);
  const before = ends;
  const result = await js('await app.waitFor({ role: "button", label: "Saved" }, 500);');
  assert.equal(result.isError, false, plain(result));
  assert.deepEqual(waits, [0, 150]);
  assert.match(plain(result), /waitFor -> 1 match/);
  assert.equal(ends, before + 1);
  assert.equal(f.calls.some(row => ['click', 'pressKey', 'typeText'].includes(row.method)), false);
});
