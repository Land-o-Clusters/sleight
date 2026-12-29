// wt1: open polls a shallow probe (the window down to its web area) and decides on one full read at the end.
// Trees are the recorded Safari shop page (giv1-recorded-trees.json, as3-safari smoke-red G call 9): loading shows the
// recorded Stop button, loaded swaps in the Reload line recorded at call 4.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createIntentVerbs } from '../plugins/sleight/lib/repl/intent-verbs.mjs';
import { OPEN_PROBE_DEPTH } from '../plugins/sleight/lib/repl/cua.mjs';

const recorded = JSON.parse(readFileSync(new URL('./fixtures/giv1-recorded-trees.json', import.meta.url), 'utf8'));
const SHOP = 'http://127.0.0.1:5420/t/smoke-red/shop/';
const loading = recorded['safari-shop-loaded'].tree;
const stop = '94 button Stop loading this page, Description: Stop loading this page, Help: Stop loading this page, ID: ReloadButton';
assert.equal(loading.split(stop).length, 2);
const loaded = loading.replace(stop, '94 button Reload this page, Description: Reload this page, Help: Reload this page, ID: ReloadButton');
// What a depth-limited read prints: rows down to the limit.
const shallow = (text, depth = OPEN_PROBE_DEPTH) => text.split('\n')
  .filter(line => { const row = /^(\t*)\d+ /.exec(line); return !row || row[1].length <= depth; }).join('\n');

function harness({ probes, fulls, withProbe = true, before = '' }) {
  let clock = 0;
  const calls = [], lines = [], sleeps = [];
  const next = (list, kind) => { calls.push(kind); return list.length > 1 ? list.shift() : list[0]; };
  const ops = {
    read: async () => next(fulls, 'full'),
    readAfterChange: async () => next(fulls, 'full'),
    handles: async rows => rows.map(row => ({ handle: 'h' + row })),
    ...withProbe ? { probe: async () => next(probes, 'probe') } : {},
    act: async () => ({ delivery: 'sent-unverified' }),
    current: () => ({ text: before, bundleId: 'com.apple.Safari' }),
    write: line => lines.push(line), rearm() {},
    scope: (name, args, operation) => operation(),
    sleep: async ms => { sleeps.push(ms); clock += ms; },
    now: () => clock,
  };
  return { verbs: createIntentVerbs(ops), calls, lines, sleeps };
}

for (const area of ['web area', 'HTML content']) {
  test('open and URL waits ignore Stop recording inside ' + area + ' but honor the toolbar Stop', async () => {
    const page = loaded.replace(/^(\t*)(\d+) web area (.*)$/m, '$1$2 ' + area + ' $3\n$1\t999 button Stop recording');
    assert.match(page, /999 button/);
    for (const busy of [true, false]) {
      const text = busy ? page.replace(/94 button Reload this page.*/, stop) : page;
      const run = harness({ probes: [shallow(text)], fulls: [text] });
      const opened = await run.verbs.open(SHOP, { timeoutMs: 0 });
      const arrived = await run.verbs.waitFor({ url: SHOP }, 0);
      assert.deepEqual([opened.done, !!arrived, !!await run.verbs.waitFor(null, 0)], [!busy, !busy, !busy], run.lines.join('\n'));
      assert.match(run.lines[1], busy ? /still loading/ : /arrived/);
    }
  });
}

const before = loaded.replaceAll(SHOP, 'https://example.org/').replaceAll('Tidewell Demo Shop', 'Old page');
for (const area of ['web area', 'HTML content']) test('opens21 waits for the visible ' + area + ' to finish loading', async () => {
  const ready = '0 standard window Shop\n\t1 ' + area + ' Shop, URL: ' + SHOP;
  const busy = ready.replace(area, area + ' (busy)');
  const run = harness({ probes: [busy, ready], fulls: [busy, ready, busy, busy, ready] });
  assert.equal((await run.verbs.open(SHOP)).done, true);
  assert.deepEqual(run.calls, ['probe', 'probe', 'full', 'full']);
  assert.equal(await run.verbs.waitFor({ url: SHOP }, 0), null);
  assert.equal(await run.verbs.waitFor(null, 0), null);
  assert.ok(await run.verbs.waitFor({ url: SHOP }, 0));
});

