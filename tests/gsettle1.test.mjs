import { keyedRead } from './fixtures/row-addresses.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { withoutReadReuse } from './helpers/fresh-admission.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { PassThrough } from 'node:stream';

// gsettle1: a browser navigation's native wait ends once the new page is usable (DriverSettle.swift, reason
// "navigation-ready"), while AX may still report changes. The parent must say so, and the next action must still
// run the same checks as after quiet, whether admission walks or uses the displayed read (D138).
// Each broken variant runs this file with GSETTLE1_JS_MUTANT=<name> and must fail.
const mutations = {
  'no-sheet': ['mac-safety.mjs', '!nativeModalRow.test(admissionSnapshot.text)) admitted.noSheet = true;',
    '!nativeModalRow.test(admissionSnapshot.text)) {}'],
  notice: ['runtime-select.mjs', "} else if (settleReceipt?.reason === 'navigation-ready' && settleReceipt.stillChanging === true) {",
    '} else if (false) {'],
  status: ['repl/cell-change.mjs', "if (nativeSettle.stillChanging === true) return 'page may be incomplete, still changing';", ''],
  wording: ['mac-driver/protocol.mjs', 'sleight: page may be incomplete, still changing', 'sleight: page ready, still changing'],
  'retain-early-landing': ['runtime-select.mjs', 'reply.settled === true && !action.openStillChanging && reply.personTookOver === false',
    'reply.settled === true && reply.personTookOver === false'],
  // A gated open may share a published landing. Ignoring the publication census would hide a late sheet.
  'reuse-fresh-landing-for-display': ['mac-safety.mjs', 'if (answer?.modal !== null || publish && (',
    'if (!publish && answer?.modal !== null || publish && ('],
};
let hook;
if (process.env.GSETTLE1_JS_MUTANT) {
  const [file, before, after] = mutations[process.env.GSETTLE1_JS_MUTANT] ?? [];
  assert.ok(file, 'known broken variant');
  const target = new URL('../plugins/sleight/lib/' + file, import.meta.url).href;
  hook = registerHooks({ load(url, context, next) {
    const result = next(url, context);
    if (url !== target) return result;
    assert.equal(String(result.source).split(before).length, 2, 'one mutation anchor: ' + before);
    return { ...result, source: String(result.source).replace(before, after) };
  } });
}
const { settleStatus } = await import('../plugins/sleight/lib/repl/cell-change.mjs');
const { MAC_DRIVER_READ_NOTICES } = await import('../plugins/sleight/lib/mac-driver/protocol.mjs');
const { createOwnRuntime } = await import('../plugins/sleight/lib/runtime-select.mjs');
const { createRelay } = await import('../plugins/sleight/lib/relay.mjs');
const { prepareMacInputRegistrar } = await import('../plugins/sleight/lib/mac-driver/input-registrar.mjs');
const { darwinEnvironment } = await import('../plugins/sleight/lib/platform/paths.mjs');
hook?.deregister();

// The receipt fields are DriverSettle.swift result() for the new exit, and its ordinary quiet exit for the control.
const NAVIGATION_READY = { busyElements: 0, capMs: 5000, currentBusyElements: 0, digestComplete: true, elapsedMs: 210,
  observer: true, quietBasis: 'navigation-ready', reason: 'navigation-ready', settled: true, stillChanging: true };
const QUIET = { busyElements: 0, capMs: 5000, currentBusyElements: 0, digestComplete: true, elapsedMs: 300,
  observer: true, quietBasis: 'digest', reason: 'quiet', settled: true };

test('the settle status names a navigation that ended while the page still changed', () => {
  assert.equal(MAC_DRIVER_READ_NOTICES.pageChanging, 'sleight: page may be incomplete, still changing');
  assert.equal(settleStatus(NAVIGATION_READY, 'tree'), 'page may be incomplete, still changing');
  assert.equal(settleStatus(QUIET, 'tree'), 'settled');
  assert.equal(settleStatus({ ...NAVIGATION_READY, pageLoading: true }, 'tree'), 'still loading');
});

const text = result => result.content.filter(item => item.type === 'text').map(item => item.text).join('\n');
const lease = { acquire: () => 'fixture', grant: () => ({ token: 'fixture' }), renew() {}, renewGrant() {}, release() {}, close() {} };
const RUNTIME = { lease, approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1],
  ancestry: () => [{ pid: 500, path: '/fixture/Host' }], ownHostPid: () => false,
  permissions: { app() {}, page() {}, sitesLimited: () => false }, replOptions: { environment: () => darwinEnvironment() } };
