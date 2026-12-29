// GLF6: Stop for windowless local input (open_file's background open, select_window).
// The transport, registrar, runtime and local tools are production code over an
// in-memory helper: no native process, app, window or card starts here.
// GLF6_STOP_MUTANT names a broken variant; each must fail at least one test below.
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerHooks } from 'node:module';
import { registerTemp } from '../scripts/temp-leftovers.mjs';

const MUTANTS = {
  // The pre-GLF6 callback: no binding for windowless input.
  binding: ['runtime-select.mjs', "    if (app) { localStops.delete(params.args); return beginStop(app, stop); }\n", '\n'],
  process: ['runtime-select.mjs', 'window.pid === app.pid && window.processStart === app.processStart', 'window.pid === app.pid'],
  owner: ['runtime-select.mjs', '[...windows.values()].filter(window => window.bundleId === app.id &&', '[...windows.values()].filter(window => true &&'],
  lease: ['runtime-select.mjs', 'try { lease.renew(held.map(window => leaseKey(macLeaseTarget(window)))); }', 'try { }'],
  running: ['runtime-select.mjs', "if (app?.running !== true || !Number.isSafeInteger(app.pid)", "if (!Number.isSafeInteger(app.pid)"],
  bound: ['runtime-select.mjs', '        payload.boundProcess = { pid: target.pid, processStart: target.processStart };\n', '\n'],
  // The first GLF6 build: a process-only Stop with no control on screen.
  noop: ['hand/client.mjs', '      return new Promise((resolve, reject) => {\n        const state = { token',
    "      if (processOnly) return () => {};\n      return new Promise((resolve, reject) => {\n        const state = { token"],
};
const mutant = MUTANTS[process.env.GLF6_STOP_MUTANT];
let hook;
if (process.env.GLF6_STOP_MUTANT) {
  assert.ok(mutant, 'unknown GLF6_STOP_MUTANT');
  const target = new URL('../plugins/sleight/lib/' + mutant[0], import.meta.url).href;
  hook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (url !== target) return loaded;
    assert.ok(String(loaded.source).includes(mutant[1]), 'mutation anchor');
    return { ...loaded, source: String(loaded.source).replace(mutant[1], mutant[2]) };
  } });
}
const runtime = await import('../plugins/sleight/lib/runtime-select.mjs');
const { macDriverBuildInfo } = await import('../plugins/sleight/lib/mac-driver/build.mjs');
const { DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS } = await import('../plugins/sleight/lib/mac-driver/protocol.mjs');
const { nativeLocal, nativeToolsSkip } = await import('./fixtures/mac-driver-tools.mjs');

const fixtureWindow = { windowId: '42', pid: 321, processStart: '1.25', bundleId: 'org.test.Fixture', app: 'Fixture',
  title: 'Quarterly report draft', identityVerified: true, onScreen: true, minimized: false, windowSubrole: 'AXStandardWindow',
  bounds: { x: 0, y: 0, width: 400, height: 300 } };
const otherWindow = { ...fixtureWindow, windowId: '77', pid: 654, processStart: '9.5', bundleId: 'org.test.Other', app: 'Other',
  title: 'Other window title here' };

