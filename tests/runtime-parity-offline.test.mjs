// Real Glide relay, worker and driver client; only the native desktop wire is inert.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { EventEmitter } from 'node:events';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

// Each mutation must break the named assertion below. No source is changed on disk.
const mutations = {
  host: ['mac-safety.mjs', 'answer = await askApproval({ app: app.id, name: app.name, ...wording,',
    "answer = id === 'com.openai.chat' ? true : await askApproval({ app: app.id, name: app.name, ...wording,"],
  idle: ['relay.mjs', '}, idleTurnEndMs);', '}, idleTurnEndMs + 1);'],
  takeover: ['mac-safety.mjs', "if (personInput && person.personTookOver === true) {", "if (false) {"],
  taps: ['runtime-select.mjs', 'keyboardTaps: runtime.localServices.keyboardTaps,', 'keyboardTaps: undefined,'],
  replay: ['replay.mjs', 'if (block.is_error) continue;', 'if (false) continue;'],
  turbo: ['runtime-select.mjs', 'directBrowser, directHost, turboUnavailable, clientIn: normalizedInput',
    'directBrowser: undefined, directHost: undefined, turboUnavailable, clientIn: normalizedInput'],
  forbidden: ['runtime-select.mjs', 'allowForbidden, replOptions, localToolOptions, inputRegistrar, approvalScope, windowReadGate,', 'allowForbidden: () => false, replOptions, localToolOptions, inputRegistrar, approvalScope, windowReadGate,'],
  'error-code': ['driver-client.mjs', "changed ? 'CLIPBOARD_CHANGED' : busy ? 'DRIVER_BUSY' : value.error.code",
    "changed ? 'CLIPBOARD_CHANGED' : busy ? 'DRIVER_BUSY' : 'AX_UNAVAILABLE'"],
};
if (process.env.GPR4_MUTANT) {
  const mutation = mutations[process.env.GPR4_MUTANT]; assert.ok(mutation, 'known broken variant');
  registerHooks({ load(url, context, next) {
    const result = next(url, context);
    if (!url.endsWith('/' + mutation[0])) return result;
    const source = String(result.source);
    assert.equal(source.split(mutation[1]).length, 2, 'one mutation anchor');
    return { ...result, source: source.replace(mutation[1], mutation[2]) };
  } });
}
const { parityRuntime, plain, settle } = await import('./fixtures/gpm7-runtime.mjs');
const { recordSteps, replaySteps } = await import('../plugins/sleight/lib/replay.mjs');
const { serveV3Worker, createV3Frontend, createV3Bridge } = await import('../plugins/sleight/lib/direct-browser/worker.mjs');
const { DRIVER_CODES } = await import('../plugins/sleight/lib/mac-driver/protocol.mjs');

const acquire = async f => {
  const result = await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  assert.equal(result.result.isError, false, plain(result.result));
  return result;
};

test('rt1-20 a cookie dialog can receive the same click as another dialog', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t, { extraTree: '\n\t2 dialog Cookies\n\t\t3 text We use cookies and tracking\n\t\t4 button Accept all\n\t\t5 button Reject all',
    nativeRequest(method, _params, window) { if (method === 'click') return { window, delivery: 'sent-unverified' }; } });
  await acquire(f);
  const result = await f.call('js', { code: 'await app.click(4);' });
  assert.equal(result.result.isError, false, plain(result.result));
  assert.equal(f.calls.filter(row => row.method === 'click').length, 1);
});

test('rt1-22 used Glide turn ends at 30000 idle ms (broken variant: idle)', { skip: replWorkerSkip }, async t => {
  const events = [];
  const f = await parityRuntime(t, { productionIdle: true, relayOptions: { trace: event => events.push(event) } });
  await acquire(f);
  // Re-arm only the relay timer under the mock clock, after the worker is idle.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await f.call('js', { code: 'void 0;' });
  t.mock.timers.tick(29999); await settle();
  assert.equal(events.filter(event => event === 'idle-turn-end').length, 0);
  t.mock.timers.tick(1); await settle();
  assert.equal(events.filter(event => event === 'idle-turn-end').length, 1);
});

