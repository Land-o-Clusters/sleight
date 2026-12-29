// A Glide call keeps the windows it uses while it runs, takes a lapsed lease back when nobody else has it, and is told
// who has it otherwise (plugins/sleight/lib/call-lease.mjs). tests/leasecheck.test.mjs searches the orders of events;
// these are the cases its worlds can't make: two windows of one app, a long card, a lock held by another process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCallLease } from '../plugins/sleight/lib/call-lease.mjs';
import { InputLease, leaseKey } from '../plugins/sleight/lib/input-lease.mjs';
import { createMacSafety, macLeaseTarget } from '../plugins/sleight/lib/mac-safety.mjs';
import { createOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { localToolDefinitions } from './fixtures/local-tools.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';

const windowOf = id => ({ windowId: String(id), pid: 120, processStart: '1.2', bundleId: 'com.example.Editor', app: 'Editor',
  title: 'Draft', identityVerified: true, onScreen: true, minimized: false, windowSubrole: 'AXStandardWindow',
  bounds: { x: 0, y: 0, width: 800, height: 600 } });
const target = macLeaseTarget(windowOf(1)), key = leaseKey(target);
const running = () => true;

// Sessions share a directory and a clock. `wait` runs the timers as well, `sleep` moves only the wall clock.
function desk(t) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const directory = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-calllease-')));
  const alive = new Set();
  let at = 5000, skew = 1_800_000_000_000, pid = 1000; // since boot, and what turns that into the Mac's clock
  const d = {
    directory, alive,
    // `old` writes and reads leases as sleight 1.6 and earlier 2.0 builds do.
    session(name, { old = false, boot = 'this boot' } = {}) {
      const id = ++pid;
      alive.add(id);
      const lease = new InputLease({ directory, holder: name, now: () => at + skew, ...old ? { boot: null } : { clock: () => at, boot },
        ownerProcess: { pid: id, processStart: '1' }, processInfo: value => alive.has(value) ? { pid: value } : null });
      t.after(() => { try { lease.close(); } catch { /* the directory is going away */ } });
      return { lease, pid: id, calls: createCallLease(lease) };
    },
    wait(seconds) { for (let s = 0; s < seconds; s++) { at += 1000; t.mock.timers.tick(1000); } },
    sleep(seconds) { at += seconds * 1000; },
    set(seconds) { skew += seconds * 1000; }, // the Mac's clock is set
    records: () => readdirSync(directory).filter(name => name.endsWith('.json'))
      .map(name => JSON.parse(readFileSync(join(directory, name), 'utf8'))).filter(row => (row.until ?? row.expires - skew) > at),
    holders: () => d.records().map(row => `${row.holder} ${row.scope} ${row.window.appId}`).sort(),
  };
  return d;
}

test('a call keeps its window for as long as it runs, and lets it lapse afterwards', t => {
  const d = desk(t), a = d.session('A'), b = d.session('B');
  let active = true;
  a.calls.take('call', () => active, target);
  d.wait(300);
  assert.throws(() => b.lease.acquire(target), /held by A;/);
  active = false;
  d.wait(31);
  b.lease.acquire(target);
  assert.deepEqual(d.holders(), ['B window com.example.Editor']);
});

test('a finished call stops renewing at once', t => {
  const d = desk(t), a = d.session('A');
  a.calls.take('call', running, target);
  a.calls.end('call');
  d.wait(31);
  assert.deepEqual(d.holders(), []);
});

test('after any pause a call takes back a window nobody else has', t => {
  const d = desk(t), a = d.session('A');
  a.calls.take('first', running, target);
  a.calls.end('first');
  d.sleep(3600 * 9);
  a.calls.use('second', running, key, target);
  assert.deepEqual(d.holders(), ['A window com.example.Editor']);
});

test('a call is refused with the name of the session that has the window now', t => {
  const d = desk(t), a = d.session('A'), b = d.session('B');
  a.calls.take('first', running, target);
  a.calls.end('first');
  d.wait(31);
  b.calls.take('call', running, target);
  assert.throws(() => a.calls.use('second', running, key, target), /held by B; 30 s remaining/);
  assert.deepEqual(d.holders(), ['B window com.example.Editor']);
});

