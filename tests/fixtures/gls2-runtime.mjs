import { objectKeys } from './row-addresses.mjs';
import { PassThrough } from 'node:stream';
import assert from 'node:assert/strict';
import {createOwnRuntime} from '../../plugins/sleight/lib/runtime-select.mjs';
import {createRelay} from '../../plugins/sleight/lib/relay.mjs';
import {prepareMacInputRegistrar} from '../../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { createMacDriverClient } from '../../plugins/sleight/lib/mac-driver/client.mjs';
import { DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS, DRIVER_CODES } from '../../plugins/sleight/lib/mac-driver/protocol.mjs';
import { EventEmitter } from 'node:events';
import { Writable } from 'node:stream';
import { withoutReadReuse } from '../helpers/fresh-admission.mjs';
const window = { windowId: '101', processStart: '100.25', pid: 120, bundleId: 'com.apple.calculator',
  app: 'Calculator', title: 'Calculator', identityVerified: true, onScreen: true, minimized: false,
  bounds: { x: 0, y: 0, width: 320, height: 500 } };
const header = 'Window: "Calculator", App: Calculator.\n0 standard window Calculator, ID: main';
const rows = value => [
  'container ID: keypad',
  ...(value === '735' ? ['\tscroll area ID: StandardResultView', '\t\ttext Description: Last Expression, Value: 15 × 49'] : []),
  `\tscroll area ID: StandardInputView;value:${value}`,
  `\t\ttext Description: Edit field, Value: ${value}`,
  '\tbutton Description: Delete, ID: Delete',
  `\tbutton Description: ${value === '0' ? 'All Clear' : 'Clear'}, ID: ${value === '0' ? 'AllClear' : 'Clear'}`,
  ...['Seven', 'One', 'Multiply', 'Four', 'Three', 'Equals'].map(id => '\tbutton Description: ' + id + ', ID: ' + id),
];
const tree = value => header + '\n' + rows(value).map((row, i) => {
  const indent = /^\t*/.exec(row)[0]; return '\t' + indent + (i + 1) + ' ' + row.slice(indent.length);
}).join('\n');
const binding = { windowId: window.windowId, processStart: window.processStart };
const text = result => result.content.filter(item => item.type === 'text').map(item => item.text).join('\n');

