import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { runtimeFixture, worker, target } from './fixtures/operation-runtime.mjs';
import { createOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { skillRules } from '../plugins/sleight/lib/skill-rules.mjs';
import { MAC_GLIDE_DOCS, MAC_REPL_DOCS } from '../plugins/sleight/lib/repl/docs.mjs';
import { createIntentVerbs } from '../plugins/sleight/lib/repl/intent-verbs.mjs';
import safari from './fixtures/gsfo1-safari-smoke-red.json' with { type: 'json' };
import { valueHarness } from './fixtures/gint12b-value-harness.mjs';

test('the native value route sends the replay URL in one AX write', { skip: process.platform !== 'darwin' }, async t => {
  const write = await valueHarness(t, { gated: true });
  const value = 'http://127.0.0.1:5420/t/smoke-red/shop/';
  const { result, error, stats } = await write({ value, depth: 4 });
  assert.equal(error, undefined);
  assert.equal(stats.writes, 1);
  assert.equal(stats.valueReads, 0);
  assert.equal(result.delivery, 'sent-unverified');
  assert.ok(result.timing.sendMs > 0);
  t.diagnostic('pipe1 AX sendMs ' + result.timing.sendMs.toFixed(3));
});

test('Glide first call includes confirmation policy and points to the full guide', worker, async t => {
  const f = await runtimeFixture(t);
  const first = f.acquired.content.map(item => item.text);
  const rules = skillRules(undefined, { SLEIGHT_RUNTIME: 'own' });
  const docs = first.filter(text => /^#/.test(text)).join('\n');
  const reference = await f.js('await cua.rewriteDocumentation();');
  t.diagnostic('pipe1 docs bytes ' + Buffer.byteLength(docs));
  assert.match(docs, /Only the person's click may answer/);
  assert.ok(Buffer.byteLength(docs) < 1800);
  assert.match(docs, /Batch known steps across page loads\./);
  assert.match(docs, /await app\.run\(\[.*expect:.*stopOn:/);
  assert.match(docs, /await cua\.rewriteDocumentation\(\)/);
  assert.ok(!docs.includes(rules));
  assert.ok(reference.content.some(item => item.text === rules));
  if (MAC_REPL_DOCS) assert.ok(reference.content.some(item => item.text === MAC_GLIDE_DOCS));
});

for (const firefox of [false, true]) test((firefox ? 'Firefox' : 'Safari') +
  ' open shares a complete landing with the immediate display', worker, async t => {
  let reads = 0;
  const f = await runtimeFixture(t, { firefox, result: () => ({ delivery: 'sent-unverified', requiresRead: true,
    timing: { sendMs: 7, settleMs: 0, postReadMs: 0 } }), create(config) {
    const respond = config.driver.respond.bind(config.driver);
    config.driver.respond = async (...args) => {
      const reply = await respond(...args);
      if (args[0] === 'getAXState' && reply.text.includes('URL: ' + target)) {
        await delay(50);
        if (++reads === 1) reply.text = reply.text.replace('URL: ' + target, 'URL: about:blank');
      }
      return reply;
    };
    return createOwnRuntime(config);
  } });
  const start = performance.now();
  const result = await f.open();
  t.diagnostic('pipe1 open ms ' + (performance.now() - start).toFixed(2) + ', reads ' + reads + ', posts ' + JSON.stringify(f.posts));
  assert.equal(result.isError, false, JSON.stringify(result));
  assert.ok(JSON.stringify(result).includes(target));
  assert.deepEqual(result.timing.actions.map(row => [row.sendMs, row.admissionReadMs, row.nativeTimingAvailable]),
    Array(3).fill([7, 0, true]));
  // wt1: two probes (about:blank, then the target) and the full read that decides and becomes the display.
  // This fake driver answers a probe with the whole tree, so the probe saves nothing here.
  assert.equal(reads, 3);
  assert.deepEqual(f.posts, [['pressKey', 'super+l'], firefox ? ['typeText', target] : ['setValue', 2, target], ['pressKey', 'Return']]);
  await f.js('await app.getAXState({ disableDiffing: true });');
  assert.equal(reads, 4);
});

test('Safari writes exactly one normalized URL to its address field or uses keys for other layouts', async () => {
  const original = safari.landed.join('\n'), wanted = 'https://example.test/a?b=11&c=AA#x';
  const calls = [];
  let text = original, failure, keysFollowed;
  const verbs = createIntentVerbs({
    current: () => ({ text, bundleId: 'com.apple.Safari' }), scope: (_, args, run) => run(),
    read: async () => ({ text }), rearm() {}, write() {},
    act: async (...args) => {
      calls.push(args);
      if (failure && args[0] === 'setValue') throw failure;
      if (args[0] === 'setValue') text = text.replace(/Value: [^\n]*?(?=, ID: WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD)/, 'Value: ' + args[2]);
      return { delivery: 'sent-unverified', ...args[0] === 'pressKey' && keysFollowed ? { keysFollowed } : {} };
    },
  });
  const run = async (tree, newTab = false) => {
    text = tree; calls.length = 0;
    await verbs.open(wanted.slice(8), { timeoutMs: 0, newTab });
    return calls;
  };
  const row = Number(/(\d+) text field .*ID: WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD/.exec(original)[1]);
  const write = ['setValue', row, wanted];
  assert.deepEqual(await run(original), [['pressKey', 'super+l'], write, ['pressKey', 'Return']]);
  for (const fallback of [original.replaceAll('settable', 'disabled'),
    original.replaceAll('WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD', 'OTHER')])
    assert.deepEqual(await run(fallback), [['pressKey', 'super+l'], ['typeText', wanted], ['pressKey', 'Return']]);
  assert.deepEqual(await run(original, true), [['pressKey', 'super+t'], ['typeText', wanted], ['pressKey', 'Return']]);
  // window1: super+l went to the window that super+n opened. The numbered field is in the old one.
  keysFollowed = true;
  assert.deepEqual(await run(original), [['pressKey', 'super+l'], ['typeText', wanted], ['pressKey', 'Return']]);
  keysFollowed = undefined;
  failure = Object.assign(Error('AX_UNAVAILABLE'), { code: 'AX_UNAVAILABLE', delivery: 'unknown' });
  await assert.rejects(run(original), failure);
  assert.deepEqual(calls, [['pressKey', 'super+l'], write]);
});

test('slow open backs off, honors its deadline and never resends the URL', async () => {
  let now = 0, reads = 0;
  const posts = [], waits = [];
  const verbs = createIntentVerbs({
    now: () => now, sleep: async ms => { waits.push(ms); now += ms; },
    scope: (_, args, run) => run(), read: async () => { reads++; return { text: safari.landed.join('\n') }; },
    act: async (...args) => { posts.push(args); return { delivery: 'sent-unverified' }; },
    write() {}, rearm() {},
  });
  assert.equal((await verbs.open(target, { timeoutMs: 1000 })).done, false);
  assert.deepEqual(posts, [['pressKey', 'super+l'], ['typeText', target], ['pressKey', 'Return']]);
  assert.equal(now, 1000);
  assert.equal(waits[0], 40);
  assert.ok(reads <= 7);
});

for (const patch of [{ truncated: true }, { stillChanging: true }, { settled: false }, { requiresRead: true }])
  test('open refreshes a landing with ' + JSON.stringify(patch), worker, async t => {
    let reads = 0;
    const f = await runtimeFixture(t, { create(config) {
      const respond = config.driver.respond.bind(config.driver);
      config.driver.respond = async (...args) => {
        const reply = await respond(...args);
        if (args[0] === 'getAXState' && reply.text.includes('URL: ' + target) && ++reads === 1) Object.assign(reply, patch);
        return reply;
      };
      return createOwnRuntime(config);
    } });
    const result = await f.open();
    assert.equal(result.isError, false, JSON.stringify(result));
    assert.equal(reads, 2);
  });