test('a call that slept while another session used its window stays refused until it reads again', t => {
  const d = desk(t), a = d.session('A'), b = d.session('B');
  a.calls.take('call', running, target);
  d.sleep(3600);
  b.lease.acquire(target);
  b.lease.release();
  d.wait(6); // The heartbeat takes the free window back, and the call still can't type blind.
  for (let i = 0; i < 2; i++) assert.throws(() => a.calls.use('call', running, key, target), /another session used this window/);
  a.calls.seen('call', running, key);
  a.calls.use('call', running, key, target);
  // A call that slept with nobody else around carries on.
  d.sleep(3600);
  a.calls.use('call', running, key, target);
});

test('a session that died while holding blocks no one, and its successor is safe from it', t => {
  const d = desk(t), a = d.session('A'), b = d.session('B');
  a.calls.take('call', running, target);
  d.alive.delete(a.pid);
  b.calls.take('call', running, target);
  assert.deepEqual(d.holders(), ['B window com.example.Editor']);
});

test('released leases are never taken back by the heartbeat', t => {
  const d = desk(t), a = d.session('A'), b = d.session('B');
  a.calls.take('call', running, target);
  a.calls.forget();
  a.lease.release();
  d.wait(20);
  assert.deepEqual(d.holders(), []);
  // Nor remembered as held.
  b.lease.acquire(target);
  assert.throws(() => a.calls.use('call', running, key, target), /this call was stopped/);
  assert.throws(() => a.calls.use('next', running, key, target), /held by B;/);
});

test('a local tool ends with its turn, with its app, and when it is done', t => {
  const d = desk(t), a = d.session('A');
  // The turn ends before it holds anything.
  a.calls.begin('early', running);
  a.calls.forget();
  assert.throws(() => a.calls.reserve('early', running, 'com.example.Editor'), /this call was stopped/);
  // Its window's app is taken away. A call in another app goes on.
  a.calls.begin('here', running); a.calls.begin('there', running);
  a.calls.take('here', running, target);
  a.calls.take('there', running, { ...target, appId: 'com.example.Other' });
  a.calls.forget([key], true);
  assert.throws(() => a.calls.recheck('here'), /this call was stopped/);
  a.calls.recheck('there');
  // It has finished, and a request of its own turns up late.
  a.calls.end('there');
  assert.throws(() => a.calls.recheck('there'), /this call was stopped/);
  a.lease.release();
  assert.deepEqual(d.holders(), []);
});

test('another process inside the lock for a moment refuses nobody', t => {
  const d = desk(t), a = d.session('A');
  a.calls.take('first', running, target);
  a.calls.end('first');
  const other = new DatabaseSync(join(d.directory, '.coordinator.sqlite'));
  t.after(() => other.close());
  // Still held, nearly out of time, and the lock never comes free: the call goes on with what it has.
  d.sleep(25);
  other.exec('BEGIN IMMEDIATE');
  a.calls.use('second', running, key, target);
  // Out of time: it asks again until the lock is free.
  d.sleep(6);
  const { acquire, renew } = a.lease;
  let refusals = 0;
  for (const [name, original] of [['acquire', acquire], ['renew', renew]]) a.lease[name] = (...args) => {
    try { return original.apply(a.lease, args); }
    catch (error) { if (error.leaseBusy && ++refusals === 4) other.exec('ROLLBACK'); throw error; }
  };
  a.calls.use('second', running, key, target);
  assert.equal(refusals, 4);
  assert.deepEqual(d.holders(), ['A window com.example.Editor']);
});

test('input with time left on the lease touches no file', t => {
  const d = desk(t), a = d.session('A');
  a.calls.take('call', running, target);
  let writes = 0;
  const { transact } = a.lease;
  a.lease.transact = (...args) => { writes++; return transact.apply(a.lease, args); };
  for (let i = 0; i < 1000; i++) a.calls.use('call', running, key, target);
  a.calls.end('call');
  for (let i = 0; i < 1000; i++) a.calls.use('next', running, key, target);
  assert.equal(writes, 0);
});

