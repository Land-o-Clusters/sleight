import { cachedSwiftc, stageSwiftFixture } from '../bench/swift-cache.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, mkdir, copyFile, symlink } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { DRIVER_MAX_BUDGET_MS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const lib = new URL('../plugins/sleight/lib/', import.meta.url);
const read = path => readFileSync(new URL(path, lib), 'utf8');

// Each variant reaches a named assertion below; GPMI4_MUTANT selects one.
const variants = {
  'running-signer': ['              runningSignerMatches(liveCode, liveFields, expected),\n', ''],
  'running-all-arch': ['let staticCode = copy(SecCSFlags(rawValue: kSecCSUseAllArchitectures))', 'let staticCode = copy([])'],
  'cap-sum': ['+ count > stampRecordLimit { stampCache.removeAll() }', '+ count > stampRecordLimit * 2 { stampCache.removeAll() }'],
  'partial-census': ['let cacheable = count <= stampRecordLimit && oneDevice', 'let cacheable = oneDevice'],
  'eviction-verdict': ['{ stampCache.removeAll() }', '{ stampCache.removeAll(); diskCache.removeAll() }'],
  'walk-deadline': ['guard count <= walkEntryLimit, DriverIdentityBudget.now < deadline else', 'guard count <= walkEntryLimit else'],
  'cached-deadline': ['cached.entries.allSatisfy({ DriverIdentityBudget.now < deadline && $0.matches(url.path) })', 'cached.entries.allSatisfy({ $0.matches(url.path) })'],
  'entry-limit': ['guard count <= walkEntryLimit, ', 'guard count <= walkEntryLimit * 1000000, '],
  device: ['info.st_dev == device && info.st_ino == inode', 'info.st_ino == inode'],
  'dir-ctime': ['info.st_ctimespec.tv_sec == seconds && info.st_ctimespec.tv_nsec == nanos',
    '(info.st_mode & S_IFMT == S_IFDIR || info.st_ctimespec.tv_sec == seconds && info.st_ctimespec.tv_nsec == nanos)'],
  coarse: [' && fineChangeTimes(url.path)', ''],
  'shared-deadline': ['let strictTimeout = min(DriverIdentityBudget.strict, DriverIdentityBudget.deadline - DriverIdentityBudget.now - reserve)',
    'let strictTimeout = DriverIdentityBudget.strict'],
  'orphan-wait': ['guard idle.wait(timeout: .now() + max(0, end - DriverIdentityBudget.now)) == .success else {',
    'guard idle.wait(timeout: .now()) == .success else {'],
  wedge: ['unhealthy: age > Self.wedged', 'unhealthy: false'],
};
const replace = (source, before, after) => {
  assert.equal(source.split(before).length, 2, 'one anchor: ' + before);
  return source.replace(before, after);
};

test('one request budget constant reaches the client, the runtime and the native helper', () => {
  assert.equal(DRIVER_MAX_BUDGET_MS, 30000);
  assert.ok(macDriverSource().includes(`\nlet driverMaxBudgetMs = ${DRIVER_MAX_BUDGET_MS}\n`));
  assert.match(read('mac-driver/native/DriverProtocol.swift'), /guard remaining <= Double\(driverMaxBudgetMs\) else/);
  assert.match(read('driver-client.mjs'), /budget > DRIVER_MAX_BUDGET_MS\) throw fault\('INVALID_PARAMS'\)/);
  assert.match(read('runtime-select.mjs'), /options = \{ timeoutMs: DRIVER_MAX_BUDGET_MS, \.\.\.options \}/);
  // Every handler runs inside the request's identity deadline.
  assert.match(read('mac-driver/native/DriverProtocol.swift'),
    /DriverIdentityBudget\.within\(request\.deadline - DriverIdentityBudget\.replyMargin\) \{ try handle\(request\) \}/);
  const launch = read('mac-driver/native/DriverAppLaunch.swift');
  const running = launch.slice(launch.indexOf('    static func running(_ pid'), launch.indexOf('// The Swift URL overlay'));
  assert.ok(running.includes('let identity = try runningIdentity({ flags in'), 'running() takes its identity from runningIdentity');
  assert.ok(running.includes('SecCodeCheckValidity(code, [], nil) == errSecSuccess'), 'dynamic validity of the live process');
  assert.ok(!running.includes('SecCodeCopySigningInformation'), 'no second identity source in running()');
});

