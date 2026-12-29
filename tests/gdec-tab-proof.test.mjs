import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as proof from '../plugins/sleight/lib/repl/safari-tab-transition.mjs';
import { attempt, tabEvidence, taggedTabInputs, waitForTabWindow } from '../bench/release-ab/v200/safari-tab-live.mjs';
import { createMacSafety } from '../plugins/sleight/lib/mac-safety.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';

const { before, after, preTree, tabTree } = JSON.parse(readFileSync(new URL('./fixtures/gtab1-safari.json', import.meta.url)))[2];
const read = { readId: 2, window: before, text: preTree, truncated: false };
const result = { readId: 3, window: after, text: tabTree, truncated: false, keysDelivered: 1,
  delivery: 'sent-unverified', personTookOver: false, requiresRead: true };
const name = proof.safariTabDeparture(preTree, before.windowIdentifier);
const sent = (mod, patch = {}) => mod.literalTabDelivered({ ...result, ...patch }, read, name);
const tab = { epoch: 2, helperEpoch: 3, helper: 4, at: 10 };
const current = (mod, patch) => mod.literalTabCurrent(tab, result, { ...tab, readId: 3, at: 1009, ...patch });

// Run the same pure decision against a single deletion, in memory. Resolve
// imports against the actual source file so the tree parser stays unchanged.
const path = new URL('../plugins/sleight/lib/repl/safari-tab-transition.mjs', import.meta.url);
async function mutant(needle, replacement, file = path) {
  const source = readFileSync(file, 'utf8');
  assert.equal(source.split(needle).length, 2, needle);
  const body = source.replace(needle, replacement)
    .replaceAll(/from '(\.\.?\/[^']+)'/g, (_, specifier) => 'from ' + JSON.stringify(new URL(specifier, file).href));
  return import('data:text/javascript;base64,' + Buffer.from(body).toString('base64'));
}

const moved = { ...after, bounds: { ...after.bounds, x: 4 } };
const edited = tabTree.replaceAll('Placeholder: Search or enter website name', 'Value: https://example.test/b');
const cases = [
  ['delivery count', 'result?.keysDelivered === 1 &&', '', mod => sent(mod, { keysDelivered: 2 })],
  ['person', 'result.personTookOver === false &&', '', mod => sent(mod, { personTookOver: true })],
  ['person pause', '!result.personPaused &&', '', mod => sent(mod, { personPaused: true })],
  ['wait', '!(result.waitedForPersonMs > 0) &&', '', mod => sent(mod, { waitedForPersonMs: 1 })],
  ['foreground', '!result.focusChanged &&', '', mod => sent(mod, { focusChanged: true })],
  ['window creation', 'read.newWindows?.length ||', '', mod => sent(mod, { newWindows: [{}] })],
  ['newer receipt', 'result.readId > read.readId &&', '', mod => sent(mod, { readId: 2 })],
  ['sheet', "!['window-changed', 'dialog-opened'].includes(result.reason) &&", '', mod => sent(mod, { reason: 'dialog-opened' })],
  ['retained prior tab', 'name(prior) === departure &&', '', mod => sent(mod, { text: tabTree.replace('22 tab (boolean) Held-out', '22 tab (boolean) Other') })],
  ['homepage', 'within(startPage, root) &&', '', mod => sent(mod, { text: tabTree.replace('StartPageCollectionView', 'Homepage') })],
  ['secure field', 'window.focusedSecureField ||', '', mod => sent(mod, { window: { ...after, focusedSecureField: true } })],
  ['window geometry', 'prior.bounds[key] === window.bounds?.[key]', 'true', mod => sent(mod, { window: moved })],
  ['process', 'prior[key] === window[key]', 'true', mod => sent(mod, { window: { ...after, pid: after.pid + 1 } })],
  ['toolbar', "parent.role === 'toolbar'", "parent.role === 'scroll area' || parent.role === 'toolbar'",
    mod => sent(mod, { text: tabTree.replace('8 toolbar', '8 scroll area') })],
  ['disabled receiver', "focus.flags.includes('disabled') ||", '', mod => sent(mod, { text: tabTree.replaceAll('(focused, settable)', '(focused, disabled, settable)') })],
  ['unique focus', "tree.rows.filter(row => row.flags.includes('focused')).length === 1 &&", '',
    mod => sent(mod, { text: tabTree.replace('3 tab group', '3 tab group (focused)') })],
  ['exact value', 'valueOf(tree.focused) === typed', 'true',
    mod => mod.literalTabReceiver({ ...result, text: edited }, before, name, 'https://example.test/a')],
  ['expiry', 'age < 1000 &&', '', mod => current(mod, { at: 1010 })],
  ['turn', 'tab.epoch === state.epoch &&', '', mod => current(mod, { epoch: 9 })],
  ['helper epoch', 'tab.helperEpoch === state.helperEpoch &&', '', mod => current(mod, { helperEpoch: 9 })],
  ['helper', 'tab.helper === state.helper &&', '', mod => current(mod, { helper: 9 })],
  ['read', 'read.readId === state.readId', 'true', mod => current(mod, { readId: 4 })],
];
for (const [reason, needle, replacement, evaluate] of cases) test('bound Safari tab rejects ' + reason, async () => {
  assert.equal(sent(proof), true);
  assert.equal(current(proof), true);
  assert.equal(proof.literalTabReceiver({ ...result, text: edited }, before, name, 'https://example.test/b'), true);
  assert.equal(evaluate(proof), false);
  assert.equal(evaluate(await mutant(needle, replacement)), true, 'the missing check must allow the bad control');
});

