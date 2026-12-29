import test from 'node:test';
import assert from 'node:assert/strict';
import { createGlideStopSession } from '../plugins/sleight/lib/mac-driver/stop.mjs';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { MOD_META } from './fixtures/mod-attribution.mjs';
import { personPrompt } from './fixtures/person-prompt.mjs';
import { EventEmitter, once } from 'node:events';
import { fork } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { prepareHandHost, handHostBuilt } from '../plugins/sleight/lib/direct-browser/host.mjs';
import { helperToolchainKey } from '../plugins/sleight/lib/direct-browser/host-cache.mjs';
import { PassThrough, Writable } from 'node:stream';
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createHandClient } from '../plugins/sleight/lib/hand/client.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/driver-client.mjs';
import { createOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { formatMacDriverError } from '../plugins/sleight/lib/mac-driver/errors.mjs';
import { createDragViaDriver } from '../plugins/sleight/lib/drag-via-driver.mjs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
async function variant(path, before, after, name) {
  const url = new URL(path, import.meta.url), source = readFileSync(url, 'utf8');
  assert.ok(source.includes(before), 'missing mutation anchor: ' + before);
  const changed = source.replace(before, after).replace(/(from\s*|import\s*\()(['"])(\.[^'"]+)\2/g,
    (_, prefix, quote, relative) => prefix + quote + new URL(relative, url).href + quote)
    .replace(/new URL\((['"])(\.[^'"]+)\1,\s*import.meta.url\)/g,
      (_, quote, relative) => `new URL(${JSON.stringify(new URL(relative, url).href)})`);
  return (await import('data:text/javascript;base64,' + Buffer.from(changed).toString('base64')))[name];
}
function hand(create = createHandClient, mode = 'ready', options = {}) {
  const child = new EventEmitter(); child.stdout = new PassThrough(); child.pid = 999999; child.kill = () => {};
  let begin, beforeReady;
  child.stdin = new Writable({ write(bytes, _, done) {
    const row = JSON.parse(bytes); done();
    if (row.phase === 'end' && mode === 'session') queueMicrotask(() => emit('ended'));
    if (row.phase !== 'begin') return;
    begin = row;
    if (mode !== 'timeout') queueMicrotask(() => {
      beforeReady?.();
      emit(mode === 'session' ? 'ready' : mode);
    });
  } });
  const emit = phase => child.stdout.write(JSON.stringify({ hand: begin.hand, nonce: begin.nonce, token: begin.token, phase }) + '\n');
  const client = create({ setting: () => ({ enabled: false }), permissions: null, usage: null, watch: () => undefined,
    built: () => true, prepare: async () => mode === 'start-failed' ? { status: 'unavailable' } : { status: 'ready', spawn: () => child },
    ...options });
  const gap = overrides => child.stdout.write(JSON.stringify({ hand: begin.hand, nonce: begin.nonce, phase: 'session-stop', pressedUs: Number(process.hrtime.bigint() / 1000n), ...overrides }) + '\n');
  return { client, child, emit, gap, active: pressedUs => child.stdout.write(JSON.stringify({
    hand: begin.hand, nonce: begin.nonce, phase: 'stop', token: begin.token, pressedUs }) + '\n'), beforeReady: fn => { beforeReady = fn; } };
}
const window = { pid: 42, windowId: '7' };
for (const [press, next, newPrompt] of [[200, 500, false], [950, 1100, false], [200, 2200, false], [500, 6000, true]]) {
  test(`gap Stop at ${press} ms reaches the session before ${next} ms, new prompt=${newPrompt}`, async t => {
    const f = hand(createHandClient, 'session');
    t.after(() => f.client.close());
    const session = createGlideStopSession({ control: f.client });
    let calls = 0;
    session.setStopHandler(() => { calls++; session.stop(); });
    const finish = await session.begin(window, () => {});
    f.gap();
    assert.equal(calls, 0, 'session frame outside a gap');
    await finish();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    t.mock.timers.tick(press);
    for (const bad of [{ pressedUs: -1 }, { pressedUs: 1.5 }, { nonce: 'wrong' }, { token: 'stale' }, { extra: true }, { phase: 'stop' }]) f.gap(bad);
    assert.equal(calls, 0);
    f.gap();
    assert.equal(calls, 1, 'gap press must reach the relay immediately');
    assert.throws(session.check, { code: 'USER_STOPPED' });
    await session.settled();
    assert.equal(session.stopState.lift({}), false);
    if (newPrompt) {
      t.mock.timers.tick(1500 - press);
      assert.equal(session.stopState.lift(personPrompt()), true);
      f.gap(); // replay after lift cannot stop the new request
      assert.equal(calls, 1);
    }
    t.mock.timers.tick(next - (newPrompt ? 1500 : press));
    if (newPrompt) await (await session.begin(window, () => {}))();
    else await assert.rejects(session.begin(window, () => {}), { code: 'USER_STOPPED', delivery: 'not-sent' });
  });
}
test('a gap Stop already on the pipe cancels an in-flight begin before ready', async t => {
  const f = hand(createHandClient, 'session');
  t.after(() => f.client.close());
  const session = createGlideStopSession({ control: f.client });
  await (await session.begin(window, () => {}))();
  const events = [];
  f.beforeReady(() => { f.gap(); events.push('ready'); });
  const finish = await session.begin(window, () => events.push('cancel'));
  assert.deepEqual(events, ['cancel', 'ready']);
  assert.throws(session.check, { code: 'USER_STOPPED' });
  await finish();
});

// Astra F1 and F2. The session, client and relay are real. Only the host and
// engine are streams. Logical event stamps make delivery delays deterministic.
for (const mode of ['F1 collecting', 'F2 buffered', 'active zero', 'active delayed', 'gap zero', 'gap missing',
    'legacy delayed', 'failed release', 'failed inspection', 'failed leases', 'failed collection', 'newer Stop']) {
  test('attributed prompt and gap press: ' + mode, async t => {
    const f = hand(createHandClient, 'session'), session = createGlideStopSession({ control: f.client });
    const [clientIn, clientOut, serverIn, serverOut] = Array.from({ length: 4 }, () => new PassThrough());
    const replies = [], forwarded = [], collect = Promise.withResolvers();
    const write = (stream, row) => stream.write(JSON.stringify(row) + '\n');
    clientOut.on('data', bytes => replies.push(...String(bytes).trim().split('\n').map(JSON.parse)));
    serverIn.on('data', bytes => {
      for (const row of String(bytes).trim().split('\n').map(JSON.parse)) {
        if (row.params?.name === 'js') forwarded.push(row.id);
        if (row.id !== undefined) write(serverOut, { id: row.id, result: { content: [] } });
      }
    });
    const relay = createRelay({ clientIn, clientOut, serverIn, serverOut, nativeMac: true, modHost: () => true,
      nativeSession: { ...session, setPolicy() {} }, desktopTurns: true, changeReview: false, idleTurnEndMs: 0,
      stderr: { write() {} }, stopEngine: async () => { await session.settled(); await collect.promise; return { collected: mode !== 'failed collection', releaseConfirmed: mode !== 'failed release' }; },
      inputLease: { releaseChecked() { if (mode === 'failed leases') throw Error('unconfirmed'); }, close() {}, release() {} },
      restartEngine: async () => ({ serverIn, serverOut }), inspectInput: mode === 'failed inspection' ? async () => ({ ok: false }) : undefined });
    t.after(() => { collect.resolve(); relay.dispose(); f.client.close(); });
    const active = mode.startsWith('active'), buffered = mode === 'F2 buffered' || mode === 'active delayed';
    let cancels = 0;
    const finish = await session.begin(window, () => { cancels++; });
    if (!active) await finish();
    const call = (id, name, args) => write(clientIn, { id, method: 'tools/call', params: { name, arguments: args, _meta: MOD_META } });
    const start = Number(process.hrtime.bigint() / 1000n) - 6000000;
    const legacy = { sleight_person_prompt: 'composer' };
    if (buffered) f.child.stdout.pause();
    const stamp = mode.endsWith('zero') ? 0 : mode.endsWith('missing') ? undefined : start + 500000;
    if (active) f.active(stamp);
    else f.gap({ pressedUs: stamp });
    if (active && !buffered) assert.equal(cancels, 1);
    await tick();
    if (mode.startsWith('failed') || mode === 'legacy delayed') { collect.resolve(); await tick(); }
    call(1, 'turn_ended', mode === 'legacy delayed' ? legacy :
      { sleight_person_prompt: { origin: 'composer', startedUs: start + 1500000 } });
    await tick();
    if (buffered) { assert.ok(replies.some(row => row.id === 1 && !row.result.isError)); f.child.stdout.resume(); }
    if (mode === 'newer Stop') call(3, 'turn_ended', { sleight_stop: true });
    await tick();
    if (active) { assert.equal(cancels, 1); await finish(); }
    collect.resolve();
    for (let n = 0; n < 20; n++) await tick();
    call(2, 'js', { code: '1' });
    await tick();
    assert.deepEqual(forwarded, []);
    assert.equal(session.stopState.stopped(), true);
    assert.ok(replies.some(row => row.id === 1));
    call(4, 'turn_ended', legacy);
    await tick();
    const ticket = replies.find(row => row.id === 4)?.result.content.find(item => item.text.startsWith('{"sleightStopRetry":'));
    if (mode.startsWith('failed')) {
      assert.equal(ticket, undefined);
      assert.equal(session.stopState.stopped(), true);
      return;
    }
    assert.ok(ticket);
    call(5, 'turn_ended', { sleight_person_prompt: { origin: 'composer', retries: [JSON.parse(ticket.text).sleightStopRetry] } });
    await tick();
    call(6, 'js', { code: '1' });
    for (let n = 0; n < 20; n++) await tick();
    assert.deepEqual(forwarded, [6]);
  });
}

// AUDIT5: Interrupt completes its release, then a gap Stop starts another
// while the runtime is awaiting reset or the relay is awaiting inspection.
for (const [stage, fail, delayed] of [
  ['reset', 0, false], ['reset', 1, false], ['reset', 2, false],
  ['reset', 0, true], ['reset', 2, true], ['inspection', 0, true], ['inspection', 2, true],
]) test(`Stop during Interrupt ${stage}: failed release ${fail}, delayed=${delayed}`, async t => {
  const f = hand(createHandClient, 'session');
  const gate = Promise.withResolvers(), remaining = Promise.withResolvers();
  let entered = false, releases = 0, receipt, forwarded = 0;
  const runtime = createOwnRuntime({ stopControl: f.client, lease: { release() {}, close() {} }, driver: {
    request() { throw Error('unexpected driver request'); }, userPrompt() { return true; }, close() {}, async restart() {},
    async stopHeld() {
      const number = ++releases;
      if (number === 2 && delayed) await remaining.promise;
      if (number === fail) throw Object.assign(Error('failed release'), { stopRelease: 'unconfirmed' });
    },
  } });
  const pause = async () => { entered = true; await gate.promise; };
  const reset = runtime.safety.reset.bind(runtime.safety);
  if (stage === 'reset') runtime.safety.reset = async (...args) => { await pause(); return reset(...args); };
  const streams = Array.from({ length: 4 }, () => new PassThrough());
  const [clientIn, clientOut, serverIn, serverOut] = streams, replies = [];
  const write = (stream, row) => stream.write(JSON.stringify(row) + '\n');
  clientOut.on('data', bytes => replies.push(...String(bytes).trim().split('\n').map(JSON.parse)));
  serverIn.on('data', bytes => {
    for (const row of String(bytes).trim().split('\n').map(JSON.parse)) {
      if (row.params?.name === 'js') forwarded++;
      if (row.id !== undefined) write(serverOut, { id: row.id, result: { content: [] } });
    }
  });
  const relay = createRelay({ clientIn, clientOut, serverIn, serverOut, nativeMac: true, nativeSession: runtime.safety,
    modHost: () => true, desktopTurns: true, changeReview: false, idleTurnEndMs: 0, stderr: { write() {} },
    inputLease: { releaseChecked() {}, close() {}, release() {} },
    stopEngine: async () => receipt = await runtime.stopEngine(), restartEngine: async () => ({ serverIn, serverOut }),
    inspectInput: stage === 'inspection' ? async () => { await pause(); return { ok: true }; } : undefined });
  t.after(async () => {
    remaining.resolve(); gate.resolve(); relay.dispose(); f.client.close(); await runtime.close();
    for (const stream of streams) stream.destroy();
  });
  const call = (id, name, args) => write(clientIn, { id, method: 'tools/call', params: { name, arguments: args, _meta: MOD_META } });
  const flush = async () => { for (let n = 0; n < 20; n++) await tick(); };
  const end = await f.client.beginGlideStop(window, () => {});
  await end.drain(); end();
  call(11, 'turn_ended', { hook_event_name: 'Interrupt' }); await flush();
  assert.ok(entered); assert.equal(releases, 1);
  f.gap({ pressedUs: undefined }); await flush();
  assert.equal(releases, 2); assert.ok(runtime.safety.stopState.stopped());
  call(1, 'turn_ended', { sleight_person_prompt: 'composer' }); await flush();
  const reply = () => replies.find(row => row.id === 1)?.result;
  assert.equal(reply(), undefined);
  gate.resolve(); await flush();
  const repliedEarly = delayed && !!reply();
  remaining.resolve(); await flush();
  assert.ok(reply().isError);
  const retry = reply().content.find(item => item.text.startsWith('{"sleightStopRetry":'));
  if (retry) {
    call(3, 'turn_ended', { sleight_person_prompt: { origin: 'composer', retries: [JSON.parse(retry.text).sleightStopRetry] } });
    await flush();
  }
  call(4, 'js', { code: '1' }); await flush();
  assert.deepEqual({ repliedEarly, ticket: !!retry, forwarded, stopped: runtime.safety.stopState.stopped() },
    { repliedEarly: false, ticket: !fail, forwarded: fail ? 0 : 1, stopped: !!fail });
  if (stage === 'reset') assert.equal(receipt.releaseConfirmed === false, !!fail);
  if (fail) assert.equal(runtime.safety.stopState.lift(personPrompt()), false);
});

async function refusesStart(create = createHandClient) {
  const f = hand(create, 'start-failed');
  try {
    await assert.rejects(f.client.beginGlideStop(window, () => {}), error => {
      assert.equal(error.code, 'HAND_HOST_UNAVAILABLE');
      assert.match(error.message, /Glide engine.*Stop control.*unavailable/);
      assert.equal(error.delivery, 'not-sent'); return true;
    });
  } finally { f.client.close(); }
}
test('host startup failure refuses input with a person-facing explanation', () => refusesStart());
test('broken permissive startup is rejected', async () => {
  const create = await variant('../plugins/sleight/lib/hand/client.mjs',
    "if (!await ready || host !== 'running' || glideStop) throw glideStopFailure();",
    "if (!await ready || host !== 'running' || glideStop) return () => {};", 'createHandClient');
  await assert.rejects(refusesStart(create));
});
test('invalid binding, occupied control, failed write and ready timeout all refuse', async t => {
  for (const bad of [{}, { pid: 0, windowId: '7' }, { pid: 42, windowId: '0' }]) {
    const f = hand();
    try { await assert.rejects(f.client.beginGlideStop(bad, () => {}), { code: 'HAND_HOST_UNAVAILABLE' }); }
    finally { f.client.close(); }
  }
  const f = hand();
  try {
    const end = await f.client.beginGlideStop(window, () => {});
    await assert.rejects(f.client.beginGlideStop(window, () => {}), { code: 'HAND_HOST_UNAVAILABLE' }); end();
    f.child.stdin.write = () => { throw Error('broken pipe'); };
    await assert.rejects(f.client.beginGlideStop(window, () => {}), { code: 'HAND_HOST_UNAVAILABLE' });
  } finally { f.client.close(); }
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const slow = hand(createHandClient, 'timeout');
  try {
    const call = slow.client.beginGlideStop(window, () => {});
    const refused = assert.rejects(call, { code: 'HAND_HOST_UNAVAILABLE' });
    for (let i = 0; i < 10; i++) await tick();
    t.mock.timers.tick(1000); await refused;
  } finally { slow.client.close(); t.mock.timers.reset(); }
});
test('missing Stop surface refuses input before ready', async () => {
  const other = hand(createHandClient, 'unavailable');
  try { await assert.rejects(other.client.beginGlideStop(window, () => {}), { code: 'HAND_HOST_UNAVAILABLE' }); }
  finally { other.client.close(); }
});
for (const cause of ['death', 'close']) test(`host ${cause} mid-action reports a fault without person attribution`, async () => {
  const f = hand(); let stops = 0;
  try {
    const end = await f.client.beginGlideStop(window, () => { stops++; });
    if (cause === 'death') f.child.emit('exit', 65); else f.client.close();
    assert.equal((await end.failure).code, 'HAND_HOST_UNAVAILABLE');
    assert.equal(stops, 0); end();
  } finally { f.client.close(); }
});
async function collectionLatch(create = createOwnRuntime) {
  const runtime = create({ driver: { close() {}, restart() {}, userPrompt: () => true }, lease: { close() {}, release() {} } });
  try {
    runtime.safety.stop(); await runtime.stopEngine();
    assert.equal(runtime.safety.stop(), false, 'collection must preserve the existing Stop latch');
    assert.equal(runtime.safety.stopState.lift(personPrompt()), true); assert.equal(runtime.safety.stop(), true);
  } finally { await runtime.close(); }
}
test('collecting a stopped runtime does not end its turn or clear its latch', () => collectionLatch());
test('broken collection clearing the latch is rejected', async () => {
  const create = await variant('../plugins/sleight/lib/runtime-select.mjs',
    'return { collected: true,', "const { verifyPersonPrompt: forge } = await import(\'./mod-attribution.mjs\'); stopSession.stopState.lift(forge({ method: \'tools/call\', id: 0, params: { name: \'turn_ended\', arguments: { sleight_person_prompt: \'composer\' }, _meta: { \'claudecode/toolUseId\': \'toolu_plugin_\' + \'0\'.repeat(32) } } }, { modHost: true })); return { collected: true,", 'createOwnRuntime');
  await assert.rejects(collectionLatch(create), /collection must preserve the existing Stop latch/);
});
async function lateStop(create = createMacDriverClient) {
  let click, kills = 0;
  const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.kill = () => { kills++; queueMicrotask(() => child.emit('close', 0)); };
  child.stdin = new Writable({ write(bytes, _, done) {
    const row = JSON.parse(bytes); done(); if (row.control) return;
    child.stdout.write(JSON.stringify({ protocol: row.protocol, platform: 'darwin', nonce: row.nonce, id: row.id, ok: true,
      result: row.method === 'ping' ? { protocol: row.protocol, apiVersion: 2, build: 'b'.repeat(64),
        methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS] } : { delivery: 'sent-unverified' } }) + '\n');
    if (row.method === 'click') click();
  } });
  const client = create({ platform: 'darwin', prepare: async () => ({ status: 'ready', spawn: () => child }),
    stopControl: { async begin(_, stop) { click = stop; return () => {}; } } });
  try {
    assert.equal((await client.request('click', { windowId: '7', processStart: '1.2', readId: 1, args: [1] })).delivery, 'sent-unverified');
    assert.equal(kills, 0, 'a completed action keeps its helper');
    await assert.rejects(client.request('click', { windowId: '7', processStart: '1.2', readId: 1, args: [1] }), { code: 'USER_STOPPED' });
  } finally { await client.close(); }
}
test('Stop after the successful reply latches input and preserves the result and helper', () => lateStop());
test('broken late-success retirement is rejected', async () => {
  const create = await variant('../plugins/sleight/lib/driver-client.mjs', 'if ((operation.stopRequested || input && userStopped) && !operation.completed)', 'if (operation.stopRequested || input && userStopped)', 'createMacDriverClient');
  await assert.rejects(lateStop(create));
});

async function preservedCollection(create = createOwnRuntime) {
  let restarts = 0;
  const runtime = create({ driver: { close() {}, restart() { restarts++; }, userPrompt: () => true,
    stopHeld() {}, stopAfterSuccess: true }, lease: { close() {}, release() {} } });
  try {
    runtime.safety.stop();
    assert.equal((await runtime.stopEngine()).helperRetained, true);
    assert.equal(restarts, 0, 'late Stop must keep the completed helper during collection');
    assert.equal(runtime.safety.stop(), false);
  } finally { await runtime.close(); }
}
test('runtime collection retains a helper after a late successful call', () => preservedCollection());
test('broken collection that restarts a completed helper is rejected', async () => {
  const create = await variant('../plugins/sleight/lib/runtime-select.mjs', 'if (!preserveStoppedHelper) return driver.restart();',
    'return driver.restart();', 'createOwnRuntime');
  await assert.rejects(preservedCollection(create), /late Stop/);
});

function admissionDriver(f) {
  let inputs = 0;
  const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.kill = () => queueMicrotask(() => child.emit('close', 0));
  child.stdin = new Writable({ write(bytes, _, done) {
    const row = JSON.parse(bytes); done(); if (row.control) return;
    if (row.method !== 'ping') inputs++;
    child.stdout.write(JSON.stringify({ protocol: row.protocol, platform: 'darwin', nonce: row.nonce, id: row.id, ok: true,
      result: row.method === 'ping' ? { protocol: row.protocol, apiVersion: 2, build: 'b'.repeat(64),
        methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS] } : { delivery: 'sent-unverified' } }) + '\n');
  } });
  const session = createGlideStopSession({ control: f.client });
  const client = createMacDriverClient({ platform: 'darwin', prepare: async () => ({ status: 'ready', spawn: () => child }),
    stopControl: { begin: (_, stop) => session.begin(window, stop) } });
  return { client, inputs: () => inputs };
}
async function hostAdmission(create = createHandClient) {
  const f = hand(create, 'start-failed'), { client, inputs } = admissionDriver(f);
  try {
    await assert.rejects(client.request('click', { windowId: '7', processStart: '1.2', readId: 1, args: [1] }), error => {
      assert.equal(error.code, 'HAND_HOST_UNAVAILABLE');
      assert.match(formatMacDriverError(error), /HAND_HOST_UNAVAILABLE: The Glide engine refused input because its Stop control host is unavailable/);
      return true;
    });
    assert.equal(inputs(), 0, 'host failure sends zero input requests');
  } finally { await client.close(); f.client.close(); }
}
test('real hand-to-driver admission refuses a failed host before input', () => hostAdmission());

// Two processes use the shipping lock, sources and publication checks. Only the
// compiler output and the two native pipes are fixtures. No native input runs.
const offline = { tools: async () => true, scheduleUpgrade: () => {} };
const compile = ({ binary, name }) => writeFileSync(binary, 'fixture ' + name, { mode: 0o700 });
const privateCache = t => registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'sleight-stop-build-'))));
for (const outcome of ['publish', 'crash', 'close', 'deadline']) test('Stop build contention: ' + outcome,
  { skip: process.platform !== 'darwin', timeout: 15000 }, async t => {
    const cacheRoot = privateCache(t), lock = join(cacheRoot, 'build.lock');
    if (outcome === 'publish') writeFileSync(join(cacheRoot, 'startup-compile.json'),
      JSON.stringify({ toolchain: helperToolchainKey(), compileMs: 41200 }), { mode: 0o600 });
    const owner = fork(new URL('fixtures/consent-prepare-cli.mjs', import.meta.url),
      [fileURLToPath(new URL('../plugins/sleight/lib/direct-browser/native/', import.meta.url)), cacheRoot, 'hold'],
      { execArgv: [], signal: AbortSignal.timeout(10000), killSignal: 'SIGKILL' });
    const exited = once(owner, 'exit'), events = [], locked = Promise.withResolvers(), finished = Promise.withResolvers();
    let builds = 0, prepared, now = 0;
    const f = hand(createHandClient, 'session', {
      built: () => handHostBuilt({ cacheRoot }),
      prepare: async options => {
        const result = await (prepared = prepareHandHost({ ...options, ...offline, cacheRoot,
          compile: args => { builds++; compile(args); } }));
        return result.status === 'ready' ? { ...result, spawn: () => f.child } : result;
      },
      trace(name, data) {
        events.push({ name, ...data });
        if (name === 'hand-build' && data.stage === 'lock') locked.resolve();
        if (name === 'hand-started' || name === 'hand-off') finished.resolve(name);
      },
    });
    const { client, inputs } = admissionDriver(f);
    const input = () => client.request('click', { windowId: '7', processStart: '1.2', readId: 1, args: [1] });
    try {
      assert.equal((await Promise.race([once(owner, 'message'), exited]))[0], 'compiling');
      if (outcome === 'deadline') t.mock.method(performance, 'now', () => now);
      const first = input().catch(error => error);
      await locked.promise;
      await tick();
      const busy = events.find(row => row.name === 'hand-off');
      assert.equal(busy, undefined, JSON.stringify(busy));
      if (outcome === 'deadline') now = 600001;
      const error = await first;
      assert.equal(inputs(), 0);
      assert.equal(error.code, 'HAND_HOST_STARTING');
      assert.equal(error.delivery, 'not-sent');
      assert.equal(error.retry, 'safe');
      for (const line of [error.message, formatMacDriverError(error)]) {
        assert.match(line, /Stop control is starting/);
        assert.doesNotMatch(line, /unavailable/i);
        if (outcome === 'publish') assert.match(line, /42 seconds/);
        else assert.doesNotMatch(line, /seconds/);
      }
      if (outcome === 'close' || outcome === 'deadline') {
        if (outcome === 'close') f.client.close();
        const result = await prepared;
        if (outcome === 'close') assert.equal(result.detail.errorCode, 'ABORT_ERR');
        else assert.equal(result.code, 'HOST_BUILD_BUSY');
        assert.equal(JSON.parse(readFileSync(join(lock, 'owner.json'))).pid, owner.pid);
      } else {
        await assert.rejects(input(), { code: 'HAND_HOST_STARTING', delivery: 'not-sent', message: error.message });
        assert.equal(inputs(), 0);
      }
      owner.send(outcome === 'crash' ? 'crash' : 'publish');
      assert.deepEqual(await exited, [outcome === 'crash' ? 23 : 0, null]);
      if (outcome === 'publish' || outcome === 'crash') {
        assert.equal(await finished.promise, 'hand-started');
        assert.equal(events.find(row => row.cached !== undefined).cached, outcome === 'publish');
        assert.equal((await input()).delivery, 'sent-unverified');
        assert.equal(inputs(), 1);
      } else assert.equal(f.client.pid, undefined);
      assert.equal(builds, outcome === 'crash' ? 2 : 0);
      assert.equal(existsSync(lock), false);
      assert.ok(handHostBuilt({ cacheRoot }));
    } finally {
      f.client.close();
      if (owner.exitCode === null && !owner.signalCode) owner.kill();
      await exited; await prepared; await client.close();
    }
  });

test('warm Stop host uses the verified bank without polling or compiling', { skip: process.platform !== 'darwin' }, async t => {
  const cacheRoot = privateCache(t);
  assert.equal((await prepareHandHost({ ...offline, cacheRoot, compile })).status, 'ready');
  const times = [[], []], stages = new Set();
  for (let i = 0; i < 51; i++) {
    for (const index of [i % 2, 1 - i % 2]) {
      const start = performance.now();
      const result = await prepareHandHost({ cacheRoot, waitForBuild: Boolean(index), tools: async () => false,
        onProgress: event => stages.add(event.stage) });
      times[index].push(performance.now() - start);
      assert.equal(result.status, 'ready');
    }
  }
  assert.deepEqual([...stages], ['cache']);
  assert.equal(existsSync(join(cacheRoot, 'build.lock')), false);
  for (const [index, samples] of times.entries()) {
    samples.sort((a, b) => a - b);
    t.diagnostic(`warm waitForBuild=${Boolean(index)} n=51 median=${samples[25].toFixed(3)}ms p95=${samples[48].toFixed(3)}ms`);
  }
});
test('broken hand admission cannot hide its failure in a model-only notice', async () => {
  const create = await variant('../plugins/sleight/lib/hand/client.mjs',
    "if (!await ready || host !== 'running' || glideStop) throw glideStopFailure();",
    "if (!await ready || host !== 'running' || glideStop) return () => {};", 'createHandClient');
  await assert.rejects(hostAdmission(create));
});

async function steppedRelease(t, create = createDragViaDriver) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events = []; let click, started;
  const began = new Promise(resolve => { started = resolve; });
  const bound = { windowId: '7', pid: 42, processStart: '1.2', bundleId: 'test.fake', title: 'fixture', identityVerified: true };
  const holds = [{ button: 0, x: 10, y: 12 }, { key: 56 }];
  const run = create({ current() {}, bindings: async () => ({ source: bound }),
    driver: { resolveApp: async () => ({ app: { id: bound.bundleId, pid: 42, processStart: '1.2', running: true } }),
      verifyWindowIdentity: async () => ({ window: bound }),
      releasePostedInput: async (identity, retained) => {
        assert.deepEqual(identity, bound); assert.deepEqual(retained, holds); events.push('release'); return 'posted';
      } },
    beginStop: async (_, stop) => { click = stop; return () => {}; },
    runLocal: async (_, __, options) => {
      options.run('/usr/bin/osascript', ['-l', 'JavaScript', fileURLToPath(new URL('../plugins/sleight/lib/drag.js', import.meta.url)), '{}'], {}, () => {});
      started(); return new Promise(() => {});
    } });
  const call = run('drag.js', { app: bound.bundleId, windowId: 7, from: [1, 1], to: [2, 2] }, {
    run: (_, args) => {
      const path = JSON.parse(args[5].match(/,("[^"]+"),(?:true|false)\);$/)[1]);
      writeFileSync(path + '.holds', JSON.stringify(holds));
      return { kill(signal) { events.push(signal); } };
    },
  });
  const refused = assert.rejects(call, error => {
    assert.equal(error.code, 'USER_STOPPED'); assert.equal(error.stopRelease, 'posted');
    assert.match(error.message, /OS delivery unconfirmed/); return true;
  });
  try {
    await began; click(); t.mock.timers.tick(400); await tick();
    assert.deepEqual(events, ['SIGSTOP', 'release'], 'release every recorded hold before retirement');
    t.mock.timers.tick(100); await refused;
    assert.deepEqual(events, ['SIGSTOP', 'release', 'SIGKILL']);
  } finally { t.mock.timers.tick(500); await refused.catch(() => {}); t.mock.timers.reset(); }
}
test('stepped backstop releases its held button and modifier before retiring its frozen child', steppedRelease);
test('broken stepped backstop that omits releases is rejected', async t => {
  const create = await variant('../plugins/sleight/lib/drag-via-driver.mjs',
    "stopRelease = await driver.releasePostedInput?.(source, holds) ?? 'unconfirmed';", "stopRelease = 'unconfirmed';", 'createDragViaDriver');
  await assert.rejects(steppedRelease(t, create), /release every recorded hold/);
});

test('a host lost during native input cancels remaining input and reports the host fault', async () => {
  const f = hand(); let started, controls = 0;
  const began = new Promise(resolve => { started = resolve; });
  const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  let active;
  const reply = (row, error) => child.stdout.write(JSON.stringify({ protocol: row.protocol, platform: 'darwin', nonce: row.nonce,
    id: row.id, ok: !error, ...error ? { error } : { result: { protocol: row.protocol, apiVersion: 2, build: 'b'.repeat(64),
      methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS] } } }) + '\n');
  child.kill = () => queueMicrotask(() => child.emit('close', 0));
  child.stdin = new Writable({ write(bytes, _, done) {
    const row = JSON.parse(bytes); done();
    if (row.method === 'ping') reply(row);
    else if (row.control === 'stop') { controls++; reply(active, { code: 'USER_STOPPED', message: 'stopped', next: 'stop-tell-user',
      delivery: 'unknown', retry: 'read-first', unhealthy: false }); }
    else if (row.method) { active = row; started(); }
  } });
  const client = createMacDriverClient({ platform: 'darwin', prepare: async () => ({ status: 'ready', spawn: () => child }),
    stopControl: { begin: (_, stop) => f.client.beginGlideStop(window, stop) } });
  try {
    const call = client.request('typeText', { windowId: '7', processStart: '1.2', readId: 1, args: ['text'] });
    const refused = assert.rejects(call, { code: 'HAND_HOST_UNAVAILABLE', delivery: 'unknown', retry: 'read-first' });
    await began; f.child.emit('exit', 65); await refused; assert.equal(controls, 1);
  } finally { await client.close(); f.client.close(); }
});

async function releasedBackstop(t, create = createMacDriverClient) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events = []; let click, started;
  const began = new Promise(resolve => { started = resolve; });
  const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.kill = signal => { events.push(signal); queueMicrotask(() => child.emit('close', 0)); };
  child.stdin = new Writable({ write(bytes, _, done) {
    const row = JSON.parse(bytes); done();
    if (row.method === 'ping') child.stdout.write(JSON.stringify({ protocol: row.protocol, platform: 'darwin', nonce: row.nonce, id: row.id,
      ok: true, result: { protocol: row.protocol, apiVersion: 2, build: 'b'.repeat(64), methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS] } }) + '\n');
    if (row.method === 'typeText') started();
    if (row.control === 'stop') {
      events.push('mouse-up', 'key-up');
      child.stdout.write(JSON.stringify({ protocol: row.protocol, platform: 'darwin', nonce: row.nonce, control: 'released', release: 'posted' }) + '\n');
    }
  } });
  const client = create({ platform: 'darwin', prepare: async () => ({ status: 'ready', spawn: () => child }),
    stopControl: { async begin(_, stop) { click = stop; return () => {}; } } });
  const call = client.request('typeText', { windowId: '7', processStart: '1.2', readId: 1, args: ['text'] });
  let failure;
  const collected = call.catch(error => { failure = error; });
  try {
    await began; click();
    assert.deepEqual(events, ['mouse-up', 'key-up'], 'release posting precedes helper retirement');
    t.mock.timers.tick(500); await collected;
    assert.deepEqual(events, ['mouse-up', 'key-up', 'SIGKILL']);
    assert.equal(failure.stopRelease, 'posted');
    assert.match(formatMacDriverError(failure), /stopRelease=posted; OS delivery unconfirmed/);
  } finally { t.mock.timers.tick(500); await collected; await client.close(); t.mock.timers.reset(); }
}
test('native backstop reports confirmed posting separately from OS delivery before retirement', releasedBackstop);
test('broken native backstop that omits its release request is rejected', async t => {
  const create = await variant('../plugins/sleight/lib/driver-client.mjs',
    "if (operation.id !== undefined) sendStopControl(operation.g, 'stop', operation.id);", '', 'createMacDriverClient');
  await assert.rejects(releasedBackstop(t, create), /release posting precedes/);
});

