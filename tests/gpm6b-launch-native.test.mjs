import { cachedSwiftc } from '../bench/swift-cache.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, stat, mkdir, copyFile, realpath, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { createMacSafety, loadMacAppPolicy } from '../plugins/sleight/lib/mac-safety.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { savedLaunchAllowed } from '../plugins/sleight/lib/mac-driver/launch-approval.mjs';

const identity = { bundleId: 'org.test.Editor', path: '/fixture/Editor.app', executablePath: '/fixture/Editor.app/Contents/MacOS/Editor',
  codeIdentifier: 'org.test.Editor', teamIdentifier: 'FIXTURE123', cdHash: 'a'.repeat(40) };
const stopped = { id: identity.bundleId, path: identity.path, name: 'Editor', running: false, pid: null, processStart: null };
const running = { ...stopped, running: true, pid: 50, processStart: '100.25' };
const bounds = { x: 0, y: 0, width: 400, height: 300 };
const window = { windowId: '42', pid: 50, processStart: '100.25', bundleId: identity.bundleId, app: 'Editor', title: 'Draft',
  bounds, onScreen: true, hidden: false, layer: 0, secureInput: false, focusedSecureField: false, focusedTextInput: true };
const data = { apps: [stopped], windows: [], appsAfterLaunch: [running], windowsAfterLaunch: [window],
  backgroundLaunch: { identity, pid: 50 },
  trees: { 42: { AXRole: 'AXWindow', AXSubrole: 'AXStandardWindow', AXTitle: 'Draft', AXMinimized: false, AXFullScreen: false,
    pid: 50, frame: bounds, children: [{ AXRole: 'AXButton', AXTitle: 'Fixture', frame: bounds, pid: 50 }] } } };

const variants = {
  recheck: ['guard try providers.disk(URL(fileURLWithPath: approved.path)) == approved else', 'guard true else'],
  running: ['guard providers.start(pid) == start, try providers.running(pid, identity) == identity else', 'guard true else'],
  focus: ['if (current.activations[pid] ?? 0) > (before.activations[pid] ?? 0) ||\n               current.focus.pid == pid && before.focus.pid != pid', 'if false'],
  activation: ['config.activates = false; config.addsToRecentItems = false', 'config.activates = true; config.addsToRecentItems = false'],
  admission: ['        try launchAdmission?()', ''],
  restoration: ['attempted: attempted && !launchRefused, budget: budget', 'attempted: attempted, budget: budget'],
  wire: ['            try core.inventory.checkBackgroundLaunch(request)', ''],
  'file-identity': ['guard fileIdentity.count == 4, try Self.files(path, executablePath) == fileIdentity else', 'guard true else'],
  reference: ['return reference\n    }\n    static func disk', 'return NSURL(fileURLWithPath: path)\n    }\n    static func disk'],
  'cache-start': ['let cached = checked[pid].map { $0.0 == began && $0.1 == expected } ?? false', 'let cached = checked[pid] != nil'],
  'cache-unchecked': ['let measured = try inspect(pid, expected, !cached)', 'let measured = try (cached ? expected : inspect(pid, expected, !cached))'],
  'person-focus': ['if (current.activations[pid] ?? 0) > (before.activations[pid] ?? 0) ||', 'if !before.same(current) ||'],
  'adhoc-authority': ['if flags & 0x0002 != 0 { return "ad-hoc" }', 'if flags & 0x0002 != 0 { return "apple" }'],
  nested: ['kSecCSStrictValidate | kSecCSCheckAllArchitectures | kSecCSCheckNestedCode', 'kSecCSStrictValidate | kSecCSCheckAllArchitectures'],
  'disk-cache': ['if let cached = cached, cached.0 == stamp', 'if let cached = cached, false'],
  'cache-stamp': ['if let cached = cached, cached.0 == stamp', 'if let cached = cached, true'],
  'grant-running': ['try appLaunch.providers.running(Int32(pid), identity) == identity,', 'true,'],
  'launch-wait': ['reserving: max(0, request.remaining - DriverIdentityBudget.launchWait))', 'reserving: 0)'],
  'canonical-path': ['let url = url.standardizedFileURL.resolvingSymlinksInPath()', 'let url = url.standardizedFileURL'],
  // gint43 (G12.2): the settle wait keeps the held frames when the launched app's windows go empty.
  'settle-keep-frames': ['                        lastFrames = []; stillSince = 0\n', ''],
  // gint43b: the settle wait ignores the 0.2 s hold and waits for the 1 s cap.
  'settle-cap-only': ['if now - stillSince >= 0.2 || now - firstWindowAt! >= 1.0 ||', 'if now - firstWindowAt! >= 1.0 ||'],
  // gint43b: a second budget exit that the test's clock-fixture rewrite does not guard.
  'settle-budget-unguarded': [' || wait.remaining <= 0.15 { break }', ' || wait.remaining <= 0.15 { break } else if wait.remaining <= 0.15 { break }'],
  // gint43b (Sonnet round 4): the same unguarded exit, ahead of the predicate on its own line.
  'settle-budget-first': ['if now - stillSince >= 0.2 || now - firstWindowAt! >= 1.0 ||',
    'if wait.remaining <= 0.15 { break } else if now - stillSince >= 0.2 || now - firstWindowAt! >= 1.0 ||'],
  // gint43b (Astra round 4): a budget exit through the loop's own condition.
  'settle-while-budget': ['            } while true\n            guard matches[0]["id"] as? String == approved.bundleId,',
    '            } while true && wait.remaining > 0.15\n            guard matches[0]["id"] as? String == approved.bundleId,'],
  'running-inspection': ['driverBoolean(request.params["inspectGrant"]) == true, matches.count == 1,',
    'driverBoolean(request.params["inspectLaunch"]) == true, matches.count == 1,'],
};

