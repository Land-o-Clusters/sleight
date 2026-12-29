import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { readFileSync, readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { execFileSync } from 'node:child_process';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';

// Replay the assertions against the brief's base without moving this worktree
// or editing product files. Only the changed pre-existing JS modules are replaced.
let hook;
if (process.env.GTS1_BASELINE === '1') {
  const originals = new Map(['mac-driver/errors.mjs', 'mac-safety.mjs', 'mac-driver/diff.mjs', 'repl/action-ledger.mjs'].map(file => [
    new URL('../plugins/sleight/lib/' + file, import.meta.url).href,
    execFileSync('/usr/bin/git', ['show', '2fefda814:plugins/sleight/lib/' + file],
      { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL', maxBuffer: 1 << 20 }),
  ]));
  hook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    return originals.has(url) ? { ...loaded, source: originals.get(url) } : loaded;
  } });
}
const { macTargetStep, targetErrorStep, macTargetDiagnostics } = await import('../plugins/sleight/lib/repl/target-steps.mjs');
const { formatMacDriverError, normalizeMacDriverError } = await import('../plugins/sleight/lib/mac-driver/errors.mjs');
const { createMacDriverClient, DRIVER_PROTOCOL } = await import('../plugins/sleight/lib/mac-driver/client.mjs');
const { DRIVER_CODES, DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS } = await import('../plugins/sleight/lib/mac-driver/protocol.mjs');
const { createOwnRuntime } = await import('../plugins/sleight/lib/runtime-select.mjs');
const { createRelay } = await import('../plugins/sleight/lib/relay.mjs');
const { prepareMacInputRegistrar } = await import('../plugins/sleight/lib/mac-driver/input-registrar.mjs');
const { createActionLedger, actionErrorStep } = await import('../plugins/sleight/lib/repl/action-ledger.mjs');
process.on('exit', () => hook?.deregister());

const steps = macTargetDiagnostics().map(value => value.slice(6, -1));
for (const step of steps) test('fixed target diagnostic survives normalization and trace filtering: ' + step, () => {
  for (const source of [{ targetStep: step }, { message: 'private/path step=' + step + ' private-title' }]) {
    const error = { code: 'TARGET_CHANGED', delivery: 'not-sent', retry: 'safe', ...source };
    const normalized = normalizeMacDriverError(error);
    assert.equal(normalized.targetStep, step);
    assert.equal(normalized.delivery, 'not-sent'); assert.equal(normalized.retry, 'read-first');
    assert.equal(normalized.next, 'read-again');
    assert.equal(actionErrorStep('click', error), step);
    assert.match(formatMacDriverError(normalized), new RegExp(' step=' + step + ';'));
    assert.doesNotMatch(formatMacDriverError(error), /private/);
    const ledger = createActionLedger(), row = ledger.arrive({ method: 'click', params: { args: [2] } });
    ledger.settle(row, 'click', { error: normalized }, undefined, error);
    assert.equal(row.step, step);
  }
});

test('guarded text recovery names the changed receiver, value or selection', () => {
  for (const [step, subject] of [['text-receiver', 'text receiver'], ['text-value', 'field value'],
    ['text-selection', 'text selection']]) {
    const source = { code: 'TARGET_CHANGED', targetStep: step, delivery: 'not-sent', retry: 'safe' };
    assert.match(formatMacDriverError(source), new RegExp(`step=${step};.*The ${subject} changed\\. Read the window again`));
  }
});

test('unknown and malformed target diagnostics are dropped without echoing a known prefix', () => {
  for (const value of ['text-input-source/private', 'private-title', 'coordinate-window2', 'coordinate-window/private', 'coordinate-window_private',
    'coordinate-window\u00e9', 'coordinate-window\nprivate', '../private', '', null, undefined, {}, 4]) {
    assert.equal(macTargetStep(value), undefined);
    const error = { code: 'TARGET_CHANGED', targetStep: value, message: 'step=private-title', delivery: 'not-sent', retry: 'safe' };
    assert.equal(normalizeMacDriverError(error).targetStep, undefined);
    assert.equal(actionErrorStep('click', error), undefined);
    assert.doesNotMatch(formatMacDriverError(error), /step=|private/);
  }
  for (const token of ['coordinate-window2', 'coordinate-window/private', 'coordinate-window_private', 'coordinate-window\u00e9'])
    assert.equal(targetErrorStep({ message: 'step=' + token }), undefined);
  assert.equal(targetErrorStep({ targetStep: 'private', message: 'TARGET_CHANGED step=coordinate-window' }), 'coordinate-window');
  assert.equal(normalizeMacDriverError({ code: 'STALE_ELEMENT', targetStep: 'coordinate-window' }).targetStep, undefined);
  assert.equal(actionErrorStep('click', { code: 'STALE_ELEMENT', targetStep: 'coordinate-window' }), undefined);
});