test('identity budget, stamp cap, walk deadlines, device and eviction use production native code',
  { skip: process.platform !== 'darwin', timeout: 400000 }, async t => {
    const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gpmi4-native-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    let source = macDriverSource();
    const mutant = process.env.GPMI4_MUTANT;
    if (mutant) source = replace(source, ...variants[mutant]);
    // Test-only knobs: constants become variables the fixture can set, and
    // instrumentation counts walks and slows chosen phases.
    for (const [before, after] of [
      ['let driverMaxBudgetMs = 30000', 'var driverMaxBudgetMs = 30000'],
      ['static let replyMargin: Double = 2', 'static var replyMargin: Double = 2'],
      ['static let walk: Double = 6', 'static var walk: Double = 6'],
      ['static let strict: Double = 20', 'static var strict: Double = 20'],
      ['static let stampRecordLimit = 250000', 'static var stampRecordLimit = 250000'],
      ['static let walkEntryLimit = 2000000', 'static var walkEntryLimit = 2000000'],
      ['return name == "apfs"', 'return name == gpmi4FineName'],
      ['static func bundleStamp(_ url: URL) throws -> String {', 'static func bundleStamp(_ url: URL) throws -> String {\n        gpmi4Walks += 1'],
      ['            count += 1\n            guard count <= walkEntryLimit', '            count += 1\n            if gpmi4SlowWalk > 0 { Thread.sleep(forTimeInterval: gpmi4SlowWalk) }\n            guard count <= walkEntryLimit'],
      ['        func matches(_ root: String) -> Bool {', '        func matches(_ root: String) -> Bool {\n            if gpmi4SlowMatch > 0 { Thread.sleep(forTimeInterval: gpmi4SlowMatch) }'],
      ['SecStaticCodeCheckValidity(code!, SecCSFlags', 'gpmi4Validity(code!, SecCSFlags'],
    ]) source = replace(source, before, after);
    const end = source.lastIndexOf('\ndriverMain()'); assert.ok(end > 0);
    const extra = await readFile(new URL('./fixtures/gpmi4-identity.swift', import.meta.url), 'utf8');
    const swift = join(root, 'main.swift'), binary = join(root, 'driver');
    stageSwiftFixture(import.meta.url, swift, source.slice(0, end) + '\n' + extra + '\ngpmi4IdentityMain()\n');
    const compile = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES',
      '-module-cache-path', join(root, 'modules'), swift, '-o', binary],
    { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
    assert.equal(compile.status, 0, compile.stderr);
    const bundle = async (name, id) => {
      const app = join(root, name + '.app'), contents = join(app, 'Contents');
      const nested = join(contents, 'Helpers', 'Nested.app', 'Contents');
      for (const path of [contents, nested]) {
        await mkdir(join(path, 'MacOS'), { recursive: true });
        await copyFile(binary, join(path, 'MacOS', 'Fixture'));
        await writeFile(join(path, 'Info.plist'), '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>' +
          (path === contents ? id : id + '.Nested') + '</string><key>CFBundleExecutable</key><string>Fixture</string></dict></plist>');
      }
      for (const path of [join(contents, 'Helpers', 'Nested.app'), app]) {
        const r = spawnSync('/usr/bin/codesign', ['--force', '--sign', '-', path], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' });
        assert.equal(r.status, 0, r.stderr);
      }
      return app;
    };
    const app = await bundle('Fixture', 'org.test.Fixture'), other = await bundle('Other', 'org.test.Other');
    const alias = join(root, 'Alias.app');
    await symlink(app, alias);
    const run = (mode, selected = app) => {
      const r = spawnSync(binary, [mode, selected, other], { timeout: 60000, killSignal: 'SIGKILL', encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr || r.stdout); return JSON.parse(r.stdout);
    };
    await t.test('identity phases share one deadline inside the request cap', () => {
      const c = run('constants');
      assert.equal(c.cap, DRIVER_MAX_BUDGET_MS);
      assert.equal(c.total + c.margin, c.cap / 1000);
      assert.ok(c.margin >= 1, 'reply margin before the watchdog');
      assert.ok(c.total - c.launchWait >= c.strict, 'a launch still leaves the whole strict cap for identity');
      // A one-second cap with a four-second strict check and a wedged helper.
      const r = run('budget');
      assert.equal(r.total, 0.8);
      assert.equal(r.cold, 'IDENTITY_UNVERIFIED'); assert.ok(r.coldMs < 1300, JSON.stringify(r));
      assert.equal(r.wedged, 'IDENTITY_UNVERIFIED:unhealthy'); assert.ok(r.wedgedMs < 1300, JSON.stringify(r));
    });
    await t.test('a later check waits for an expired one instead of refusing at once', () => {
      const r = run('wait');
      assert.equal(r.expired, 'IDENTITY_UNVERIFIED');
      assert.equal(r.waited, 'ok', JSON.stringify(r)); assert.ok(r.waitedMs < 3000, JSON.stringify(r));
    });
    await t.test('the running identity binds the live slice signer, then the all-architecture code', () => {
      const r = run('running');
      assert.equal(r.same, 'ok');
      assert.deepEqual(r.flags, [0, r.allArchitectures], 'live default slice first, then all architectures');
      assert.equal(r.liveOther, 'IDENTITY_UNVERIFIED', 'a different live signer is refused');
      assert.equal(r.allOther, 'IDENTITY_CHANGED', 'a different universal bundle is refused');
    });
    await t.test('the record cap holds across bundles and eviction keeps every verdict', () => {
      const r = run('cap');
      t.diagnostic(JSON.stringify(r));
      assert.ok(r.a > 10 && r.b > 10);
      assert.deepEqual(r.over, { first: 'ok', second: 'ok', records: 0, walks: 3, checks: 1 }, 'over the cap: no records, verdict reused');
      assert.equal(r.afterA, r.a); assert.equal(r.afterB, r.b); assert.ok(r.afterB <= r.limit);
      assert.equal(r.again, 'ok'); assert.equal(r.rewalks, 1, 'evicted stamp walks again');
      assert.equal(r.rechecks, 0, 'eviction never drops the strict verdict'); assert.equal(r.afterAgain, r.a);
    });
    await t.test('expired full and cached walks refuse or fall back within the walk deadline', () => {
      const r = run('walk');
      assert.equal(r.slow, 'IDENTITY_UNVERIFIED'); assert.ok(r.milliseconds < 500, JSON.stringify(r));
      assert.equal(r.slowChecks, 0, 'no strict check without a stamp');
      assert.equal(r.warm, 'ok'); assert.equal(r.cached, 'ok');
      assert.equal(r.fallbackWalks, 1, 'an expired cached check walks fully'); assert.equal(r.cachedChecks, 0);
    });
    await t.test('the walk entry limit refuses', () => {
      assert.deepEqual(run('entries'), { outcome: 'IDENTITY_UNVERIFIED', checks: 0 });
    });
    await t.test('a recorded entry on another device forces a new walk', () => {
      for (const selected of [app, alias]) assert.deepEqual(run('device', selected),
        { first: 'ok', forged: true, second: 'ok', rewalks: 1, checks: 0, thirdWalks: 0, third: 'ok' }, selected);
    });
    await t.test('an added and then removed entry forces new walks and strict checks', () => {
      const r = run('entry-change');
      t.diagnostic(JSON.stringify(r));
      assert.equal(r.first, 'ok');
      assert.ok(r.addWalks >= 1); assert.equal(r.addChecks, 1);
      assert.ok(r.removeWalks >= 1); assert.equal(r.removeChecks, 1); assert.equal(r.removed, 'ok');
    });
    await t.test('a volume without nanosecond change times keeps no stamp records', () => {
      assert.deepEqual(run('coarse'), { first: 'ok', second: 'ok', records: 0, walks: 3, checks: 1 });
    });
  });