function connect(t, runtime) {
  let id = 0, buffer = '';
  const pending = new Map();
  const input = new PassThrough(), output = new PassThrough(), bridge = runtime.createTransport(output);
  const relay = createRelay({ clientIn: input, clientOut: bridge.clientOut, serverIn: runtime.serverIn, serverOut: runtime.serverOut,
    nativeMac: true, nativeSession: bridge.nativeSession, documentationTrust: runtime.documentationTrust,
    permissions: { app() {}, page() {}, sitesLimited: () => false }, ownHostPid: () => false,
    changeReview: false, warmRepl: false, warmEngine: false, simFocusNote: false, idleTurnEndMs: 0 });
  t.after(async () => { await relay.close(); bridge.close(); await runtime.close(); input.destroy(); output.destroy(); });
  runtime.safety.setPolicy({ checkPause() {}, beforeAction: ({ args }) => ({ args }) });
  output.setEncoding('utf8').on('data', bytes => {
    buffer += bytes;
    for (let end; (end = buffer.indexOf('\n')) >= 0;) {
      const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
      pending.get(message.id)?.(message.result); pending.delete(message.id);
    }
  });
  const call = (name, args) => new Promise(resolve => {
    pending.set(++id, resolve);
    input.write(JSON.stringify({ id, method: 'tools/call', params: { name, arguments: args } }) + '\n');
  });
  return { js: code => call('js', { code }) };
}

// A generic browser-shaped window. The rows follow the bank shop's product link and landing page.
const window = { windowId: '201', processStart: '200.5', pid: 220, bundleId: 'org.test.Browser',
  app: 'Browser', title: 'Shop', identityVerified: true, onScreen: true, minimized: false,
  bounds: { x: 0, y: 0, width: 900, height: 700 } };
const shop = ['Window: "Shop", App: Browser.', '0 standard window (focused) Shop',
  '\t1 web area Shop, URL: http://127.0.0.1:5421/shop/', '\t\t2 link Fjord mug'];
const product = ['Window: "Shop", App: Browser.', '0 standard window (focused) Shop',
  '\t1 web area Fjord mug, URL: http://127.0.0.1:5421/shop/product/fjord', '\t\t2 heading Fjord mug',
  '\t\t3 button Add to cart', '\t\t4 link Back to shop', '\t\t5 text field (settable) Quantity, Value: 1'];
const lateSheet = ['\t6 sheet', '\t\t7 text Leave this page?', '\t\t8 button Stay'];

async function fixture(t, { receipt, sheetLater = false, dialogLater = false, freshAdmission = false }) {
  let readId = 0, page = 'shop', postReads = 0;
  const calls = [], posts = [];
  const driver = { async restart() {}, async close() {}, async ping() { return { build: 'a'.repeat(64) }; },
    async request(method, params) {
      calls.push([method, structuredClone(params)]);
      if (method === 'inputGateState') return { enabled: true };
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid,
        processStart: window.processStart }, windows: [window] };
      if (method === 'verifyWindowIdentity') return { window };
      if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
      if (method === 'personState') return { token: 'fixture', personTookOver: false };
      // A dialog in another window of the app, up after the navigation's early end (D7a).
      if (method === 'appModals') return dialogLater && postReads > 0 ? { modal: 'dialog', windows: 2 } : { modal: null, windows: 1 };
      if (method === 'getAXState') {
        readId++;
        const settling = Number.isFinite(params.settleCapMs);
        if (settling) postReads++;
        // The next walk sees the sheet even if a kept click reached the helper first.
        const rows = page === 'shop' ? shop : [...product, ...sheetLater && postReads > 0 && !settling ? lateSheet : []];
        return keyedRead({ window, text: [...rows, `The focused UI element is 0 standard window (focused) Shop`].join('\n'), readId,
          truncated: false, ...settling ? { settleMs: receipt.elapsedMs, settled: receipt.settled, nativeSettle: receipt } : {} });
      }
      assert.ok(['click', 'setValue', 'typeText'].includes(method), method);
      // DriverInputTicket.sheetFault(posted: false). Without the parent's noSheet flag the fake posts,
      // so dropping that flag fails the zero-post check even if the next walk sees the sheet.
      if (sheetLater && postReads > 0 && params.noSheet === true)
        throw Object.assign(Error('TARGET_CHANGED step=sheet-read'), {
          code: 'TARGET_CHANGED', delivery: 'not-sent', retry: 'safe', reason: 'sheet needs a read',
        });
      posts.push([method, ...params.args]);
      page = 'product';
      return { window, delivery: 'sent-unverified', retry: 'read-first' };
    } };
  const inputRegistrar = await prepareMacInputRegistrar(driver, 'a'.repeat(64));
  const createRuntime = () => createOwnRuntime({ driver, inputRegistrar, ...RUNTIME });
  const runtime = freshAdmission ? withoutReadReuse(createRuntime) : createRuntime();
  const f = connect(t, runtime);
  const acquired = await f.js('let app = await cua.getApp("Browser");');
  assert.equal(acquired.isError, false, text(acquired));
  return { ...f, calls, posts, readId: () => readId };
}
const shape = calls => calls.map(([method, params]) => [method, Object.keys(params ?? {}).sort().join(',')]);

