import test from 'node:test';
import { PassThrough } from 'node:stream';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { createWindowsSafety } from '../plugins/sleight/lib/driver-safety.mjs';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { WindowsInputLease } from '../plugins/sleight/lib/windows-driver/leases.mjs';
import { fakeWindows } from './fixtures/windows-driver-fake.mjs';
import { windowsLeaseTarget } from '../plugins/sleight/lib/windows-driver/safety.mjs';
import { trackTemp, removeTemp } from '../scripts/temp-leftovers.mjs';

function fixture(t) {
  const root = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-win-lease-'))), directory = join(root, 'leases');
  const calls = [], proofs = []; let unsafe = false;
  const permissions = {
    privateDirectory: path => { proofs.push(['directory', path]); return { ok: !unsafe, reason: 'fixture ACL' }; },
    privateFile: path => { proofs.push(['file', path]); return { ok: !unsafe, reason: 'fixture ACL' }; },
    privateCoordinator: path => { proofs.push(['coordinator', path]); return { ok: !unsafe, reason: 'fixture ACL' }; },
  };
  const operate = request => {
    calls.push(request);
    if (request.operation === 'lease-init') {
      mkdirSync(directory, { recursive: true });
      const coordinator = join(directory, '.coordinator.sqlite');
      if (!existsSync(coordinator)) writeFileSync(coordinator, '', { flag: 'wx' });
      return { ok: true };
    }
    if (request.operation === 'lease-write') writeFileSync(request.path, request.text);
    return existsSync(request.path) ? { ok: true, text: readFileSync(request.path, 'utf8') } : { ok: true, absent: true };
  };
  const worker = () => ({ operate: async request => operate(request), close() {} });
  const lease = new WindowsInputLease({ directory, operate, permissions, worker });
  t.after(() => { unsafe = false; lease.close(); removeTemp(root); });
  return { lease, directory, calls, proofs, unsafe() { unsafe = true; } };
}

test('Windows leases create and revalidate the directory, coordinator and protected records', async t => {
  const f = fixture(t); await f.lease.ready();
  const key = f.lease.acquire(windowsLeaseTarget(fakeWindows[0]));
  assert.equal(f.calls[0].operation, 'lease-init');
  assert.ok(f.proofs.some(([kind]) => kind === 'directory'));
  assert.ok(f.proofs.some(([, path]) => path.endsWith('.coordinator.sqlite')));
  assert.ok(f.proofs.some(([, path]) => path.endsWith(key + '.json')));
  assert.ok(f.calls.some(c => c.operation === 'lease-write'));
  const before = f.proofs.length;
  f.lease.renew([key]); assert.ok(f.proofs.length > before);
  assert.equal(f.lease.inspect(key).window.title, '101');
});

test('one helper acquires the app under the existing coordinator, including conflict and release', async t => {
  const f = fixture(t), target = windowsLeaseTarget(fakeWindows[0]);
  const { directory, operate, permissions, worker } = f.lease;
  const other = new WindowsInputLease({ directory, operate, permissions, worker });
  t.after(() => other.close());
  let helpers = 0, closes = 0;
  f.lease.worker = () => { helpers++; return { ...worker(), close() { closes++; } }; };
  const key = await f.lease.acquireApp(target);
  assert.deepEqual([helpers, closes], [1, 1]);
  assert.equal(f.lease.inspect(key).scope, 'app');
  await assert.rejects(other.acquireApp(target), /held by/);
  f.lease.release();
  assert.equal(await other.acquireApp(target), key);
  other.release();
  f.unsafe();
  await assert.rejects(f.lease.acquireApp(target), /WINDOWS_LEASE_UNPROVED/);
  assert.deepEqual([helpers, closes], [2, 2]);
});