// ---- clocks, and the lease file itself --------------------------------------------------------------------------------
test('setting the Mac\'s clock, there and back, moves no lease', t => {
  const d = desk(t), a = d.session('A'), b = d.session('B');
  a.calls.take('call', running, target);
  for (const seconds of [3600, -7200, 3600]) {
    d.set(seconds);
    assert.throws(() => b.lease.acquire(target), /held by A; 30 s remaining/);
    a.calls.use('call', running, key, target);
  }
  a.calls.end('call');
  d.set(-3600);
  d.wait(31); // Nor does a clock set back make a lease last longer.
  b.lease.acquire(target);
});

test('a lease from before a restart holds nothing', t => {
  const d = desk(t);
  d.session('A', { boot: 'the last boot' }).lease.acquire(target);
  d.session('B').lease.acquire(target);
  assert.deepEqual(d.holders(), ['B window com.example.Editor']);
});

test('during an update, an older session and a new one keep each other out', t => {
  const d = desk(t), a = d.session('A'), old = d.session('old', { old: true });
  old.lease.acquire(target);
  assert.equal(d.records()[0].until, undefined);
  assert.throws(() => a.calls.take('call', running, target), /held by old; 30 s remaining/);
  d.wait(31);
  a.calls.take('call', running, target);
  assert.throws(() => old.lease.acquire(target), /held by A; 30 s remaining/);
  // The older session goes by the Mac's clock, so a clock set forward lets it in. The new one notices at its next input.
  d.set(3600);
  old.lease.acquire(target);
  d.set(-3600);
  assert.throws(() => a.calls.use('call', running, key, target), /held by old;/);
});

test('a heartbeat that finds the window gone forgets it had time left', t => {
  const d = desk(t), a = d.session('A'), b = d.session('B');
  a.calls.take('call', running, target);
  a.lease.untouched = undefined; // Only the heartbeat's own answer counts here.
  d.sleep(60);
  b.lease.acquire(target);
  d.wait(5);
  d.sleep(-60);
  assert.throws(() => a.calls.use('call', running, key, target), /held by B;/);
});

test('time spent waiting for the lock counts, and only the store lets input through once it is up', t => {
  const d = desk(t), a = d.session('A'), b = d.session('B');
  a.calls.take('call', running, target);
  d.sleep(28.995);
  const other = new DatabaseSync(join(d.directory, '.coordinator.sqlite'));
  t.after(() => other.close());
  other.exec('BEGIN IMMEDIATE');
  const { renew } = a.lease;
  let tries = 0;
  a.lease.renew = keys => {
    // The wait runs past the end of the lease, B gets in for a moment, and the lock is taken again.
    if (++tries === 3) { d.sleep(1.5); other.exec('ROLLBACK'); b.lease.acquire(target); other.exec('BEGIN IMMEDIATE'); }
    return renew.call(a.lease, keys);
  };
  assert.throws(() => a.calls.use('call', running, key, target), /held by B;/);
  assert.equal(tries, 10);
});

