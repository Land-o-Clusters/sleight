import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import recorded from './fixtures/giv1-recorded-trees.json' with { type: 'json' };
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const imports = [];
const hook = registerHooks({ load(url, context, next) { imports.push(url); return next(url, context); } });
const { parityRuntime, plain } = await import('./fixtures/gpm7-runtime.mjs');
await import('../plugins/sleight/lib/launch.mjs');
hook.deregister();
const { createIntentVerbs } = await import('../plugins/sleight/lib/repl/intent-verbs.mjs');

const options = { skip: replWorkerSkip, timeout: 15000 };
const code = 'let app = await cua.getApp("Firefox", { window: "Sleight Gate" });';
async function browser(t, task, { decline, live = true, replaced, busy, storm } = {}) {
  const url = 'http://127.0.0.1:5420/t/' + task + '/shop/';
  const events = [], reads = [], trace = [];
  let entered = false, readId = 0, selected = false, ready = false;
  const f = await parityRuntime(t, {
    liveEnd: live ? () => {} : undefined,
    logging: () => ({ trace(direction, msg) { trace.push({ direction, id: msg?.id, at: performance.now() }); } }),
    ask() { events.push('card'); return decline ? 'decline' : 'accept'; },
    async nativeRequest(method, params, window) {
      if (method === 'resolveApp') {
        if (!params.inspectGrant) events.push('windows');
        if (replaced && selected && !params.inspectGrant)
          return { app: { id: window.bundleId, name: window.app, pid: window.pid, running: true,
            path: '/System/Applications/TextEdit.app', processStart: window.processStart }, windows: [{ ...window, windowId: '202' }] };
      }
      if (method === 'localTool') {
        assert.equal(params.args[0], 'select-window.js');
        selected = true; events.push('select');
        return { ok: true, target: { app: window.app, appId: window.bundleId, title: window.title },
          identity: { pid: window.pid, processStart: window.processStart, windowNumber: 101 } };
      }
      if (['typeText', 'pressKey'].includes(method)) {
        events.push(method);
        if (params.args[0] === 'Return') entered = true;
        return { window, delivery: 'sent-verified' };
      }
      if (method === 'getAXState') {
        events.push('read');
        if (entered) {
          reads.push(params);
          // A noisy helper can wake every 10 ms while the page remains busy.
          if (storm) await delay(10);
          if (storm || reads.length > 1) ready = true;
        }
        return { window, readId: ++readId, truncated: false,
          text: 'Window: "Sleight Gate", App: Firefox.\n0 standard window Sleight Gate\n\t1 web area Description: Shop, URL: ' +
            (ready ? url : 'about:blank') + (params.depth ? '' : '\n\t\t2 button Continue') +
            (entered && (storm || busy && reads.length < 3) ? '\n\t' + (params.depth ? 2 : 3) + ' button Stop loading' : '') };
      }
      if (method === 'verifyWindowIdentity') events.push('verify');
    },
  });
  f.patch({ app: 'Firefox', title: 'Sleight Gate', bundleId: 'org.mozilla.firefox' });
  const { result } = await f.call('js', { code: code + ' await app.open(' + JSON.stringify(url) + ');' });
  const time = direction => trace.find(row => row.direction === direction && row.id === 2)?.at;
  const relayMs = time('to-client') - time('call-received') - (time('from-server') - time('to-server'));
  t.diagnostic(JSON.stringify({ task, relayMs, polls: reads.length, events,
    waits: reads.map(row => row.liveWaitMs), splits: trace.filter(row => row.direction === 'window-acquisition-split').length }));
  return { f, result, events, reads, trace, relayMs };
}
for (const task of ['smoke-red', 'handoff', 'survey-p10']) {
  test('inline selection and paced open ' + task, options, async t => {
    const { f, result, events, reads, trace, relayMs } = await browser(t, task);
    assert.equal(result.isError, false, plain(result));
    assert.match(plain(result), /open -> arrived/);
    assert.ok(Number.isFinite(relayMs));
    assert.equal(f.cards.length, 1);
    assert.equal(events[0], 'card');
    assert.equal(events.filter(e => e === 'verify').length, 1);
    assert.ok(!trace.some(row => row.direction === 'window-acquisition-split'));
    assert.equal(f.calls.find(row => row.method === 'typeText').params.openAddress, true);
    assert.deepEqual(reads.map(row => !!row.depth), [true, true, false]);
    assert.ok(reads.every(row => row.liveWaitMs === undefined));
  });
}
test('declining the app card prevents even window enumeration', options, async t => {
  const { result, events } = await browser(t, 'handoff', { decline: true });
  assert.equal(result.isError, true);
  assert.deepEqual(events, ['card']);
});
test('a lost selection cannot fall through to the main window', options, async t => {
  const { result, events } = await browser(t, 'handoff', { replaced: true });
  assert.equal(result.isError, true);
  assert.ok(!events.includes('read'));
});
test('an older helper still reads through a stale landing', options, async t => {
  const { result, reads } = await browser(t, 'handoff', { live: false });
  assert.match(plain(result), /open -> arrived/);
  assert.ok(reads.length >= 2 && reads.every(row => row.liveWaitMs === undefined));
});
test('a busy page still needs a full loaded read', options, async t => {
  const { result, reads } = await browser(t, 'handoff', { busy: true });
  assert.match(plain(result), /open -> arrived/);
  assert.equal(reads.length, 4);
  assert.equal(reads.at(-1).depth, undefined);
});
test('a busy page with events every 10 ms reaches the ordinary four-second timeout', options, async t => {
  const start = performance.now();
  const { result, reads } = await browser(t, 'handoff', { storm: true });
  const elapsed = performance.now() - start;
  t.diagnostic(JSON.stringify({ elapsed, postReturn: reads.length }));
  assert.doesNotMatch(plain(result), /DRIVER_OBSERVATION_LIMIT/);
  assert.match(plain(result), /open -> sent, destination unconfirmed/);
  assert.ok(elapsed >= 4000 && reads.length < 64);
});
for (const variant of ['empty', 'truncated', 'same URL']) test('confirm a matching URL with a full read — ' + variant, async () => {
  const url = 'https://example.test/shop';
  const page = '0 standard window Shop\n\t1 web area Description: Shop, URL: ' + url;
  const stale = page + (variant === 'same URL' ? '\n\t\t2 button Previous' : '');
  const loaded = page + '\n\t\t2 button Continue';
  let now = 0, last, reads = 0;
  const next = async () => {
    now += 20;
    return last = ++reads === 1 ? { text: stale, truncated: variant === 'truncated', fresh: false } : { text: loaded };
  };
  const verbs = createIntentVerbs({
    current: () => ({ text: variant === 'same URL' ? stale : '', bundleId: 'org.mozilla.firefox' }),
    scope: (_, args, run) => run(), now: () => now, sleep: async ms => { now += ms; },
    read: next, probe: next, readAfterChange: next, rearm() {}, write() {},
    act: async () => ({ delivery: 'sent-verified', observeLanding: true }),
  });
  assert.equal((await verbs.open(url)).done, true);
  assert.match(last.text, /button Continue/);
  assert.equal(now, 40);
});