test('end of turn during a worker write waits for rollback and releases the new grant', async t => {
  const { lease } = fixture(t), target = windowsLeaseTarget(fakeWindows[0]);
  const writing = Promise.withResolvers(), resume = Promise.withResolvers();
  lease.worker = () => ({ async operate(request) {
    if (request.operation === 'lease-write') { writing.resolve(); await resume.promise; }
    return lease.operate(request);
  }, close() {} });
  const acquired = lease.acquireApp(target);
  await writing.promise;
  const released = lease.release();
  resume.resolve();
  const key = await acquired;
  await released;
  assert.equal(lease.inspect(key), null);
  assert.equal(lease.owned.size, 0);
});

test('a warm lease uses its validated grant and renews before expiry with the same ACL policy', async t => {
  const f = fixture(t);
  let now = 1000;
  f.lease.now = () => now;
  await f.lease.ready();
  const key = f.lease.acquire(windowsLeaseTarget(fakeWindows[0]));
  const first = f.calls.length;
  for (let i = 0; i < 500; i++) f.lease.maintain(key);
  assert.equal(f.calls.length, first);
  now += 15000;
  f.lease.maintain(key);
  assert.ok(f.calls.length > first);
  now += 15000;
  f.unsafe();
  assert.throws(() => f.lease.maintain(key), /WINDOWS_LEASE_UNPROVED/);
});

for (const [name, control, wait, expected] of [
  ['manual order', 'button Place order', 0, 'manual'],
  ['manual buy', 'checkbox Buy now', 0, 'manual'],
  ['ordinary click', 'button Next', 0, 'send'],
  ['expired at 31s', 'button Pay $268.00', 17000, 'expired'],
  ['lost ownership at 29s', 'button Pay $268.00', 15000, 'lost'],
  ['still valid at 29s', 'button Pay $268.00', 15000, 'send'],
  ['immediate answer', 'button Pay $268.00', 0, 'send'],
]) test('Windows parent payment and lease admission: ' + name, async t => {
  const { lease, calls } = fixture(t);
  const window = fakeWindows[0], clicks = [], cards = [];
  let now = 0;
  lease.now = () => now;
  const safety = createWindowsSafety({ lease, approve: async () => true, driver: {
    async request(method) {
      if (method === 'getState') return { windows: [window] };
      if (method === 'getAXState') return { window, readId: 1,
        text: 'Window: "Checkout", App: Notepad.\n0 standard window Checkout\n\t1 ' + control };
      assert.equal(method, 'click');
      clicks.push(now);
      return { window, clipboardChanged: false };
    },
  } });
  const streams = Array.from({ length: 4 }, () => new PassThrough().resume());
  const relay = createRelay({ clientIn: streams[0], clientOut: streams[1], serverIn: streams[2], serverOut: streams[3],
    nativeWindows: true, nativeSession: safety, idleTurnEndMs: 0, changeReview: false,
    paymentCard: { async ask(card) {
      cards.push(card);
      now += wait;
      if (expected === 'lost') lease.owned.clear();
      return 'once';
    } } });
  t.after(async () => { await safety.close(); await relay.close(); streams.forEach(stream => stream.destroy()); });
  const { readId } = await safety.request('getApp', { selector: 'Notepad' }, { cell: 1 });
  await safety.finishCell(1);
  const before = calls.length;
  now = 14000;
  const action = safety.request('click', { windowId: window.windowId, processStart: window.processStart, readId, args: [1] }, { cell: 2 });
  if (expected === 'send') await action;
  else if (expected === 'manual') await assert.rejects(action, { code: 'PAYMENT_REQUIRED', delivery: 'not-sent' });
  else await assert.rejects(action, /ownership lost or expired/);
  assert.equal(cards.length, control.startsWith('button Pay') ? 1 : 0);
  assert.deepEqual(clicks, expected === 'send' ? [14000 + wait] : []);
  const operations = calls.slice(before);
  if (!wait) assert.deepEqual(operations, [], 'no warm lease I/O');
  assert.equal(operations.filter(c => c.operation === 'lease-write').length, wait && expected === 'send' ? 1 : 0);
});