for (const sibling of ['web area', 'HTML content']) test('opens21 review ignores a busy sibling ' + sibling, async t => {
  const ready = '0 standard window Shop\n\t1 web area Shop, URL: ' + SHOP +
    '\n\t2 ' + sibling + ' (busy) Other, URL: https://example.org/';
  const run = harness({ probes: [ready], fulls: [ready] });
  const opened = await run.verbs.open(SHOP);
  t.diagnostic('opens21 open reads=' + run.calls.length + ' sleep=' + run.sleeps.reduce((a, b) => a + b, 0));
  assert.deepEqual([opened.done, !!await run.verbs.waitFor({ url: SHOP }, 0), !!await run.verbs.waitFor(null, 0)], [true, true, true]);
  assert.deepEqual(run.calls, ['probe', 'full', 'full', 'full']);
  assert.deepEqual(run.sleeps, []);
});

test('opens21 a hidden panel and its descendants cannot satisfy a wait', async () => {
  const panel = '0 standard window Wizard\n\t1 container (hidden) Finished\n\t\t2 container\n\t\t\t3 text Export complete\n\t4 text Ready';
  const run = harness({ fulls: [panel, panel, panel, panel.replace(' (hidden)', '')] });
  assert.equal(await run.verbs.waitFor('Export complete', 0), null);
  assert.equal(await run.verbs.waitFor('Finished', 0), null);
  assert.ok(await run.verbs.waitFor('Ready', 0));
  assert.ok(await run.verbs.waitFor('Export complete', 0));
});
for (const target of [SHOP + 'cart', SHOP.replace('http:', 'https:'), 'https://www.example.com/en-US/']) {
  test('open confirms a stable HTTP redirect to ' + target, async () => {
    const page = loaded.replaceAll(SHOP, target);
    const run = harness({ before, probes: [shallow(before), shallow(page)], fulls: [page] });
    assert.equal((await run.verbs.open(SHOP)).done, true);
    assert.deepEqual(run.calls, ['probe', 'probe', 'probe', 'full']);
    assert.ok(run.sleeps[1] >= 100);
  });
}

test('Firefox MDN redirect from a marker whose data URL appears only in the toolbar', async () => {
  // R11 and R12 transcript rows, reduced to the window, toolbar and bound web area.
  const marker = 'Window: "Sleight Gate", App: Firefox.\n0 standard window Sleight Gate\n' +
    '\t1 toolbar Description: Navigation\n\t\t2 combo box (collapsed, settable) Description: Search with Google or enter address, Value: data:text/html,%3Ctitle%3ESleight Gate%3C%2Ftitle%3E\n' +
    '\t3 web area Description: Sleight Gate';
  const url = 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/418';
  const page = 'Window: "418 I\'m a teapot - HTTP | MDN", App: Firefox.\n0 standard window Firefox\n' +
    '\t1 web area (focused) Description: 418 I\'m a teapot - HTTP | MDN, URL: ' + url.replace('/Status/', '/Reference/Status/');
  for (const oldReads of [1, 2]) {
    const run = harness({ before: marker, probes: [...Array(oldReads).fill(marker), page], fulls: [page] });
    assert.equal((await run.verbs.open(url)).done, true);
    assert.deepEqual(run.calls, [...Array(oldReads + 2).fill('probe'), 'full']);
  }
});

test('redirect confirmation restarts on loading or a new hop and the full read decides', async () => {
  const page = loaded.replaceAll(SHOP, SHOP + 'cart');
  const busy = loading.replaceAll(SHOP, SHOP + 'cart');
  const probes = [page, busy, page, page.replaceAll('cart', 'other'), page, page].map(text => shallow(text));
  const run = harness({ before, probes, fulls: [busy, page, page] });
  assert.equal((await run.verbs.open(SHOP)).done, true);
  assert.deepEqual(run.calls, [...Array(6).fill('probe'), 'full', 'full', 'full']);
});