// D157 (strip1a, strip1b): input sends on the current map with no admission read, kept-read or sheet flag, so the
// late-sheet and fresh-admission variants are gone. The settle's exit reason still changes nothing about the next click.
test("after a navigation's early end the next click sends exactly as after quiet",
  { skip: replWorkerSkip, timeout: 60000 }, async t => {
    const outcomes = {};
    for (const [name, receipt] of [['quiet', QUIET], ['navigation-ready', NAVIGATION_READY]]) {
      const f = await fixture(t, { receipt });
      const landed = text(await f.js('await app.click(2);'));
      assert.match(landed, /heading Fjord mug/, landed);
      assert.equal(landed.includes(MAC_DRIVER_READ_NOTICES.pageChanging), name === 'navigation-ready', landed);
      assert.doesNotMatch(landed, /page loading/, landed);
      const before = f.calls.length;
      const next = await f.js('await app.click(3);');
      const cell = f.calls.slice(before);
      assert.equal(next.isError, false, text(next));
      assert.deepEqual(f.posts, [['click', 2], ['click', 3]], text(next));
      assert.deepEqual(cell.filter(([method]) => method === 'getAXState' || method === 'click').map(([method]) => method),
        ['click', 'getAXState'], text(next));
      outcomes[name] = shape(cell);
    }
    assert.deepEqual(outcomes['navigation-ready'], outcomes.quiet);
    t.diagnostic(`next action: ${outcomes.quiet.map(row => row[0]).join(' > ')}`);
  });

// The live probe's projection (bench/release-ab/v200/driver-probe.mjs): roles and counts only, never AX text.
test('the probe projects landing facts, settle exits and later changes without AX text', async () => {
  const { landingSample, laterChange, settleExits } = await import('../bench/release-ab/v200/driver-probe.mjs');
  const outcome = ['Window: "Shop", App: Firefox.', '0 standard window Shop', '\t1 button Back',
    '\t2 web area Fjord mug, URL: http://127.0.0.1:5420/t/handoff/shop/product/fjord', '\t\t40 heading Fjord mug, Value: 1',
    '\t\t56 button Add to cart'].join('\n');
  const later = outcome.replace('\t1 button Back', '\t1 button (disabled) Back') + '\n\t\t57 text Ships in 2 days';
  assert.deepEqual(landingSample(outcome, { heading: 'Fjord mug', button: 'Add to cart' }), { headingPresent: true, buttonEnabled: true });
  assert.deepEqual(landingSample(outcome.replace('heading Fjord mug', 'heading Shop'), { heading: 'Fjord mug', button: 'Add to cart' }),
    { headingPresent: false, buttonEnabled: true });
  assert.deepEqual(landingSample(outcome.replace('button Add to cart', 'button (disabled) Add to cart'),
    { heading: 'Fjord mug', button: 'Add to cart' }), { headingPresent: true, buttonEnabled: false });
  const change = laterChange(outcome, later);
  assert.deepEqual(change, { rowsBefore: 5, rowsAfter: 6, added: { count: 2, roles: { 'chrome button': 1, 'page text': 1 } },
    removed: { count: 1, roles: { 'chrome button': 1 } } });
  assert.doesNotMatch(JSON.stringify(change), /Ships|Back|Fjord/);
  assert.deepEqual(settleExits({ actions: [{ method: 'click', nativeSettle: { reason: 'cap', elapsedMs: 180 },
    postReads: [{ nativeSettle: NAVIGATION_READY }] }] }),
  [{ reason: 'cap', elapsedMs: 180, stillChanging: false }, { reason: 'navigation-ready', elapsedMs: 210, stillChanging: true }]);
});

// D157 deleted the other-window dialog check and the open steps' landing, cleanup and display reads.

