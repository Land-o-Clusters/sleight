import { keyedRead } from './row-addresses.mjs';
// Inert Mac driver. Real worker, dispatcher, policy entry, ticket and output callback.
import assert from 'node:assert/strict';
import { parseDecision } from './decision-wire.mjs';
import { readFileSync } from 'node:fs';
import { createOwnRuntime } from '../../plugins/sleight/lib/runtime-select.mjs';
import { prepareMacInputRegistrar } from '../../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { operationChannel } from '../../plugins/sleight/lib/mac-driver/client.mjs';
import { REPL_NODE_UNSUPPORTED } from '../../plugins/sleight/lib/repl/client.mjs';

export const worker = { skip: !process.allowedNodeEnvironmentFlags.has('--allow-net') && REPL_NODE_UNSUPPORTED, timeout: 15000 };
export const initial = 'https://example.test/start', target = 'https://example.test/end';
export const window = { windowId: '101', pid: 120, processStart: '100.25', app: 'Safari', bundleId: 'com.apple.Safari',
  title: 'Shop', identityVerified: true, onScreen: true, minimized: false, bounds: { x: 0, y: 0, width: 800, height: 600 } };
const page = (url, value) => [
  'Window: "Shop", App: Safari.',
  '0 standard window Shop, ID: SafariWindow?IsSecure=false',
  '\t1 toolbar',
  '\t\t2 text field (focused, settable) Description: smart search field, Value: ' + value +
    ', ID: WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD, Selected text: ' + String.fromCharCode(96) + value + String.fromCharCode(96),
  '\t3 tab group',
  '\t\t4 container ID: BrowserView?IsPageLoaded=true',
  '\t\t\t5 web area Description: Shop, URL: ' + url,
  '\t\t\t\t6 link Next',
  '\t\t\t\t7 text Omitted',
  'The focused UI element is 2 text field',
].join('\n');
export const decisions = result => result.content.filter(item => item.type === 'text' && item.text.startsWith('{"v":1,'))
  .map(item => parseDecision(item.text));