test('open rejects stale content, old or invalid URLs, ongoing loads and single samples', async () => {
  const page = loaded.replaceAll(SHOP, SHOP + 'cart');
  for (const text of [before, before.replaceAll('https://example.org/', SHOP + 'cart'),
    loaded.replaceAll(SHOP, 'https://[bad'), loaded.replaceAll(SHOP, 'about:blank'),
    loaded.replaceAll(SHOP, 'https://example.org/'), loading.replaceAll(SHOP, SHOP + 'cart'), page]) {
    const run = harness({ before, probes: [shallow(text)], fulls: [text] });
    assert.equal((await run.verbs.open(SHOP, { timeoutMs: text === page ? 90 : 300 })).done, false);
  }
});

test('wt1 the probe keeps the Stop button and the web area, and drops the page below it', () => {
  const probe = shallow(loading);
  assert.match(probe, /button Stop loading this page/);
  assert.match(probe, /web area \(collapsed\) Description: Tidewell Demo Shop, URL: http:\/\/127\.0\.0\.1:5420\/t\/smoke-red\/shop\//);
  // The rest is the window's menu bar and toolbar (40 of 113 lines on this small page).
  assert.ok(probe.split('\n').length < loading.split('\n').length / 2,`${probe.split('\n').length} of ${loading.split('\n').length} lines`);
});

test('wt1 open polls the probe while the page loads and ends on one full read', async () => {
  const run = harness({ probes: [...Array(5).fill(shallow(loading)), shallow(loaded)], fulls: [loaded] });
  const result = await run.verbs.open(SHOP);
  assert.equal(result.done, true);
  assert.equal(result.effect, 'open -> arrived');
  assert.deepEqual(run.calls, [...Array(6).fill('probe'), 'full']);
  // A probe backs off to 80 ms; full polls keep backing off to 240 ms.
  assert.deepEqual(run.sleeps, [40, 80, 80, 80, 80]);
});

test('wt1 the full read decides: a page that went back to loading keeps open polling full reads', async () => {
  const run = harness({ probes: [shallow(loaded)], fulls: [loading, loaded] });
  const result = await run.verbs.open(SHOP);
  assert.equal(result.done, true);
  assert.deepEqual(run.calls, ['probe', 'full', 'full']);
});

test('wt1 a probe that shows no web area hands over to full reads at once', async () => {
  const run = harness({ probes: [shallow(loaded, 3)], fulls: [loading, loaded] });
  const result = await run.verbs.open(SHOP);
  assert.equal(result.done, true);
  assert.deepEqual(run.calls, ['probe', 'full', 'full']);
});

test('wt1 a page still loading at the deadline ends on one full read, unconfirmed', async () => {
  const run = harness({ probes: [shallow(loading)], fulls: [loading] });
  const result = await run.verbs.open(SHOP, { timeoutMs: 1000 });
  assert.equal(result.done, false);
  assert.equal(result.effect, 'open -> sent, destination unconfirmed');
  assert.equal(run.calls.at(-1), 'full');
  assert.equal(run.calls.filter(kind => kind === 'full').length, 1);
});

test('wt1 a window that closes during the probe ends the open without another read', async () => {
  const run = harness({ probes: [{ text: '', closedLastWindow: true }], fulls: [loaded] });
  const result = await run.verbs.open(SHOP);
  assert.equal(result.done, false);
  assert.deepEqual(run.calls, ['probe']);
});

test('wt1 without a probe open polls full reads as before', async () => {
  const run = harness({ probes: [], fulls: [loading, loading, loaded], withProbe: false });
  const result = await run.verbs.open(SHOP);
  assert.equal(result.done, true);
  assert.deepEqual(run.calls, ['full', 'full', 'full']);
});
