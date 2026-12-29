import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { registerHooks } from 'node:module';
import { PassThrough } from 'node:stream';
import { InputLease, leaseKey } from '../plugins/sleight/lib/input-lease.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { MOD_META } from './fixtures/mod-attribution.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const mutations = {
  'saved-path': ['runtime-select.mjs', "savedLaunchAllowed(card) && !card.warning", '!card.warning'],
  'typed-path': ['mac-driver/launch-approval.mjs', ".some(root => path.startsWith(root + '/') && path.length > root.length + 1);", '.some(() => true);'],
  'warning-cache': ['app-access.mjs', '(!warning || y.warning === warning)', '!warning'],
  'warning-bypass': ['app-access.mjs', '(!warning || y.warning === warning) && ', ''],
  'stop-release': ['relay.mjs', 'if (nativeMac) releaseRelayLeases(undefined, true);', 'if (nativeMac) inputLease?.releaseChecked();'],
  'borrowed-release': ['relay.mjs', 'if (!existing.has(key)) relayLeaseKeys.add(key);', 'relayLeaseKeys.add(key);'],
  'stuck-escape': ['relay.mjs', 'const escapeApp = !nativeMac &&', 'const escapeApp ='],
  'interrupt-path': ['relay.mjs', "nativeRuntime && msg.params.arguments?.hook_event_name === 'Interrupt'", "nativeWindows && msg.params.arguments?.hook_event_name === 'Interrupt'"],
  'interrupt-collection': ['relay.mjs', 'if (nativeMac && running.size) return false;', '/* broken: wait for the engine drain */'],
  'partial-parent': ['mac-safety.mjs', 'if (result.requiresRead !== true && receipt.readId !== undefined &&', 'if (receipt.complete && result.requiresRead !== true && receipt.readId !== undefined &&'],
  'partial-visible': ['runtime-select.mjs', 'const textVisible = texts[0] === row &&', 'const textVisible = row.truncated !== true && texts[0] === row &&'],
  'turn-refusal': ['relay.mjs', "if (!nativeMac && running.size) { leaseStop(msg, 'an action or read is still running;", "if (running.size) { leaseStop(msg, 'an action or read is still running;"],
  'turn-drain': ['relay.mjs', 'if (!nativeMac && inputLease && running.size) {', 'if (inputLease && running.size) {'],
};
if (process.env.GPMI2_MUTANT) {
  const [file, from, to] = mutations[process.env.GPMI2_MUTANT] ?? [];
  assert.ok(file, 'known mutation');
  registerHooks({ load(url, context, next) {
    const result = next(url, context);
    if (!url.endsWith('/' + file)) return result;
    assert.ok(String(result.source).includes(from), 'mutation anchor');
    return { ...result, source: String(result.source).replace(from, to) };
  } });
}
const { parityRuntime, plain, settle } = await import('./fixtures/gpm7-runtime.mjs');
const { createRelay } = await import('../plugins/sleight/lib/relay.mjs');
const bundle = 'com.apple.TextEdit';
const remoteApprovals = { presence: async () => ({ locked: true, idleSeconds: 600 }),
  catalog: async () => ({ apps: [{ id: bundle, name: 'TextEdit' }], defaults: {} }) };
async function grant(f) {
  const reply = await f.call('turn_ended', { sleight_turbo: { event: 'bootstrap' } }, MOD_META);
  const envelope = JSON.parse(plain(reply.result)).sleightTurbo;
  const result = await f.call('turn_ended', { sleight_turbo: { ...envelope, event: 'begin', turn: 'gpmi2-turn',
    text: 'allow TextEdit', origin: 'bridge', turbo: false } }, MOD_META);
  assert.notEqual(result.result.isError, true, plain(result.result));
}
async function launchFixture(t, path, options = {}) {
  let launched = false;
  const identity = { bundleId: bundle, path, executablePath: path + '/Contents/MacOS/Editor',
    codeIdentifier: bundle, teamIdentifier: '', signingAuthority: 'apple', cdHash: 'a'.repeat(40) };
  const f = await parityRuntime(t, { answer: 'decline', preapproved: [{ app: bundle, riskLevel: 'high', launchTeam: 'apple' }], ...options,
    nativeRequest(method, params, window) {
      if (method === 'resolveApp') {
        if (params.launch) { launched = true; assert.equal(params.selector, path); assert.deepEqual(params.approvedIdentity, identity); }
        return { app: { id: bundle, name: 'TextEdit', path, running: launched, pid: launched ? window.pid : null,
          processStart: launched ? window.processStart : null, identity }, windows: launched ? [window] : [] };
      }
    } });
  return { ...f, launched: () => launched };
}
for (const path of [join(realpathSync(tmpdir()), 'ClaimedTextEdit.app'), '/Applications-evil/ClaimedTextEdit.app',
  '/fixture/other/Applications/ClaimedTextEdit.app'])