test('with the lock never free, the last second of a lease lets nothing through', t => {
  const d = desk(t), a = d.session('A');
  a.calls.take('call', running, target);
  const other = new DatabaseSync(join(d.directory, '.coordinator.sqlite'));
  t.after(() => other.close());
  other.exec('BEGIN IMMEDIATE');
  d.sleep(28.9);
  a.calls.use('call', running, key, target);
  d.sleep(0.2);
  assert.throws(() => a.calls.use('call', running, key, target), /another session is updating sleight's leases/);
});

test('a busy database names a holder only when the file shows one', t => {
  const d = desk(t), a = d.session('A'), b = d.session('B');
  a.lease.acquire(target);
  const other = new DatabaseSync(join(d.directory, '.coordinator.sqlite'));
  t.after(() => other.close());
  other.exec('BEGIN IMMEDIATE');
  assert.throws(() => b.lease.acquire(target), /held by A; 30 s remaining/);
  assert.throws(() => a.lease.renew([key]), /updating sleight's leases/);
  d.sleep(31);
  assert.throws(() => b.lease.acquire(target), /updating sleight's leases/);
});

test('a lock that is busy for a moment does not leave the window reserved after the turn', t => {
  const d = desk(t), a = d.session('A');
  a.lease.acquire(target);
  const other = new DatabaseSync(join(d.directory, '.coordinator.sqlite'));
  t.after(() => other.close());
  other.exec('BEGIN IMMEDIATE');
  const { release } = a.lease;
  let tries = 0;
  a.lease.release = (...args) => { if (++tries === 3) other.exec('ROLLBACK'); return release.apply(a.lease, args); };
  a.calls.release();
  assert.deepEqual([tries, d.holders()], [3, []]);
});

test('a reservation whose release failed is not trusted later', t => {
  const d = desk(t), a = d.session('A'), b = d.session('B');
  a.calls.reserve('first', running, 'com.example.Editor');
  const other = new DatabaseSync(join(d.directory, '.coordinator.sqlite'));
  t.after(() => other.close());
  other.exec('BEGIN IMMEDIATE');
  a.calls.settle();
  other.exec('ROLLBACK');
  d.wait(40);
  b.lease.acquire(target);
  assert.throws(() => a.calls.reserve('second', running, 'com.example.Editor'), /held by B;/);
});

test('macOS supplies a clock that no process can set, and the name of this boot', { skip: process.platform !== 'darwin' }, t => {
  const directory = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-calllease-')));
  const lease = new InputLease({ directory, holder: 'A' });
  t.after(() => lease.close());
  lease.acquire(target);
  const [name] = readdirSync(directory).filter(file => file.endsWith('.json'));
  const row = JSON.parse(readFileSync(join(directory, name), 'utf8'));
  assert.match(row.boot, /^[0-9A-F-]{36}$/i);
  // Another program reads the same clock from the kernel. It counts sleep, unlike CLOCK_UPTIME_RAW.
  const kernel = Number(execFileSync('/usr/bin/python3', ['-I', '-c', 'import time; print(time.clock_gettime(time.CLOCK_MONOTONIC_RAW))'], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' })) * 1000;
  assert.ok(Math.abs(row.until - 30000 - kernel) < 5000, `${row.until - 30000} against ${kernel}`);
});

// ---- the safety code, with a fake helper ----------------------------------------------------------------------------
async function editor(d, name, { beforeAction = ({ args }) => ({ args }) } = {}) {
  const session = d.session(name), sent = [];
  let reads = 0, answer;
  const driver = { helperGeneration: 1, ping: async () => ({ build: 'b'.repeat(64) }), supports: () => false,
    async request(method, params, options) {
      const window = windowOf(params.windowId ?? params.selector?.windowId ?? 1);
      if (method === 'inputGateState') return { enabled: true };
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, path: '/Applications/Editor.app', running: true,
        pid: window.pid, processStart: window.processStart }, windows: [window] };
      if (method === 'verifyWindowIdentity') return { window };
      if (method === 'personState') return { token: 'quiet', personTookOver: false, targetActive: false, touchEpoch: 1 };
      if (method === 'getAXState') return { window, readId: ++reads, truncated: false,
        text: 'Window: "Draft", App: Editor.\n0 standard window Draft\n\t1 text area Value: ' };
      options.checkActive();
      sent.push(window.windowId);
      if (answer) await answer(options);
      return { window, delivery: 'sent-unverified', retry: 'read-first' };
    } };
  const safety = createMacSafety({ driver, lease: session.lease, callLease: session.calls,
    inputRegistrar: await prepareMacInputRegistrar(driver, 'b'.repeat(64)), approve: async () => true, policy: () => ({ allow: true }),
    targetParents: () => [1], ancestry: () => [{ pid: 500, path: '/fixture/Host' }],
    permissions: { app() {}, page() {}, sitesLimited: () => false } });
  safety.setPolicy({ checkPause() {}, beforeAction, observe() {}, endCell() {}, reset() {} });
  const params = { processStart: '1.2' };
  return { ...session, safety, sent, whenSent: fn => { answer = fn; },
    open: (id, cell = 1) => safety.request('getApp', { selector: { windowId: String(id) } }, { cell }),
    type: (id, cell = 1) => safety.request('typeText', { ...params, windowId: String(id), args: ['x'] }, { cell }) };
}

test('two sessions work in two windows of one app, and neither reaches the other\'s', async t => {
  const d = desk(t), a = await editor(d, 'A'), b = await editor(d, 'B');
  await a.open(1); await b.open(2);
  await a.type(1); await b.type(2);
  assert.deepEqual([a.sent, b.sent], [['1'], ['2']]);
  await assert.rejects(b.open(1), { code: 'LEASE_REFUSED', message: /held by A;/ });
  await assert.rejects(a.open(2), { code: 'LEASE_REFUSED', message: /held by B;/ });
  a.safety.finishCell(1); b.safety.finishCell(1);
  d.sleep(3600);
  await b.open(1, 2);
  await assert.rejects(a.type(1, 2), { code: 'LEASE_REFUSED', delivery: 'not-sent', message: /held by B;/ });
  assert.deepEqual([a.sent, b.sent], [['1'], ['2']]);
});

test('a card the person answers after ten minutes keeps the window, and the input then goes out', async t => {
  let answered;
  const card = new Promise(resolve => { answered = resolve; });
  let asked;
  const shown = new Promise(resolve => { asked = resolve; });
  const d = desk(t), a = await editor(d, 'A', { beforeAction: async ({ args }) => { asked(); await card; return { args }; } });
  const b = await editor(d, 'B');
  await a.open(1);
  a.safety.finishCell(1);
  d.sleep(60);
  const typing = a.type(1, 2);
  await shown;
  for (let waited = 0; waited < 600; waited += 7) {
    d.wait(7);
    assert.deepEqual(d.holders(), ['A window com.example.Editor'], `${waited + 7} s into the card`);
  }
  await assert.rejects(b.open(1), { message: /held by A;/ });
  answered();
  await typing;
  assert.deepEqual(a.sent, ['1']);
});

test('input already sent is not reported as refused when the lease goes afterwards', async t => {
  const d = desk(t), a = await editor(d, 'A'), b = await editor(d, 'B');
  await a.open(1);
  a.whenSent(() => { d.sleep(60); b.lease.acquire(target); });
  assert.equal((await a.type(1)).delivery, 'sent-unverified');
  a.whenSent();
  await assert.rejects(a.type(1), { code: 'LEASE_REFUSED', message: /held by B;/ });
  assert.deepEqual(a.sent, ['1']);
});

test('typing stops when another session takes the window while the Mac was asleep', async t => {
  const d = desk(t), a = await editor(d, 'A'), b = await editor(d, 'B');
  await a.open(1);
  a.whenSent(options => { options.checkActive(); d.sleep(60); options.checkActive(); d.sleep(60); b.lease.acquire(target); options.checkActive(); });
  await assert.rejects(a.type(1), { code: 'LEASE_REFUSED', message: /held by B;/ });
});

test('a turn that ends mid-call lets go, and its call takes nothing back', async t => {
  const d = desk(t), a = await editor(d, 'A');
  await a.open(1);
  a.whenSent(options => { a.safety.endTurn(); options.checkActive(); });
  a.calls.take('a local tool still in its helper', running, target);
  await assert.rejects(a.type(1), { code: 'REPL_CELL_ENDED' });
  d.wait(20);
  assert.deepEqual(d.holders(), []);
});

test('a read that another session interrupted while the Mac slept is refused, and the next one counts', async t => {
  const d = desk(t), a = d.session('A'), b = d.session('B'), window = windowOf(1);
  let reads = 0;
  const driver = { helperGeneration: 1, onRetire() {}, async close() {}, async restart() {}, async request(method, params) {
    if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, path: '/Applications/Editor.app', running: true,
      pid: window.pid, processStart: window.processStart }, windows: [window] };
    if (method === 'verifyWindowIdentity') return { window };
    if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
    if (++reads === 1) { d.sleep(3600); b.lease.acquire(target); b.lease.release(); d.wait(6); }
    return { window, readId: reads, truncated: false, text: '0 standard window Draft' };
  } };
  const runtime = createOwnRuntime({ driver, lease: a.lease, rendererLog() {}, approve: () => true, policy: () => ({ allow: true }),
    permissions: { app() {}, page() {}, sitesLimited: () => false }, targetParents: () => [1], ancestry: () => [{ pid: 500, path: '/fixture/Host' }] });
  t.after(() => runtime.close());
  const open = () => runtime.safety.request('getApp', { selector: 'Editor' }, { cell: 1 });
  await assert.rejects(open(), { code: 'LEASE_REFUSED', message: /another session used this window/ });
  assert.equal((await open()).readId, 2);
});

// Firefox shows its page only under a renderer hold, and that hold is bound to one lease token.
for (const [name, meanwhile, outcome] of [
  ['finishes when nobody else came', () => {}, async read => assert.match((await read).text, /web area/)],
  ['ends its hold and refuses when another session used the window', (other, held) => { other.acquire(held); other.release(); },
    read => assert.rejects(read, { code: 'LEASE_REFUSED' })],
]) test('a Firefox read that slept past its lease ' + name, async t => {
  const d = desk(t), a = d.session('A'), b = d.session('B'), phases = [];
  const window = { ...windowOf(1), bundleId: 'org.mozilla.firefox', app: 'Firefox' };
  let reads = 0;
  const driver = { helperGeneration: 1, supports: method => method === 'rendererHold', onRetire() {}, async close() {}, async restart() {},
    async request(method, params) {
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, path: '/Applications/Firefox.app', running: true,
        pid: window.pid, processStart: window.processStart }, windows: [window] };
      if (method === 'verifyWindowIdentity') return { window };
      if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
      if (method === 'rendererHold') {
        const { hold } = params.args[0];
        phases.push(hold);
        if (hold === 'end') return { held: false, restored: true };
        d.sleep(3600); meanwhile(b.lease, macLeaseTarget(window));
        return { held: true, attempted: true };
      }
      return { window, readId: ++reads, truncated: false, rendererAttributeChanged: false,
        text: '0 standard window Draft' + (phases.length ? '\n\t1 web area Survey' : ''), renderer: { web: false, thin: true, complete: true } };
    } };
  const runtime = createOwnRuntime({ driver, lease: a.lease, rendererLog() {}, approve: () => true, policy: () => ({ allow: true }),
    permissions: { app() {}, page() {}, sitesLimited: () => false }, targetParents: () => [1], ancestry: () => [{ pid: 500, path: '/fixture/Host' }] });
  t.after(() => runtime.close());
  await outcome(runtime.safety.request('getApp', { selector: 'Firefox' }));
  // Refused before it reads the page, or finished with the page.
  assert.deepEqual([phases, reads], /refuses/.test(name) ? [['begin', 'end'], 1] : [['begin'], 2]);
});