test('a pre-existing Start Page cannot prove a departure or a new tab', () => {
  assert.equal(proof.safariTabDeparture(tabTree, after.windowIdentifier), undefined);
  assert.equal(proof.literalTabReceiver(result, after, name), false);
  for (const patch of [{ reused: true }, { truncated: true }, { incompleteSubtrees: [3] },
    { window: { ...after, windowIdentifier: 'SafariWindow?foreign' } }, { text: tabTree + '\n\t200 web area URL: https://example.test' }])
    assert.equal(sent(proof, patch), false);
});

test('only the tagged chord uses the current map in the Safari probe', () => {
  const inputs = ['pressKey', 'typeText', 'pressKey', 'click'].map((method, i) =>
    ({ method, currentMap: i === 0, tagged: i === 0, keys: 1, delivery: 'sent-unverified' }));
  assert.equal(taggedTabInputs(inputs, 999.9), true);
  for (const ms of [-1, 1000, NaN, undefined]) assert.equal(taggedTabInputs(inputs, ms), false);
  for (const [i, patch] of [[0, { tagged: false }], [0, { currentMap: false }], [0, { keys: 0 }],
    [0, { focusChanged: true }], [1, { currentMap: true }], [1, { currentMap: null }],
    [2, { currentMap: true }], [2, { tagged: true }], [3, { delivery: 'not-sent' }]]) {
    assert.equal(taggedTabInputs(inputs.with(i, { ...inputs[i], ...patch }), 10), false);
  }
});

test('the live replay requires independent marker, submission and retained-tab evidence', async () => {
  const url = 'http://127.0.0.1:51000/held-out/new-tab/a/', title = 'Held-out new-tab a';
  const ctx = { url, nonce: 'a', cc: { kind: 'new-tab', views: ['', 'arrival'], expected: { receipt: 'arrival' },
    tabs: [{ page: 'start', tab: 'one' }, { page: 'arrival', tab: 'two' }], posted: { receipt: 'arrival', tab: 'two' } } };
  const observed = { observed: true, tabs: { one: { title, url }, two: { title: 'Archive arrival a', url: url + 'arrival' } } };
  assert.equal((await tabEvidence(ctx, observed)).retained, true);
  assert.equal((await tabEvidence(ctx, observed)).grade, true);
  for (const changed of [{ observed: false }, { tabs: { two: observed.tabs.two } },
    { tabs: { ...observed.tabs, two: { ...observed.tabs.two, title } } }, { tabs: { ...observed.tabs, three: observed.tabs.two } }])
    assert.equal((await tabEvidence(ctx, { ...observed, ...changed })).retained, false);
  ctx.cc.posted = undefined;
  assert.equal((await tabEvidence(ctx, observed)).grade, 'CC_NEW_TAB_UNPROVEN');
});