test('real approve asks before an outside bundle can use a saved id: ' + path, { skip: replWorkerSkip }, async t => {
  const f = await launchFixture(t, path);
  const result = await f.call('js', { code: `var app=await cua.getApp(${JSON.stringify(path)});` });
  assert.equal(result.result.isError, true, plain(result.result));
  assert.equal(f.cards.length, 1); assert.ok(f.cards[0][0].includes(path));
  assert.equal(f.launched(), false); assert.deepEqual(f.writes, []);
  assert.equal(f.calls.filter(row => row.method === 'resolveApp' && row.params.launch).length, 0);
});
for (const root of ['/Applications', '/System/Applications', '/System/Library/CoreServices', userInfo().homedir + '/Applications'])
test('real approve retains saved launch ceiling in ' + root.replace(userInfo().homedir, '~'), { skip: replWorkerSkip }, async t => {
  const f = await launchFixture(t, root + '/Editor.app');
  const result = await f.call('js', { code: 'var app=await cua.getApp("TextEdit");' });
  assert.equal(result.result.isError, false, plain(result.result));
  assert.equal(f.cards.length, 0); assert.equal(f.launched(), true);
});
test('an earlier typed app grant cannot approve an outside launch claiming that id', { skip: replWorkerSkip }, async t => {
  const f = await launchFixture(t, join(realpathSync(tmpdir()), 'ClaimedTextEdit.app'), { preapproved: [], relayOptions: { remoteApprovals } });
  await grant(f);
  const result = await f.call('js', { code: 'var app=await cua.getApp(' + JSON.stringify(join(realpathSync(tmpdir()), 'ClaimedTextEdit.app')) + ');' });
  assert.equal(result.result.isError, true, plain(result.result));
  assert.equal(f.cards.length, 1); assert.equal(f.launched(), false);
});
test('a physical Allow on a warning holds for the session', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t, { policy: () => ({ allow: true, warning: 'App policy warning' }) });
  for (let i = 0; i < 3; i++) {
    const result = await f.call('js', { code: 'var app=await cua.getApp("TextEdit");' });
    assert.equal(result.result.isError, false, plain(result.result));
  }
  assert.equal(f.cards.length, 1); assert.deepEqual(f.writes, []);
});
test('a later warning cannot reuse a typed grant, and a physical warning answer then holds', { skip: replWorkerSkip }, async t => {
  let warning;
  const mac = Promise.withResolvers();
  const f = await parityRuntime(t, { policy: () => ({ allow: true, warning }), relayOptions: { remoteApprovals },
    capabilities: { elicitation: { form: {} } }, ask: () => mac.promise });
  t.after(() => mac.resolve('cancel'));
  await grant(f);
  assert.equal((await f.call('js', { code: 'var app=await cua.getApp("TextEdit");' })).result.isError, false);
  assert.equal(f.cards.length, 0);
  warning = 'App policy warning';
  const reads = () => f.calls.filter(row => row.method === 'getAXState').length;
  const before = reads();
  const pending = await f.call('js', { code: 'var app=await cua.getApp("TextEdit");' });
  assert.equal(pending.result.isError, true);
  assert.match(plain(pending.result), /Approve it on the Mac/);
  assert.equal(reads(), before);
  assert.equal(f.notices.some(row => row.method === 'elicitation/create'), false);
  assert.equal(f.cards.length, 1);
  assert.equal(f.cards[0][2].signal.aborted, false);
  assert.equal(f.cards[0][2].always, false);
  mac.resolve('accept');
  await settle();
  for (let i = 0; i < 2; i++) assert.equal((await f.call('js', { code: 'var app=await cua.getApp("TextEdit");' })).result.isError, false);
  assert.equal(f.cards.length, 1); assert.equal(f.cards[0][2].appWarning, warning);
  assert.deepEqual(f.writes, []);
});
function trackedLease(t) {
  const directory = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-gpmi2-lease-')));
  const lease = new InputLease({ directory, holder: 'gpmi2 fixture' });
  let closes = 0; const close = lease.close.bind(lease);
  lease.close = () => { closes++; return close(); };
  return { lease, closes: () => closes };
}
for (const choice of ['continue', 'cancel'])
test('shared lease closes once and handoff leaves no relay app key: ' + choice, { skip: replWorkerSkip }, async t => {
  const tracked = trackedLease(t), cards = [], authenticated = new WeakSet();
  const ui = { authenticate: event => authenticated.delete(event), dismiss() {}, close() {},
    present(id, data, choices, deliver) { cards.push({ id, deliver }); } };
  const f = await parityRuntime(t, { lease: tracked.lease, relayOptions: { handoffUi: async () => ui } });
  await f.call('js', { code: 'var app=await cua.getApp("TextEdit");' });
  const pending = f.call('app_handoff');
  for (let i = 0; !cards.length && i < 100; i++) await settle();
  assert.equal(cards.length, 1);
  const event = { id: cards[0].id, choice }; authenticated.add(event); cards[0].deliver(event);
  const result = await pending;
  assert.equal(result.result.isError, choice !== 'continue', plain(result.result));
  await settle();
  assert.equal(tracked.lease.owned.has(leaseKey({ appId: bundle }, 'app')), false);
  await f.owner.close(); await f.owner.close();
  assert.equal(tracked.closes(), 1); assert.equal(tracked.lease.owned.size, 0);
});
test('Stop releases relay keys and preserves a runtime lease after unconfirmed renderer undo', { skip: replWorkerSkip }, async t => {
  const tracked = trackedLease(t), f = await parityRuntime(t, { lease: tracked.lease });
  await f.call('js', { code: 'var app=await cua.getApp("TextEdit");' });
  const runtimeKeys = [...tracked.lease.owned.keys()]; assert.equal(runtimeKeys.length, 1);
  const end = f.owner.runtime.safety.endTurn, stop = f.owner.runtime.stopEngine;
  // The runtime's failed-undo contract keeps its key even after collection.
  f.owner.runtime.safety.endTurn = async () => { throw Error('RENDERER_RESTORE_UNCONFIRMED'); };
  f.owner.runtime.stopEngine = async () => ({ collected: true });
  try {
    await f.call('turn_ended', { sleight_stop: true, hook_event_name: 'Stop' }, MOD_META);
    assert.deepEqual([...tracked.lease.owned.keys()], runtimeKeys);
  } finally { f.owner.runtime.safety.endTurn = end; f.owner.runtime.stopEngine = stop; }
});
test('handoff borrows a retained runtime app lease without taking its cleanup ownership', { skip: replWorkerSkip }, async t => {
  const tracked = trackedLease(t), cards = [], authenticated = new WeakSet();
  const ui = { authenticate: event => authenticated.delete(event), dismiss() {}, close() {},
    present(id, data, choices, deliver) { cards.push({ id, deliver }); } };
  const f = await parityRuntime(t, { lease: tracked.lease, relayOptions: { handoffUi: async () => ui } });
  await f.call('js', { code: 'var app=await cua.getApp("TextEdit");' });
  const kept = tracked.lease.acquire({ appId: bundle, app: 'TextEdit', title: 'Draft', url: null }, 'app');
  const token = tracked.lease.owned.get(kept);
  const pending = f.call('app_handoff');
  for (let i = 0; !cards.length && i < 100; i++) await settle();
  assert.equal(cards.length, 1);
  const event = { id: cards[0].id, choice: 'cancel' }; authenticated.add(event); cards[0].deliver(event);
  await pending;
  assert.equal(tracked.lease.owned.get(kept), token, 'the runtime retains the original token after the relay borrows it');
});
test('Glide refuses js_reset beside a pending call and Interrupt collects that call', { skip: replWorkerSkip, timeout: 10000 }, async t => {
  const f = await parityRuntime(t);
  await f.call('js', { code: 'var app=await cua.getApp("TextEdit");' });
  const pending = f.call('js', { code: 'await new Promise(()=>{});', timeout_ms: 5000 });
  await new Promise(resolve => setTimeout(resolve, 30));
  const reset = await f.call('js_reset');
  assert.equal(reset.result.isError, true); assert.match(plain(reset.result), /pending/);
  const began = performance.now();
  const interrupted = await f.call('turn_ended', { hook_event_name: 'Interrupt' });
  assert.ok(performance.now() - began < 500, 'Interrupt must collect instead of waiting for the 5 s cell');
  assert.ok(interrupted.result || interrupted.error);
  const stopped = await Promise.race([pending, new Promise(resolve => setTimeout(() => resolve(null), Math.max(1, 500 - (performance.now() - began))))]);
  assert.ok(stopped, 'the action must end within 500 ms');
  assert.equal(stopped.result.isError, true);
});
for (const mode of ['ordinary', 'idle']) test('Glide ' + mode + ' turn end reaches native cleanup without an engine drain', { timeout: 10000 }, async t => {
  const f = await parityRuntime(t, { relayOptions: { stopGraceMs: 1000 } });
  const nativeEnd = f.owner.runtime.safety.endTurn;
  let ends = 0;
  f.owner.runtime.safety.endTurn = function (...args) { ends++; return nativeEnd.apply(this, args); };
  await f.call('js', { code: 'var app=await cua.getApp("TextEdit");' });
  const pending = f.call('js', { code: 'await new Promise(()=>{});', timeout_ms: 5000 });
  await new Promise(resolve => setTimeout(resolve, 30));
  const ended = mode === 'ordinary' ? f.call('turn_ended', {}, MOD_META) : f.owner.relay.endOpenTurn();
  try {
    const result = await Promise.race([ended, new Promise(resolve => setTimeout(() => resolve(null), 500))]);
    assert.notEqual(result, null, 'native turn end must not spend the 1 s engine drain');
    assert.ok(ends > 0, 'the real runtime must reach native turn cleanup');
    if (mode === 'ordinary') {
      assert.ok(!plain(result.result).includes('an action or read is still running'), plain(result.result));
    }
  } finally {
    await f.call('turn_ended', { hook_event_name: 'Interrupt' }); await pending; await ended;
  }
});
test('the engine retains its pending-call turn-end refusal and drain wait', { timeout: 10000 }, async t => {
  const clientIn = new PassThrough(), clientOut = new PassThrough(), serverIn = new PassThrough(), serverOut = new PassThrough();
  const sent = [], received = [];
  for (const [stream, rows] of [[serverIn, sent], [clientOut, received]])
    stream.on('data', bytes => rows.push(...bytes.toString().trim().split('\n').map(JSON.parse)));
  const directory = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-gpmi2-engine-turn-')));
  const relay = createRelay({ clientIn, clientOut, serverIn, serverOut, changeReview: false,
    warmRepl: false, warmEngine: false, idleTurnEndMs: 0, stopGraceMs: 20,
    inputLease: new InputLease({ directory, holder: 'engine turn peer' }) });
  t.after(() => { relay.close(); for (const stream of [clientIn, clientOut, serverIn, serverOut]) stream.destroy(); });
  clientIn.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'js', arguments: { code: 'await new Promise(()=>{});' } } }) + '\n');
  for (let i = 0; i < 20 && !sent.some(row => row.id === 1); i++) await settle();
  assert.ok(sent.some(row => row.id === 1));
  clientIn.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'turn_ended', arguments: {} } }) + '\n');
  for (let i = 0; i < 20 && !received.some(row => row.id === 2); i++) await settle();
  const reply = received.find(row => row.id === 2);
  assert.equal(reply?.result?.isError, true); assert.match(plain(reply.result), /an action or read is still running/);
  assert.equal(await relay.endOpenTurn(), false);
  assert.equal(sent.filter(row => row.params?.name === 'turn_ended').length, 0);
});
test('local tool admission uses the relay lease beside Glide and refuses beside a pending cell', { skip: replWorkerSkip }, async t => {
  const tracked = trackedLease(t), f = await parityRuntime(t, { lease: tracked.lease });
  await f.call('js', { code: 'var app=await cua.getApp("TextEdit");' });
  const status = await f.call('menu_bar', { op: 'open', app: 'TextEdit' });
  assert.notEqual(status.result.isError, true, plain(status.result));
  const payload = f.calls.findLast(row => row.method === 'localTool').params.args[1];
  assert.ok(payload.lease.token); assert.ok(tracked.lease.owned.has(leaseKey({ appId: 'desktop' }, 'desktop')));
  const pending = f.call('js', { code: 'await new Promise(()=>{});', timeout_ms: 5000 });
  await new Promise(resolve => setTimeout(resolve, 30));
  const before = f.calls.filter(row => row.method === 'localTool').length;
  const refused = await f.call('menu_bar', { op: 'open', app: 'TextEdit' });
  assert.equal(refused.result.isError, true); assert.match(plain(refused.result), /pending/);
  assert.equal(f.calls.filter(row => row.method === 'localTool').length, before);
  await f.call('turn_ended', { hook_event_name: 'Interrupt' }); await pending;
  assert.equal(tracked.lease.owned.size, 0);
});
test('Glide never runs the relay stuck-menu Escape', async t => {
  let checks = 0, sends = 0;
  const f = await parityRuntime(t, { extraTree: '\n2 menu bar\n\t3 (selected) File', relayOptions: {
    stuckEscape: { check() { checks++; return true; }, send() { sends++; return { posted: true }; } } } });
  await f.call('js', { code: 'var app=await cua.getApp("TextEdit");' });
  for (let i = 0; i < 3; i++) await f.call('js', { code: 'await app.getAXState();' });
  assert.equal(checks, 0); assert.equal(sends, 0);
});
test('the relay result path gates a due Escape for Glide and retains the engine peer', async t => {
  for (const nativeMac of [false, true]) {
    const clientIn = new PassThrough(), clientOut = new PassThrough(), serverIn = new PassThrough(), serverOut = new PassThrough();
    const sent = [], received = [], escapes = [];
    for (const [stream, rows] of [[serverIn, sent], [clientOut, received]])
      stream.on('data', data => rows.push(...data.toString().trim().split('\n').map(JSON.parse)));
    const directory = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-gpmi2-escape-')));
    const relay = createRelay({ clientIn, clientOut, serverIn, serverOut, nativeMac, changeReview: false,
      inputLease: new InputLease({ directory, holder: 'escape peer' }),
      stuckEscape: { send: async (...args) => { escapes.push(args); return { posted: true, selected: false }; },
        check: async () => ({ selected: false, open: false }) } });
    t.after(() => { relay.close(); for (const stream of [clientIn, clientOut, serverIn, serverOut]) stream.destroy(); });
    let id = 0;
    const call = async (code, text) => {
      const number = ++id;
      clientIn.write(JSON.stringify({ jsonrpc: '2.0', id: number, method: 'tools/call',
        params: { name: 'js', arguments: { code } } }) + '\n');
      await settle();
      serverOut.write(JSON.stringify({ jsonrpc: '2.0', id: sent.at(-1).id, result: { content: [{ type: 'text', text }],
        _meta: { 'codex/toolSurface': { kind: 'computerUse', app: { appId: bundle } } } } }) + '\n');
      for (let i = 0; i < 5; i++) await settle();
      assert.ok(received.some(row => row.id === number));
    };
    const header = 'Window: "Draft", App: TextEdit.\n0 standard window Draft';
    await call('var app=await cua.getApp("TextEdit");', header);
    const stuck = header + '\n2 menu bar\n\t3 menu bar item File (selected)';
    await call('await app.getAXState();', stuck);
    await call('await app.getAXState();', stuck);
    assert.equal(escapes.length, nativeMac ? 0 : 1, nativeMac ? 'Glide excludes engine Escape' : 'engine control reaches the due Escape');
  }
});
test('keyboard admission carries the current read identity through the real client', { skip: replWorkerSkip }, async t => {
  let readId = 0;
  const f = await parityRuntime(t, { nativeRequest(method, params, window) {
    if (method === 'getAXState') return { window, readId: ++readId, truncated: readId > 1,
      text: 'Window: "Draft", App: TextEdit.\n0 standard window Draft\nThe focused UI element is 1 text field Name' };
    if (method === 'pressKey') return { window, delivery: 'sent-unverified' };
  } });
  const first = await f.call('js', { code: 'var app=await cua.getApp("TextEdit");' });
  assert.equal(first.result.isError, false, plain(first.result));
  const partial = await f.call('js', { code: 'await app.getAXState();' });
  assert.equal(partial.result.isError, false, plain(partial.result));
  const result = await f.call('js', { code: 'await app.pressKey("Return"); void 0;' });
  assert.equal(result.result.isError, false, plain(result.result));
  const input = f.calls.find(row => row.method === 'pressKey');
  // strip1b deleted the keyboard read lineage (keyboardReadId); the key names the current read.
  assert.equal(input.params.readId, 2, 'the key starts from the current request read');
  assert.equal(Object.hasOwn(input.params, 'keyboardReadId'), false);
});
test('full read timings expose both target samples for the architect live check', { skip: replWorkerSkip }, async t => {
  let readId = 0;
  const f = await parityRuntime(t, { nativeRequest(method, _params, window) {
    if (method === 'getAXState') return { window, readId: ++readId, truncated: false,
      text: 'Window: "Draft", App: TextEdit.\n0 standard window Draft', keyboardTargetSamplesMs: [0.25, 0.5] };
  } });
  const result = await f.call('js', { code: 'var app=await cua.getApp("TextEdit");' });
  assert.equal(result.result.isError, false, plain(result.result));
  assert.deepEqual(result.result.timing.reads, [{ method: 'getApp', keyboardTargetSamplesMs: [0.25, 0.5] }]);
});