test('background launch uses the production wire with fixture providers and native adversarial controls',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gpm6b-native-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    let source = macDriverSource();
    const variant = process.env.GPM6B_NATIVE_MUTANT;
    if (variant) { const [before, after] = variants[variant]; assert.ok(source.includes(before)); source = source.replace(before, after); }
    await t.test('system provider launches inactive with no activation API', () => {
      const launchSource = source.slice(source.indexOf('// Source: DriverAppLaunch.swift'), source.indexOf('// Source: DriverCapture.swift'));
      // ggconvD L1/L2 (D105): the gate opens the app inactive, and the one
      // restoration goes through its restricted launch ticket. The route keeps
      // the previous-app, window, Space and person checks in the pending restore.
      const gateSource = source.slice(source.indexOf('// Source: DriverGate.swift'), source.indexOf('// Source: DriverGateActivation.swift'));
      assert.match(gateSource, /config\.activates = false/);
      assert.doesNotMatch(launchSource, /\.activate\(options:|openApplication/);
      // strip1a round 2 deleted the previous-app restoration proofs (window match, process start, person input).
      assert.doesNotMatch(launchSource + gateSource, /open -a|AppleEvent|options: \[\.(?:activateAllWindows|ignoringOtherApps)/);
      for (const api of ['SecStaticCodeCheckValidity', 'SecCodeCopyGuestWithAttributes', 'SecCodeCheckValidity', 'proc_pidpath'])
        assert.ok(launchSource.includes(api), api);
    });
    // Change only fixture-provider state; the installed production registrar and
    // shared input-admission hook still run across the real client.
    const fixtureRevision = 'activations: driverInteger(value["activationPID"]).map';
    assert.ok(source.includes(fixtureRevision));
    source = source.replace(fixtureRevision, 'activations: fixtureLateActivation ? [50: 99] : driverInteger(value["activationPID"]).map');
    // gint43b: a fixture that sets settleClockStep gives the D45 settle loop a clock that advances that many seconds per
    // observed window poll, so the hold and the cap fall on fixed polls whatever the load. Fixtures without it keep the
    // wall clock and the whole predicate.
    const settleClock = '                        let now = ProcessInfo.processInfo.systemUptime\n                        let frames = own.map';
    assert.equal(source.split(settleClock).length, 2);
    source = source.replace(settleClock, '                        let now = (fixture?["settleClockStep"] as? Double).map { step -> Double in ' +
      'fixtureSettleTicks += 1; return Double(fixtureSettleTicks) * step } ?? ProcessInfo.processInfo.systemUptime\n                        let frames = own.map');
    // gint43b review 2 (Astra): with that clock, the predicate's real-time budget exit could still return a window on a
    // load-dependent poll. Clock fixtures drop that one alternative, so they return only on the hold or the cap. The
    // watchdog stays real: an exhausted budget throws (wait.check, NO_WINDOWS_AVAILABLE), and the test fails closed.
    const settleBudget = ' || wait.remaining <= 0.15 { break }';
    assert.equal(source.split(settleBudget).length, 2);
    source = source.replace(settleBudget, ' || fixture?["settleClockStep"] == nil && wait.remaining <= 0.15 { break }');
    // The settle loop as this binary compiles it, for the structural check below.
    // It runs from the declarations through the terminator and the next statement, so the loop condition is included.
    const settleStart = source.indexOf('var firstWindowAt: Double?, stillSince = 0.0');
    const settleNext = '} while true\n            guard matches[0]["id"] as? String == approved.bundleId,';
    assert.equal(source.split(settleNext).length, 2);
    const settleEnd = source.indexOf(settleNext) + settleNext.length;
    assert.ok(settleStart > 0 && settleEnd > settleStart && source.split('var firstWindowAt: Double?, stillSince = 0.0').length === 2);
    const settleLoop = source.slice(settleStart, settleEnd);
    // Count the fixture Workspace effects, not requests. Either request can resolve without sending a file.
    const local = 'let result = try core.localTools.run(script, params, io)';
    assert.equal(source.split(local).length, 2);
    source = source.replace(local, local + '\n                fixtureOpens += io.events.filter { $0.first as? String == "open" }.compactMap { $0.last as? String }');
    source = source.replace('runtime.install(driverRegistrars)', `runtime.install(driverRegistrars)
    var fixturePosts = 0
    runtime.register(method: "fixtureActivate") { _, _ in fixtureLateActivation = true; return [:] }
    runtime.register(method: "fixtureMetrics") { _, core in
        ["posts": fixturePosts, "launch": core.inventory.fixtureLaunchDocuments, "open": fixtureOpens]
    }
    runtime.register(method: "typeText") { request, core in
        try request.admitInput(); fixturePosts += 1
        return ["window": try core.inventory.bound(request.params), "delivery": "sent-unverified"]
    }`);
    source = 'var fixtureOpens = [String]()\n' + source;
    const end = source.lastIndexOf('\ndriverMain()'); assert.ok(end > 0);
    const selftest = await readFile(new URL('./fixtures/gpm6b-launch.swift', import.meta.url), 'utf8');
    const path = join(root, 'driver.swift'), binary = join(root, 'driver');
    await writeFile(path, source.slice(0, end) + '\n' + selftest + '\nvar fixtureLateActivation = false\nvar fixtureSettleTicks = 0\nif CommandLine.arguments.dropFirst().first == "--selftest-launch" { launchSelftest() } else if CommandLine.arguments.dropFirst().first == "--selftest-identity" { identitySelftest() } else if CommandLine.arguments.dropFirst().first == "--selftest-tamper" { identityTamperSelftest() } else if CommandLine.arguments.dropFirst().first == "--selftest-cache" { identityCacheSelftest() } else if CommandLine.arguments.dropFirst().first == "--selftest-files" { fileIdentitySelftest() } else { driverMain() }\n');
    const compiled = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES',
      '-module-cache-path', join(root, 'modules'), path, '-o', binary],
    { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
    assert.equal(compiled.status, 0, compiled.stderr);
    t.diagnostic(`native helper ${(await stat(binary)).size} bytes`);
    await t.test('native launch provider table and input-admission checks', () => {
      const result = spawnSync(binary, ['--selftest-launch'], { timeout: 10000, killSignal: 'SIGKILL', encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr || result.stdout);
      const rows = JSON.parse(result.stdout); assert.ok(rows.length >= 15);
      for (const row of rows) assert.equal(row.ok, true, row.name);
      t.diagnostic(`${rows.length} native table cases`);
      t.diagnostic(JSON.stringify(rows.find(row => row.name === "validation fixture cost")));
    });
    await t.test('the Security static check identifies an installed Apple bundle without launching it', () => {
      const inspected = spawnSync(binary, ['--selftest-identity', '/System/Applications/TextEdit.app'],
        { timeout: 10000, killSignal: 'SIGKILL', encoding: 'utf8' });
      assert.equal(inspected.status, 0, inspected.stderr || inspected.stdout);
      const identity = JSON.parse(inspected.stdout);
      assert.equal(identity.signingAuthority, 'apple');
      assert.equal(savedLaunchAllowed({ path: identity.path, identity }), true);
    });
    await t.test('strict validation includes nested code and the cache checks all descendant change times', () => {
      assert.match(source, /kSecCSStrictValidate \| kSecCSCheckAllArchitectures \| kSecCSCheckNestedCode/);
      assert.match(source, /info\.st_ctimespec\.tv_nsec/);
    });
    for (const [authority, candidates] of [
      ['developer-id', ['/Applications/Hidden Bar.app', '/Applications/Firefox.app']],
      ['app-store', ['/Applications/Magnet.app', '/Applications/Amphetamine.app', '/Applications/Tailscale.app']],
    ]) await t.test('real ' + authority + ' signature, team mismatch and cached check timings without launch', async t => {
      const reasons = [];
      for (const path of candidates) {
        const inspected = spawnSync(binary, ['--selftest-cache', path],
          { timeout: 120000, killSignal: 'SIGKILL', encoding: 'utf8' });
        if (inspected.status !== 0) { reasons.push(path + ': ' + (inspected.stdout || inspected.stderr).slice(0, 120)); continue; }
        const measured = JSON.parse(inspected.stdout), fact = measured.identity;
        if (fact.signingAuthority !== authority) { reasons.push(path + ': ' + fact.signingAuthority); continue; }
        t.diagnostic(JSON.stringify({ path, authority, team: fact.teamIdentifier, milliseconds: measured.milliseconds, checks: measured.checks }));
        assert.match(fact.teamIdentifier, /^[A-Z0-9]{10}$/);
        assert.deepEqual(measured.checks, [1, 1, 1], 'later checks reuse the strict static result');
        for (const matches of [true, false]) {
          const f = await parityRuntime(t, { answer: 'decline',
            preapproved: [{ app: fact.bundleId, riskLevel: 'high', launchTeam: matches ? fact.teamIdentifier : 'OTHERTEAM1' }],
            nativeRequest(method, _params, window) {
              if (method === 'resolveApp') return { app: { id: fact.bundleId, name: 'Read-only signed app', path: fact.path,
                running: true, pid: window.pid, processStart: window.processStart, identity: fact }, windows: [window] };
            } });
          f.patch({ bundleId: fact.bundleId });
          const result = await f.call('js', { code: 'var app=await cua.getApp(' + JSON.stringify(fact.path) + ');' });
          assert.equal(result.result.isError, !matches, plain(result.result));
          assert.equal(f.cards.length, matches ? 0 : 1); assert.deepEqual(f.writes, []);
          assert.equal(f.calls.filter(row => row.params.launch).length, 0);
        }
        return;
      }
      t.skip('No usable installed ' + authority + ' app found: ' + reasons.join('; '));
    });
    await t.test('disk identity reads a real ad hoc signed bundle and refuses changed signed metadata', async () => {
      const fixtureHome = join(root, 'person'), bundle = join(fixtureHome, 'Applications', 'SignedFixture.app'), contents = join(bundle, 'Contents');
      await mkdir(join(contents, 'MacOS'), { recursive: true });
      await copyFile(binary, join(contents, 'MacOS', 'Fixture'));
      const plist = join(contents, 'Info.plist');
      const info = '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.apple.TextEdit</string><key>CFBundleExecutable</key><string>Fixture</string></dict></plist>';
      await writeFile(plist, info);
      const signed = spawnSync('/usr/bin/codesign', ['--force', '--sign', '-', '--identifier', 'com.apple.TextEdit', bundle],
        { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' });
      assert.equal(signed.status, 0, signed.stderr);
      const nested = join(contents, 'Helpers', 'Nested.app', 'Contents');
      await mkdir(join(nested, 'MacOS'), { recursive: true });
      await copyFile(binary, join(nested, 'MacOS', 'Fixture'));
      await writeFile(join(nested, 'Info.plist'), info.replace('com.apple.TextEdit', 'org.test.Nested'));
      for (const target of [join(contents, 'Helpers', 'Nested.app'), bundle]) {
        const result = spawnSync('/usr/bin/codesign', ['--force', '--sign', '-', target],
          { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' });
        assert.equal(result.status, 0, result.stderr);
      }
      const inspect = () => spawnSync(binary, ['--selftest-identity', bundle], { timeout: 10000, killSignal: 'SIGKILL', encoding: 'utf8' });
      const good = inspect(); assert.equal(good.status, 0, good.stderr);
      const fact = JSON.parse(good.stdout); assert.equal(fact.bundleId, 'com.apple.TextEdit');
      assert.equal(fact.signingAuthority, 'ad-hoc');
      assert.equal(savedLaunchAllowed({ path: fact.path, identity: fact }, fixtureHome), false);
      assert.equal(fact.codeIdentifier, 'com.apple.TextEdit'); assert.match(fact.cdHash, /^[a-f0-9]{40,64}$/);
      assert.equal(await realpath(fact.executablePath), await realpath(join(contents, 'MacOS', 'Fixture')));
      assert.equal(fact.bundleDevice, String((await stat(bundle, { bigint: true })).dev));
      assert.equal(fact.bundleInode, String((await stat(bundle, { bigint: true })).ino));
      const f = await parityRuntime(t, { answer: 'decline', preapproved: [{ app: 'com.apple.TextEdit', riskLevel: 'high' }],
        policy: await loadMacAppPolicy({ executable: () => fact.executablePath }),
        nativeRequest(method, params) {
          if (method === 'resolveApp') return { app: { id: fact.bundleId, name: 'TextEdit', path: fact.path,
            running: false, pid: null, processStart: null, identity: fact }, windows: [] };
        } });
      const denied = await f.call('js', { code: 'var app=await cua.getApp(' + JSON.stringify(fact.path) + ');' });
      assert.equal(denied.result.isError, true, plain(denied.result));
      assert.equal(f.cards.length, 1); assert.ok(f.cards[0][0].includes(fact.path));
      assert.equal(f.calls.filter(row => row.method === 'resolveApp' && row.params.launch).length, 0);
      assert.deepEqual(f.writes, []);
      const link = join(fixtureHome, 'Applications', 'LinkedFixture.app');
      const outside = join(root, 'Outside.app');
      await mkdir(join(outside, 'Contents', 'MacOS'), { recursive: true });
      await copyFile(binary, join(outside, 'Contents', 'MacOS', 'Fixture'));
      await writeFile(join(outside, 'Contents', 'Info.plist'), info);
      const signedOutside = spawnSync('/usr/bin/codesign', ['--force', '--sign', '-', '--identifier', 'com.apple.TextEdit', outside],
        { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' });
      assert.equal(signedOutside.status, 0, signedOutside.stderr);
      await symlink(outside, link);
      const linked = spawnSync(binary, ['--selftest-identity', link], { timeout: 10000, killSignal: 'SIGKILL', encoding: 'utf8' });
      assert.equal(linked.status, 0, linked.stderr);
      const linkedIdentity = JSON.parse(linked.stdout);
      assert.equal(await realpath(linkedIdentity.path), await realpath(outside));
      assert.ok(linkedIdentity.path.endsWith('/Outside.app'));
      assert.equal(savedLaunchAllowed({ path: linkedIdentity.path, identity: linkedIdentity }, fixtureHome), false);
      const unsigned = spawnSync('/usr/bin/codesign', ['--remove-signature', outside],
        { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' });
      assert.equal(unsigned.status, 0, unsigned.stderr);
      const unsignedRead = spawnSync(binary, ['--selftest-identity', outside], { timeout: 10000, killSignal: 'SIGKILL', encoding: 'utf8' });
      assert.equal(unsignedRead.status, 0, unsignedRead.stderr || unsignedRead.stdout);
      const unsignedIdentity = JSON.parse(unsignedRead.stdout);
      assert.equal(unsignedIdentity.signingAuthority, 'unsigned');
      assert.equal(unsignedIdentity.cdHash, createHash('sha256')
        .update(await readFile(join(outside, 'Contents', 'MacOS', 'Fixture'))).digest('hex'));
      const cache = spawnSync(binary, ['--selftest-cache', bundle], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' });
      assert.equal(cache.status, 0, cache.stderr || cache.stdout);
      assert.deepEqual(JSON.parse(cache.stdout).checks, [1, 1, 1]);
      const nestedCheck = spawnSync(binary, ['--selftest-tamper', bundle], { timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8' });
      assert.equal(nestedCheck.status, 0, nestedCheck.stderr || nestedCheck.stdout);
      assert.deepEqual(JSON.parse(nestedCheck.stdout), { rechecked: true, refused: true, sameSize: true, sameInode: true, mtimePreserved: true });
      const fileTest = spawnSync(binary, ['--selftest-files', bundle], { timeout: 10000, killSignal: 'SIGKILL', encoding: 'utf8' });
      assert.equal(fileTest.status, 0, fileTest.stderr);
      const files = JSON.parse(fileTest.stdout); t.diagnostic(JSON.stringify(files));
      assert.equal(files.followsOriginal, true); assert.equal(files.replacementRefused, true); assert.equal(files.sameCodeDifferentFile, true);
      assert.equal(files.abiReferencePreserved, true); assert.equal(files.inactiveConfiguration, true); assert.equal(files.completions, 1);
      await writeFile(plist, info.replace('com.apple.TextEdit', 'org.test.Replaced'));
      const changed = inspect(); assert.equal(changed.status, 1); assert.match(changed.stdout, /IDENTITY_UNVERIFIED/);
    });
    const binarySha256 = createHash('sha256').update(await readFile(binary)).digest('hex');
    const client = async (t, patch = {}) => {
      const fixturePath = join(root, 'fixture-' + (await stat(root)).mtimeNs + '-' + Math.random().toString(16).slice(2) + '.json');
      await writeFile(fixturePath, JSON.stringify({ ...data, ...patch }));
      const driver = createMacDriverClient({ platform: 'darwin', prepare: async () => ({ status: 'ready', binarySha256,
        spawn: ({ nonce }) => spawn(binary, ['--fixture', fixturePath], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] }) }) });
      t.after(() => driver.close()); return driver;
    };
    for (const [mode, scenario] of [
      ['missing', 'no document URL'], ['late', 'URL appears on the second read'], ['ready', 'URL ready for selection'],
      ['running', 'viewer already running'], ['race', 'viewer started elsewhere before launch'],
    ]) await t.test('open_file sends the document once with ' + scenario, async t => {
      const file = join(await realpath(root), mode + '.txt'), url = pathToFileURL(file).href;
      await writeFile(file, 'one file');
      const viewer = { ...window, title: mode + '.txt', identityVerified: true, windowSubrole: 'AXStandardWindow' };
      const live = { apps: [running], windows: [viewer] };
      const localTools = { apps: [{ ...running, appId: identity.bundleId }], driverIdentities: [viewer], frontPID: 800,
        tree: { AXWindows: [{ AXRole: 'AXWindow', AXWindowNumber: 42, AXTitle: viewer.title, AXMain: true,
          ...mode === 'ready' && { AXDocument: url } }] } };
      const driver = await client(t, { localTools, windowsAfterLaunch: [viewer], ...mode === 'running' && live });
      // A separate process can start the app between the last inspection and the launch request.
      const raced = mode === 'race' && await client(t, { ...live, localTools });
      let current = driver, selection, reads = 0;
      const f = await parityRuntime(t, { relayOptions: { openAutoShot: false }, async nativeRequest(method, params) {
        if (method === 'resolveApp') {
          if (params.launch && raced) current = raced;
          return current.request(method, params, { timeoutMs: 30000 });
        }
        if (method === 'localTool' && params.args[0] === 'open-file-window.js') {
          const result = await current.request(method, params);
          if (params.args[1].op === 'open') selection = result;
          return result;
        }
        if (method === 'getAXState') {
          reads++;
          const visible = mode !== 'missing' && (mode !== 'late' || reads > 1);
          return { window: viewer, readId: reads, truncated: false, text: 'Window: "' + viewer.title +
            '", App: Editor.\n0 standard window ' + viewer.title + (visible ? ', URL: ' + url : '') + '\n\t1 button Done' };
        }
      } });
      f.patch(viewer);
      const reply = plain((await f.call('open_file', { app: 'Editor', path: file })).result);
      const { launch, open } = await current.request('fixtureMetrics');
      t.diagnostic(JSON.stringify({ mode, launch: launch.length, open: open.length, reads, selected: selection?.identity?.windowNumber }));
      assert.equal(selection?.ok, true, reply);
      const warm = mode === 'running' || mode === 'race';
      assert.deepEqual([launch, open], warm ? [[], [file]] : [[file], []], reply);
      if (mode === 'ready') assert.equal(selection.identity?.windowNumber, 42);
      if (mode === 'late') assert.ok(reads >= 2);
      if (mode === 'missing') assert.match(reply, /open unconfirmed for .*\(no document URL\).*Find its window before acting/);
      else assert.match(reply, /Window handle: .*already acquired/);
    });
    const safety = async (t, driver, approved = true) => {
      const cards = [], leases = [];
      const owner = createMacSafety({ driver, policy: await loadMacAppPolicy({ executable: () => identity.executablePath }),
        ancestry: () => [{ pid: 900, path: '/fixture/host' }], targetParents: () => [1],
        approve: card => { cards.push(card); return approved; },
        lease: { acquire(_target, scope) { leases.push(scope); return scope; }, renew() {}, release() {}, close() {} },
        permissions: { app() {}, page() {}, sitesLimited: () => false },
      }); t.after(() => owner.close()); return { owner, cards, leases };
    };
    await t.test('launch false preserves stopped metadata without invoking signature validation', async t => {
      const driver = await client(t, { backgroundLaunch: { identity: {} } });
      const result = await driver.request('resolveApp', { selector: 'Editor', launch: false });
      assert.equal(result.app.id, identity.bundleId); assert.equal(result.app.path, identity.path);
      assert.equal(result.app.identity, undefined); assert.deepEqual(result.windows, []);
      await assert.rejects(driver.request('resolveApp', { selector: 'Editor', launch: false, inspectLaunch: true }),
        { code: 'IDENTITY_UNVERIFIED' });
    });
    await t.test('running metadata stays signature-free until a parent grant snapshot requests it', async t => {
      const driver = await client(t, { apps: [running], windows: [window], backgroundLaunch: { identity: {} } });
      let result;
      await assert.doesNotReject(async () => {
        result = await driver.request('resolveApp', { selector: 'Editor', launch: false, inspectLaunch: true });
      }, 'ordinary running metadata must not inspect a signature');
      assert.equal(result.app.id, identity.bundleId); assert.equal(result.app.identity, undefined);
      await assert.rejects(driver.request('resolveApp', { selector: 'Editor', launch: false, inspectLaunch: true, inspectGrant: 'yes' }),
        { code: 'INVALID_PARAMS' });
      await assert.rejects(driver.request('resolveApp', { selector: 'Editor', launch: false, inspectLaunch: true, inspectGrant: true }),
        { code: 'IDENTITY_UNVERIFIED' });
    });
    await t.test('running grant snapshot verifies the live signature through the real native client', async t => {
      const driver = await client(t, { apps: [running], windows: [window] });
      const result = await driver.request('resolveApp', { selector: 'Editor', launch: false, inspectLaunch: true, inspectGrant: true });
      assert.deepEqual(result.app.identity, identity);
      assert.deepEqual(result.windows, [], 'grant snapshot must not enumerate windows before the card');
      const named = await driver.request('resolveApp', { selector: 'Editor', appsOnly: true });
      assert.equal(named.app.id, identity.bundleId);
      assert.deepEqual(named.windows, []);
      const approved = await driver.request('resolveApp', { selector: 'Editor', launch: false });
      assert.equal(approved.windows[0].windowId, window.windowId);
    });
    await t.test('running grant snapshot refuses mismatched live code through the real native client', async t => {
      const driver = await client(t, { apps: [running], windows: [window], backgroundLaunch: {
        ...data.backgroundLaunch, runningIdentity: { ...identity, cdHash: 'b'.repeat(40) } } });
      await assert.rejects(driver.request('resolveApp', { selector: 'Editor', launch: false, inspectLaunch: true, inspectGrant: true }),
        { code: 'IDENTITY_CHANGED' });
    });
    await t.test('an app replaced on disk since its approval refuses the launch as not sent', async t => {
      const driver = await client(t);
      await assert.rejects(driver.request('resolveApp', { selector: 'Editor', launch: true, approvedIdentity: { ...identity, cdHash: 'b'.repeat(40) },
        launchScope: 'a'.repeat(32), openDocument: '/fixture/note.txt' }), { code: 'IDENTITY_CHANGED', delivery: 'not-sent', retry: 'safe' });
      assert.notEqual((await driver.request('getState')).apps[0]?.running, true);
    });
    await t.test('person switches to another app and window without poisoning the launch turn', async t => {
      const driver = await client(t, { backgroundLaunch: { ...data.backgroundLaunch,
        focusBefore: { pid: 800, window: 'one' }, focusAfter: { pid: 900, window: 'two', revision: 3 } } });
      const h = await safety(t, driver), read = await h.owner.request('getApp', { selector: 'Editor' });
      await driver.request('typeText', { windowId: '42', processStart: '100.25', readId: read.readId, args: ['fixture'] });
      assert.equal((await driver.request('fixtureMetrics')).posts, 1);
    });
    await t.test('stopped app crosses real client, policy, approval, background launch, PID verification and tree', async t => {
      const driver = await client(t), h = await safety(t, driver);
      const result = await h.owner.request('getApp', { selector: 'Editor' });
      assert.match(result.text, /button Fixture/); assert.equal(result.window.pid, 50);
      assert.equal(h.cards.length, 1); assert.deepEqual(h.cards[0].identity, identity);
      assert.deepEqual(h.leases, ['app', 'window']);
      assert.equal((await driver.request('getState')).apps[0].running, true);
    });
    // strip1a round 2 deleted the activation checks at input admission and launch, so the late-activation case and
    // the two focus-restoration refusals below are gone.
    await t.test('helper replacement reports the missing window without a second card', async t => {
      const driver = await client(t), h = await safety(t, driver);
      await h.owner.request('getApp', { selector: 'Editor' });
      await driver.restart();
      await assert.rejects(h.owner.request('getAXState', { windowId: '42', processStart: '100.25' }),
        { message: 'WINDOW_NOT_FOUND' });
      assert.equal(h.cards.length, 1);
    });
    await t.test('native raw launch requires approved identity', async t => {
      const driver = await client(t);
      await assert.rejects(driver.request('resolveApp', { selector: 'Editor', launch: true }), { code: 'IDENTITY_UNVERIFIED' });
      assert.equal((await driver.request('getState')).apps[0].running, false);
    });
    // gsaf2 (sleight-arch follow-up on D45): TextEdit's new window grew 648x418 to 658x422 over 130 ms after it appeared
    // (live run 5, front sampler), and the identity check that followed found no AX window with that frame. The launch
    // now returns once the window's frame has held still for 0.2 s, or 1 s after it first appeared.
    // gint43b: the growing window runs on the fixture's settle clock, not wall time (gint43a's full check failed a
    // 900 ms bound at 1,186 ms under load). Each poll that sees the window advances the clock 1/16 s (exact in binary),
    // so poll k reads (k - 1)/16 s. Each snapshot's title names its fixture poll, outside the frames the loop
    // compares, so the window returned names the poll the loop stopped on. The window appears on poll 2 and grows
    // until poll 4; the frame holds at 656 for polls 4 to 13, and the 0.2 s hold ends the wait on poll 8 (0.25 s after
    // poll 4; poll 7 is 0.1875 s). From poll 14 the frame grows a point every poll. A loop that waits for the 1 s cap
    // instead (mutant settle-cap-only) stops on poll 18 (1 s after poll 2) at width 704. With the budget exit gone for
    // clock fixtures, poll 8 (hold) and poll 18 (cap) are the only replies; a spent budget throws.
    await t.test('a growing window returns once its frame holds still', async t => {
      const at = (width, poll) => [{ ...window, title: `poll ${poll}`, bounds: { ...bounds, width } }];
      const snapshots = [[], [], at(648, 2), at(652, 3), ...Array.from({ length: 10 }, (_, i) => at(656, 4 + i)),
        ...Array.from({ length: 200 }, (_, i) => at(700 + i, 14 + i))];
      const driver = await client(t, { windowSnapshots: snapshots, settleClockStep: 1 / 16 });
      const result = await driver.request('resolveApp', { selector: 'Editor', launch: true, approvedIdentity: identity }, { timeoutMs: 30000 });
      const poll = Number(/^poll (\d+)$/.exec(result.windows[0]?.title ?? '')?.[1]);
      t.diagnostic(`growing window: returned on fixture poll ${poll} at width ${result.windows[0]?.bounds.width}`);
      assert.equal(poll, 8, JSON.stringify(result.windows));
      assert.equal(result.windows[0].bounds.width, 656);
    });
    // gint43b review 3 (Astra): checked on the source, not by timing. In the settle loop this binary compiles, the only
    // statement that leaves with a window is one break, behind the guarded predicate; every other way out throws. For a
    // clock fixture that predicate is the hold or the cap alone. A second break or a return (mutant
    // settle-budget-unguarded) fails here whatever the load. The one `return` allowed is inside the clock closure.
    await t.test('gint43b: a clock fixture\'s settle loop leaves with a window only on the hold or the cap', () => {
      // Astra round 4: line checks can't see every way a loop exits (its while condition, labels, catches), so the
      // whole compiled loop, declarations through terminator and the next statement, is pinned byte for byte. Any
      // change to the D45 settle loop must update this hash after a review of its exits.
      // D105 routed the launch check through the acquisition ticket. The loop still has the same exits.
      assert.equal(createHash('sha256').update(settleLoop).digest('hex'), '71a40910d5dc57f221a63a3753f004deefe166ef4f1084f7c83a9609894970af', settleLoop);
      // Tokens, not lines: a second exit on the predicate's own line counts too (Sonnet round 4), and the line holding
      // the one break must be exactly the guarded predicate.
      assert.equal(settleLoop.match(/\bbreak\b/g)?.length, 1, settleLoop);
      assert.equal(settleLoop.match(/\breturn\b/g)?.length, 1, settleLoop);
      const lines = settleLoop.split('\n');
      assert.equal(lines.find(line => /\bbreak\b/.test(line)).trim(), 'if now - stillSince >= 0.2 || now - firstWindowAt! >= 1.0 || ' +
        'fixture?["settleClockStep"] == nil && wait.remaining <= 0.15 { break }');
      assert.ok(lines.find(line => /\breturn\b/.test(line)).includes('{ step -> Double in fixtureSettleTicks += 1; return Double(fixtureSettleTicks) * step }'));
      assert.doesNotMatch(settleLoop, /\bcontinue\b|\bfallthrough\b|\bgoto\b/);
    });
    // Same pinned clock as the hold case. Every poll grows the frame, so the
    // first possible exit is poll 2 + 16 ticks, exactly 1 s after appearance.
    await t.test('a window that never holds still returns after the 1 s bound', async t => {
      const frames = Array.from({ length: 400 }, (_, i) =>
        [{ ...window, title: `poll ${i + 2}`, bounds: { ...bounds, width: 600 + i } }]);
      const driver = await client(t, { windowSnapshots: [[], [], ...frames], settleClockStep: 1 / 16 });
      const result = await driver.request('resolveApp', { selector: 'Editor', launch: true, approvedIdentity: identity }, { timeoutMs: 30000 });
      assert.equal(result.windows[0]?.title, 'poll 18');
      assert.equal(result.windows[0]?.bounds.width, 616);
    });
    // gint43 (G12.2, Neon gsafe12): the window grows, disappears for twelve polls, then comes back with its last frame
    // for one poll before it settles 4 points wider. With the held frames cleared, the window that came back waits a
    // fresh 0.2 s and the launch returns the settled width. Keeping them (gsaf2's loop, mutant settle-keep-frames)
    // counts the gap as holding still and returns on the first poll after it, at the old width.
    await t.test('gint43 (G12.2): a window that comes back after its windows went empty waits a fresh 0.2 s', async t => {
      const sized = width => ({ ...window, bounds: { ...bounds, width } });
      const snapshots = [[], [], [sized(648)], [sized(652)], [sized(656)], ...Array(12).fill([]), [sized(656)],
        ...Array(40).fill([sized(660)])];
      const driver = await client(t, { windowSnapshots: snapshots });
      const result = await driver.request('resolveApp', { selector: 'Editor', launch: true, approvedIdentity: identity }, { timeoutMs: 30000 });
      assert.equal(result.windows[0].bounds.width, 660, JSON.stringify(result.windows));
    });
    await t.test('a launch with no window refuses after the short wait, not the identity budget', async t => {
      const driver = await client(t, { windowsAfterLaunch: [] });
      const began = Date.now();
      await assert.rejects(driver.request('resolveApp', { selector: 'Editor', launch: true, approvedIdentity: identity },
        { timeoutMs: 30000 }), { code: 'NO_WINDOWS_AVAILABLE' });
      const elapsed = Date.now() - began;
      t.diagnostic(`no-window launch refused after ${elapsed} ms`);
      assert.ok(elapsed >= 4000 && elapsed < 10000, String(elapsed));
      assert.equal((await driver.request('getState')).apps[0].running, true);
    });
    for (const [name, launch, afterApp, didLaunch] of [
      ['bundle replaced', { identityBeforeOpen: { ...identity, cdHash: 'b'.repeat(40) } }, running, false],
      ['same-named app elsewhere', { runningIdentity: { ...identity, path: '/elsewhere/Editor.app', executablePath: '/elsewhere/Editor.app/Contents/MacOS/Editor' } }, running, true],
      ['different bundle ID', { runningIdentity: { ...identity, bundleId: 'org.test.Other' } }, { ...running, id: 'org.test.Other' }, true],
      ['different signer', { runningIdentity: { ...identity, teamIdentifier: 'OTHERTEAM1' } }, running, true],
    ]) await t.test(name + ' refuses before tree read through the real client', async t => {
      const driver = await client(t, { backgroundLaunch: { ...data.backgroundLaunch, ...launch }, appsAfterLaunch: [afterApp] });
      const h = await safety(t, driver);
      await assert.rejects(h.owner.request('getApp', { selector: 'Editor' }), { delivery: 'not-sent' });
      assert.equal((await driver.request('getState')).apps[0].running, didLaunch);
      assert.ok(!h.leases.includes('window'));
    });
    for (const [name, patch, approved] of [
      ['unapproved', {}, false],
      ['forbidden', { apps: [{ ...stopped, id: 'com.apple.Terminal' }], backgroundLaunch: { ...data.backgroundLaunch,
        identity: { ...identity, bundleId: 'com.apple.Terminal' } } }, true],
    ]) await t.test(name + ' never reaches native open', async t => {
      const driver = await client(t, patch), h = await safety(t, driver, approved);
      await assert.rejects(h.owner.request('getApp', { selector: name === 'forbidden' ? 'Editor' : identity.bundleId }));
      assert.equal((await driver.request('getState')).apps[0].running, false);
    });
  });
