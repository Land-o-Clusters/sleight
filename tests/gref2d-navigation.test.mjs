import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverBuildInfo, macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { DRIVER_ACTION_METHODS, DRIVER_CODES, DRIVER_CORE_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { fixture } from './fixtures/gls2-runtime.mjs';
import { parityRuntime } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const capture = (await readFile(new URL('./fixtures/gref2d-navigation.jsonl', import.meta.url), 'utf8'))
  .trimEnd().split('\n').map(line => JSON.parse(line).msg);
const body = result => result.content.map(item => item.text ?? '').join('\n');
const refusal = code => Object.assign(Error(code), { code, delivery: 'not-sent', retry: 'safe' });

test('the parent offers one read budget after its own click without replaying input', { skip: replWorkerSkip }, async t => {
  // D157 (strip1a, strip1b) deleted the post-click navigation probe (person, window identity and read reprobes), so
  // a waitFor after a click reads with no probe in every mode.
  for (const mode of ['unknown', 'no-action', 'non-link']) await t.test(mode, async t => {
    let posted = 0;
    const initial = 'Window: "Calculator", App: Calculator.\n0 standard window Calculator, ID: main\n' +
      '\t1 web area Example\n\t\t2 ' + (mode === 'non-link' ? 'button' : 'link') + ' Last Expression';
    const f = await fixture(t, { initial, wireClient: true, onRequest(method, params, { window, readId }) {
      if (method === 'click') {
        posted++;
        if (mode === 'unknown') return { window, readId, delivery: 'unknown', retry: 'read-first', requiresRead: true };
      }
      if (method === 'personState' && (posted || mode === 'no-action')) {
        if (mode === 'settles' && !params.navigationProbeMs) throw refusal('IDENTITY_UNVERIFIED');
        return { token: 'fixture', personTookOver: mode === 'person' };
      }
    } });
    assert.equal((await f.js('let app = await cua.getApp("Calculator");')).isError, false);
    const result = await f.js(mode === 'no-action' ? 'await app.waitFor("Last Expression", 0);'
      : 'await app.click(2); await app.waitFor("Last Expression", 0);');
    const probes = f.calls.filter(row => row.params.navigationProbeMs !== undefined);
    assert.equal(posted, mode === 'no-action' ? 0 : 1);
    assert.equal(probes.length, 0);
  });
});

// D157 deleted open's proof reads and their navigation reprobe.

test('recorded title transition and closure diagnostics traverse the compiled helper and real client',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const scratch = process.env.GREF2D_SCRATCH ?? tmpdir();
    const dir = await mkdtemp(join(scratch, 'gref2d-native-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    let source = macDriverSource();
    function change(from, to) {
      assert.ok(source.includes(from), 'fixture seam: ' + from);
      source = source.replace(from, to);
    }
    change('let fixture: DriverObject?', 'var fixture: DriverObject?');
    change('func driverMain() {', 'var driverGref2dHID: (String) -> Void = { _ in }\nfunc driverMain() {');
    const sleep = 'Thread.sleep(forTimeInterval: min(0.02, left, remaining))';
    change(sleep, sleep + '\n            if seconds == 0.050 { driverGref2dHID("pause") }');
    change('let core = DriverCore(fixture: fixture), runtime = DriverRuntime(core: core, nonce: nonce)',
      `var personSequence: UInt64 = 0
       var witnessAgeOffset: Double = 0
       var providers = DriverPersonProviders.fixture
       providers.now = { ProcessInfo.processInfo.systemUptime + witnessAgeOffset }
       providers.inputSequence = { personSequence }
       let mode = fixture?["mode"] as? String ?? ""
       var counts = Dictionary(uniqueKeysWithValues: (DriverHIDOnsets.all + [11, 2, 4, 26]).map { ($0, UInt64(0)) })
       var missing: UInt32? = mode == "hid-missing-start" ? 11 : nil
       var rawReads = 0
       providers.requestHIDCounters = {
           rawReads += 1
           // Two baseline reads and two at each of three checkpoints. Only the last sees the key.
           if mode == "hid-last-key" && rawReads == 8 { counts[10] = 1 }
           if mode == "hid-last-missing-key" && rawReads == 8 { missing = 10 }
           if mode == "hid-first-missing-pointer" && rawReads == 1 { return counts.filter { $0.key != 1 } }
           if mode == "hid-unavailable" { return nil }
           return counts.filter { $0.key != missing }
       }
       if mode.hasPrefix("hid-") {
           // Both endpoints belong to an app the helper never bound. Use the real scoped sweep and watch.
           providers.sample = { DriverPersonSample(at: ProcessInfo.processInfo.systemUptime, quietAge: 10,
               frontmostPID: 987, pointerPID: 987, keyboardHeld: false, pointerHeld: false) }
           providers.hidCounters = { counts }
           providers.inputSequence = {
               DriverHIDSweep.shared.sweep(counts, at: ProcessInfo.processInfo.systemUptime,
                   ages: { nil }, scope: { (987, 987) })
               return DriverPersonTouches.shared.epoch
           }
           driverGref2dHID = { phase in
               switch (phase, mode) {
               case ("first", "hid-missing-start"): missing = nil
               case ("first", "hid-first-key"), ("pause", "hid-key"): counts[10] = 1
               case ("pause", "hid-click"): counts[1] = 1; counts[2] = 1
               case ("final", "hid-final-up"): counts[11] = 1
               case ("final", "hid-missing-end"): missing = 26
               default: break
               }
           }
       }
       let core = DriverCore(fixture: fixture, personProviders: providers), runtime = DriverRuntime(core: core, nonce: nonce)
       runtime.register(method: "fixtureTransition") { _, _ in
           rawReads = 0
           guard var fixture = core.inventory.fixture else { throw DriverFault("INVALID_PARAMS") }
           if (fixture["mode"] as? String)?.hasPrefix("own-") == true {
               fixture["windows"] = [] as [DriverObject]
               fixture["axWindows"] = [] as [DriverObject]
           }
           if fixture["mode"] as? String == "own-stale" { witnessAgeOffset = 3 }
           fixture["transition"] = true; core.inventory.fixture = fixture; return [:]
       }
       runtime.register(method: "fixtureStats") { _, _ in
           driverFlushInputDiagnosticsForFixture()
           return ["samples": core.inventory.fixture?["samples"] ?? 0, "epoch": core.person.inputSequence(), "rawReads": rawReads,
               "tap": core.person.textInputTapCheckpoint() != nil, "events": counts.values.reduce(0, +)]
       }`);
    change('var window = metadata\n        guard let pid', `var window = metadata
        if var fixture = inventory.fixture, driverBoolean(fixture["transition"]) == true {
            let samples = (driverInteger(fixture["samples"]) ?? 0) + 1
            driverGref2dHID(samples == 1 ? "first" : "final")
            fixture["samples"] = samples
            let mode = fixture["mode"] as? String
            fixture["axWindows"] = samples == 1 || mode == "persistent" ? fixture["beforeAX"] : fixture["afterAX"]
            inventory.fixture = fixture
        }
        guard let pid`);
    if (source.includes('func resampleNavigationIdentity')) {
      change('let fresh = try inventory.bound(params) // Fresh WindowServer evidence for this read.',
        `if inventory.fixture?["mode"] as? String == "person" { driverGref2dPersonAdvance() }
         if inventory.fixture?["mode"] as? String == "bounds", var fixture = inventory.fixture,
            var windows = fixture["windows"] as? [DriverObject] {
            windows[0]["bounds"] = ["x": 4.5, "y": 33, "width": 1280, "height": 854]
            fixture["windows"] = windows; inventory.fixture = fixture
         }
         let fresh = try inventory.bound(params) // Fresh WindowServer evidence for this read.`);
      change('func driverMain() {', 'var driverGref2dPersonAdvance: () -> Void = {}\nfunc driverMain() {');
      change('providers.inputSequence = { personSequence }', 'providers.inputSequence = { personSequence }; driverGref2dPersonAdvance = { personSequence += 1 }');
    }
    if (source.includes('return ["ownClose": gone,')) {
      change('return ["ownClose": gone,',
        'if inventory.fixture?["mode"] as? String == "own-person" { driverGref2dPersonAdvance() }; return ["ownClose": gone,');
    } else if (source.includes('func verifyOwnClose(')) {
      change('\n        try request.check(); diagnostic.result =',
        '\n        if inventory.fixture?["mode"] as? String == "own-person" { driverGref2dPersonAdvance() }; try request.check(); diagnostic.result =');
    }
    change('result["ownTab"] = true', `
      if inventory.fixture?["mode"] as? String == "tab-person" { driverGref2dPersonAdvance() }
      result["ownTab"] = true`);
    const mutant = process.env.GREF2D_NATIVE_MUTANT;
    if (mutant === 'drop-reprobe') change('let recovered = try resampleNavigationIdentity', 'throw fault\n            let recovered = try resampleNavigationIdentity');
    if (mutant === 'ignore-person') change('person.inputSequence() == personSequence', 'true');
    if (mutant === 'ignore-bounds') change('driverRect(fresh["bounds"]) == bounds,', '');
    if (mutant === 'ignore-root') change('if sample.windowsRead, sample.eligible == 1, bound.root.same(root),',
      'if sample.windowsRead, sample.eligible == 1,');
    if (mutant === 'drop-close-diagnostics') change(
      'if DriverRecord.shared.enabled {\n            driverInputDiagnostic(["event": "close-proof"',
      'if false {\n            driverInputDiagnostic(["event": "close-proof"');
    if (mutant === 'skip-close-person-recheck') change('let result = try observe()\n        try check()\n        return result',
      'let result = try observe()\n        return result');
    const swift = join(dir, 'driver.swift'), binary = join(dir, 'driver');
    await writeFile(swift, source);
    const compile = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES',
      '-module-cache-path', join(dir, 'modules'), swift, '-o', binary],
    { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
    assert.equal(compile.status, 0, compile.stderr);

    // id2 (D157): the recorded transition (CG title "After", AX title "Before", same bounds) now binds on its first
    // sample inside the app's own process, so the navigation reprobe and the person and HID checks it carried never
    // run. Every mode that used to depend on the reprobe binds once; the hid-* modes, which only tested the reprobe's
    // own checks, are gone.
    for (const [index, mode, method, want, samples, events] of [
      [0, 'recovered', 'verifyWindowIdentity', undefined, 1],
      [1, 'recovered', 'getAXState', undefined, 1],
      [1, 'recovered', 'personState', undefined, 1],
      [0, 'persistent', 'verifyWindowIdentity', undefined, 1],
      [0, 'unmarked', 'verifyWindowIdentity', undefined, 1],
      [0, 'other-root', 'verifyWindowIdentity', undefined, 1],
      [0, 'sheet', 'verifyWindowIdentity', undefined, 1],
      [0, 'budget', 'verifyWindowIdentity', undefined, 1],
      [0, 'invalid-budget', 'verifyWindowIdentity', 'INVALID_PARAMS', 0],
      [0, 'bounds', 'verifyWindowIdentity', undefined, 1],
      [0, 'person', 'verifyWindowIdentity', undefined, 1],
      [0, 'ordered-out-close', 'verifyWindowIdentity', undefined, 0],
      [0, 'own-proved', 'verifyWindowIdentity', undefined, 0],
      [0, 'own-textedit-recorded', 'verifyWindowIdentity', undefined, 0],
      [0, 'own-person', 'verifyWindowIdentity', 'PERSON_TOOK_OVER', 0],
      [0, 'own-stale', 'verifyWindowIdentity', 'PERSON_TOOK_OVER', 0],
      [0, 'own-ordered-out', 'verifyWindowIdentity', undefined, 0],
      [0, 'own-save-sheet', 'verifyWindowIdentity', undefined, 0],
      [0, 'own-missing-token', 'verifyWindowIdentity', 'PERSON_TOOK_OVER', 0],
    ]) await t.test(`${mode} via ${method}`, async () => {
      const record = capture[index * 2], pass = capture[index * 2 + 1];
      assert.equal(record.total, 1);
      assert.deepEqual(record.rows[0].predicates.slice(0, 7), [1, 1, -1, 1, 0, 0, 1]);
      assert.deepEqual(pass.rows[0].predicates.slice(0, 7), [1, 1, -1, 1, 1, 0, 1]);
      const textEdit = mode === 'own-textedit-recorded';
      const windowId = textEdit ? '403657' : String(record.windowId);
      const processStart = textEdit ? '1796632704.992699' : '100.25', pid = textEdit ? 66609 : 321;
      const bounds = textEdit ? { x: 152, y: 73, width: 656, height: 422 } : { x: 4, y: 33, width: 1280, height: 854 };
      const bundleId = textEdit ? 'com.apple.TextEdit' : mode.startsWith('hid-') ? 'com.apple.Safari' : 'org.mozilla.firefox';
      const window = { windowId, pid, processStart, bundleId, app: textEdit ? 'TextEdit' : 'Fixture', title: 'After',
        bounds, onScreen: true, hidden: false, layer: 0 };
      const root = { key: 'one', AXRole: 'AXWindow', AXSubrole: 'AXStandardWindow', AXTitle: 'After',
        AXMinimized: false, AXFullScreen: false, frame: bounds, pid };
      const beforeAX = [{ ...root, AXTitle: 'Before', AXWindowNumber: { axError: record.rows[0].ax[2] },
        AXDocument: { axError: record.rows[0].ax[4] } }];
      const afterAX = [{ ...root, key: mode === 'other-root' ? 'replacement' : 'one',
        ...mode === 'sheet' ? { AXSheets: [0] } : {} }];
      const close = mode === 'ordered-out-close';
      const ownClose = mode.startsWith('own-');
      // gref2d-ax-gint34 trace-66630 call 42 recorded ax=0 children=0 bound=0 owned=3 result=1.
      // The private diagnostic records aggregate visibility. These three row numbers are stand-ins.
      const closureCGWindows = textEdit ? [1, 2, 3].map(number => ({
        kCGWindowNumber: number, kCGWindowOwnerPID: pid, kCGWindowLayer: 0, kCGWindowIsOnscreen: true,
      })) : close || mode === 'own-ordered-out' || mode === 'own-save-sheet' ?
        [{ kCGWindowNumber: Number(windowId), kCGWindowOwnerPID: pid, kCGWindowLayer: 0 }] : [];
      const data = { mode, windows: close ? [] : [window], trees: { [windowId]: root }, beforeAX, afterAX,
        axWindows: close ? [] : [root], apps: [{ id: bundleId, name: window.app, pid, processStart }],
        closureAXChildren: [], closureCGWindows };
      const path = join(dir, `${mode}-${method}.json`);
      await writeFile(path, JSON.stringify(data));
      const records = [];
      const client = createMacDriverClient({ platform: 'darwin', requiredMethods: ['getAXState', 'verifyWindowIdentity', 'personState'],
        prepare: async () => ({ status: 'ready', build: macDriverBuildInfo(source).build, spawn: ({ nonce }) => spawn(binary,
          ['--fixture', path], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce, SLEIGHT_GLIDE_RECORD_AX: dir }, stdio: ['pipe', 'pipe', 'pipe'] }) }) });
      client.onPrivateDiagnostic(row => records.push(row));
      try {
        const binding = { windowId, processStart };
        let quiet;
        if (!close) {
          await client.request('getAXState', binding);
          if (ownClose) quiet = await client.request('personState', binding);
          await client.request('fixtureTransition', {});
        }
        const params = close || ownClose ? { ...binding, args: [{ ...binding, pid, bundleId }],
          ...ownClose ? { ownClose: { token: mode === 'own-missing-token' ? 'absent' : quiet.token, touchEpoch: quiet.touchEpoch } } : {} } :
          { ...binding, ...mode === 'unmarked' ? {} : { navigationProbeMs: mode === 'budget' ? 35 : mode === 'invalid-budget' ? 151 : 150 } };
        const reply = await client.request(method, params).catch(error => error);
        const stats = await client.request('fixtureStats', {});
        if (mode.startsWith('hid-')) {
          assert.deepEqual([stats.tap, stats.epoch, stats.events], [false, 0, events]);
          if (mode === 'hid-quiet' || mode.startsWith('hid-last-')) assert.equal(stats.rawReads, 8);
          if (!reply.code && method === 'personState')
            assert.deepEqual([reply.strictMode, reply.personTookOver, reply.touchEpoch], [false, false, 0]);
        }
        if (want) assert.equal(reply.code, want, reply.message ?? JSON.stringify(reply));
        else {
          assert.equal(reply.code, undefined, reply.message);
          if (!close && !ownClose) assert.equal(reply.window?.windowId, windowId);
        }
        assert.equal(stats.samples, samples);
        if (close) {
          assert.deepEqual(records.filter(row => row.event === 'close-proof').map(({ ax, children, bound, owned, result }) =>
            ({ ax, children, bound, owned, result })), [{ ax: 0, children: 0, bound: 3, owned: 3, result: 1 }]);
          assert.equal(reply.closedLastWindow, false);
          assert.equal(reply.closedWindow, false);
        }
        if (ownClose && !want) {
          const proved = mode === 'own-proved' || textEdit;
          assert.equal(reply.ownClose === true, proved);
          assert.equal(reply.closedWindow, proved);
          if (textEdit) {
            assert.equal(reply.match, 'native-window-absent+quiet');
            assert.equal(records.some(row => row.event === 'close-proof'), false);
          }
        }
      } finally { await client.close(); }
    });
    for (const mode of ['tab-quiet', 'tab-sheet', 'tab-other-window', 'tab-person', 'tab-wrong-epoch']) {
      await t.test(`${mode} via appModals`, async () => {
        const windowId = '410', processStart = '100.25', pid = 321, bundleId = 'com.apple.Safari';
        const binding = { windowId, processStart };
        const bounds = { x: 4, y: 33, width: 1280, height: 854 };
        const window = { ...binding, pid, bundleId, app: 'Safari', title: 'Start Page',
          bounds, onScreen: true, hidden: false, layer: 0 };
        const root = { key: 'one', AXRole: 'AXWindow', AXSubrole: 'AXStandardWindow', AXTitle: window.title,
          AXWindowNumber: Number(windowId), frame: bounds, pid };
        if (mode === 'tab-sheet') {
          root.AXSheets = [0];
          root.children = [{ key: 'sheet', AXRole: 'AXSheet', pid }];
        }
        const other = { ...root, key: 'two', AXWindowNumber: 411, AXTitle: 'Other' };
        const path = join(dir, `${mode}.json`);
        await writeFile(path, JSON.stringify({ mode, windows: [window], trees: { [windowId]: root },
          axWindows: mode === 'tab-other-window' ? [root, other] : [root],
          apps: [{ id: bundleId, name: window.app, pid, processStart }] }));
        const client = createMacDriverClient({ platform: 'darwin',
          prepare: async () => ({ status: 'ready', build: macDriverBuildInfo(source).build, spawn: ({ nonce }) => spawn(binary,
            ['--fixture', path], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] }) }) });
        try {
          const person = await client.request('personState', binding);
          const ownTab = { token: person.token, touchEpoch: person.touchEpoch + (mode === 'tab-wrong-epoch' ? 1 : 0) };
          const reply = await client.request('appModals', { ...binding, ownTab }).catch(error => error);
          if (mode === 'tab-person' || mode === 'tab-wrong-epoch') {
            assert.equal(reply.code, 'PERSON_TOOK_OVER', reply.message);
          } else {
            assert.equal(reply.code, undefined, reply.message);
            assert.equal(reply.ownTab === true, mode === 'tab-quiet');
            if (mode === 'tab-quiet') assert.equal(reply.window.windowId, windowId);
          }
        } finally { await client.close(); }
      });
    }
  });