test('Safari uses keys when the retained field already shows the target on the wrong page', async () => {
  const url = 'http://127.0.0.1:5420/t/smoke-red/shop/';
  const text = recorded['safari-address-unfocused'].tree;
  const posts = [];
  const verbs = createIntentVerbs({
    current: () => ({ text, bundleId: 'com.apple.Safari' }),
    scope: (_, args, run) => run(), read: async () => ({ text }), rearm() {}, write() {},
    act: async (...args) => { posts.push(args); return { delivery: 'sent-unverified' }; },
  });
  await verbs.open(url, { timeoutMs: 0 });
  assert.deepEqual(posts, [['pressKey', 'super+l'], ['typeText', url], ['pressKey', 'Return']]);
});
const destination = 'https://example.test/new';
async function safariOpen(t, { old = 'https://example.test/old', ignored = true, refuse, stay, plan, ambiguous } = {}) {
  const posts = [];
  let address = old, page = old, readId = 0;
  const f = await parityRuntime(t, {
    ask: () => 'accept',
    nativeRequest(method, params, window) {
      if (method === 'getAXState') return { window, readId: ++readId, truncated: false,
        text: 'Window: "Shop", App: Safari.\n0 standard window Shop\n\t1 toolbar\n' +
          '\t\t2 text field (focused, settable) Description: smart search field, Value: ' + address +
          ', ID: WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD\n\t3 web area Description: Shop, URL: ' + page +
          '\n\t\t4 button Continue' };
      if (['pressKey', 'setValue', 'typeText'].includes(method)) {
        posts.push([method, ...params.args]);
        if (method === refuse || params.args[0] === refuse) return { window, delivery: 'not-sent' };
        if (method === 'setValue' && !ignored) address = params.args[1];
        if (method === 'setValue' && ambiguous) address = 'https://example.test/partial';
        if (method === 'typeText') address = params.args[0];
        if (params.args[0] === 'Return' && !stay) page = address;
        return { window, delivery: 'sent-unverified' };
      }
    },
  });
  f.patch({ app: 'Safari', title: 'Shop', bundleId: 'com.apple.Safari' });
  const args = JSON.stringify(destination) + ', { timeoutMs: 100 }';
  const action = plan ? 'await app.run([{open:[' + args + ']},{waitFor:"Continue"}]);' :
    'let receipt = await app.open(' + args + '); nodeRepl.write("returnSent=" + receipt.returnSent);';
  const { result } = await f.call('js', { code: 'let app = await cua.getApp("Safari"); ' + action });
  const text = plain(result);
  assert.equal(result.isError, false, text);
  return { f, posts, text, page, run: plan && JSON.parse(/^run -> (.*)$/m.exec(text)[1]) };
}
const write = [['pressKey', 'super+l'], ['setValue', 2, destination]];
const fallback = [...write, ['pressKey', 'super+l'], ['typeText', destination]];
const submit = ['pressKey', 'Return'];
for (const ignored of [true, false]) test('Safari unverified AX write ' + (ignored ? 'ignored' : 'accepted'), options, async t => {
  const { f, posts, text } = await safariOpen(t, { ignored });
  assert.deepEqual(posts, [...ignored ? fallback : write, submit]);
  assert.match(text, /open -> arrived/);
  if (ignored) assert.equal(f.calls.find(row => row.method === 'typeText').params.openAddress, true);
});
for (const [name, setup, sent, outcome] of [
  ['replacement not sent', { refuse: 'typeText' }, false, 'refused'],
  ['Return not sent', { refuse: 'Return' }, false, 'refused'],
  ['Return sent but old page remains', { stay: true }, true, 'sent-unconfirmed'],
  ['replacement arrives', {}, true, 'verified'],
]) test('Safari plan delivery — ' + name, options, async t => {
  // Both pages have Continue. A wait on the wrong page would falsely succeed.
  const { run, posts } = await safariOpen(t, { ...setup, plan: true });
  assert.deepEqual(posts, setup.refuse === 'typeText' ? fallback : [...fallback, submit]);
  const arrived = outcome === 'verified';
  assert.deepEqual(run.steps, [[1, 'open', outcome], [2, 'waitFor', arrived ? 'matched' : 'untouched']]);
  assert.equal(run.status, arrived ? 'done' : 'stopped');
  assert.equal(run.stop?.reason, arrived ? undefined : sent ? 'sent-unconfirmed' : 'not-sent');
  const direct = await safariOpen(t, setup);
  assert.ok(direct.text.includes('returnSent=' + sent), direct.text);
});
for (const old of ['http://example.test/new', 'https://www.example.test/new'])
  test('Safari replaces a distinct address ' + old, options, async t => {
    const { posts, page, run } = await safariOpen(t, { old, plan: true });
    assert.deepEqual(posts, [...fallback, submit]);
    assert.equal(page, destination);
    assert.deepEqual(run.steps, [[1, 'open', 'verified'], [2, 'waitFor', 'matched']]);
  });
test('Safari never retypes after an ambiguous field change', options, async t => {
  const { posts } = await safariOpen(t, { ambiguous: true, stay: true });
  assert.deepEqual(posts, [...write, submit]);
});
test('cold native imports defer browser worker and host diagnostics', () => {
  assert.ok(imports.some(url => url.endsWith('/launch.mjs')));
  assert.deepEqual(imports.filter(url => /\/(?:direct-browser\/worker|(?:codex|cursor|grok|grokbot)-host)\.mjs$/.test(url)), []);
});