// apps: bundle id -> { app, windows }, looked up by id or name. hold keeps each localTool frame open until Stop.
function helper(world) {
  const frames = [], child = new EventEmitter();
  let active, onLocal;
  const reply = (frame, result, error) => queueMicrotask(() => child.stdout.write(JSON.stringify({
    protocol: 'sleight.driver/1', platform: 'darwin', nonce: frame.nonce, id: frame.id, ok: !error, ...error ? { error } : { result },
  }) + '\n'));
  const lookup = selector => Object.values(world.apps).find(row => [row.app.id, row.app.name, row.app.path].includes(selector));
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.stdin = new Writable({ write(bytes, _encoding, done) {
    const frame = JSON.parse(bytes); frames.push(frame); done();
    if (frame.control) {
      if (frame.control === 'stop' && active) { reply(active, undefined, { code: 'USER_STOPPED', message: 'stopped',
        unhealthy: false, next: 'stop-tell-user', delivery: 'not-sent', retry: 'safe' }); active = undefined; }
      return;
    }
    const { method, params } = frame;
    if (method === 'localTool') {
      if (world.hold && params.args[1]?.op !== undefined || world.hold && params.args[0] === 'select-window.js') { active = frame; onLocal?.(); return; }
      return reply(frame, params.args[0] === 'open-file-window.js' && !params.args[1].op ? { ok: true, matches: false } : { ok: true });
    }
    let row = method === 'resolveApp' ? lookup(params.selector) : undefined;
    // gsaf1 (Q10): an identity on inspection, and a launch that starts the approved app's process.
    if (row && method === 'resolveApp' && params.launch === true) {
      world.launches = [...world.launches ?? [], structuredClone(params)];
      row = world.launch?.(row, params) ?? row;
    } else if (row && method === 'resolveApp' && params.inspectLaunch === true) row = world.inspect?.(row) ?? row;
    const window = structuredClone([fixtureWindow, otherWindow].find(row => row.windowId === params?.windowId) ?? fixtureWindow);
    const result = method === 'ping' ? { protocol: 'sleight.driver/1', platform: 'darwin', apiVersion: 2, build: macDriverBuildInfo().build,
      methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'inputGateState', 'personState', 'rendererRestore', 'localTool'] }
      : method === 'inputGateState' ? { enabled: true }
        : method === 'resolveApp' ? row ? structuredClone(row) : { app: null, windows: [] }
          : method === 'personState' ? { token: 'fixture-person', personTookOver: false }
            : method === 'rendererRestore' ? { restored: true, token: params.args[0].lease.token }
              : { window, readId: 1, text: `Window: "${window.title}", App: ${window.app}.\n0 standard window ${window.title}\n\t1 button Press` };
    reply(frame, result);
  } });
  child.kill = () => { queueMicrotask(() => child.emit('close', 0)); return true; };
  return { frames, whenLocal: () => new Promise(resolve => { onLocal = resolve; }),
    options: { platform: 'darwin', prepare: async () => ({ status: 'ready', build: macDriverBuildInfo().build, spawn: () => child }) } };
}

async function owner(t, world, stopControl) {
  const f = helper(world), prepared = await runtime.prepareOwnRuntimeHost({ driverOptions: f.options });
  const begins = [];
  let click;
  const own = runtime.createOwnRuntime({ ...prepared,
    stopControl: stopControl ?? { beginGlideStop(window, stop) { begins.push(structuredClone(window)); click = stop; return () => {}; } },
    lease: { acquire: () => 'lease', grant: () => ({ token: 'lease' }), renewGrant() {}, release() {}, close() {},
      renew() { if (world.leaseLost) throw Error('Input lease: ownership lost or expired; stop actions and read the window again.'); } },
    approve: () => true, policy: () => ({ allow: true }), ancestry: () => [{ pid: 999, path: '/fixture/Host' }],
    targetParents: (...args) => world.targetParents?.(...args) ?? [1],
    permissions: { app() {}, page() {}, sitesLimited: () => false }, ownHostPid: () => false,
  });
  t.after(() => own.close());
  own.safety.setPolicy({ checkPause() {}, beforeAction: ({ args }) => ({ args }), observe() {}, endCell() {}, reset() {} });
  const lines = [], waiting = new Map();
  let buffer = '', next = 0;
  own.serverOut.setEncoding('utf8').on('data', bytes => {
    buffer += bytes;
    for (let end; (end = buffer.indexOf('\n')) >= 0;) {
      const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1); lines.push(message);
      waiting.get(message.id)?.(message); waiting.delete(message.id);
    }
  });
  const cell = code => new Promise(resolve => {
    const id = 'cell-' + ++next; waiting.set(id, resolve);
    own.serverIn.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'js', arguments: { code } } }) + '\n');
  });
  // A refusal thrown by the local helper path is reported the way the relay shows it.
  const local = (name, args) => own.localServices.localTools.call(name, args, async () => true, undefined, undefined, undefined, {})
    .catch(error => ({ isError: true, content: [{ type: 'text', text: `${error.code}: ${error.message}` }] }));
  const localFrames = () => f.frames.filter(frame => frame.method === 'localTool' && (frame.params.args[0] === 'select-window.js' || frame.params.args[1]?.op === 'open'));
  return { own, f, begins, click: () => click(), cell, local, localFrames };
}
const plain = result => result?.content?.filter(row => row.type === 'text').map(row => row.text).join('\n') ?? '';
const world = (apps, extra = {}) => ({ apps: Object.fromEntries(apps.map(row => [row.app.id, structuredClone(row)])), ...extra });
const running = (window, windows = [window]) => ({ app: { id: window.bundleId, name: window.app, pid: window.pid, processStart: window.processStart,
  running: true, path: `/Applications/${window.app}.app` }, windows });
