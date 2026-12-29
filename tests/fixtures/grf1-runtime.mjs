// The grf1 runtime harness on recorded trees (moved here from tests/grf1-read-order.test.mjs by gcell1, unchanged
// apart from the exports, so tests/gcell1-cell-rule.test.mjs runs the same driver). A test that mutates a product
// module imports this file dynamically after registering its hook.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { createOwnRuntime } from '../../plugins/sleight/lib/runtime-select.mjs';
import { createRelay } from '../../plugins/sleight/lib/relay.mjs';
import { prepareMacInputRegistrar } from '../../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { darwinEnvironment } from '../../plugins/sleight/lib/platform/paths.mjs';

export const TREES = JSON.parse(readFileSync(new URL('./grf1-recorded-trees.json', import.meta.url), 'utf8'));
export const text = result => result.content.filter(item => item.type === 'text').map(item => item.text).join('\n');
export const GROUP_O = /relay-outcome-read|STALE_READ|READ_FIRST_REQUIRED/;
export const SETTLE = { busyElements: 0, capMs: 5000, currentBusyElements: 0, digestComplete: true, elapsedMs: 120, observer: true,
  quietBasis: 'digest', reason: 'quiet', settled: true };

// A mutable recorded tree. Row n is the line that starts with n after its tabs.
export function recorded(name, treeText) {
  const lines = (treeText ?? TREES[name].text).split('\n');
  const at = n => { const i = lines.findIndex(line => new RegExp(`^\\t*${n} `).test(line)); assert.ok(i > 0, `row ${n}`); return i; };
  const flags = (n, role, { add = [], drop = [] }) => {
    const i = at(n), head = `${n} ${role}`, line = lines[i], end = line.indexOf(head) + head.length;
    const rest = line.slice(end), match = /^ \(([^)]*)\)/.exec(rest);
    const old = match ? match[1].split(', ') : [];
    const next = [...add.filter(flag => !old.includes(flag)), ...old.filter(flag => !drop.includes(flag))];
    lines[i] = line.slice(0, end) + (next.length ? ` (${next.join(', ')})` : '') + rest.slice(match ? match[0].length : 0);
  };
  const focus = (n, role) => {
    for (let i = 1; i < lines.length - 1; i++) lines[i] = lines[i].replace('(focused) ', '').replace('(focused, ', '(');
    flags(n, role, { add: ['focused'] });
    lines[lines.length - 1] = 'The focused UI element is ' + lines[at(n)].trim();
  };
  return { lines, at, flags, focus, edit: (n, change) => { lines[at(n)] = change(lines[at(n)]); }, text: () => lines.join('\n') };
}

export const RUNTIME = {
  lease: { acquire: () => 'fixture', grant: () => ({ token: 'fixture' }), renew() {}, renewGrant() {}, release() {}, close() {} },
  approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1],
  ancestry: () => [{ pid: 500, path: '/fixture/Host' }], ownHostPid: () => false,
  permissions: { app() {}, page() {}, sitesLimited: () => false },
  replOptions: { environment: () => darwinEnvironment() },
};

// Withhold one takeover notice only on the way back to the worker. This
// exercises the parent's independent input latch after a fresh read, which
// the worker would otherwise stop before the parent could see the action.
function omitFirstWitness(t, expected) {
  const hidden = [];
  t.after(() => assert.deepEqual(hidden, [expected]));
  return (...args) => {
    const child = fork(...args);
    const send = child.send.bind(child);
    child.send = (frame, ...rest) => {
      if (!hidden.length && frame.type === 'driver-result' && frame.error?.personTookOver === true) {
        hidden.push(frame.error.code);
        frame = { ...frame, error: { ...frame.error, code: 'DRIVER_PROTOCOL', message: 'Missing witness',
          personTookOver: false } };
      }
      return send(frame, ...rest);
    };
    return child;
  };
}