test('native target throw sites and computed step families have fixed vocabulary', () => {
  const root = new URL('../plugins/sleight/lib/mac-driver/native/', import.meta.url);
  let fixed = 0;
  for (const name of readdirSync(root).filter(name => name.endsWith('.swift'))) {
    const source = readFileSync(new URL(name, root), 'utf8');
    assert.doesNotMatch(source, /DriverFault\("TARGET_CHANGED"\)/, name);
    for (const match of source.matchAll(/"TARGET_CHANGED step=([a-z-]+)"/g)) {
      if (['coordinate-', 'text-'].includes(match[1])) continue;
      assert.equal(macTargetStep(match[1]), match[1], name); fixed++;
    }
  }
  assert.ok(fixed >= 10, 'literal native sites: ' + fixed);
  const pointer = readFileSync(new URL('DriverPointer.swift', root), 'utf8');
  for (const [, step] of pointer.matchAll(/throw changed\("([a-z-]+)"\)/g))
    assert.equal(macTargetStep('coordinate-' + step), 'coordinate-' + step);
  for (const step of ['coordinate-capture-truncated', 'coordinate-capture-witness', 'keyboard-window', 'keyboard-modal',
    'keyboard-responder', 'text-receiver', 'text-value', 'text-selection', 'text-input-source'])
    assert.equal(macTargetStep(step), step);
});

// Roles, IDs, labels, flags and parent edges come from
// gfx1c-live/native-haiku-textedit-insert-line-G-r1/transcript.jsonl:43.
// Inventory and geometry are recordedFixture's inert adapter. No AXWindowNumber.
const recording = readFileSync(new URL('./fixtures/gfx1d-textedit-insert-line.txt', import.meta.url), 'utf8');
const inventory = recordedFixture(recording);
const window = { ...inventory.windows[0], bundleId: 'com.apple.TextEdit', app: 'TextEdit',
  title: 'Source-2d6a9643.txt', identityVerified: true, windowSubrole: 'AXStandardWindow',
  focusedSecureField: false, focusedTextInput: true, secureInput: false };
const tree = recording;
const text = result => result?.content?.filter(item => item.type === 'text').map(item => item.text).join('\n') ?? '';

