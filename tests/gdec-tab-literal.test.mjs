import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkCCFixture, createCCFixture } from '../bench/fowl/site/cc-held-out.mjs';
import { fixture } from './fixtures/gls2-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const trees = JSON.parse(readFileSync(new URL('./fixtures/gspd3a/trees.json', import.meta.url)));
const { before, after, tabTree } = JSON.parse(readFileSync(new URL('./fixtures/gtab1-safari.json', import.meta.url)))[2];
const start = tabTree.replaceAll('7d7bde14', '9b8ae8ec').replaceAll(before.windowIdentifier,
  trees.departure.match(/SafariWindow\?[^,]+/)[0]);
const target = trees.departure.match(/http:\S+\/arrival/)[0];
const lines = result => result.content.map(row => row.text ?? '').join('\n');
const checked = { skip: replWorkerSkip };
const fault = code => Object.assign(Error(code), { code, delivery: 'not-sent', retry: 'read-first' });

// gint25-run2 E, cells 6, 15 and 22. The Glide read numbers Confirm arrival as 13.
// Resolve the argument and number from the preceding *visible* result.
// D157 deleted the open-location envelope (its token, census and person epoch checks), the keyboard read lineage and
// the read-age limit, so the fake helper here answers the post-strip requests: no keyboardReadId, openLocation or
// openEnvelope. The clipboard and retained-identity faults it raises stand for the helper's own checks.
async function replay(t, change = {}) {
  const site = createCCFixture('new-tab', { nonce: '9b8ae8ec', seed: 'replay' });
  site.views.push('');
  site.tabs.push({ page: 'start', tab: 'first' });
  let page = trees.departure, readId = 0, address;
  const posts = [];
  const window = () => ({ ...(page === start ? after : before), title: page.match(/^Window: "(.*?)"/)[1],
    windowIdentifier: page.match(/SafariWindow\?[^,]+/)[0] });
  const observe = () => ({ window: window(), readId: ++readId, truncated: false, text: page });
  const f = await fixture(t, { initial: page, windowPatch: window(), realPolicy: true,
    async onRequest(method, params) {
      if (method === 'resolveApp') return { app: { id: before.bundleId, name: 'Safari', pid: before.pid,
        processStart: before.processStart, running: true }, windows: [window()] };
      if (method === 'verifyWindowIdentity') return { window: window() };
      if (method === 'getState') return { apps: [], windows: [], errors: [] };
      if (method === 'getAXState') return observe();
      if (method === 'personState') return { token: 'person', touchEpoch: 1, personTookOver: false, targetActive: false, strictMode: false };
      if (method === 'appModals') return { modal: null, windows: 1 };
      if (!['click', 'pressKey', 'typeText'].includes(method)) return;
      const value = params.args[0];
      if (method === 'pressKey' && /[+]t$/i.test(value)) {
        if (change.menu) throw fault('CLIPBOARD_CHANGED');
        // The open envelope used to normalize cmd+t to super+t before the helper; both name the same key.
        posts.push('super+t');
        page = start;
        const result = { window: window(), delivery: 'sent-unverified', requiresRead: true, retry: 'read-first',
          reason: 'surface changed after key 1', keysDelivered: 1, personTookOver: false,
          ...params.read === 'full' && !params.deferObservation ? observe() : {} };
        page = start;
        return result;
      }
      if (method === 'typeText') {
        if (change.replaced === 1) throw fault('TARGET_CHANGED');
        posts.push(value);
        address = value;
        page = page.replaceAll('Placeholder: Search or enter website name', 'Value: ' + value);
        return { window: window(), readId, delivery: 'sent-verified', charactersDelivered: value.length };
      }
      if (method === 'pressKey' && /^return$/i.test(value) && address === target) {
        if (change.replaced === 2) throw fault('TARGET_CHANGED');
        posts.push(value);
        site.views.push('arrival');
        site.tabs.push({ page: 'arrival', tab: 'second' });
        page = trees.arrival;
        return { window: window(), delivery: 'sent-unverified', keysDelivered: 1, requiresRead: true };
      }
      if (method === 'click' && value === 13 && page === trees.arrival) {
        if (change.clipboard) throw fault('CLIPBOARD_CHANGED');
        posts.push(value);
        site.posted = { ...site.expected, tab: 'second' };
        page = trees.saved;
        return { window: window(), delivery: 'sent-verified' };
      }
      throw fault('TARGET_CHANGED');
    },
  });
  const first = await f.js('let app = await cua.getApp("Safari");\napp');
  assert.equal(first.isError, false, lines(first));
  assert.ok(lines(first).includes(target), lines(first));
  const second = await f.js([
    'await app.pressKey("' + (change.chord ?? 'cmd+t') + '");',
    change.branch ?? 'await app.typeText("' + target + '");\nawait app.pressKey("Return");',
    'await app.getAXState();',
  ].join('\n'));
  const outcome = { f, site, posts, first, second };
  if (second.isError || change.branch) return outcome;
  const number = Number(lines(second).match(/(\d+) button .*Confirm arrival/)?.[1]);
  assert.ok(Number.isSafeInteger(number), lines(second));
  const third = await f.js('await app.click(' + number + ');\nawait app.getAXState();');
  return { ...outcome, third };
}