// act(method, params, tree) applies the recorded effect and returns the driver's reply, or throws a refusal.
export async function fixture(t, { app, title, bundleId, tree: name, treeText, act, onRead = read => read, realPolicy = false, paymentCard, secondWindow = false, decisions = RUNTIME.decisions, direct,
  person = () => ({}), census = () => ({ modal: null, windows: 1 }), resume = () => false, screenshot, parentOnly, stopControl, webBrowser }) {
  const window = { windowId: '39424', processStart: '100.25', pid: 120, bundleId, app, title, identityVerified: true,
    onScreen: true, minimized: false, bounds: { x: 0, y: 0, width: 1200, height: 900 } };
  let readId = 0;
  const tree = recorded(name, treeText), calls = [];
  const read = () => onRead({ text: tree.text(), readId: ++readId, truncated: false });
  const driver = { async restart() {}, async close() {}, async ping() { return { build: 'a'.repeat(64) }; },
    ...stopControl ? { stopHeld: stopControl.stopHeld } : {},
    async request(method, params, { beforeInput } = {}) {
      calls.push({ method, params: structuredClone(params) });
      const bound = secondWindow && (params.windowId ?? params.selector?.windowId) === '39425'
        ? { ...window, windowId: '39425' } : window;
      if (method === 'inputGateState') return { enabled: true };
      if (method === 'resolveApp') return { app: { id: bundleId, name: app, pid: window.pid, processStart: window.processStart }, windows: [bound] };
      if (method === 'verifyWindowIdentity') return { window: bound };
      if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
      // gcell1: the person fields and window census the native driver always reports (DriverPerson.swift, appModals).
      if (method === 'personState') return { token: 'fixture', personTookOver: false, targetActive: false, touchEpoch: 7, strictMode: false, ...person(calls) };
      if (method === 'appModals') return census(calls);
      if (method === 'getAXState') return { window: bound, ...read(),
        ...Number.isFinite(params.settleCapMs) ? { settleMs: 120, nativeSettle: { ...SETTLE, capMs: params.settleCapMs } } : {} };
      if (method === 'getScreenshot' && screenshot) return { window: bound, screenshot };
      assert.ok(['click', 'setValue', 'typeText', 'pressKey', 'performSecondaryAction', 'drag', 'scroll', 'selectText'].includes(method), method);
      const checkpointReason = resume(method, params);
      if (checkpointReason) {
        assert.equal(typeof beforeInput, 'function');
        await beforeInput({ window: bound, ...read(), checkpointReason });
      }
      const before = tree.text(), reply = await act(method, params, tree, beforeInput);
      const own = reply.read === 'before' ? onRead({ text: before, readId: ++readId, truncated: false }) : reply.read ? read() : {};
      return { window: bound, ...own, ...reply, read: undefined };
    } };
  const runtime = createOwnRuntime({ driver, inputRegistrar: await prepareMacInputRegistrar(driver, 'a'.repeat(64)), ...RUNTIME, decisions, direct,
    ...stopControl ? { runtimeHost: { setStopInput: stopControl.setStopInput }, stopControl } : {},
    ...parentOnly ? { replOptions: { ...RUNTIME.replOptions, spawn: omitFirstWitness(t, parentOnly) } } : {} });
  return { ...await connect(t, runtime, app, { realPolicy, paymentCard, stopControl, webBrowser }), calls,
    inputs: () => calls.filter(row => ['click', 'drag', 'setValue', 'typeText', 'pressKey', 'performSecondaryAction'].includes(row.method))
      .map(row => [row.method, ...row.params.args]) };
}
export async function connect(t, runtime, app, { realPolicy = false, paymentCard, stopControl, webBrowser } = {}) {
  let id = 0, buffer = '';
  const pending = new Map();
  const input = new PassThrough(), output = new PassThrough(), bridge = runtime.createTransport(output);
  const relay = createRelay({ clientIn: input, clientOut: bridge.clientOut, serverIn: runtime.serverIn, serverOut: runtime.serverOut,
    nativeMac: true, webBrowser, nativeSession: bridge.nativeSession, documentationTrust: runtime.documentationTrust,
    ...stopControl ? { stopEngine: runtime.stopEngine, inspectInput: async () => ({ ok: true }) } : {},
    permissions: { app() {}, page() {}, sitesLimited: () => false }, ownHostPid: () => false,
    changeReview: false, warmRepl: false, warmEngine: false, simFocusNote: false, idleTurnEndMs: 0, ...paymentCard ? { paymentCard } : {} });
  t.after(async () => { await relay.close(); bridge.close(); await runtime.close(); input.destroy(); output.destroy(); });
  // realPolicy keeps the relay's own native policy (payment, consent, pause, identity, flow rules).
  if (!realPolicy) runtime.safety.setPolicy({ checkPause() {}, beforeAction: ({ args }) => ({ args }) });
  output.setEncoding('utf8').on('data', bytes => {
    buffer += bytes;
    for (let end; (end = buffer.indexOf('\n')) >= 0;) {
      const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
      pending.get(message.id)?.(message.result); pending.delete(message.id);
    }
  });
  const js = code => new Promise(resolve => {
    pending.set(++id, resolve);
    input.write(JSON.stringify({ id, method: 'tools/call', params: { name: 'js', arguments: { code } } }) + '\n');
  });
  const acquired = await js(`let app = await cua.getApp(${JSON.stringify(app)});`);
  assert.equal(acquired.isError, false, text(acquired));
  return { js, runtime, cancelCurrent() {
    input.write(JSON.stringify({ method: 'notifications/cancelled', params: { requestId: id } }) + '\n');
  } };
}
export const notDone = out => out.split('\n').filter(line => /not done \([A-Z_]+\)/.test(line));

// as3-firefox survey-p10 (gint27-run1, -G-r1). A radio click's reply carries its own read and requiresRead, so the
// next number met relay-outcome-read on the base (the recorded cut: "4 click(85) refused TARGET_CHANGED"). The
// first input turns Reload on and takes focus off the web area (the slot's next read). The 2-star image fills the
// rating text, and the score click is the read the slot took after the score (tool result 39).
export const SURVEY = { app: 'Firefox', title: 'Customer survey · Tidewell', bundleId: 'org.mozilla.firefox', tree: 'surveyShown' };
export function surveyAct(method, params, tree) {
  const [n, value] = params.args;
  if (method === 'setValue') { tree.edit(n, line => `${line}, Value: ${value}`); return { delivery: 'sent-verified' }; }
  assert.equal(method, 'click');
  if (n === 167 && tree.lines.length === TREES.surveyShown.text.split('\n').length) {
    tree.lines.splice(0, tree.lines.length, ...TREES.surveyAfterScore.text.split('\n'));
  } else {
    if (/\b14 button \(disabled\) Description: Reload$/.test(tree.lines[tree.at(14)])) {
      tree.flags(14, 'button', { drop: ['disabled'] }); tree.flags(29, 'web area', { drop: ['focused'] });
    }
    if (/ radio button /.test(tree.lines[tree.at(n)])) {
      tree.flags(n, 'radio button', { add: ['checked'] }); tree.edit(n, line => line.replace(/Value: 0$/, 'Value: 1'));
      tree.focus(n, 'radio button');
    }
    if (n === 149) tree.edit(154, line => line.replace('No rating yet.', 'You rated 2 out of 5.'));
  }
  return { delivery: 'sent-verified', requiresRead: true, read: true };
}
