import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PassThrough } from 'node:stream';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { createMacSafety } from '../plugins/sleight/lib/mac-safety.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';

const window = { windowId: '42', pid: 321, processStart: '1.25', bundleId: 'org.mozilla.firefox', app: 'Firefox',
  title: 'Checkout', identityVerified: true, onScreen: true, minimized: false,
  bounds: { x: 0, y: 0, width: 800, height: 600 } };
const binding = { windowId: window.windowId, processStart: window.processStart };
const page = 'Window: "Checkout", App: Firefox.\n0 standard window Checkout\n\t28 scroll area\n\t\t29 web area Checkout';
// Cookie rows from gint21b E5 Firefox checkout, tool use 34. The fixture
// toggles the wall independently of the already delivered page rows.
const cookieRows = [
  '\t\t\t121 container Description: Cookie notice, Secondary Actions: show menu, AXScrollToVisible',
  '\t\t\t\t122 container Secondary Actions: show menu, AXScrollToVisible',
  '\t\t\t\t\t123 text We use cookies to remember your cart and to measure how the shop is used. You can accept all cookies or keep only the essential ones.',
  '\t\t\t\t124 button Only essential, Secondary Actions: show menu, AXScrollToVisible',
  '\t\t\t\t125 button Accept all, Secondary Actions: show menu, AXScrollToVisible',
];
const wall = [page, ...cookieRows].join('\n');

async function fixture(factory = createMacSafety, { text = page, relayFactory } = {}) {
  let readId = 0, read = { text }, policyCalls = 0;
  const posts = [];
  const driver = {
    helperGeneration: 1,
    ping: async () => ({ build: 'a'.repeat(64) }),
    async request(method, params) {
      if (method === 'inputGateState') return { enabled: true };
      if (method === 'resolveApp') return { app: { id: window.bundleId, pid: window.pid, processStart: window.processStart }, windows: [window] };
      if (method === 'verifyWindowIdentity') return { window };
      if (method === 'getAXState') return { window, readId: ++readId, truncated: false, ...read };
      if (method === 'personState') return { token: 'fixture', personTookOver: false };
      assert.ok(['scroll', 'drag'].includes(method), method);
      posts.push(params);
      return { window, delivery: 'sent-unverified' };
    },
  };
  const safety = factory({ driver, inputRegistrar: await prepareMacInputRegistrar(driver, 'a'.repeat(64)),
    lease: { acquire: () => 'lease', renew() {}, release() {}, close() {} },
    approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1],
    ancestry: () => [{ pid: 999, path: '/usr/bin/node' }],
    permissions: { app() {}, page() {}, sitesLimited: () => false } });
  const relay = relayFactory?.({ nativeMac: true, nativeSession: safety, ownHostPid: () => false,
    clientIn: new PassThrough(), clientOut: new PassThrough(), serverIn: new PassThrough(), serverOut: new PassThrough() });
  if (!relay) safety.setPolicy({ checkPause() {}, beforeAction({ args }) { policyCalls++; return { args }; } });
  let initial = await safety.request('getApp', { selector: 'Firefox' });
  return { safety, posts, async refresh() {
    initial = await safety.request('getAXState', binding);
  }, policyCalls: () => policyCalls, read: value => { read = value; }, close: async () => { relay?.dispose(); await safety.close(); },
    scroll: () => safety.request('scroll', { ...binding, readId: initial.readId, args: [29, 'down', 1] }),
    drag: row => safety.request('drag', { ...binding, readId: initial.readId, args: [3, row] }) };
}

async function mutant(anchor, module = 'mac-safety', factory = 'createMacSafety', replace = '') {
  const url = new URL(`../plugins/sleight/lib/${module}.mjs`, import.meta.url);
  const source = readFileSync(url, 'utf8').replaceAll(/from '(\.\.?\/[^']+)'/g,
    (_, path) => `from '${new URL(path, url).href}'`);
  assert.equal([...source.matchAll(anchor)].length, 1);
  return (await import('data:text/javascript;base64,' + Buffer.from(source.replace(anchor, replace)).toString('base64')))[factory];
}

test('GSC1 page scroll reaches dispatch with a complete, wall-free read', async t => {
  const h = await fixture();
  t.after(h.close);
  await h.scroll();
  assert.equal(h.posts.length, 1);
});

// The checkout fixture's 87 Total and 88 Pay now rows, and E5 Firefox
// checkout's 121 to 125 Cookie notice rows, are compacted to contiguous IDs.
const dropPage = [
  'Window: "Checkout", App: Firefox.',
  '0 standard window Checkout',
  '\t1 scroll area',
  '\t\t2 web area Checkout',
  '\t\t\t3 text Northbound Supply',
  '\t\t\t4 container',
  '\t\t\t\t5 text Total $268.00',
  '\t\t\t\t6 button Pay now',
].join('\n');

async function refusesDrop(t, { factory = createMacSafety, relayFactory = createRelay, drop, text, refusal }) {
  const h = await fixture(factory, { relayFactory, text });
  t.after(h.close);
  const check = async () => {
    await assert.rejects(h.drag(drop), { ...refusal, delivery: 'not-sent' });
    assert.deepEqual(h.posts, []);
  };
  return { h, check };
}

test('Glide refuses a numbered drag to Pay now before the down', async t => {
  const refusal = { code: 'PAYMENT_REQUIRED', message: /Drag destination click requires payment confirmation/ };
  const production = await refusesDrop(t, { drop: 6, text: dropPage, refusal });
  await production.check();

  const relayFactory = await mutant(/^ *const paymentAtPoint = enginePayment[^\n]*\n *\(macDragPaymentSource[^\n]+/gm,
    'relay', 'createRelay', match => match.replace('= enginePayment', '= index !== 0 ? undefined : enginePayment'));
  const broken = await refusesDrop(t, { relayFactory, drop: 6, text: dropPage, refusal });
  await assert.rejects(broken.check(), { code: 'ERR_ASSERTION', message: /Missing expected rejection/ });
  assert.equal(broken.h.posts.length, 1);
});