test('rt1-23 unknown action effect never retries input and a later read recovers (broken variant: error-code)', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t, { nativeError(method) {
    if (method === 'click') return { code: 'ACTION_UNCONFIRMED', message: 'fixture effect unknown', unhealthy: false,
      delivery: 'unknown', retry: 'read-first', next: DRIVER_CODES.ACTION_UNCONFIRMED.next };
  } });
  await acquire(f);
  const result = await f.call('js', { code: 'await app.click(1);' });
  assert.equal(result.result.isError, true, plain(result.result));
  assert.match(plain(result.result), /ACTION_UNCONFIRMED/);
  assert.equal(f.calls.filter(row => row.method === 'click').length, 1, 'broken variant: retry input on unknown delivery');
  const before = f.calls.filter(row => row.method === 'getAXState').length;
  const read = await f.call('js', { code: 'await app.getAXState({ disableDiffing: true });' });
  assert.equal(read.result.isError, false, plain(read.result));
  assert.ok(f.calls.filter(row => row.method === 'getAXState').length > before);
});

test('rt1-31 turn-end keyboard-tap report crosses the real client once (broken variant: taps)', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t, { localReply: ([script]) => script === 'keyboard-taps.js'
    ? { ok: true, taps: [{ app: 'TextEdit', bundleId: 'com.apple.TextEdit' }] } : { ok: true } });
  await acquire(f);
  const ended = await f.call('turn_ended');
  assert.match(plain(ended.result), /TextEdit holds a keyboard event tap/);
  assert.equal(f.calls.filter(row => row.method === 'localTool' && row.params.args[0] === 'keyboard-taps.js').length, 1);
  const again = await f.call('turn_ended');
  assert.doesNotMatch(plain(again.result), /holds a keyboard event tap/);
});

test('rt1-32 real-client plain pause ends a cell without replay', { skip: replWorkerSkip }, async t => {
  let takeover = false;
  const f = await parityRuntime(t, { nativeRequest(method, _params, window) {
    if (method === 'personState') return { token: 'person', personTookOver: takeover, targetActive: false,
      reason: takeover ? 'person-took-over' : 'quiet' };
    if (method === 'click') return takeover ? { window, delivery: 'not-sent', personPaused: true, isError: false, note: 'Still paused, the person is using TextEdit.' } : { window, delivery: 'sent-unverified' };
  } });
  await acquire(f); takeover = true;
  const result = await f.call('js', { code: 'await app.click(1); nodeRepl.write("UNREACHED");' });
  assert.equal(result.result.isError, false, plain(result.result));
  assert.match(plain(result.result), /Still paused/);
  assert.doesNotMatch(plain(result.result), /UNREACHED/);
  assert.equal(f.calls.filter(row => row.method === 'click').length, 1);
  takeover = false;
  const read = await f.call('js', { code: 'await app.getAXState({ disableDiffing: true });' });
  assert.equal(read.result.isError, false, plain(read.result));
  const action = await f.call('js', { code: 'await app.click(1);' });
  assert.equal(action.result.isError, false, plain(action.result));
  assert.equal(f.calls.filter(row => row.method === 'click').length, 2);
});

test('rt1-38 records successful Glide cells and replays them through the real client (broken variant: replay)', { skip: replWorkerSkip }, async t => {
  const original = await parityRuntime(t, { nativeRequest(method, _params, window) {
    if (method === 'click') return { window, delivery: 'sent-unverified' };
  } });
  const entries = [];
  for (const [index, code] of ['var app = await cua.getApp("TextEdit");', 'await app.click(1);', 'throw Error("failed cell");'].entries()) {
    entries.push({ message: { content: [{ type: 'tool_use', id: String(index), name: 'mcp__plugin_sleight_computer__js', input: { code } }] } });
    const reply = await original.call('js', { code });
    entries.push({ message: { content: [{ type: 'tool_result', tool_use_id: String(index), content: reply.result.content,
      is_error: reply.result.isError }] } });
  }
  const recorded = recordSteps(entries);
  assert.equal(recorded.steps.length, 2, 'failed cells are never replayed');
  assert.match(recorded.steps[1].args.code, /\{"label":"Done"\}/, 'numbers bind to the recorded label');
  const replayed = await parityRuntime(t, { nativeRequest(method, _params, window) {
    if (method === 'click') return { window, delivery: 'sent-unverified' };
  } });
  const result = await replaySteps({ sleightReplay: 1, ...recorded }, { call: replayed.call, waitMs: 0 });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(replayed.calls.filter(row => row.method === 'click').length, 1);
  assert.equal(replayed.cards.length, 1, 'replay retains the new session app approval');
});

