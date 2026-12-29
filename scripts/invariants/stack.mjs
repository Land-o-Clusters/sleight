// GCK-A stack: the candidate's production relay, own runtime, repl client, worker and protocol client over the
// fake driver, as tests/fixtures/gls2-runtime.mjs builds them ("only AX and the event sink are replaced",
// tests/helpers/native-identity-relay.mjs). Every module is imported from --candidate-root by path, so the suite
// runs on a branch that predates it.
import { EventEmitter } from 'node:events';
import { AsyncLocalStorage } from 'node:async_hooks';
import { isDeepStrictEqual } from 'node:util';
import { PassThrough, Writable } from 'node:stream';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFakeDriver } from './driver.mjs';

const loaded = new Map();
export async function candidate(root) {
  if (loaded.has(root)) return loaded.get(root);
  const lib = path => import(pathToFileURL(join(root, 'plugins/sleight/lib', path)).href);
  const modules = (async () => {
    const [runtimeSelect, relay, registrar, client, protocol] = await Promise.all([lib('runtime-select.mjs'), lib('relay.mjs'),
      lib('mac-driver/input-registrar.mjs'), lib('mac-driver/client.mjs'), lib('mac-driver/protocol.mjs')]);
    let nodeSelect;
    try { nodeSelect = await lib('repl/node.mjs'); } catch {}
    return { runtimeSelect, relay, registrar, client, protocol, nodeSelect };
  })();
  loaded.set(root, modules);
  return modules;
}