const SELECT = { app: 'Fixture', title: 'Quarterly report draft' };

test('select_window binds Stop to the app\'s verified window and Stop ends it within 500 ms', { timeout: 10000 }, async t => {
  const w = world([running(fixtureWindow)], { hold: true });
  const h = await owner(t, w);
  const posted = h.f.whenLocal();
  const call = h.local('select_window', SELECT);
  await posted;
  assert.deepEqual(h.begins, [{ bundleId: 'org.test.Fixture', pid: 321, processStart: '1.25', windowId: '42' }]);
  const started = performance.now();
  // The relay's Stop (Esc, /sleight stop and the control's own handler) reaches safety.stop().
  h.own.safety.stop();
  const result = await call;
  const elapsed = performance.now() - started;
  assert.equal(result.isError, true);
  assert.match(plain(result), /stop/i);
  assert.ok(elapsed < 500, `Stop ended the select in ${elapsed.toFixed(1)} ms`);
});

test('open_file into a running windowless app binds Stop to its process and Stop ends it within 500 ms', { timeout: 10000 }, async t => {
  const dir = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-glf6-')));
  const file = join(dir, 'note.txt'); writeFileSync(file, 'note', { mode: 0o600 });
  const h = await owner(t, world([running(fixtureWindow, [])], { hold: true }));
  const posted = h.f.whenLocal();
  const call = h.local('open_file', { app: 'Fixture', path: file });
  await posted;
  assert.deepEqual(h.begins, [{ bundleId: 'org.test.Fixture', pid: 321, processStart: '1.25' }], 'process only, no window');
  assert.deepEqual(h.localFrames()[0].params.args[1].boundProcess, { pid: 321, processStart: '1.25' },
    'the helper rechecks the bound process at delivery');
  const started = performance.now();
  h.own.safety.stop();
  const result = await call;
  assert.ok(performance.now() - started < 500);
  assert.equal(result.isError, true, plain(result));
});

test('the real hand client shows a process-only control and its person Stop ends open_file within 500 ms', { timeout: 10000 }, async t => {
  const { createHandClient } = await import('../plugins/sleight/lib/hand/client.mjs');
  const host = new EventEmitter(), frames = [];
  host.stdout = new PassThrough(); host.pid = 999999; host.kill = () => {};
  host.stdin = new Writable({ write(bytes, _, done) {
    const row = JSON.parse(bytes); frames.push(row); done();
    // Mirror the host's ordered acknowledgment after any accepted click.
    if (row.hand === 'glide-stop' && ['begin', 'end'].includes(row.phase)) queueMicrotask(() => host.stdout.write(JSON.stringify({
      hand: row.hand, nonce: row.nonce, token: row.token, phase: row.phase === 'begin' ? 'ready' : 'ended' }) + '\n'));
  } });
  const hand = createHandClient({ setting: () => ({ enabled: false }), permissions: null, usage: null, watch: () => undefined,
    built: () => true, prepare: async () => ({ status: 'ready', spawn: () => host }) });
  t.after(() => hand.close());
  const dir = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-glf6-')));
  const file = join(dir, 'note.txt'); writeFileSync(file, 'note', { mode: 0o600 });
  const h = await owner(t, world([running(fixtureWindow, [])], { hold: true }), hand);
  const posted = h.f.whenLocal();
  const call = h.local('open_file', { app: 'Fixture', path: file });
  await posted;
  const begin = frames.find(row => row.hand === 'glide-stop' && row.phase === 'begin');
  assert.ok(begin, 'the host was asked to show the control');
  assert.deepEqual(Object.keys(begin).sort(), ['hand', 'nonce', 'phase', 'pid', 'token'], 'a process-only placement frame');
  assert.equal(begin.pid, 321);
  const started = performance.now();
  // The host reports the person's press on its own control.
  host.stdout.write(JSON.stringify({ hand: 'glide-stop', nonce: begin.nonce, token: begin.token, phase: 'stop' }) + '\n');
  const result = await call;
  assert.ok(performance.now() - started < 500, 'Stop ended the open within 500 ms');
  assert.equal(result.isError, true, plain(result));
  assert.match(plain(result), /Glide input stopped\./);
  assert.ok(frames.some(row => row.hand === 'glide-stop' && row.phase === 'end' && row.token === begin.token), 'the control closed');
});