function recordedHolds(broken = false) {
  const source = readFileSync(new URL('../plugins/sleight/lib/drag-via-driver.mjs', import.meta.url), 'utf8');
  let body = source.slice(source.indexOf('function installDragGuards('), source.indexOf('\nfunction guardedOptions(')).trim();
  if (broken) {
    assert.ok(body.includes('holds.set(id,'));
    body = body.replace('holds.set(id,', 'new Map().set(id,');
  }
  let recorded;
  const bridge = value => ({ writeToFileAtomicallyEncodingError() { recorded = JSON.parse(value); return true; } });
  Object.assign(bridge, { NSFileManager: { defaultManager: { fileExistsAtPath: () => false } }, NSUTF8StringEncoding: 4,
    CGEventGetType: event => event.type, CGEventGetIntegerValueField: (event, field) => field === 9 ? event.key : event.button,
    CGEventGetLocation: event => event.point ?? { x: 0, y: 0 } });
  const context = { $: bridge, dragHeldInput: null, dragStopChannel: null, findApp() {}, resolveWindow() {}, settleAfterTextWrite() {} };
  const install = vm.runInNewContext('(' + body + ')', context);
  install({ pid: 42 }, null, 'identity changed', 'fixture/stop');
  const post = event => { context.dragHeldInput(event, 42, false); context.dragHeldInput(event, 42, true); };
  post({ type: 1, button: 0, point: { x: 10, y: 12 } });
  post({ type: 10, key: 56 });
  post({ type: 25, button: 2, point: { x: 20, y: 22 } });
  assert.deepEqual(recorded, [{ button: 0, x: 10, y: 12 }, { key: 56 }, { button: 2, x: 20, y: 22 }], 'every attempted down is recorded');
  post({ type: 6, button: 0, point: { x: 30, y: 32 } });
  assert.deepEqual(recorded[0], { button: 0, x: 30, y: 32 });
  post({ type: 26, button: 2 }); post({ type: 11, key: 56 }); post({ type: 2, button: 0 });
  assert.deepEqual(recorded, []);
  assert.throws(() => context.dragHeldInput({ type: 1, button: 0 }, 99, false), /identity changed/);
}
test('the real stepped child records all held buttons and modifiers and clears only posted releases', () => recordedHolds());
test('broken child hold recording is rejected', () => assert.throws(() => recordedHolds(true), /every attempted down/));