for (const name of ['browser_read', 'browser_act']) test(`rt1-41 ${name} retains turbo routing with Glide selected (broken variant: turbo)`, async t => {
  const requests = [];
  const child = new EventEmitter(), endpoint = new EventEmitter();
  child.connected = endpoint.connected = true;
  child.send = value => queueMicrotask(() => endpoint.emit('message', structuredClone(value)));
  endpoint.send = value => queueMicrotask(() => child.emit('message', structuredClone(value)));
  child.unref = () => {};
  child.disconnect = () => { child.connected = endpoint.connected = false; endpoint.emit('disconnect'); child.emit('disconnect'); };
  const service = serveV3Worker({ channel: endpoint, browser: 'bfixture', async begin() {
    return { async call(request) { requests.push(request); return { text: 'turbo fixture receipt', isError: false }; },
      delivered: () => true, end: async () => ({ revoked: true, cleanup: [] }) };
  } });
  const bridge = await createV3Bridge({}, { readConfig: () => ({}), acceptPackage: () => ({ current: () => true }),
    forkWorker() { queueMicrotask(() => service.ready()); return child; } });
  t.after(() => bridge.detach());
  assert.equal(await bridge.bind({ ...bridge.bootstrapEnvelope(), event: 'begin', turn: 'gpr4', text: 'read fixture' }), true);
  const f = await parityRuntime(t, { directBrowser: createV3Frontend(bridge) });
  const result = await f.call(name, name === 'browser_read' ? { tab: 't1' } : { tab: 't1', steps: [{ do: 'press', key: 'a' }] });
  assert.match(plain(result.result), /turbo fixture receipt/);
  assert.equal(requests.length, 1);
  assert.equal(f.calls.filter(row => row.method !== 'ping' && row.method !== 'inputGateState').length, 0);
});

for (const [bundleId, app] of [['com.apple.Terminal', 'Terminal'], ['com.openai.chat', 'ChatGPT'], ['com.openai.codex', 'Codex'], ['com.openai.atlas', 'Atlas']]) {
  test(`rt1-18 ${app} uses its card and accepts input on Glide`, { skip: replWorkerSkip }, async t => {
    let readId = 0;
    const { loadMacAppPolicy } = await import('../plugins/sleight/lib/mac-safety.mjs');
    const f = await parityRuntime(t, { allowForbidden: async () => true,
      policy: await loadMacAppPolicy({ executable: () => `/Fixtures/${app}.app/Contents/MacOS/${app}` }),
      nativeRequest(method, params, window) {
        if (method === 'resolveApp') {
          const path = `/Fixtures/${app}.app`;
          return { app: { id: bundleId, name: app, path, pid: window.pid, processStart: window.processStart, running: true,
            ...params.inspectGrant ? { identity: { bundleId, path, executablePath: path + '/Contents/MacOS/' + app,
              codeIdentifier: bundleId, signingAuthority: 'developer-id', teamIdentifier: '2DC432GLL2', cdHash: 'a'.repeat(40) } } : {} }, windows: [window] };
        }
        if (method === 'getAXState') return { window, readId: ++readId, truncated: false,
          text: `Window: "${window.title}", App: ${app}.\n0 standard window ${window.title}\n\t1 text field (focused) <redacted>` };
        if (method === 'typeText') return { window, delivery: 'sent-unverified', retry: 'read-first' };
      },
    });
    f.patch({ bundleId, app, title: 'Settings', secureInput: false, focusedSecureField: false, focusedTextInput: true });
    const acquired = await f.call('js', { code: `var app = await cua.getApp(${JSON.stringify(app)});` });
    assert.equal(acquired.result.isError, false, plain(acquired.result));
    assert.equal(f.cards.length, 1);
    const typed = await f.call('js', { code: 'await app.typeText("fixture text");' });
    assert.equal(typed.result.isError, false, plain(typed.result));
    assert.equal(f.calls.filter(row => row.method === 'typeText').length, 1);
    assert.equal(f.cards.length, 1);
  });
}
