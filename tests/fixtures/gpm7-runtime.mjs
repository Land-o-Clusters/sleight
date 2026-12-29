import { objectKeys } from './row-addresses.mjs';
// The real runtime, relay and driver client over an in-memory native wire.
// No native process, app, card or screen capture is started by this fixture.
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../../scripts/temp-leftovers.mjs';
import { runOwnRuntime } from '../../plugins/sleight/lib/runtime-select.mjs';
import { createMacDriverClient } from '../../plugins/sleight/lib/mac-driver/client.mjs';
import { prepareMacInputRegistrar } from '../../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { DRIVER_CODES, DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS } from '../../plugins/sleight/lib/mac-driver/protocol.mjs';
import { PreapprovedApps } from '../../plugins/sleight/lib/preapproved.mjs';

// Above both Linux and macOS PID limits, even in a fresh container.
export const fixturePid = 5_000_120;
export const plain = value => value?.content?.filter(row => row.type === 'text').map(row => row.text).join('\n') ?? '';
export const settle = () => new Promise(resolve => setImmediate(resolve));
export const keyedRuntime = (t, options) => parityRuntime(t, { ...options, fixedRows: true });
export async function parityRuntime(t, options = {}) {
  let window = { windowId: '101', pid: fixturePid, processStart: '100.25', bundleId: 'com.apple.TextEdit',
    app: 'TextEdit', title: 'Draft', identityVerified: true, onScreen: true, minimized: false,
    bounds: { x: 0, y: 0, width: 800, height: 600 } };
  const calls = [], cards = [], writes = [], notices = [], pending = new Map();
  let readId = 0, serial = 0, buffer = '';
  const build = options.launch ? (await import('../../plugins/sleight/lib/mac-driver/build.mjs')).macDriverBuildInfo().build : 'a'.repeat(64);
  const driverOptions = { platform: 'darwin', ...options.driverTimeoutMs ? {timeoutMs:options.driverTimeoutMs} : {}, ...options.hoverStopControl ? {stopControl:options.hoverStopControl} : {}, prepare: async () => ({ status: 'ready', build, binarySha256: options.binarySha256,
    spawn({ nonce }) {
      const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
      const admissions = new Map();
      const starts = new Set();
      child.stdin = new Writable({ write(bytes, _, done) {
        const request = JSON.parse(bytes); done();
        if (options.control?.(request, child)) return;
        // Cancellation is out of band. The pending request still supplies the delivery reply.
        if (request.control === 'cancel' && options.onCancel) return options.onCancel(request.id);
        if (request.control === 'person-start') {
          assert.equal(request.nonce, nonce);
          assert.ok(Number.isSafeInteger(request.id) && request.id > 0);
          starts.add(request.id);
          queueMicrotask(() => child.stdout.write(JSON.stringify({ ...request, control: 'person-started' }) + '\n'));
          return;
        }
        if (request.personStart !== undefined) assert.ok(starts.delete(request.personStart));
        if (request.control === 'live-end' && options.liveEnd) {
          options.liveEnd();
          return;
        }
        if (['allow', 'deny'].includes(request.control)) {
          admissions.get(request.id)?.(request.control === 'allow');
          admissions.delete(request.id);
          return;
        }
        Promise.resolve().then(async () => {
          const { method, params } = request;
          calls.push({ method, params: structuredClone(params) });
          const paused = request.personStart !== undefined && options.personWait?.(request);
          if (paused || (params.checkFieldReceiver === true && options.fieldReceiver)) {
            const allowed = await new Promise(resolve => {
              admissions.set(request.id, resolve);
              child.stdout.write(JSON.stringify({ protocol: request.protocol, platform: 'darwin', nonce,
                id: request.id, ...paused ? { checkpoint: 'person-wait' }
                  : { checkpoint: 'field-receiver', receiver: options.fieldReceiver(method, params) } }) + '\n');
            });
            if (!allowed) {
              child.stdout.write(JSON.stringify({ protocol: request.protocol, platform: 'darwin', nonce,
                id: request.id, ok: false, error: { code: 'PERSON_TOOK_OVER', message: 'Input was cancelled.',
                  next: DRIVER_CODES.PERSON_TOOK_OVER.next, unhealthy: false, delivery: 'not-sent', retry: 'safe' } }) + '\n');
              return;
            }
          }
          const error = options.nativeError && await options.nativeError(method, params, request);
          if (error) {
            child.stdout.write(JSON.stringify({ protocol: request.protocol, platform: 'darwin', nonce,
              id: request.id, ok: false, ...request.context ? { context: request.context } : {}, error }) + '\n');
            return;
          }
          let result;
          const intercepted = await options.nativeRequest?.(method, params, structuredClone(window), request);
          if (intercepted !== undefined) result = intercepted;
          else if (method === 'ping') result = { protocol: request.protocol, apiVersion: 2, build, liveObservation: !!options.liveEnd, personStart: options.personStart ?? true,
            methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'inputGateState', 'personState', 'rendererRestore', 'localTool'] };
          else if (method === 'inputGateState') result = { enabled: true };
          else if (method === 'resolveApp') {
            const path = '/System/Applications/TextEdit.app';
            result = { app: { id: window.bundleId, name: window.app, pid: window.pid, running: true,
              processStart: window.processStart, path, ...params.inspectGrant ? { identity: {
                bundleId: window.bundleId, path, executablePath: path + '/Contents/MacOS/TextEdit',
                codeIdentifier: window.bundleId, teamIdentifier: '', signingAuthority: 'apple', cdHash: 'a'.repeat(40),
              } } : {} }, windows: [structuredClone(window)] };
          }
          else if (method === 'verifyWindowIdentity') result = { window: structuredClone(window) };
          else if (method === 'rendererRestore') result = { restored: true, token: params.args[0].lease.token };
          else if (method === 'personState') result = { token: 'fixture', personTookOver: false };
          else if (method === 'modifiers') result = { window: structuredClone(window), delivery: 'not-sent' };
          else if (method === 'getAXState') result = { window: structuredClone(window), readId: ++readId, truncated: false,
            text: `Window: "${window.title}", App: TextEdit.\n0 standard window ${window.title}\n\t1 button Done${options.extraTree ?? ''}` };
          else if (method === 'localTool') result = options.localReply?.(params.args) ?? { ok: true, apps: ['Fixture'] };
          else assert.fail('unexpected native request: ' + method);
          if (options.fixedRows && result?.text && result.readId && !result.rowKeys && /^0 /m.test(result.text)) result = { ...result, rowKeys: [objectKeys(result.text)] };
          child.stdout.write(JSON.stringify({ protocol: request.protocol, platform: 'darwin', nonce,
            id: request.id, ok: true, result }) + '\n');
        }).catch(error => child.emit('error', error));
      } });
      child.kill = () => { queueMicrotask(() => child.emit('close', 0)); return true; };
      return child;
    },
  }) };
  if (options.prepare) driverOptions.prepare = options.prepare;
  const driver = options.launch ? undefined : createMacDriverClient(driverOptions);
  const registrar = driver && await prepareMacInputRegistrar(driver, build);
  const input = new PassThrough(), output = new PassThrough();
  output.setEncoding('utf8').on('data', chunk => {
    buffer += chunk;
    for (let end; (end = buffer.indexOf('\n')) >= 0;) {
      const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
      if (pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); }
      else {
        notices.push(message);
        // options.elicit answers the client's cards; undefined leaves one open.
        const answer = message.method === 'elicitation/create' ? options.elicit?.(message) : undefined;
        if (answer !== undefined) input.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: answer }) + '\n');
      }
    }
  });
  // options.enroll opts in to GT1 enrollment: true records and succeeds, a function decides. The in-memory list then
  // carries the team, as the live reload of the real file would.
  let list = new PreapprovedApps({ version: 1, apps: options.preapproved ?? [] });
  const enrolls = [];
  const enroll = options.enroll === undefined ? undefined : async (app, team, extra) => {
    enrolls.push([app, team]);
    const result = options.enroll === true ? (extra?.audit?.('enrolled'), 'enrolled') : await options.enroll(app, team, extra);
    if (result === 'enrolled') list = new PreapprovedApps({ version: 1,
      apps: (options.preapproved ?? []).map(entry => entry.app === app ? { ...entry, launchTeam: team } : entry) });
    return result;
  };
  const directory = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-gpm7-')));
  const start = options.launch ? ownRuntimeOptions => options.launch({ platform: 'darwin', directBrowser: null,
    sweepClipboard: async () => {}, ownRuntimeOptions: { ...ownRuntimeOptions, driverOptions } }) : options.runtimeFactory ?? runOwnRuntime;
  // Without this the runtime starts a real osascript to list the Mac's browsers.
  const browserLookup = options.browserLookup ?? (async () => ({ ok: true, ids: ['com.apple.Safari'] }));
  const runtime = await start({ browserLookup, input, output, signals: new EventEmitter(), driver, inputRegistrar: registrar,
    directBrowser: options.directBrowser, directHost: options.directHost, turboUnavailable: options.turboUnavailable,
    paymentCardFactory: options.paymentCardFactory ?? (() => ({ ask: async () => undefined, close() {} })),
    allowForbidden: options.allowForbidden,
    leaseDirectory: directory, lease: options.lease,
    policy: options.policy ?? (() => ({ allow: true })), ancestry: options.ancestry ?? (() => [{ pid: 500, path: '/fixture/Host' }]), targetParents: () => [1],
    ownHostPid: options.ownHostPid ?? (() => false), permissions: options.permissions ?? { app() {}, page() {}, sitesLimited: () => false },
    approvalStorage: options.approvalStorage ?? { load: () => list, live: () => ({ list: () => list.list(), allows: (...args) => list.allows(...args),
      add: (...args) => list.add(...args), launchTeam: app => list.launchTeam(app), unbound: app => list.unbound(app) }),
      add: (...args) => {
        // approvalAddError: a protected write that fails (lock, link refusal, a changed approval).
        if (options.approvalAddError) throw Object.assign(new Error(options.approvalAddError), { code: 'EFIXTURE' });
        writes.push(args);
      }, ...enroll ? { enroll } : {} },
    grantAudit: options.grantAudit ?? (() => {}), logging: options.logging, threadApprovals: options.threadApprovals,
    ask: Object.assign(async (...args) => { cards.push(args); return options.ask ? options.ask(...args) : options.answer ?? 'accept'; }, { allowsAlways: true }),
    replOptions: { environment: () => ({}) }, localToolOptions: options.localToolOptions,
    relayOptions: { ...options.productionIdle ? {} : { idleTurnEndMs: 0 }, runtimeHandClient: { enabled: false,
      beginGlideStop: async () => () => {}, showPersonInput: async () => () => {}, close() {} }, ...options.relayOptions },
  });
  t.after(async () => { await runtime.close(); input.destroy(); output.destroy(); });
  const request = (method, params = {}) => new Promise(resolve => {
    const id = ++serial; pending.set(id, resolve);
    input.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  await request('initialize', { clientInfo: options.clientInfo ?? { name: 'claude-code', version: 'fixture' }, capabilities: options.capabilities ?? {} });
  return { request, cards, calls, writes, enrolls, notices, owner: runtime, directory,
    send: message => input.write(JSON.stringify(message) + '\n'),
    call: (name, args = {}, meta) => request('tools/call', { name, arguments: args, ...meta ? { _meta: meta } : {} }),
    patch: value => { window = { ...window, ...value }; },
  };
}