async function admission(factory, change = {}) {
  const binding = { windowId: before.windowId, processStart: before.processStart };
  const request = (method, value, readId) => safety.request(method, { ...binding, args: [value], readId }, { cell: 1 });
  const posts = [];
  let page = preTree, window = before, id = 0;
  const driver = { helperGeneration: 1, ping: async () => ({ build: 'a'.repeat(64) }),
    async request(method, params, options) {
      if (method === 'inputGateState') return { enabled: true };
      if (method === 'resolveApp') return { app: { id: before.bundleId, pid: before.pid, processStart: before.processStart }, windows: [window] };
      if (method === 'verifyWindowIdentity') return { window };
      if (method === 'getAXState') return { window, text: page, readId: ++id, truncated: false };
      if (method === 'getState') return { apps: [], windows: [], errors: [] };
      if (method === 'personState') {
        const targetActive = change.touch && posts.length === 1;
        if (change.touch && posts.length) posts.push(targetActive ? 'active' : 'quiet');
        return { token: 'fixture', personTookOver: false, targetActive };
      }
      if (method === 'appModals') return { modal: null, windows: 1, ...change.census };
      if (method === 'pressKey') {
        posts.push('key');
        page = tabTree; window = after;
        return { ...result, readId: ++id };
      }
      assert.equal(method, 'typeText');
      if (change.resume) await options.beforeInput({ text: page, window, readId: id, checkpointReason: change.resume });
      if (change.replaced && params.keyboardReadId !== id) throw Object.assign(Error('replacement'), { code: 'TARGET_CHANGED' });
      posts.push('write');
      return { window, readId: id, charactersDelivered: params.args[0].length, delivery: 'sent-verified' };
    } };
  let now = 10;
  const safety = factory({ driver, personInput: createPersonInput({ driver }), timingNow: () => now, inputRegistrar: await prepareMacInputRegistrar(driver, 'a'.repeat(64)),
    lease: { acquire: () => 'lease', renew() {}, release() {}, close() {} }, approve: () => true,
    policy: () => ({ allow: true }), targetParents: () => [1], ancestry: () => [{ pid: 999, path: '/usr/bin/node' }],
    permissions: { app() {}, page() {}, sitesLimited: () => false } });
  safety.setPolicy({ checkPause() {}, beforeAction: ({ args }) => ({ args }) });
  try {
    const acquired = await safety.request('getApp', { selector: 'Safari' });
    const receipt = await request('pressKey', 'cmd+t', acquired.readId);
    now += change.age ?? 0;
    if (change.hostMs) await new Promise(resolve => setTimeout(resolve, change.hostMs));
    if (change.inventory) await safety.request('getState', {}, { cell: 1 });
    try { await request('typeText', 'https://example.test', receipt.readId); }
    catch (error) { assert.match(error.code, /^(?:PERSON_TOOK_OVER|TARGET_CHANGED)$/); }
    return posts;
  } finally { await safety.close(); }
}

import { createPersonInput } from '../plugins/sleight/lib/mac-driver/person-input.mjs';
test('a touch between opening the tab and writing pauses until quiet', async () => {
  assert.deepEqual(await admission(createMacSafety), ['key', 'write']);
  const posts = await admission(createMacSafety, { touch: true });
  assert.deepEqual(posts.slice(0, 3), ['key', 'active', 'quiet']);
  assert.equal(posts.at(-1), 'write');
});

// V5 getState describes a CG window. Only verifyWindowIdentity supplies AXMinimized and AXTitle.
const inventoryWindow = { ...before, title: '', minimized: null, identityVerified: false };
const fixture = { nonce: '7d7bde14', browser: { pid: before.pid } };
test('Safari waits for one on-screen window and a matching AX identity before binding', async () => {
  const samples = [[], [inventoryWindow, { ...inventoryWindow, windowId: '42' }], [inventoryWindow], [inventoryWindow],
    [{ ...inventoryWindow, pid: 777 }, inventoryWindow]];
  let clock = 0, identities = 0;
  const window = await waitForTabWindow(fixture, {
    state() {
      if (!clock) clock += 4000; // Lazy helper startup precedes the first inventory.
      return { windows: samples.shift() };
    },
    async identity(candidate) {
      assert.equal(candidate, inventoryWindow);
      identities++;
      if (identities === 1) throw Object.assign(Error(), { code: 'IDENTITY_CHANGED' });
      if (identities === 2) return { ...before, title: 'Start Page' };
      return before;
    },
  }, () => {}, { now: () => clock, wait: ms => { clock += ms; } });
  assert.equal(window, before);
  assert.equal(identities, 3);
  assert.equal(samples.length, 0);
});

test('Safari times out without guessing and reports only owned window flags', async () => {
  for (const change of [{ minimized: null }, { minimized: true }, { onScreen: false }, { identityVerified: false },
    { processStart: '1.2' }, { windowId: '42' }, { pid: 777 }, { bundleId: 'other' }, { title: 'private title' }]) {
    let clock = 0, polls = 0;
    const relay = {
      state: async () => {
        polls++;
        return { windows: [{ ...inventoryWindow, pid: 777, title: 'unrelated title' }, inventoryWindow] };
      },
      identity: async () => ({ ...before, ...change }),
    };
    await assert.rejects(waitForTabWindow(fixture, relay, () => {}, { now: () => clock, wait: ms => { clock += ms; } }), error => {
      assert.equal(error.refusal.code, 'TAB_PROBE_WINDOW_UNPROVED');
      const { windows, identity } = error.refusal.samples.at(-1);
      assert.deepEqual(windows, [{ bundleMatches: true, onScreen: true, minimized: null, titleMatches: false }]);
      assert.equal(identity.matches, !['processStart', 'windowId', 'pid', 'bundleId', 'identityVerified'].some(k => k in change));
      assert.equal(identity.titleMatches, !change.title);
      assert.doesNotMatch(JSON.stringify(error.refusal), /private|unrelated|Held-out|7d7bde14|401596|777/);
      return true;
    });
    assert.ok(polls > 1 && polls <= 31);
    assert.ok(clock <= 3000);
  }
});

