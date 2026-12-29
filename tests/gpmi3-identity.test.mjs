import { cachedSwiftc, stageSwiftFixture } from '../bench/swift-cache.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, mkdir, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

test('identity stamp reuse, nested invalidation and expired strict checks use production native code',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gpmi3-native-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    let source = macDriverSource();
    const mutant = process.env.GPMI3_MUTANT;
    const variants = {
      census: ['cached.entries.allSatisfy({ DriverIdentityBudget.now < deadline && $0.matches(url.path) })', 'true'],
      deadline: ['completion.wait(timeout: .now() + max(0, end - DriverIdentityBudget.now)) == .success', 'completion.wait(timeout: .distantFuture) == .success'],
      'late-cache': ['throw DriverFault("IDENTITY_UNVERIFIED", site: .appLaunchIdentityUnverified3) // strict deadline', 'return errSecSuccess // broken: accept timeout'],
      'live-signer': ['return fields[kSecCodeInfoIdentifier as String] as? String == expected.codeIdentifier &&', 'return true || fields[kSecCodeInfoIdentifier as String] as? String == expected.codeIdentifier &&'],
    };
    if (mutant) {
      const [before, after] = variants[mutant];
      assert.ok(source.includes(before), 'mutation anchor: ' + mutant);
      source = source.replace(before, after);
    }
    // Count actual full metadata walks, without a production test counter.
    const stamp = 'static func bundleStamp(_ url: URL) throws -> String {';
    assert.ok(source.includes(stamp));
    source = source.replace(stamp, stamp + '\n        gpmi3Walks += 1');
    const strict = 'static let strict: Double = 20';
    assert.ok(source.includes(strict), 'strict deadline anchor');
    source = source.replace(strict, 'static let strict: Double = 0.05');
    const check = 'SecStaticCodeCheckValidity(code!, SecCSFlags';
    assert.ok(source.includes(check));
    source = source.replace(check, 'gpmi3SlowValidity(code!, SecCSFlags');
    const end = source.lastIndexOf('\ndriverMain()'); assert.ok(end > 0);
    const extra = await readFile(new URL('./fixtures/gpmi3-identity.swift', import.meta.url), 'utf8');
    const old = await readFile(new URL('./fixtures/gpm6b-launch.swift', import.meta.url), 'utf8');
    const swift = join(root, 'main.swift'), binary = join(root, 'driver');
    stageSwiftFixture(import.meta.url, swift, source.slice(0, end) + '\n' + old + '\n' + extra + '\ngpmi3IdentityMain()\n');
    const compile = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(root, 'modules'), swift, '-o', binary],
      { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
    assert.equal(compile.status, 0, compile.stderr);
    const app = join(root, 'Fixture.app'), contents = join(app, 'Contents');
    const nested = join(contents, 'Helpers', 'Nested.app', 'Contents');
    for (const path of [contents, nested]) {
      await mkdir(join(path, 'MacOS'), { recursive: true });
      await copyFile(binary, join(path, 'MacOS', 'Fixture'));
      await writeFile(join(path, 'Info.plist'), '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>' +
        (path === contents ? 'org.test.Fixture' : 'org.test.Nested') + '</string><key>CFBundleExecutable</key><string>Fixture</string></dict></plist>');
    }
    for (const path of [join(contents, 'Helpers', 'Nested.app'), app]) {
      const r = spawnSync('/usr/bin/codesign', ['--force', '--sign', '-', path], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
    }
    const run = mode => {
      const r = spawnSync(binary, [mode, app], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr || r.stdout); return JSON.parse(r.stdout);
    };
    await t.test('unchanged bundle avoids both stamp walks and repeated strict validation', () => {
      const r = run('cache');
      assert.equal(r.walks, 2); assert.deepEqual(r.checks, [1, 1, 1]);
    });
    await t.test('nested in-place change with restored mtime is refused immediately', () => {
      const r = run('tamper');
      assert.equal(r.refused, true); assert.equal(r.rechecked, true);
      assert.equal(r.sameSize, true); assert.equal(r.sameInode, true); assert.equal(r.mtimePreserved, true);
    });
    await t.test('bundle root metadata changes invalidate stamp reuse even without an event', () => {
      assert.equal(run('root').rechecked, true);
    });
    await t.test('an injected slow strict check expires and never supplies a late cached approval', () => {
      const r = run('slow');
      assert.equal(r.refused, true); assert.equal(r.code, 'IDENTITY_UNVERIFIED');
      assert.ok(r.milliseconds < 250, JSON.stringify(r));
      assert.equal(r.busyRefused, true); assert.equal(r.lateRechecked, true);
    });
    await t.test('real Security signer fields bind the live slice before universal hash comparison', () => {
      assert.deepEqual(run('signer'), { same: true, authority: false, team: false, identifier: false });
    });
  });