test('Stop never binds to another app\'s acquired window', { skip: replWorkerSkip, timeout: 10000 }, async t => {
  const h = await owner(t, world([running(otherWindow), running(fixtureWindow, [])]));
  // Acquire and read Other, so its window is held in this session.
  const read = (await h.cell('var app = await cua.getApp("Other"); await app.getAXState();')).result;  assert.ok(read && h.f.frames.some(frame => frame.method === 'getAXState'), 'the window was acquired and read');
  const result = await h.local('select_window', { ...SELECT, windowNumber: 77 });
  assert.notEqual(result.isError, true, plain(result));
  assert.deepEqual(h.begins.at(-1), { bundleId: 'org.test.Fixture', pid: 321, processStart: '1.25' });
});

test('a replaced process (pid reused) refuses before any input', { skip: replWorkerSkip, timeout: 10000 }, async t => {
  const w = world([running(fixtureWindow)]);
  const h = await owner(t, w);
  const read = (await h.cell('var app = await cua.getApp("Fixture"); await app.getAXState();')).result;
  assert.ok(read, 'the read cell ended');
  assert.ok(h.f.frames.some(frame => frame.method === 'getAXState'), 'Fixture was acquired and read');
  // Same pid, a new process start: another process now owns that pid.
  w.apps['org.test.Fixture'].app.processStart = '7.75';
  const result = await h.local('select_window', SELECT);
  assert.equal(result.isError, true);
  assert.match(plain(result), /IDENTITY_CHANGED/);
  assert.equal(h.localFrames().length, 0, 'no input frame was sent');
  assert.equal(h.begins.length, 0);
});

test('a lost lease refuses before any input', { skip: replWorkerSkip, timeout: 10000 }, async t => {
  const w = world([running(fixtureWindow)]);
  const h = await owner(t, w);
  const read = (await h.cell('var app = await cua.getApp("Fixture"); await app.getAXState();')).result;
  assert.ok(read && h.f.frames.some(frame => frame.method === 'getAXState'), 'the window was acquired and read');
  w.leaseLost = true;
  const result = await h.local('select_window', SELECT);
  assert.equal(result.isError, true);
  assert.match(plain(result), /lease/i);
  assert.equal(h.localFrames().length, 0);
  assert.equal(h.begins.length, 0);
});

test('an app with no running process refuses open_file before any input', { timeout: 10000 }, async t => {
  const dir = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-glf6-')));
  const file = join(dir, 'note.txt'); writeFileSync(file, 'note', { mode: 0o600 });
  const stopped = running(fixtureWindow, []);
  Object.assign(stopped.app, { running: false });
  const h = await owner(t, world([stopped]));
  const result = await h.local('open_file', { app: 'Fixture', path: file });
  assert.equal(result.isError, true);
  assert.match(plain(result), /IDENTITY_UNVERIFIED/);
  assert.equal(h.localFrames().length, 0);
  assert.equal(h.begins.length, 0);
});