// Keyed recordings explicitly keep the same bank of controls.
export const keyedFixture = (t, options) => fixture(t, { rowKeys: objectKeys, ...options });
export async function fixture(t, { initial = tree('735'), windowPatch, paymentCard, afterClick, plainAction, wireClient, menu, partial, missingRead, changedIdentity, readSequence, menuBounds, twoWindows, realPolicy, compactReads, timeoutMs, delayAction, sentVerified, onRequest, localTools, privateTrace, readTruncated, helperGeneration, replOptions, replSpawn, desktopTurns, freshAdmission, rowKeys } = {}) {
  const keys = text => {
    if (!rowKeys) return {};
    const vector = [rowKeys(text)];
    return wireClient ? { rowKeys: vector } : { [Symbol.for('sleight.rowKeys')]: () => vector };
  };
  let readId = 0, current = initial, id = 0, buffer = '';
  let live = { ...structuredClone(window), ...windowPatch };
  const calls = [], pending = new Map();
  const driver = { get helperGeneration() { return helperGeneration?.(); },
    async restart() {}, async close() {}, async ping() { return { build: 'a'.repeat(64) }; },
    async request(method, params) {
      const selected = twoWindows && (params?.selector === 'Other' || params?.windowId === '102') ? { ...live, windowId: '102' } : live;
      calls.push({ method, params: structuredClone(params) });
      const intercepted = await onRequest?.(method, params, { readId, current, window: structuredClone(selected),
        nextReadId: () => ++readId });
      if (intercepted !== undefined) return rowKeys && intercepted?.text && !intercepted.rowKeys && !intercepted[Symbol.for('sleight.rowKeys')]
        ? { ...intercepted, ...keys(intercepted.text) } : intercepted;
      if (method === 'ping') return { build: 'a'.repeat(64) };
      if (method === 'inputGateState') return { enabled: true };
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid,
        processStart: window.processStart }, windows: [structuredClone(selected)] };
      if (method === 'verifyWindowIdentity') return { window: structuredClone(selected) };
      if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
      if (method === 'personState') return { token: 'fixture', personTookOver: false };
      if (method === 'getAXState') {
        const text = readSequence?.[Math.min(readId, readSequence.length - 1)] ?? current;
        return { window: structuredClone(selected), text, readId: ++readId, truncated: readTruncated?.(current) === true,
          ...keys(text) };
      }
      assert.equal(method, 'click');
      if (delayAction) await new Promise(resolve => setTimeout(resolve, delayAction));
      assert.equal(params.readId, readId, 'native input uses the current admission read');
      current = afterClick?.(current, params.args[0]) ?? current;
      if (menu) live = { ...live, ...changedIdentity, bounds: { ...live.bounds, width: 600, ...menuBounds } };
      return { window: structuredClone(twoWindows ? { ...live, windowId: selected.windowId } : live), readId, delivery: sentVerified ? 'sent-verified' : 'sent-unverified', retry: 'read-first',
        ...afterClick && !plainAction ? {text:current,readId:++readId,truncated:false,
          ...keys(current)} : {},
        ...menu ? { semantics: 'menu-accessibility', ...missingRead ? {} : { text: current, ...keys(current), readId: ++readId, truncated: !!partial } } : {} };
    } };
  const transport = wireClient ? createMacDriverClient({ platform: 'darwin', prepare: async () => ({ status: 'ready', build: 'a'.repeat(64), spawn({ nonce }) {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.stdin = new Writable({ write(bytes, _, done) {
      const request = JSON.parse(bytes); done();
      Promise.resolve().then(async () => {
        const result = request.method === 'ping' ? { protocol: request.protocol, apiVersion: 2, build: 'a'.repeat(64),
          methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'inputGateState', 'personState', 'rendererRestore', 'appModals'] } : await driver.request(request.method, request.params);
        child.stdout.write(JSON.stringify({ protocol: request.protocol, platform: 'darwin', nonce, id: request.id, ok: true, result }) + '\n');
      }).catch(error => child.stdout.write(JSON.stringify({ protocol: request.protocol, platform: 'darwin', nonce,
        id: request.id, ok: false, ...request.context ? { context: request.context } : {},
        error: { code: error.code ?? 'DRIVER_INTERNAL', message: error.message,
          delivery: error.delivery, retry: error.retry, unhealthy: error.unhealthy ?? false, pointerAdvice: error.pointerAdvice,
          next: DRIVER_CODES[error.code ?? 'DRIVER_INTERNAL']?.next } }) + '\n'));
    } });
    child.kill = () => { queueMicrotask(() => child.emit('close', 0)); return true; }; return child;
  } }) }) : driver;
  const inputRegistrar = await prepareMacInputRegistrar(transport, 'a'.repeat(64));
  const createRuntime = () => createOwnRuntime({ driver: transport, compactReads, privateTrace, inputRegistrar,
    lease: { acquire: () => 'fixture', grant: () => ({ token: 'fixture' }), renew() {}, renewGrant() {}, release() {}, close() {} },
    approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1],
    ancestry: () => [{ pid: 500, path: '/fixture/Host' }], ownHostPid: () => false,
    permissions: { app() {}, page() {}, sitesLimited: () => false }, replOptions: { environment: () => ({}), spawn: replSpawn, ...replOptions },
  });
  const runtime = freshAdmission ? withoutReadReuse(createRuntime) : createRuntime();
  const input = new PassThrough(), output = new PassThrough(), bridge = runtime.createTransport(output);
  const relay = createRelay({ clientIn: input, clientOut: bridge.clientOut, serverIn: runtime.serverIn, serverOut: runtime.serverOut,
    nativeMac: true, nativeSession: bridge.nativeSession, documentationTrust: runtime.documentationTrust,
    permissions: { app() {}, page() {}, sitesLimited: () => false }, ownHostPid: () => false,
    paymentCard, localTools, desktopTurns, changeReview: false, warmRepl: false, warmEngine: false, simFocusNote: false, idleTurnEndMs: 0 });
  t.after(async () => { await relay.close(); bridge.close(); await runtime.close(); input.destroy(); output.destroy(); });
  if (!realPolicy) runtime.safety.setPolicy({ checkPause() {}, beforeAction: ({ args }) => ({ args }) });
  output.setEncoding('utf8').on('data', bytes => {
    buffer += bytes;
    for (let end; (end = buffer.indexOf('\n')) >= 0;) {
      const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
      pending.get(message.id)?.(message.result); pending.delete(message.id);
    }
  });
  const call = (name, args, meta) => new Promise(resolve => {
    pending.set(++id, resolve);
    input.write(JSON.stringify({ id, method: 'tools/call', params: { name, arguments: args, _meta: meta } }) + '\n');
  });
  const js = (code, timeout_ms = timeoutMs ?? 30000) => call('js', { code, timeout_ms });
  return { js, call, calls, runtime, change: value => { current = value; }, move: () => { live.bounds.x++; } };
}