export const MOD_TOOL_USE_ID = () => 'toolu_plugin_' + Array.from({ length: 32 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');

export async function buildStack(root, { windows, canary, onInput, onRead, readOptions, compactReads, realPolicy = true,
  paymentCard, approve = () => true, ownHostPid = () => false, inputCheckpoint, timeoutMs = 20000 } = {}) {
  const m = await candidate(root);
  const fake = createFakeDriver({ windows, canary, onInput, onRead, readOptions });
  const { DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS, DRIVER_CODES } = m.protocol;
  const build = 'a'.repeat(64);
  const decisionScope = new AsyncLocalStorage();
  const pendingDecisions = [];
  const client = m.client.createMacDriverClient({ platform: 'darwin', prepare: async () => ({ status: 'ready', build, spawn({ nonce }) {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    const checkpoints = new Map();
    const reply = (id, payload) => child.stdout.write(JSON.stringify({ protocol: m.client.DRIVER_PROTOCOL,
      platform: 'darwin', nonce, id, ...payload }) + '\n');
    child.stdin = new Writable({ write(bytes, _, done) {
      done();
      for (const line of String(bytes).split('\n').filter(Boolean)) {
        const request = JSON.parse(line);
        if (request.control && checkpoints.has(request.id)) {
          const resume = checkpoints.get(request.id);
          checkpoints.delete(request.id);
          resume(request.control);
          continue;
        }
        Promise.resolve().then(async () => {
          const decision = decisionScope.getStore();
          if (decision?.method === request.method) {
            for (const allowed of decision.allowed.splice(0)) fake.recordDecision(request.method, request.params, allowed);
          }
          const result = request.method === 'ping' ? { protocol: request.protocol, apiVersion: 2, build,
            methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'inputGateState', 'personState', 'rendererRestore', 'appModals'] }
            : await fake.request(request.method, request.params);
          const checkpoint = inputCheckpoint?.(request, result);
          if (checkpoint) {
            checkpoints.set(request.id, control => {
              checkpoint.observe(control);
              reply(request.id, { ok: true, result: { ...result, delivery: 'sent-unverified' } });
            });
            reply(request.id, { checkpoint: 'person-wait', observation: checkpoint.observation });
          } else reply(request.id, { ok: true, result });
        }).catch(error => child.stdout.write(JSON.stringify({ protocol: request.protocol, platform: 'darwin', nonce,
          id: request.id, ok: false, ...request.context ? { context: request.context } : {},
          error: { code: error.code ?? 'DRIVER_INTERNAL', message: error.message, delivery: error.delivery, retry: error.retry,
            unhealthy: error.unhealthy ?? false, next: DRIVER_CODES[error.code ?? 'DRIVER_INTERNAL']?.next } }) + '\n'));
      }
    } });
    child.kill = () => { queueMicrotask(() => child.emit('close', 0)); return true; };
    return child;
  } }) });
  const transport = { ...client, get helperGeneration() { return client.helperGeneration; }, request(method, params, ...options) {
    const allowed = pendingDecisions.splice(0).filter(decision => decision.method === method &&
      decision.params.windowId === params.windowId && decision.params.processStart === params.processStart &&
      isDeepStrictEqual(decision.params.args, params.args)).map(() => true);
    return decisionScope.run({ method, allowed }, () => client.request(method, params, ...options));
  } };
  // The Stop control: the harness holds the callback the runtime registers and fires it as the person's Stop.
  const stops = new Set();
  const stopControl = { pid: 4242, async beginGlideStop(_window, stop) {
    stops.add(stop);
    const end = () => { stops.delete(stop); };
    end.failure = new Promise(() => {});
    return end;
  }, close() {} };
  const runtime = m.runtimeSelect.createOwnRuntime({ driver: transport, compactReads, stopControl,
    inputRegistrar: await m.registrar.prepareMacInputRegistrar(transport, build),
    lease: { acquire: () => 'fixture', grant: () => ({ token: 'fixture' }), renew() {}, renewGrant() {}, release() {}, close() {} },
    approve, policy: () => ({ allow: true }), targetParents: () => [1],
    ancestry: () => [{ pid: 500, path: '/fixture/Host' }], ownHostPid,
    permissions: { app() {}, page() {}, sitesLimited: () => false }, replOptions: { environment: () => ({}) },
    rendererLog: () => {},
  });
  const takeInputTicket = runtime.safety.takeInputTicket;
  if (typeof takeInputTicket === 'function') {
    runtime.safety.takeInputTicket = (ticket, method, params) => {
      takeInputTicket(ticket, method, params);
      pendingDecisions.push({ method, params: structuredClone(params) });
    };
  }
  const input = new PassThrough(), output = new PassThrough(), bridge = runtime.createTransport(output);
  const stderr = new PassThrough(); const stderrText = [];
  stderr.setEncoding('utf8').on('data', chunk => stderrText.push(chunk));
  // The relay registers its person-Stop handler on the native session (relay.mjs setStopHandler); the harness keeps
  // it so a Stop arrives the way the Stop control's callback delivers it (mac-driver/stop.mjs onStop).
  let stopHandler;
  const nativeSession = new Proxy(bridge.nativeSession, { get(target, key) {
    if (key === 'setStopHandler') return handler => { stopHandler = handler; return target.setStopHandler?.(handler); };
    const value = target[key];
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  // As runOwnRuntime wires it (runtime-select.mjs: stopEngine, restartEngine, modHost for Claude Code).
  const relay = m.relay.createRelay({ clientIn: input, clientOut: bridge.clientOut, serverIn: runtime.serverIn, serverOut: runtime.serverOut,
    stopEngine: () => runtime.stopEngine(), modHost: () => true,
    restartEngine: async isCurrent => { if (!isCurrent()) throw Error('REPL_CELL_ENDED'); return { serverIn: runtime.serverIn, serverOut: runtime.serverOut }; },
    nativeMac: true, nativeSession, documentationTrust: runtime.documentationTrust,
    permissions: { app() {}, page() {}, sitesLimited: () => false }, ownHostPid, stderr,
    paymentCard, changeReview: false, warmRepl: false, warmEngine: false, simFocusNote: false, idleTurnEndMs: 0 });
  if (!realPolicy) runtime.safety.setPolicy({ checkPause() {}, beforeAction: ({ args }) => ({ args }) });
  const pending = new Map(); let buffer = '', id = 0;
  output.setEncoding('utf8').on('data', bytes => {
    buffer += bytes;
    for (let end; (end = buffer.indexOf('\n')) >= 0;) {
      const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
      const resolve = pending.get(message.id);
      if (resolve) { pending.delete(message.id); resolve(message); }
    }
  });
  const results = [];
  const call = (name, args = {}, meta) => new Promise(resolve => {
    const callId = ++id;
    const timer = setTimeout(() => { pending.delete(callId); resolve({ timeout: true, name }); }, timeoutMs + 5000);
    pending.set(callId, message => { clearTimeout(timer); const row = { name, args, message, result: message.result, error: message.error };
      results.push(row); resolve(row); });
    input.write(JSON.stringify({ jsonrpc: '2.0', id: callId, method: 'tools/call',
      params: { name, arguments: args, ...meta ? { _meta: meta } : {} } }) + '\n');
  });
  const js = (code, timeout_ms = timeoutMs) => call('js', { code, timeout_ms });
  const notify = (method, params) => input.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  const rpc = (method, params, waitMs = 3000) => new Promise(resolve => {
    const callId = ++id;
    const timer = setTimeout(() => { pending.delete(callId); resolve({ timeout: true, name: method }); }, waitMs);
    pending.set(callId, message => { clearTimeout(timer); resolve({ name: method, args: params, message, result: message.result, error: message.error }); });
    input.write(JSON.stringify({ jsonrpc: '2.0', id: callId, method, params }) + '\n');
  });
  let closed = false;
  const close = async () => {
    if (closed) return; closed = true;
    try { await relay.close(); } catch {}
    try { bridge.close(); } catch {}
    try { await runtime.close(); } catch {}
    input.destroy(); output.destroy();
  };
  return { js, call, notify, rpc, lastId: () => id, fake, runtime, relay, close, results, stderrText,
    personStop: () => { if (!stopHandler) return false; stopHandler(); return true; },
    stopRegistered: () => !!stopHandler,
    personPrompt: () => call('turn_ended', { sleight_person_prompt: 'composer' }, { 'claudecode/toolUseId': MOD_TOOL_USE_ID() }),
    modTurnEnd: () => call('turn_ended', {}, { 'claudecode/toolUseId': MOD_TOOL_USE_ID() }),
  };
}

export const resultText = row => (row?.result?.content ?? []).filter(item => item.type === 'text').map(item => item.text).join('\n');
export const shownTrees = row => (row?.result?.content ?? []).filter(item => item.type === 'text' && item.text.startsWith('Window: "'))
  .map(item => item.text);