// ---- the relay's reservations for local tools -----------------------------------------------------------------------
function relay(t, d, name, call) {
  const session = d.session(name), clientIn = new PassThrough(), clientOut = new PassThrough(), replies = new Map();
  let buffer = '', id = 0;
  clientOut.setEncoding('utf8').on('data', data => {
    buffer += data;
    for (let end; (end = buffer.indexOf('\n')) >= 0; buffer = buffer.slice(end + 1)) {
      const message = JSON.parse(buffer.slice(0, end));
      replies.get(message.id)?.(message.result ?? { isError: true, content: [{ type: 'text', text: message.error?.message }] });
    }
  });
  const serverIn = new PassThrough(), serverOut = new PassThrough();
  serverIn.setEncoding('utf8').on('data', data => {
    for (const line of data.split('\n').filter(Boolean)) {
      const message = JSON.parse(line);
      if (message.method === 'tools/call') serverOut.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {
        content: [{ type: 'text', text: 'Window: "Draft", App: Editor.\n0 standard window Draft' }],
        _meta: { 'codex/toolSurface': { app: { appId: 'com.example.Editor' } } } } }) + '\n');
    }
  });
  const instance = createRelay({ clientIn, clientOut, serverIn, serverOut, sessionId: name,
    nativeMac: true, closeInputLease: false, inputLease: session.lease, ask: async () => 'accept',
    localTools: { tools: localToolDefinitions({}), resolve: async app => ({ app, appId: 'com.example.Editor' }), call } });
  t.after(() => instance.dispose());
  return { ...session, tool: (tool, args) => new Promise(resolve => {
    replies.set(++id, resolve);
    clientIn.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: tool, arguments: args } }) + '\n');
  }) };
}
const ok = { content: [{ type: 'text', text: 'done' }] }, bad = { isError: true, content: [{ type: 'text', text: 'refused' }] };
const words = result => result.content.map(row => row.text).join('\n');