test('Windows lease ACL failures refuse acquisition and every later renewal', async t => {
  const f = fixture(t); await f.lease.ready();
  const key = f.lease.acquire(windowsLeaseTarget(fakeWindows[0]));
  f.unsafe();
  assert.throws(() => f.lease.renew([key]), /WINDOWS_LEASE_UNPROVED/);
  assert.throws(() => f.lease.acquire(windowsLeaseTarget(fakeWindows[1])), /WINDOWS_LEASE_UNPROVED/);
});

test('native lease operations constrain names and roots and use handle ACL validation', () => {
  const source = readFileSync(new URL('../plugins/sleight/lib/platform/win32-files.ps1', import.meta.url), 'utf8');
  const lease = source.slice(source.indexOf('public static string Lease('), source.indexOf('public static string Settings('));
  for (const contract of ['Canonical(path)', 'Path.Combine(root, "leases")', '@"\\A[a-f0-9]{64}\\.json\\z"',
    'Parents(root)', 'Open(directory, true, false)', 'Open(coordinator, false, false)', 'SetAccessRuleProtection(true, false)',
    'FileMode.CreateNew', 'FileAcl()', 'File.Replace', 'Descriptor(file.SafeFileHandle, false)', 'handle.Dispose()'])
    assert.ok(lease.includes(contract), contract);
  const adapter = readFileSync(new URL('../plugins/sleight/lib/windows-driver/leases.mjs', import.meta.url), 'utf8');
  assert.match(adapter, /createWindowsFilePermissions/);
  assert.match(adapter, /privateDirectory\(path\)/);
  assert.match(adapter, /privateFile\(path\)/);
  assert.match(adapter, /win32\.join\(win32Paths\(\)\.settings, 'leases'\)/);
});

test('stuck Escape native source samples idle immediately at the post and skips accelerators', () => {
  const directory = new URL('../plugins/sleight/lib/direct-browser/native/win/', import.meta.url);
  const input = readFileSync(new URL('DriverInput.cs', directory), 'utf8');
  assert.match(input, /GetLastInputInfo\(ref input\)/);
  assert.match(input, /age >= 2000 && age < 0x80000000u/);
  // The idle sample runs first inside every post attempt and retry, before identity, the person check and the send.
  assert.match(input, /Idle = RequireIdle,/);
  assert.match(input, /RetryPost\(\(\) => \{\s*if \(idle\) api\.Idle\(\);[^]*?api\.Person\(window\);\s*return api\.Send\(hwnd, message, wParam, lParam\);/);
  const actions = readFileSync(new URL('DriverActions.cs', directory), 'utf8');
  assert.match(actions, /if \(plan.Method == "pressKey" && !plan.StuckEscape\) \{\s*var matches = latest.Values.Where\(n => AcceleratorMatches\(n.Accelerator, plan.Chord\)\)/);
  assert.match(actions, /DriverInput.Keys\(node.Host, focus, plan.Chord, plan.StuckEscape, plan.ResolvedKey\)/);
  const dispatch = readFileSync(new URL('Driver.cs', directory), 'utf8');
  assert.match(dispatch, /request.Method == "stuckMenuEscape"/);
  assert.match(dispatch, /Json.Text\(args\[0\]\) != "Escape"/);
});

test('coordinator ACL proof permits the SQLite write handle while forbidding delete sharing', () => {
  const source = readFileSync(new URL('../plugins/sleight/lib/direct-browser/native/win/BrowserGate.cs', import.meta.url), 'utf8');
  assert.match(source, /if \(leaf && coordinator\) share = 3u/);
  assert.match(source, /!coordinator \|\| !read && !browser && kind == "file"/);
  assert.match(source, /SpecialFolder.LocalApplicationData\), "sleight", "leases", ".coordinator.sqlite"/);
  assert.match(source, /leaf \? browser \? BrowserFileAcl\(acl, user\) : StrictPrivateAcl\(acl, user\)/);
});