test('open_file of an app that is not running names that cause and opens nothing (gffx2)', { timeout: 10000 }, async t => {
  // The 2026-12-08 05:22Z probe's resolveApp answer for TextEdit before the first document (gffx2-probe-trace.jsonl
  // record 34): not running, no pid or start time. The base refused a bare IDENTITY_UNVERIFIED.
  const dir = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-glf6-')));
  const file = join(dir, 'note.txt'); writeFileSync(file, 'note', { mode: 0o600 });
  const stopped = { app: { id: 'org.test.Fixture', name: 'Fixture', path: '/Applications/Fixture.app', pid: null, processStart: null,
    running: false, useCount: 0 }, windows: [] };
  const h = await owner(t, world([stopped]));
  const result = await h.local('open_file', { app: 'Fixture', path: file });
  assert.equal(result.isError, true);
  assert.match(plain(result), /IDENTITY_UNVERIFIED step=not-running: Fixture isn't running, and Glide opens a file only in a running app/);
  assert.match(plain(result), /Nothing was opened or launched\./);
  assert.equal(h.localFrames().length, 0);
  assert.equal(h.begins.length, 0);
});

test('the hand client asks the host for a process-only control and still checks the pid', { timeout: 10000 }, async () => {
  const { createHandClient } = await import('../plugins/sleight/lib/hand/client.mjs');
  const child = new EventEmitter(), frames = [];
  child.stdout = new PassThrough(); child.pid = 999999; child.kill = () => {};
  child.stdin = new Writable({ write(bytes, _, done) {
    const row = JSON.parse(bytes); frames.push(row); done();
    if (row.hand === 'glide-stop' && row.phase === 'begin') queueMicrotask(() => child.stdout.write(JSON.stringify({ hand: row.hand,
      nonce: row.nonce, token: row.token, phase: 'ready' }) + '\n'));
  } });
  const client = createHandClient({ setting: () => ({ enabled: false }), permissions: null, usage: null, watch: () => undefined,
    built: () => true, prepare: async () => ({ status: 'ready', spawn: () => child }) });
  try {
    const end = await client.beginGlideStop({ pid: 321, processStart: '1.25', bundleId: 'org.test.Fixture' }, () => {});
    assert.equal(typeof end.drain, 'function', 'the control is shown, never a no-op');
    const begins = frames.filter(frame => frame.hand === 'glide-stop' && frame.phase === 'begin');
    assert.equal(begins.length, 1); assert.equal(begins[0].pid, 321); assert.equal(Object.hasOwn(begins[0], 'windowId'), false);
    end();
    for (const bad of [{}, { pid: 0 }, { pid: 321, windowId: 'x' }, { pid: 321, windowId: null }])
      await assert.rejects(client.beginGlideStop(bad, () => {}), { code: 'HAND_HOST_UNAVAILABLE' });
  } finally { client.close(); }
});

test('the helper refuses windowless input when the bound process was relaunched since', { skip: nativeToolsSkip, timeout: 300000 }, t => {
  const dir = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-glf6-')));
  const path = join(dir, 'note.txt'); writeFileSync(path, 'note', { mode: 0o600 });
  const apps = [{ name: 'Fixture', appId: 'org.test.fixture', pid: 42, processStart: 1 }];
  const bound = { pid: 42, processStart: 'start-1' };
  const open = (identity, boundProcess = bound, list = apps) => nativeLocal('open-file-window.js',
    { op: 'open', appId: 'org.test.fixture', path, boundProcess }, { apps: list, driverIdentities: [identity] });
  // The same process: the open is delivered.
  const same = open({ pid: 42, processStart: 'start-1' });
  assert.equal(same.result.ok, true, JSON.stringify(same));
  assert.ok(same.events.some(row => row[0] === 'open'));
  for (const [name, result] of [
    ['a reused pid', open({ pid: 42, processStart: 'start-2' })],
    ['another pid', open({ pid: 42, processStart: 'start-1' }, bound, [{ ...apps[0], pid: 43 }])],
    ['two processes', open({ pid: 42, processStart: 'start-1' }, bound, [apps[0], { ...apps[0], pid: 43 }])],
    ['a malformed binding', open({ pid: 42, processStart: 'start-1' }, { pid: 42 })],
    ['select_window', nativeLocal('select-window.js', { app: 'Fixture', title: 'Quarterly report draft', boundProcess: bound },
      { apps, driverIdentities: [{ pid: 42, processStart: 'start-2' }] })],
  ]) {
    assert.equal(result.result.ok, false, name);
    assert.equal(result.result.error, 'The target process changed', name);
    assert.ok(!result.events.some(row => row[0] === 'open'), `${name}: nothing was opened`);
  }
});

// gsaf1 (owner question Q10, pending): open_file of an app that isn't running (the 2026-12-08 probe's TextEdit) starts
// it through Glide's launch path, the one getApp uses, for the stopped identity this call's approval named; Stop binds
// to the launched process. The relay's open_file runs inside safety.withOpenApproval, as runtime-select wires it.
const identity = { bundleId: 'org.test.Fixture', path: '/Applications/Fixture.app', executablePath: '/Applications/Fixture.app/Contents/MacOS/Fixture',
  codeIdentifier: 'org.test.Fixture', teamIdentifier: 'TEAMFIXTURE', cdHash: 'a'.repeat(40) };
function stoppedWorld({ inspected = () => identity, started = () => identity } = {}) {
  let inspections = 0;
  return world([{ app: { id: 'org.test.Fixture', name: 'Fixture', path: '/Applications/Fixture.app', pid: null, processStart: null,
    running: false, useCount: 0 }, windows: [] }], {
    inspect: row => ({ ...structuredClone(row), app: { ...row.app, identity: { ...row.app.running ? identity : inspected(++inspections) } } }),
    launch: row => {
      Object.assign(row.app, { running: true, pid: 777, processStart: '7.5' });
      row.windows = [{ ...fixtureWindow, pid: 777, processStart: '7.5' }];
      return { ...structuredClone(row), app: { ...structuredClone(row.app), identity: { ...started() } } };
    },
  });
}
const approvedOpen = (h, args) => h.own.safety.withOpenApproval(args.app, decide =>
  h.own.localServices.localTools.call('open_file', args, (_parts, _message, options) => decide(async () => true, options),
    undefined, undefined, undefined, {}), () => {}, args.path)
  .catch(error => ({ isError: true, content: [{ type: 'text', text: `${error.code}: ${error.message}` }] }));
const noteFile = t => {
  const dir = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-gsaf1-')));
  const file = join(dir, 'note.txt'); writeFileSync(file, 'note', { mode: 0o600 });
  return file;
};

test('Q10 open_file of a stopped app launches it through Glide\'s launch path, then binds Stop to that process', { skip: replWorkerSkip, timeout: 10000 }, async t => {
  const file = noteFile(t), w = stoppedWorld(), h = await owner(t, w);
  const result = await approvedOpen(h, { app: 'Fixture', path: file });
  assert.notEqual(result.isError, true, plain(result));
  assert.equal(w.launches?.length, 1);
  assert.deepEqual([w.launches[0].selector, w.launches[0].launch, w.launches[0].approvedIdentity], [identity.path, true, identity]);
  // gsaf2 (D45): the background launch carries open_file's document, as open -g -b <app> <file>.
  assert.equal(w.launches[0].openDocument, file);
  const launchAt = h.f.frames.findIndex(frame => frame.method === 'resolveApp' && frame.params.launch === true);
  const openAt = h.f.frames.findIndex(frame => frame.method === 'localTool' && frame.params.args[1]?.op === 'open');
  assert.ok(launchAt >= 0 && openAt > launchAt, 'the launch precedes the background open');
  // Identity inspection and the launch carry the long helper budget (the 07:43Z live run refused on the short one).
  const lookup = h.f.frames.findLast((frame, at) => at < launchAt && frame.method === 'resolveApp' && frame.params.launch === false &&
    !frame.params.inspectLaunch);
  for (const frame of h.f.frames.filter(frame => frame.method === 'resolveApp' && frame.params.launchScope !== undefined))
    assert.ok(frame.deadline - lookup.deadline > 10_000, JSON.stringify([frame.params, frame.deadline, lookup.deadline]));
  assert.deepEqual(h.localFrames()[0].params.args[1].boundProcess, { pid: 777, processStart: '7.5' });
  assert.deepEqual(h.begins.map(row => [row.pid, row.processStart]), [[777, '7.5']]);
});

for (const [label, options] of [
  ['the app changed identity after the approval', { inspected: count => count === 1 ? identity : { ...identity, cdHash: 'b'.repeat(40) } }],
  ['the launched process has another identity', { started: () => ({ ...identity, cdHash: 'c'.repeat(40) }) }],
]) {
  test(`Q10 control: ${label}, so nothing is opened`, { skip: replWorkerSkip, timeout: 10000 }, async t => {
    const file = noteFile(t), w = stoppedWorld(options), h = await owner(t, w);
    const result = await approvedOpen(h, { app: 'Fixture', path: file });
    assert.equal(result.isError, true, plain(result));
    assert.match(plain(result), /IDENTITY_CHANGED|background app identity changed or could not be verified/);
    assert.equal(h.localFrames().length, 0);
  });
}

test('Q10 control: outside an open_file approval a stopped app is never launched', { timeout: 10000 }, async t => {
  const file = noteFile(t), w = stoppedWorld(), h = await owner(t, w);
  const result = await h.local('open_file', { app: 'Fixture', path: file });
  assert.match(plain(result), /IDENTITY_UNVERIFIED step=not-running/);
  assert.equal(w.launches, undefined);
  assert.equal(h.localFrames().length, 0);
});

test('Q10 control: the launched process fails the app policy\'s ancestry check, so nothing is opened', { skip: replWorkerSkip, timeout: 10000 }, async t => {
  const file = noteFile(t), w = stoppedWorld(), h = await owner(t, w);
  w.targetParents = pid => pid === 777 ? [] : [1];
  const result = await approvedOpen(h, { app: 'Fixture', path: file });
  assert.equal(result.isError, true, plain(result));
  assert.match(plain(result), /the agent host could not be verified/);
  assert.equal(w.launches?.length, 1);
  assert.equal(h.localFrames().length, 0);
});

// gsaf2 (G9.2, Neon review of gsaf1): Stop pressed while open_file inspects the stopped app's identity prevents the
// launch. Before the fix launchForOpen checked nothing of the Stop session and launched anyway.
test('G9.2: Stop during the launch inspection launches nothing and opens nothing', { skip: replWorkerSkip, timeout: 10000 }, async t => {
  const file = noteFile(t);
  let h;
  const w = stoppedWorld({ inspected: count => { if (count === 2) h.own.safety.stop(); return identity; } });
  h = await owner(t, w);
  const result = await approvedOpen(h, { app: 'Fixture', path: file });
  assert.equal(result.isError, true, plain(result));
  assert.equal(w.launches, undefined, plain(result));
  assert.equal(h.localFrames().length, 0);
});

test('a changed launch identity fails that open and permits a new approved open', { skip: replWorkerSkip, timeout: 10000 }, async t => {
  const file = noteFile(t), w = stoppedWorld({ started: () => ({ ...identity, cdHash: 'c'.repeat(40) }) }), h = await owner(t, w);
  const first = await approvedOpen(h, { app: 'Fixture', path: file });
  assert.match(plain(first), /background app identity changed or could not be verified/);
  assert.equal(h.localFrames().length, 0);
  const second = await approvedOpen(h, { app: 'Fixture', path: file });
  assert.ok(!second.isError, plain(second));
  assert.equal(h.localFrames().length, 1, plain(second));
  assert.equal(w.launches.length, 1);
});

// gint43 (G9.4): open_file holds the driver schedule while launchForOpen runs. Under the ordinary per-app
// policy, withOpenApproval takes both signing snapshots by the caller's selector. The launch carries the
// approved identity and checks the returned process against it before the local open.
const openAIIdentity = { bundleId: 'com.openai.codex', path: '/Applications/Codex.app',
  executablePath: '/Applications/Codex.app/Contents/MacOS/Codex', codeIdentifier: 'com.openai.codex',
  teamIdentifier: '2DC432GLL2', signingAuthority: 'developer-id', cdHash: 'd'.repeat(40) };
function stoppedOpenAI(started = () => openAIIdentity) {
  return world([{ app: { id: 'com.openai.codex', name: 'Codex', path: '/Applications/Codex.app', pid: null, processStart: null,
    running: false, useCount: 0 }, windows: [] }], {
    inspect: row => ({ ...structuredClone(row), app: { ...row.app, identity: { ...row.app.running ? started() : openAIIdentity } } }),
    launch: row => {
      Object.assign(row.app, { running: true, pid: 778, processStart: '7.75' });
      row.windows = [{ ...fixtureWindow, bundleId: 'com.openai.codex', app: 'Codex', pid: 778, processStart: '7.75' }];
      return { ...structuredClone(row), app: { ...structuredClone(row.app), identity: { ...started() } } };
    },
  });
}
const bounded = (promise, ms) => Promise.race([promise,
  new Promise(resolve => { const timer = setTimeout(() => resolve({ timedOut: true }), ms); timer.unref?.(); })]);

test('gint43 (G9.4): open_file of a stopped OpenAI app returns within 3 s and binds Stop to the launched process', { skip: replWorkerSkip, timeout: 10000 }, async t => {
  const file = noteFile(t), w = stoppedOpenAI(), h = await owner(t, w);
  const result = await bounded(approvedOpen(h, { app: 'Codex', path: file }), 3000);
  assert.notEqual(result.timedOut, true, 'open_file waited on its own driver schedule');
  assert.notEqual(result.isError, true, plain(result));
  assert.equal(w.launches?.length, 1);
  // The signing snapshot ran before the launch and again for the launched process.
  const launchAt = h.f.frames.findIndex(frame => frame.method === 'resolveApp' && frame.params.launch === true);
  const grants = h.f.frames.map((frame, at) => [frame, at]).filter(([frame]) => frame.method === 'resolveApp' &&
    frame.params.inspectGrant === true && frame.params.selector === 'Codex');
  assert.ok(grants.some(([, at]) => at < launchAt) && grants.some(([, at]) => at > launchAt), JSON.stringify(grants.map(([, at]) => at)));
  assert.deepEqual(w.launches[0].approvedIdentity, openAIIdentity);
  assert.deepEqual(h.localFrames()[0].params.args[1].boundProcess, { pid: 778, processStart: '7.75' });
  assert.deepEqual(h.begins.map(row => [row.pid, row.processStart]), [[778, '7.75']]);
});

test('gint43 (G9.4) control: the launched OpenAI process with another signer still refuses, within 3 s', { skip: replWorkerSkip, timeout: 10000 }, async t => {
  const file = noteFile(t), w = stoppedOpenAI(() => ({ ...openAIIdentity, cdHash: 'e'.repeat(40) })), h = await owner(t, w);
  const result = await bounded(approvedOpen(h, { app: 'Codex', path: file }), 3000);
  assert.notEqual(result.timedOut, true, 'open_file waited on its own driver schedule');
  assert.equal(result.isError, true, plain(result));
  assert.equal(h.localFrames().length, 0);
});

// gint43 (gsaf2's D45 with gopen2's reused observations and gstop1's refusal read): open_file's launch path reads no
// window, before or after the launch, whether it opens the file or its launch refusal latches the turn. Reuse and the
// refusal read both start from a window read, so none of either can come from before the launch; the launched app's
// first read is the next acquisition's own.
test('gint43: open_file\'s launch takes no window read, so no reused observation or refusal read predates it', { skip: replWorkerSkip, timeout: 10000 }, async t => {
  for (const options of [{}, { started: () => ({ ...identity, cdHash: 'c'.repeat(40) }) }]) {
    const file = noteFile(t), w = stoppedWorld(options), h = await owner(t, w);
    const result = await approvedOpen(h, { app: 'Fixture', path: file });
    assert.equal(result.isError === true, options.started !== undefined, plain(result));
    assert.equal(w.launches?.length, 1);
    assert.deepEqual(h.f.frames.filter(frame => ['getAXState', 'getWindowState', 'appModals', 'verifyWindowIdentity']
      .includes(frame.method)).map(frame => frame.method), [], plain(result));
  }
});