test('the relay reserves nothing for Glide\'s select_window and open_file, which reserve the app themselves', async t => {
  const d = desk(t), seen = [];
  const a = relay(t, d, 'A', async () => { seen.push(d.holders()); return bad; });
  await a.tool('select_window', { app: 'Editor', title: 'Draft' });
  await a.tool('js', { code: 'let app = await cua.getApp("Editor")' });
  await a.tool('select_window', { app: 'Editor', title: 'Draft' });
  assert.deepEqual([seen, d.holders()], [[[], []], []]);
});

test('a menu bar call that failed frees the desktop, and one that worked keeps it for the next step', async t => {
  const d = desk(t), results = [bad, ok], seen = [];
  const a = relay(t, d, 'A', async () => { seen.push(d.holders()); return results.shift(); });
  await a.tool('menu_bar', { op: 'open', app: 'Editor' });
  assert.deepEqual([seen[0], d.holders()], [['A desktop com.example.Editor'], []]);
  await a.tool('menu_bar', { op: 'open', app: 'Editor' });
  assert.deepEqual(d.holders(), ['A desktop com.example.Editor']);
});

test('an app stays reserved from its approval card to the open, however long the card waits', t => {
  const d = desk(t), a = d.session('A'), b = d.session('B');
  a.calls.reserve('open', running, 'com.example.Editor');
  d.wait(600);
  assert.throws(() => b.lease.acquire(target), /held by A;/);
  a.calls.reserve('open', running, 'com.example.Editor');
  // Asleep during the card, another session came and went. Nothing was sent yet, so the open may go on.
  d.sleep(3600);
  b.lease.acquire({ appId: 'com.example.Editor' }, 'app'); b.lease.release();
  a.calls.reserve('open', running, 'com.example.Editor');
  a.calls.recheck('open');
  a.calls.settle();
  assert.deepEqual(d.holders(), []);
});