test('Safari does not poll past Stop or owner return', async () => {
  const stop = Object.assign(Error('USER_STOPPED'), { code: 'USER_STOPPED' });
  const relay = { state: () => ({ windows: [inventoryWindow] }), identity() { throw stop; } };
  const neverWait = { wait: () => assert.fail('must stop immediately') };
  await assert.rejects(waitForTabWindow(fixture, relay, () => {}, neverWait), stop);
  await assert.rejects(waitForTabWindow(fixture, relay, () => { throw Error('OWNER_AWAY_REQUIRED'); }, neverWait),
    /OWNER_AWAY_REQUIRED/);
});

test('trace the literal Safari handoff refusal without storing the address or window title', async () => {
  const ctx = { ...fixture, cc: { target: {} }, url: 'http://127.0.0.1:5000/' };
  const snapshot = async () => ({ windows: [{ ...before, id: before.windowId, frame: before.bounds }] });
  const diagnostics = [{ event: 'write-fault', site: 123, gateLine: 4312 }];
  const connect = async ({ tabTrace }) => ({
    state: async () => ({ windows: [inventoryWindow] }), identity: async () => before, prompt() {}, close() {},
    async tool(method, args, drain) {
      assert.ok(tabTrace && drain);
      if (args.code.includes('getApp')) return { ms: 20, result: { content: [{ text: ctx.url + 'arrival' }] }, wire: [] };
      return { ms: 1200, diagnostics, result: { isError: true, content: [{ type: 'text', text: 'TARGET_CHANGED' }] }, wire: [
        { method: 'pressKey', params: { openLocation: 'tag', readId: 2, keyboardReadId: 2 }, answer: result, at: 0, ms: 630 },
        { method: 'getAXState', answer: result },
        { method: 'appModals', params: { openEnvelope: { phase: 'publish' } }, answer: { modal: null, windows: 1 } },
        { method: 'typeText', params: { readId: 4, keyboardReadId: 3 }, at: 870, ms: 349,
          error: { code: 'TARGET_CHANGED', delivery: 'sent-unverified', charactersDelivered: 7, charactersPosted: 8 } },
      ] };
    },
  });
  await assert.rejects(attempt(ctx, snapshot, () => {}, undefined, connect, true), ({ refusal }) => {
    assert.equal(refusal.censusClear, true);
    assert.equal(refusal.admissionStartPage, true);
    assert.equal(refusal.chordToTypeMs, 240);
    assert.equal(refusal.inputs[1].characters, 7);
    assert.equal(refusal.inputs[1].posted, 8);
    assert.deepEqual(refusal.diagnostics, diagnostics);
    assert.doesNotMatch(JSON.stringify(refusal), /127\.0\.0\.1|Held-out|7d7bde14/);
    return true;
  });
});

for (const failure of ['USER_STOPPED', 'UNKNOWN_FAILURE']) test('the replay stops on a parent-only ' + failure, async () => {
  const ctx = { nonce: '7d7bde14', browser: { pid: before.pid }, cc: { target: {} }, url: 'http://127.0.0.1:5000/' };
  const snapshot = async () => ({ windows: [{ ...before, id: before.windowId, frame: before.bounds }] });
  let calls = 0, closed = false;
  const connect = async () => ({
    state: async () => ({ windows: [inventoryWindow] }), identity: async () => before, prompt() {},
    async tool(method, args) {
      calls++;
      assert.equal(method, 'js');
      assert.ok(args.code.includes(JSON.stringify({ windowId: before.windowId })));
      assert.match(args.code, /launch: false/);
      return { ms: 1, result: { isError: true, content: [{ type: 'text', text: failure }] }, wire: [] };
    },
    close() { closed = true; },
  });
  await assert.rejects(attempt(ctx, snapshot, () => {}, undefined, connect), /TAB_PROBE_REFUSED/);
  assert.equal(calls, 1);
  assert.equal(closed, true);
});