const decision = result => {
  const text = result.content.findLast(row => row.text?.startsWith('{"v":1,'))?.text;
  return text && JSON.parse(text);
};

test('decision mode keeps the three literal receipts and the explicit AX read after unverified Return', checked, async t => {
  const saved = process.env.SLEIGHT_GLIDE_DECISIONS;
  process.env.SLEIGHT_GLIDE_DECISIONS = '1';
  try {
    const { posts, site, first, second, third } = await replay(t);
    assert.equal(second.isError, false, lines(second));
    assert.equal(third.isError, false, lines(third));
    assert.ok(decision(first)?.state?.text.some(line => line.includes(target)), lines(first));
    const receipts = second.content.filter(item => item.text?.startsWith('{"v":1,')).map(item => JSON.parse(item.text));
    assert.deepEqual(receipts.map(row => [row.op, row.steps[0][2]]),
      [['pressKey', 'sent'], ['typeText', 'verified'], ['pressKey', 'sent']]);
    assert.deepEqual(posts, ['super+t', target, 'Return', 13]);
    assert.equal(checkCCFixture(site), true);
    assert.match(lines(third), /Saved/);
  } finally {
    if (saved === undefined) delete process.env.SLEIGHT_GLIDE_DECISIONS;
    else process.env.SLEIGHT_GLIDE_DECISIONS = saved;
  }
});

for (const chord of ['cmd+t', 'super+t']) test('B25 three literal cells with ' + chord, checked, async t => {
  const { f, posts, site, second, third } = await replay(t, { chord });
  assert.equal(second.isError, false, lines(second));
  assert.equal(third.isError, false, lines(third));
  assert.deepEqual(posts, ['super+t', target, 'Return', 13]);
  assert.match(lines(third), /Saved/);
  assert.equal(checkCCFixture(site), true);
  const inputs = f.calls.filter(call => ['click', 'typeText', 'pressKey'].includes(call.method));
  assert.ok(inputs.every(call => !call.params.openAddress && !call.params.openStep && !call.params.openLocation));
  assert.equal(f.calls.filter(call => call.params.openEnvelope).length, 0);
});

test('a JS branch after Cmd+T sends no text or Return', checked, async t => {
  const { posts, second } = await replay(t, { branch: 'if (false) await app.typeText("stop");' });
  assert.equal(second.isError, false, lines(second));
  assert.deepEqual(posts, ['super+t']);
});

test('a remapped menu chord refuses before a post', checked, async t => {
  const { posts, second } = await replay(t, { menu: true });
  assert.match(lines(second), /CLIPBOARD_CHANGED/);
  assert.deepEqual(posts, []);
});

for (const replaced of [1, 2]) test('retained AX identity refuses identical-looking replacement before step ' + (replaced + 1), checked, async t => {
  const { posts, second, f } = await replay(t, { replaced });
  assert.equal(second.isError, true, lines(second));
  assert.deepEqual(posts, ['super+t', target].slice(0, replaced));
  const inputs = f.calls.filter(call => ['pressKey', 'typeText'].includes(call.method));
  assert.equal(inputs.length, replaced + 1);
});

test('arrival alone leaves CC_NEW_TAB_UNPROVEN when the clipboard vetoes confirmation', checked, async t => {
  const { posts, site, third } = await replay(t, { clipboard: true });
  assert.deepEqual(posts, ['super+t', target, 'Return']);
  assert.match(lines(third), /CLIPBOARD_CHANGED/);
  assert.equal(checkCCFixture(site), 'CC_NEW_TAB_UNPROVEN');
  site.posted = { ...site.expected, tab: 'second' };
  assert.equal(checkCCFixture(site), true);
  site.tabs[0].tab = 'second';
  assert.equal(checkCCFixture(site), 'CC_NEW_TAB_UNPROVEN');
});
