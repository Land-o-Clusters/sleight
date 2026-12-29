// The driver asks its caller once more right before a request leaves for the helper (driver-client.mjs, send). These are
// the cases tests/leasecheck.test.mjs doesn't make: the cleanup of a menu that a retired helper left open.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { InputLease } from '../plugins/sleight/lib/input-lease.mjs';
import { macLeaseTarget } from '../plugins/sleight/lib/mac-safety.mjs';
import { createOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';

const window = { windowId: '7', processStart: '1.2' };
const full = { ...window, pid: 42, bundleId: 'test.fixture', app: 'Fixture', title: 'Draft', identityVerified: true, onScreen: true,
  windowSubrole: 'AXStandardWindow', bounds: { x: 0, y: 0, width: 200, height: 150 } };
const build = 'b'.repeat(64);
async function peer(t) {
  const f = { sent: [], onBegin() {}, onVerify() {}, close: () => f.client.close() };
  let child, reads = 0;
  f.client = createMacDriverClient({ platform: 'darwin', diagnostics() {},
    stopControl: { begin: async () => { f.onBegin(); return () => {}; } },
    prepare: async () => ({ status: 'ready', build, spawn({ nonce }) {
      child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
      const own = child;
      child.stdin = new Writable({ write(bytes, _, done) {
        const { id, protocol, method, params, control } = JSON.parse(bytes);
        done();
        if (control) return;
        f.sent.push(method);
        if (method === 'verifyWindowIdentity') f.onVerify();
        const result = method === 'ping' ? { protocol, apiVersion: 2, build, methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'rendererRestore'] }
          : method === 'recoverMenuBelief' ? { beliefCleared: true, menuClosed: true }
            : method === 'resolveApp' ? { app: { id: full.bundleId, name: full.app, path: '/fixture/Fixture.app', running: true, pid: 42, processStart: '1.2' }, windows: [full] }
              : method === 'rendererRestore' ? { restored: true, token: params.args[0].lease.token }
                : { window: full, ...method === 'click' ? { delivery: 'sent-unverified', retry: 'read-first' } : {},
                  ...method === 'getAXState' ? { text: '0 standard window Draft', readId: ++reads, truncated: false } : {} };
        queueMicrotask(() => own.stdout.write(JSON.stringify({ protocol, platform: 'darwin', nonce, id, ok: true, result }) + '\n'));
      } });
      child.kill = () => { queueMicrotask(() => own.emit('close')); return true; };
      return child;
    } }) });
  t.after(() => f.close());
  await f.client.health();
  f.leaveMenuOpen = async () => {
    child.stderr.write(JSON.stringify({ event: 'menu-belief-recovery', state: 'begin', pid: 42, ...window }) + '\n');
    await f.client.restart();
    f.sent.length = 0;
  };
  f.click = checkActive => f.client.request('click', { ...window, readId: 1, args: [1] }, { checkActive });
  return f;
}

for (const [when, hook, before] of [['while the Stop control answered', 'onBegin', []], ['while the menu was being looked up', 'onVerify', ['verifyWindowIdentity']]])
  test(`a call refused ${when} neither clicks nor closes the menu, and the next one still does both`, async t => {
    const f = await peer(t);
    await f.leaveMenuOpen();
    let lost = false;
    f[hook] = () => { lost = true; };
    const ask = () => { if (lost) throw Object.assign(Error('held by B'), { code: 'LEASE_REFUSED', delivery: 'not-sent' }); };
    await assert.rejects(f.click(ask), { code: 'LEASE_REFUSED', message: 'held by B' });
    assert.deepEqual(f.sent.filter(method => method !== 'ping'), before);
    f[hook] = () => {}; lost = false; f.sent.length = 0;
    assert.equal((await f.click(ask)).delivery, 'sent-unverified');
    assert.deepEqual(f.sent.filter(method => method !== 'ping'), ['verifyWindowIdentity', 'recoverMenuBelief', 'click']);
  });

// A read waits for the Stop control too when it has a menu to close, and it passes no question of its own.
for (const [name, taken] of [['closes no menu in a window that another session took meanwhile', true], ['closes the menu when nobody else came', false]])
  test('a read ' + name, async t => {
    const f = await peer(t), directory = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-lastcheck-')));
    let at = 5000;
    const session = holder => new InputLease({ directory, holder, now: () => at, boot: 'this boot' });
    const lease = session('A'), other = session('B');
    const runtime = createOwnRuntime({ driver: f.client, lease, rendererLog() {}, approve: () => true, policy: () => ({ allow: true }),
      permissions: { app() {}, page() {}, sitesLimited: () => false }, targetParents: () => [1], ancestry: () => [{ pid: 500, path: '/fixture/Host' }] });
    f.close = async () => { await runtime.close(); other.close(); };
    await runtime.safety.request('getApp', { selector: 'Fixture' }, { cell: 1 });
    // The helper is replaced underneath, and this session still has its window.
    await f.leaveMenuOpen();
    f.onBegin = () => { at += 40000; if (taken) other.acquire(macLeaseTarget(full)); };
    const read = runtime.safety.request('getApp', { selector: 'Fixture' }, { cell: 1 });
    if (taken) await assert.rejects(read, { code: 'LEASE_REFUSED', message: /held by B;/ });
    else await read;
    assert.equal(f.sent.includes('recoverMenuBelief'), !taken, f.sent.join());
  });