// Keep the real dispatcher, worker and inert post sink. Import a private
// variant of just the parent check under test, without modifying the checkout.
export async function withoutSafetyCheck(anchor, replacement = '', inRuntime = false) {
  const lib = new URL('../../plugins/sleight/lib/', import.meta.url);
  const encode = text => 'data:text/javascript;base64,' + Buffer.from(text.replaceAll(
    /from '(\.\.?\/[^']+)'/g, (_, path) => "from '" + new URL(path, lib).href + "'")).toString('base64');
  const safety = readFileSync(new URL('mac-safety.mjs', lib), 'utf8');
  const runtime = readFileSync(new URL('runtime-select.mjs', lib), 'utf8');
  assert.equal((inRuntime ? runtime : safety).split(anchor).length, 2, anchor);
  if (inRuntime) return (await import(encode(runtime.replace(anchor, replacement)))).createOwnRuntime;
  const variant = encode(safety.replace(anchor, replacement));
  return (await import(encode(runtime.replace("from './mac-safety.mjs'", "from '" + variant + "'")))).createOwnRuntime;
}
export const keyedFixture = (t, options) => runtimeFixture(t, options, keyedRead);
export async function runtimeFixture(t, options = {}, observation = read => read) {
  let id = 0, readId = 0, buffer = '', live = false, token = 'lease', generation = 'first', person = 1;
  let url = initial, value = initial, observed = { ...window }, limited = false;
  if (options.firefox) Object.assign(observed, { bundleId: 'org.mozilla.firefox', app: 'Firefox', title: 'Shop — Mozilla Firefox' });
  if (options.title) observed.title = options.title;
  const tree = () => url !== initial && options.landing ? options.landing : options.tree ?? (options.firefox ? [
    'Window: "Shop — Mozilla Firefox", App: Firefox.',
    '0 standard window Shop — Mozilla Firefox',
    '\t1 toolbar Description: Navigation',
    '\t\t2 combo box (settable) Description: Search with Google or enter address, Value: ' + value,
    '\t\t3 button Description: Reload',
    '\t4 web area Description: Shop, URL: ' + url,
    'The focused UI element is 4 web area',
  ].join('\n') : page(url, value));
  let owner, cursor;
  const wire = { id: 1, platform: 'darwin', protocol: 'sleight.driver/1', nonce: 'b'.repeat(64) };
  const progress = previous => owner.progress({ ...wire, token: owner.token, checkpoint: 'operation', cursor: cursor++, previous });
  const calls = [], posts = [], groups = [], pending = new Map();
  const control = { revoke: () => { token = 'other'; }, restart: () => { generation = 'second'; },
    replace: patch => { observed = { ...observed, ...patch }; }, restrict: () => { limited = true; },
    touch: () => { person++; } };
  const driver = {
    ping: async () => ({ build: 'a'.repeat(64) }), async restart() {}, async close() {},
    supports: method => ['appModals', 'personState', 'operation', 'getAXState', 'rendererHold'].includes(method),
    get helperGeneration() { return generation; },
    async beginOperation(plan, check) {
      check();
      assert.equal(live, false);
      groups.push(plan);
      options.started?.(control);
      live = true;
      if (options.firefox || options.combined) {
        owner = operationChannel(plan, { checkActive: check });
        owner.attach(wire, () => {}); cursor = 0; progress(null);
      }
      return { async run(task) { check(); return task(); },
        get receipts() { return owner.receipts; },
        async finish() { check(); owner?.finish(); live = false; }, async cancel() { live = false; } };
    },
    async request(method, params, request) {
      const call = { method, live, params: structuredClone(params) };
      calls.push(call);
      if (!owner || !live) return observation(await this.respond(method, params, request));
      const frame = owner.frame({ ...wire, method, params, id: cursor + 1, deadline: Date.now() + 5000 }, () => {});
      const result = observation(await this.respond(method, params, request));
      call.answer = structuredClone(result);
      progress({ ...wire, id: frame.request.id, result, ok: true });
      return result;
    },
    async respond(method, params, request) {
      if (method === 'inputGateState') return { enabled: true };
      if (method === 'resolveApp') return { app: { id: observed.bundleId, name: observed.app,
        pid: observed.pid, processStart: observed.processStart }, windows: [observed] };
      if (method === 'verifyWindowIdentity') return { window: observed };
      if (method === 'rendererHold') return options.hold?.(params.args[0].hold) ??
        (params.args[0].hold === 'begin' ? { held: true, attempted: true } : { restored: true });
      if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
      if (method === 'appModals') return { modal: null, windows: 1,
        ...params.openEnvelope?.phase === 'start' ? { openStepToken: '45a33f23-df5f-4d16-9797-2d81c1a06a51' } : {} };
      if (method === 'personState') return { window: observed, token: 'quiet', personTookOver: false, targetActive: false,
        inputSource: 'session tap', strictMode: true, touchEpoch: person };
      if (method === 'getAXState') return { window: observed, readId: ++readId, text: tree(), truncated: false, settled: true };
      if (['typeText', 'pressKey', 'click', 'setValue'].includes(method)) {
        const resume = options.resume?.(method, { text: page(url, value), readId, window: observed, truncated: false });
        if (resume) await request.beforeInput(resume.observation, resume.receiver);
        options.beforePost?.(control, posts.length);
        request.checkActive();
        posts.push([method, ...params.args]);
        if (method === 'typeText') value = params.args[0];
        if (method === 'setValue') {
          assert.equal(params.args[0], 2);
          value = params.args[1];
        }
        if (method === 'pressKey' && params.args[0] === 'Return') url = value;
        return { window: observed, delivery: 'sent-verified', personTookOver: false, focusChanged: false, clipboard: 'untouched',
          ...method === 'typeText' ? { charactersDelivered: value.length } : { keysDelivered: 1 },
          ...options.firefox && params.openLocation ? { firefoxOpenTab: 'ready' } : {}, ...options.result?.(method) };
      }
      assert.fail(method);
    },
  };
  const runtime = (options.create ?? createOwnRuntime)({
    driver, inputRegistrar: await prepareMacInputRegistrar(driver, 'a'.repeat(64)), decisions: options.decisions,
    lease: { acquire: () => 'fixture', grant: () => ({ token }), renewGrant() {}, renew() {}, release() {}, close() {},
      withGrant(key, expected, op) { assert.equal(expected, token); return op(); } },
    approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1], ancestry: () => [{ pid: 500, path: '/fixture/Host' }],
    permissions: { app() {}, page: () => limited ? 'blocked' : undefined, sitesLimited: () => limited },
    replOptions: options.replOptions ?? { environment: () => ({}) },
  });
  t.after(() => runtime.close());
  runtime.safety.setPolicy({ checkPause() {}, inspectHelperStep: () => true,
    beforeAction: action => ({ args: action.args, noApprovalWait: true, ...options.policy?.(action, control) }) });
  runtime.serverOut.setEncoding('utf8').on('data', bytes => {
    buffer += bytes;
    for (let at; (at = buffer.indexOf('\n')) >= 0;) {
      const message = JSON.parse(buffer.slice(0, at)); buffer = buffer.slice(at + 1);
      runtime.safety.guardResult(message);
      const result = runtime.safety.displayResult(message.id, options.project?.(message.result) ?? message.result);
      runtime.safety.recordDelivery(result, options.delivery?.());
      pending.get(message.id)?.(result); pending.delete(message.id);
    }
  });
  const js = code => new Promise(resolve => {
    pending.set(++id, resolve);
    runtime.serverIn.write(JSON.stringify({ id, method: 'tools/call', params: { name: 'js', arguments: { code } } }) + '\n');
  });
  const acquired = await js(options.cell?.(observed.windowId) ?? 'let app = await cua.getApp(' + JSON.stringify(observed.app) + ');' +
    (options.combined ? '\nawait app.open(' + JSON.stringify(target) + ');\nawait app.getAXState();' : ''));
  assert.equal(acquired.isError, false, JSON.stringify(acquired));
  return { acquired, calls, posts, groups, js, control, needsRead: () => runtime.safety.needsDecisionRead(window),
    batchPermit() {
      const binding = { windowId: observed.windowId, processStart: observed.processStart, readId };
      const authority = runtime.safety.operationAuthority(binding, { cell: 2, verbId: 1, verb: 'fillBatch', isActive: () => true });
      return () => authority.checkPermit(binding);
    },
    open: (suffix = '') => js('await app.open(' + JSON.stringify(target) + '); ' + suffix) };
}
