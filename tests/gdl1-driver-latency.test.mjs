// GDL1: the cell-end read budget and terminal policy after a card. All OS boundaries are fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMacSafety, loadMacAppPolicy, macProcessParents, macOwnHostPid } from '../plugins/sleight/lib/mac-safety.mjs';
import { formatMacDriverError } from '../plugins/sleight/lib/mac-driver/errors.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';

test('D194 zero-budget observation keeps prior delivery without claiming settlement', async () => {
  const h = await harness({ onRead(params) {
    if (params.desktopObservation === true) throw Object.assign(Error('ACTION_UNSUPPORTED'), {
      code: 'ACTION_UNSUPPORTED', reason: 'desktop-changed', delivery: 'sent-unverified', retry: 'read-first' });
  } });
  const context = { cell: 'c', signal: new AbortController().signal };
  try {
    await h.safety.request('getApp', { selector: 'Fixture' });
    h.safety.setPolicy({ checkPause() {}, beforeAction: ({ args }) => ({ args }) });
    const click = () => h.safety.request('click', { ...binding, readId: 1, args: [1] }, context);
    await click();
    await assert.rejects(h.safety.request('getAXState', binding, { ...context, postRead: true, settleLimitMs: 0, desktopObservation: true }),
      error => /desktop changed.*next=stop-tell-user/i.test(formatMacDriverError(error, { method: 'getAXState' })));
    await assert.rejects(click(), { reason: 'desktop-changed', delivery: 'not-sent' });
    const { params } = h.requests.findLast(row => row.method === 'getAXState');
    assert.equal(params.read, undefined);
    assert.equal(params.desktopObservation, true);
    assert.equal(h.clicks.length, 1);
  } finally { await h.safety.close(); }
});

const APP = '/Applications/Fixture.app/Contents/MacOS/Fixture';
const window = { windowId: '7', pid: 42, processStart: '1.2', bundleId: 'test.fixture', app: 'Fixture', title: 'Draft',
  identityVerified: true, onScreen: true, minimized: false, secureInput: false, focusedSecureField: false, focusedTextInput: true,
  windowSubrole: 'AXStandardWindow', bounds: { x: 0, y: 0, width: 100, height: 100 } };
const text = 'Window: "Draft", App: Fixture.\n0 standard window Draft\n\t1 button Press';
const binding = { windowId: '7', processStart: '1.2' };
const UID = process.getuid();

async function harness({ clock, onRead } = {}) {
  const table = { 42: { ppid: 1, command: APP, path: APP } };
  const spawns = [], verifies = [], clicks = [], requests = [];
  const run = (file, argv) => {
    spawns.push(file.split('/').at(-1));
    const pid = Number(argv[argv.indexOf('-p') + 1]), row = table[pid];
    if (file === '/bin/ps' && argv.includes('ppid=')) return `${row.ppid}\n`;
    if (file === '/bin/ps' && argv.includes('comm=')) return `${row?.command ?? ''}\n`;
    if (file === '/usr/sbin/lsof') return row?.path && (row.uid ?? UID) === UID ? `p${pid}\nftxt\nn${row.path}\n` : '';
    throw Error(`unexpected spawn ${file}`);
  };
  let readId = 0, current = structuredClone(window);
  const driver = { ping: async () => ({ build: 'a'.repeat(64) }), async request(method, params, options) {
    requests.push({ method, params: structuredClone(params), timeoutMs: options?.timeoutMs });
    if (method === 'inputGateState') return { enabled: true };
    if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: 42, processStart: '1.2',
      path: '/Applications/Fixture.app' }, windows: [structuredClone(window)] };
    if (method === 'verifyWindowIdentity') { verifies.push(method); return { window: structuredClone(current) }; }
    if (method === 'personState') return { token: 'person', personTookOver: false };
    if (method === 'getAXState') { onRead?.(params); return { window: structuredClone(window), text, readId: ++readId, truncated: false }; }
    if (method === 'click') {
      await options?.beforeInput?.();
      clicks.push(method);
      return { window: structuredClone(window), delivery: 'sent-unverified' };
    }
    assert.fail(method);
  } };
  const safety = createMacSafety({ driver, inputRegistrar: await prepareMacInputRegistrar(driver, 'a'.repeat(64)),
    lease: { acquire: () => 'lease', renew() {}, release() {}, close() {} }, approve: () => true,
    policy: await loadMacAppPolicy({ executable: (pid, timeout) =>
      /^n(.+)$/m.exec(run('/usr/sbin/lsof', ['-a', '-p', String(pid), '-d', 'txt', '-Fn'], { timeout }))?.[1] }),
    targetParents: (pid, budgetMs) => macProcessParents({ pid, run, budgetMs }),
    ownHostPid: macOwnHostPid({ run }),
    ancestry: () => [{ pid: 999, path: '/usr/libexec/fixture-host', bundleId: 'test.host' }],
    permissions: { app() {}, page() {}, sitesLimited: () => false },
    ...clock ? { timingNow: clock } : {} });
  return { safety, verifies, clicks, requests, table, move: bounds => { current = { ...current, bounds }; } };
}
const settle = promise => promise.then(result => ({ ok: true, result }), error => ({ code: error.code, delivery: error.delivery }));

test('GDL1 after a card, a target that became a terminal refuses before input', async () => {
  const h = await harness();
  try {
    await h.safety.request('getApp', { selector: 'Fixture' });
    h.safety.setPolicy({ checkPause() {}, beforeAction: ({ args }) => {
      h.table[42].path = '/Applications/kitty.app/Contents/MacOS/kitty';
      return { args, personWaited: true };
    } });
    const refused = await settle(h.safety.request('click', { ...binding, readId: 1, args: [1] }));
    assert.equal(refused.code, 'FORBIDDEN_TARGET');
    assert.deepEqual(h.clicks, []);
  } finally { await h.safety.close(); }
});

test('GDL1 the cell-end read keeps its own 5 s budget after a page-load wait', async () => {
  const h = await harness();
  try {
    await h.safety.request('getApp', { selector: 'Fixture' });
    h.safety.setPolicy({ checkPause() {}, beforeAction: ({ args }) => ({ args }) });
    await h.safety.request('click', { ...binding, readId: 1, args: [1] }, { cell: 'c', settleLimitMs: 5000 });
    assert.equal(h.requests.findLast(row => row.method === 'click').params.settleCapMs, 5000);
    await h.safety.request('getAXState', binding, { cell: 'c', postRead: true, settleLimitMs: 3700 });
    const read = h.requests.findLast(row => row.method === 'getAXState');
    assert.equal(read.params.read, 'full');
    assert.equal(read.params.settleCapMs, 3700);
    // The wait runs inside the read's request: its budget covers the wait plus the read's own 5 s.
    assert.equal(read.timeoutMs, 8700);
    await h.safety.request('getAXState', binding, { cell: 'c' });
    assert.equal(h.requests.findLast(row => row.method === 'getAXState').params.settleCapMs, undefined);
    assert.equal(h.requests.findLast(row => row.method === 'getAXState').timeoutMs, undefined);
  } finally { await h.safety.close(); }
});