test('a menu bar call that slept past its lease finishes, and the session goes on working', async t => {
  const d = desk(t);
  const a = relay(t, d, 'A', async (_name, _args, _approve, _run, _resolved, _prepared, { current }) => {
    d.sleep(3600); d.wait(6); current();
    return ok;
  });
  for (let i = 0; i < 2; i++) assert.equal(words(await a.tool('menu_bar', { op: 'open', app: 'Editor' })), 'done');
});

test('a menu bar call still running when the turn ends takes nothing back', async t => {
  const d = desk(t);
  const a = relay(t, d, 'A', async (_name, _args, approve) => {
    await a.tool('turn_ended', { hook_event_name: 'Stop' });
    d.wait(6);
    await assert.rejects(approve(['menu_bar', 'Editor'], 'Allow?'), /this call was stopped/);
    assert.deepEqual(d.holders(), []);
    return ok;
  });
  assert.equal(words(await a.tool('menu_bar', { op: 'open', app: 'Editor' })), 'done');
  assert.deepEqual(d.holders(), []);
});

test('a menu bar call that lost the desktop while asleep stops and names the holder, and the next call works', async t => {
  const d = desk(t), b = d.session('B');
  let slept = false;
  const a = relay(t, d, 'A', async (_name, _args, _approve, _run, _resolved, _prepared, { current }) => {
    if (!slept) { slept = true; d.sleep(3600); b.lease.acquire(target); d.wait(6); current(); }
    return ok;
  });
  const refused = await a.tool('menu_bar', { op: 'open', app: 'Editor' });
  assert.equal(refused.isError, true);
  assert.match(words(refused), /held by B;/);
  b.lease.release();
  assert.equal(words(await a.tool('menu_bar', { op: 'open', app: 'Editor' })), 'done');
});