async function stack(t, diagnostic) {
  const traces = [], calls = []; let readId = 0;
  const build = 'b'.repeat(64);
  const client = createMacDriverClient({ platform: 'darwin', prepare: async () => ({ status: 'ready', build, spawn() {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => { queueMicrotask(() => child.emit('close', 0)); return true; };
    child.stdin = new Writable({ write(bytes, _encoding, done) {
      const request = JSON.parse(bytes); done(); calls.push(request.method);
      queueMicrotask(() => {
        const { method, params } = request;
        const result = method === 'ping' ? { protocol: DRIVER_PROTOCOL, apiVersion: 2, build,
          methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'inputGateState', 'personState', 'rendererRestore'] }
          : method === 'inputGateState' ? { enabled: true }
          : method === 'resolveApp' ? { app: { id: window.bundleId, name: window.app, pid: window.pid, processStart: window.processStart }, windows: [window] }
          : method === 'verifyWindowIdentity' ? { window }
          : method === 'getAXState' ? { window, text: tree, readId: ++readId, truncated: false }
          : method === 'personState' ? { token: 'fixture', personTookOver: false }
          : method === 'rendererRestore' ? { restored: true, token: params.args[0].lease.token } : undefined;
        const error = { code: 'TARGET_CHANGED', message: 'TARGET_CHANGED step=' + diagnostic + ' private-provider-text',
          next: DRIVER_CODES.TARGET_CHANGED.next, unhealthy: false, delivery: 'not-sent', retry: 'safe',
          timing: { sendMs: 1, settleMs: 0, postReadMs: 0 } };
        child.stdout.write(JSON.stringify({ protocol: DRIVER_PROTOCOL, platform: 'darwin', nonce: request.nonce, id: request.id,
          ...result ? { ok: true, result } : { ok: false, error, ...request.context ? { context: request.context } : {} } }) + '\n');
      });
    } }); return child;
  } }) });
  const runtime = createOwnRuntime({ driver: client, inputRegistrar: await prepareMacInputRegistrar(client, build),
    stopControl: { beginGlideStop: async () => () => {}, close() {} },
    lease: { acquire: () => 'lease', grant: () => ({ token: 'lease' }), renewGrant() {}, renew() {}, release() {}, close() {} },
    approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1],
    ancestry: () => [{ pid: 999, path: '/fixture/Host' }], ownHostPid: () => false,
    permissions: { app() {}, page() {}, sitesLimited: () => false } });
  const clientIn = new PassThrough(), clientOut = new PassThrough(), transport = runtime.createTransport(clientOut);
  const relay = createRelay({ clientIn, clientOut: transport.clientOut, serverIn: runtime.serverIn, serverOut: runtime.serverOut,
    nativeMac: true, nativeSession: transport.nativeSession,
    trace: (direction, msg) => traces.push({ direction, msg: structuredClone(msg) }),
    idleTurnEndMs: 0, warmRepl: false, warmEngine: false, changeReview: false });
  t.after(async () => { await runtime.close(); await relay.close(); transport.close(); clientIn.destroy(); clientOut.destroy(); });
  const pending = new Map(); let buffer = '', id = 0;
  clientOut.on('data', bytes => {
    buffer += bytes;
    for (let lf; (lf = buffer.indexOf('\n')) >= 0;) {
      const message = JSON.parse(buffer.slice(0, lf)); buffer = buffer.slice(lf + 1);
      pending.get(message.id)?.(message); pending.delete(message.id);
    }
  });
  const request = (method, params) => new Promise(resolve => {
    pending.set(++id, resolve); clientIn.write(JSON.stringify({ id, method, params }) + '\n');
  });
  const js = async code => (await request('tools/call', { name: 'js', arguments: { code } })).result;
  await request('initialize', { clientInfo: { name: 'claude-code' }, capabilities: {} });
  const first = await js('var app = await cua.getApp("TextEdit");');
  assert.notEqual(first.isError, true, text(first).split('## Computer Use')[0]);
  return { js, traces, calls };
}

for (const [family, diagnostic, action] of [
  ['coordinate', 'coordinate-attributes', 'await app.click(2);'],
  ['capture', 'coordinate-capture-witness', 'await app.click(2);'],
  ['keyboard', 'keyboard-responder', 'await app.pressKey("Home");'],
  ['binding', 'binding-proof', 'await app.click(2);'],
  ['scroll owner', 'scroll-owner', 'await app.click(2);'],
  ['unknown', 'private-title', 'await app.click(2);'],
  ['coordinate capture at the gate', 'coordinate-capture-witness', 'await app.click([30,30]);'],
]) test('real client, worker and relay trace retain the target step: ' + family,
  { skip: replWorkerSkip, timeout: 30000 }, async t => {
    const f = await stack(t, diagnostic), result = await f.js(action);
    const expected = family === 'unknown' ? undefined : diagnostic;
    assert.equal(result.isError, true, text(result));
    assert.match(text(result), /TARGET_CHANGED/);
    // The compact direct reply prints the refusal code. Both modes preserve the step in the trace.
    if (expected) assert.ok(text(result).includes(' step=' + expected + ';'), 'missing fixed step ' + expected);
    else assert.doesNotMatch(text(result), /step=|private-title/);
    assert.doesNotMatch(text(result), /private-provider/);
    const trace = f.traces.findLast(row => row.direction === 'to-client' && row.msg.result?.timing?.actions?.length);
    assert.ok(trace, JSON.stringify(f.traces));
    assert.equal(trace.msg.result.timing.actions.length, 1);
    assert.equal(trace.msg.result.timing.actions[0].failed, true);
    assert.equal(trace.msg.result.timing.actions[0].step, expected);
    assert.doesNotMatch(JSON.stringify(trace.msg.result.timing), /private-provider|private-title/);
    assert.equal(f.calls.filter(method => method === (family === 'keyboard' ? 'pressKey' : 'click')).length, 1);
  });
