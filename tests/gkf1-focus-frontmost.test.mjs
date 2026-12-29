import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { createDriverClient } from '../plugins/sleight/lib/driver-client.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { formatMacDriverError } from '../plugins/sleight/lib/mac-driver/errors.mjs';

test('frontmost timeout survives the fixed diagnostic allowlist in a formatted result', () => {
  const output = formatMacDriverError({ code: 'KEY_FOCUS_UNAVAILABLE',
    message: 'KEY_FOCUS_UNAVAILABLE step=frontmost-timeout' });
  assert.match(output, / step=frontmost-timeout;/);
});

const recordedEvidence = Object.freeze([
  {
    name: 'textedit-save',
    method: 'typeText',
    arg: 'fixture 09b93af9',
    windowId: '811171',
    pid: 37016,
    processStart: '1794333443.715412',
    frontmostPid: 84714,
    frontmostStart: '1793559804.797667',
    expectedCharacters: 16,
  },
  {
    name: 'textedit-drag',
    method: 'pressKey',
    arg: 'cmd+Left',
    windowId: '811063',
    pid: 18888,
    processStart: '1794331734.28454',
    frontmostPid: 84714,
    frontmostStart: '1793559804.797667',
  },
  {
    name: 'textedit-calculator',
    method: 'pressKey',
    arg: 'super+a',
    windowId: '811243',
    pid: 38526,
    processStart: '1794333635.120202',
    frontmostPid: 84714,
    frontmostStart: '1793559804.797667',
  },
  {
    name: 'word-edit',
    method: 'pressKey',
    arg: 'super+alt+1',
    windowId: '811122',
    pid: 21739,
    processStart: '1794331901.211010',
    frontmostPid: 84714,
    frontmostStart: '1793559804.797667',
  },
]);

const swiftHarness = String.raw`
final class FakeRunningApp: NSRunningApplication, @unchecked Sendable {
    let fakePID: pid_t
    let fakeLaunchDate: Date?
    let fakeTerminated: Bool
    var onActivate: () -> Bool
    init(pid: pid_t, launchDate: Date? = nil, terminated: Bool = false, onActivate: @escaping () -> Bool = { true }) {
        fakePID = pid
        fakeLaunchDate = launchDate
        fakeTerminated = terminated
        self.onActivate = onActivate
        super.init()
    }
    override var processIdentifier: pid_t { fakePID }
    override var launchDate: Date? { fakeLaunchDate }
    override var isTerminated: Bool { fakeTerminated }
    override func activate(options: NSApplication.ActivationOptions = []) -> Bool {
        onActivate()
    }
}

var gkf1ReadFrontmostApp: () -> NSRunningApplication? = { nil }
var gkf1EnqueueMain: (@escaping () -> Void) -> Void = { DispatchQueue.main.async(execute: $0) }
var gkf1EnqueueFocus: (@escaping () -> Void) -> Void = { DispatchQueue.main.async(execute: $0) }
var gkf1ReadStart: (pid_t) -> String? = driverStart
var gkf1CopyFocusedWindow: (pid_t, Double) -> (OSStatus, CFTypeRef?) = { _, _ in (AXError.noValue.rawValue, nil) }
var gkf1WindowTypeMatch: (CFTypeRef) -> Bool = { _ in true }
var gkf1AppForPID: (pid_t) -> NSRunningApplication? = { _ in nil }
var gkf1PersonTyped: () -> Bool = { false }

func gkf1Serve(_ configPath: String) throws {
    let config = try DriverJSON.decode(Data(contentsOf: URL(fileURLWithPath: configPath)))
    let statsPath = config["statsPath"] as? String
    let windowId = config["windowId"] as? String ?? "811171"
    let targetPid = Int32(driverInteger(config["pid"]) ?? 37016)
    let targetStart = config["processStart"] as? String ?? "1794333443.715412"
    let frontPid = Int32(driverInteger(config["frontmostPid"]) ?? 84714)
    let frontStart = config["frontmostStart"] as? String ?? "1793559804.797667"
    let mode = config["mode"] as? String ?? "recorded"
    let changeAtPost = driverInteger(config["changeAtPost"]) ?? 1

    let stateLock = NSLock()
    var workerFrontPid = frontPid
    var mainFrontPid = frontPid
    let frontLaunchDate: Double? = config["frontLaunchDate"] as? Double
    let frontTerminated = config["frontTerminated"] as? Bool == true
    var starts: [pid_t: String] = [frontPid: frontStart, targetPid: targetStart]
    if config["nilStartEverywhere"] as? Bool == true { starts.removeAll() }
    let focusedWindow: CFTypeRef? = config["noFrontWindow"] as? Bool == true ? nil : ("front-win" as CFString)
    let focusedWindowStatus = OSStatus(driverInteger(config["focusedWindowStatus"]) ?? 0)
    var personTyped = false
    var mainSampleCount = 0
    var offMainReads = 0
    var activateCalls = 0
    var postedEvents = [DriverObject]()

    let makeApp = { (pid: pid_t) -> FakeRunningApp in
        stateLock.lock()
        let launch = pid == frontPid ? frontLaunchDate.map { Date(timeIntervalSince1970: $0) } : nil
        let term = pid == frontPid ? frontTerminated : false
        stateLock.unlock()
        return FakeRunningApp(pid: pid, launchDate: launch, terminated: term, onActivate: {
            stateLock.lock()
            activateCalls += 1
            mainFrontPid = pid
            workerFrontPid = pid
            stateLock.unlock()
            return true
        })
    }

    gkf1AppForPID = { pid in makeApp(pid) }
    gkf1PersonTyped = { stateLock.lock(); defer { stateLock.unlock() }; return personTyped }
    gkf1ReadFrontmostApp = {
        stateLock.lock()
        let onMain = Thread.isMainThread
        if !onMain { offMainReads += 1 }
        if mode == "no-frontmost" { stateLock.unlock(); return nil }
        let pid = onMain ? mainFrontPid : workerFrontPid
        stateLock.unlock()
        return makeApp(pid)
    }
    gkf1EnqueueMain = { block in
        if mode == "main-timeout" { return }
        DispatchQueue.main.async {
            stateLock.lock(); mainSampleCount += 1; stateLock.unlock()
            block()
        }
    }
    // Only the focus hop stalls. Person sampling continues to succeed.
    gkf1EnqueueFocus = { block in
        if mode == "focus-timeout" {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1, execute: block)
        } else { gkf1EnqueueMain(block) }
    }
    gkf1ReadStart = { pid in
        stateLock.lock(); defer { stateLock.unlock() }
        return starts[pid]
    }
    gkf1CopyFocusedWindow = { _, _ in
        stateLock.lock(); defer { stateLock.unlock() }
        if focusedWindow == nil {
            return (focusedWindowStatus == 0 ? AXError.noValue.rawValue : focusedWindowStatus, nil)
        }
        return (focusedWindowStatus, focusedWindow)
    }
    gkf1WindowTypeMatch = { _ in config["badWindowType"] as? Bool != true }

    let frame: DriverObject = ["x": 152.0, "y": 73.0, "width": 656.0, "height": 422.0]
    let windows = NSMutableArray(array: [[
        "windowId": windowId, "pid": Int(targetPid), "processStart": targetStart,
        "bundleId": "com.apple.TextEdit", "app": "TextEdit", "title": "fixture.txt",
        "bounds": frame, "onScreen": true, "layer": 0, "hidden": false,
    ]])
    let fixture: DriverObject = [
        "apps": [["id": "com.apple.TextEdit", "name": "TextEdit", "pid": Int(targetPid), "processStart": targetStart]],
        "windows": windows,
        "trees": [windowId: ["AXRole": "AXWindow", "AXSubrole": "AXStandardWindow", "AXTitle": "fixture.txt",
            "AXMinimized": false, "AXFullScreen": false, "pid": Int(targetPid), "frame": frame, "children": []]],
    ]

    let personProviders = DriverPersonProviders(sample: {
        let front = try DriverPersonProviders.frontmostPID(enqueue: gkf1EnqueueMain, read: {
            gkf1ReadFrontmostApp().map { Int($0.processIdentifier) }
        })
        return DriverPersonSample(at: ProcessInfo.processInfo.systemUptime, quietAge: gkf1PersonTyped() ? 0 : 10, frontmostPID: config["targetInput"] as? Bool == true && gkf1PersonTyped() ? Int(targetPid) : front, pointerPID: nil)
    })

    let core = DriverCore(fixture: fixture, personProviders: personProviders)
    core.keyboardTargetSnapshot = { _, _, _, _ in
        DriverKeyboardTarget(window: "target-win" as CFString, responder: "target-field" as CFString, modals: [])
    }

    let triggerChange = {
        stateLock.lock(); defer { stateLock.unlock() }
        switch mode {
        case "recycled-frontmost-pid":
            starts[frontPid] = "1799999999.000001"
        case "recycled-target-pid":
            if var win = windows[0] as? DriverObject {
                win["processStart"] = "1799999999.000002"
                windows[0] = win
            }
            _ = core.inventory.state()
        case "frontmost-change-mid":
            mainFrontPid = 99991
            starts[99991] = "1794333999.111111"
        case "target-becomes-frontmost":
            mainFrontPid = targetPid
        case "person-typing-mid":
            personTyped = true
        case "nil-start-mid":
            starts.removeAll()
        default:
            break
        }
    }

    var systemProviders = DriverFocusProviders.system
    // The original cases exercise legacy accidental-activation restoration.
    // Installed pid-only cases below explicitly select the target person watch.
    systemProviders.targetPersonWatch = config["targetScoped"] as? Bool == true
    // The key and belief sinks below are both inert. Keep the real front
    // identity proof and record the authorized restore instead of posting it.
    systemProviders.gated = false
    systemProviders.restore = { previous, pid, started in
        try DriverFocusProviders.restoreFront(previous, target: pid, started: started,
            armed: DriverLaunchObserver.shared.revisions()) { proof in
            let app = makeApp(proof.previousPID)
            guard app.activate(options: []) else { throw DriverFault("TARGET_CHANGED") }
        }
    }
    systemProviders.heldModifiers = { 0 }
    var fixtureBelief = false
    systemProviders.belief = { _, _ in fixtureBelief }
    systemProviders.makeEvent = { state in { _ in fixtureBelief = state } }
    systemProviders.pause = { _ in }
    systemProviders.personInputSince = { _ in gkf1PersonTyped() }

    let focus = DriverFocusBelief(providers: systemProviders, trace: { _ in })
    let layoutMap: [String: DriverKeyboardMapping] = [
        "a": DriverKeyboardMapping(keyCode: 0, modifiers: []),
        "s": DriverKeyboardMapping(keyCode: 1, modifiers: []),
        "f": DriverKeyboardMapping(keyCode: 3, modifiers: []),
        "i": DriverKeyboardMapping(keyCode: 34, modifiers: []),
        "x": DriverKeyboardMapping(keyCode: 7, modifiers: []),
        "t": DriverKeyboardMapping(keyCode: 17, modifiers: []),
        "u": DriverKeyboardMapping(keyCode: 32, modifiers: []),
        "r": DriverKeyboardMapping(keyCode: 15, modifiers: []),
        "e": DriverKeyboardMapping(keyCode: 14, modifiers: []),
        " ": DriverKeyboardMapping(keyCode: 49, modifiers: []),
        "0": DriverKeyboardMapping(keyCode: 29, modifiers: []),
        "1": DriverKeyboardMapping(keyCode: 18, modifiers: []),
        "3": DriverKeyboardMapping(keyCode: 20, modifiers: []),
        "9": DriverKeyboardMapping(keyCode: 25, modifiers: []),
        "b": DriverKeyboardMapping(keyCode: 11, modifiers: []),
    ]

    let keyboard = DriverKeyboard(
        layout: { layoutMap },
        makeEvent: { spec in
            return { pid in
                var entry = spec.json
                entry["pid"] = Int(pid)
                stateLock.lock()
                postedEvents.append(entry)
                let count = postedEvents.count
                let snapshot = postedEvents
                stateLock.unlock()
                if let statsPath = statsPath, let data = try? JSONSerialization.data(withJSONObject: ["posted": snapshot]) {
                    try? data.write(to: URL(fileURLWithPath: statsPath))
                }
                if count == changeAtPost { triggerChange() }
            }
        },
        pause: {},
        focus: focus,
        intervalGuards: { request, core in try core.keyboardIntervalGuards(request) },
        targetSnapshot: { pid, window, budget, root, _ in try core.keyboardTargetSnapshot!(pid, window, budget, root) },
        beforeInput: { request, core in
            if postedEvents.isEmpty && changeAtPost == 0 { triggerChange() }
            try core.checkPersonBeforeInput(request)
            let win = try core.inventory.bound(request.params)
            guard driverBoolean(win["onScreen"]) == true else { throw DriverFault("NO_WINDOWS_AVAILABLE") }
        }
    )

    let runtime = DriverRuntime(core: core, nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!)
    runtime.register(method: "ping") { _, _ in
        ["protocol": driverProtocol, "apiVersion": driverAPIVersion, "build": driverBuild, "platform": "darwin", "healthy": true, "methods": runtime.methods]
    }
    runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
    runtime.register(method: "fixtureStats") { _, _ in
        stateLock.lock(); defer { stateLock.unlock() }
        return ["posted": postedEvents, "mainSamples": mainSampleCount, "offMainReads": offMainReads, "activateCalls": activateCalls]
    }
    runtime.register(method: "fixtureRestoreCheck") { _, _ in
        let previous = DriverFocusSnapshot(pid: frontPid, processStart: frontStart, window: nil)
        stateLock.lock()
        mainFrontPid = targetPid
        workerFrontPid = targetPid
        stateLock.unlock()
        let restored = try focus.restoreAfterAction(previous, pid: targetPid, started: ProcessInfo.processInfo.systemUptime, attempted: true, budget: 0.1)
        stateLock.lock(); defer { stateLock.unlock() }
        return ["changed": restored.changed, "restored": restored.restored, "snapshotFailed": restored.snapshotFailed, "activateCalls": activateCalls, "mainFrontPid": Int(mainFrontPid)]
    }
    runtime.registerSettleAndPerson()
    keyboard.register(in: runtime, fault: { failure in
        let original = failure.code
        let code = driverErrorCodes[original] != nil ? original : "ACTION_UNSUPPORTED"
        var fault = DriverFault(code, failure.message, unhealthy: failure.unhealthy)
        fault.disposition = failure.json.filter { !["code", "message", "unhealthy"].contains($0.key) }
        return fault
    })
    DispatchQueue.global().async { runtime.serve() }
    RunLoop.main.run()
}

if CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "--gkf1-config" {
    try! gkf1Serve(CommandLine.arguments[2])
} else {
    driverMain()
}
`;

function seamSystemCalls(source) {
  let out = source;
  const focusBegin = out.indexOf('// Source: DriverFocusBelief.swift\n');
  const focusEnd = out.indexOf('// Source: ', focusBegin + 1);
  assert.ok(focusBegin >= 0 && focusEnd > focusBegin);
  let focusPart = out.slice(focusBegin, focusEnd);
  const bsdAnchor = '        let pid = app.processIdentifier\n' +
    '        var info = proc_bsdinfo()\n' +
    '        let size = Int32(MemoryLayout<proc_bsdinfo>.size)\n' +
    '        guard pid > 0, proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size,\n' +
    '              info.pbi_pid == UInt32(pid), info.pbi_status != 5,\n' +
    '              info.pbi_start_tvsec > 0, info.pbi_start_tvusec < 1_000_000 else { return nil }\n' +
    '        return "\\(info.pbi_start_tvsec).\\(info.pbi_start_tvusec)"';
  if (focusPart.includes(bsdAnchor)) {
    focusPart = focusPart.replace(bsdAnchor, '        return gkf1ReadStart(app.processIdentifier)');
  }
  const windowRead = '        let ax = AXUIElementCreateApplication(owner.pid)\n' +
    '        AXUIElementSetMessagingTimeout(ax, Float(messagingBudget(budget)))\n' +
    '        var window: CFTypeRef?\n' +
    '        DriverGuardPhases.axCopy()\n' +
    '        let status = AXUIElementCopyAttributeValue(ax, kAXFocusedWindowAttribute as CFString, &window)';
  assert.equal(focusPart.split(windowRead).length, 2, 'the focused-window query must use the inert provider');
  focusPart = focusPart
    .replaceAll('NSWorkspace.shared.frontmostApplication', 'gkf1ReadFrontmostApp()')
    .replaceAll('DispatchQueue.main.async(execute: { sample.finish(read) })', 'gkf1EnqueueFocus({ sample.finish(read) })')
    .replaceAll('NSRunningApplication(processIdentifier: previous.pid)', 'gkf1AppForPID(previous.pid)')
    .replaceAll('!personInputSince(started)', '!gkf1PersonTyped()')
    .replaceAll('!scopedTouchSince(started)', '!gkf1PersonTyped()')
    .replaceAll('Thread.sleep(forTimeInterval: 0.01)', 'do {}')
    .replace(
      windowRead,
      '        DriverGuardPhases.axCopy()\n        let rawWindow = gkf1CopyFocusedWindow(owner.pid, budget)\n        let status = AXError(rawValue: rawWindow.0) ?? .failure\n        let window: CFTypeRef? = rawWindow.1',
    )
    .replace(
      'CFGetTypeID(window!) == AXUIElementGetTypeID()',
      'gkf1WindowTypeMatch(window!)',
    );
  return out.slice(0, focusBegin) + focusPart + out.slice(focusEnd);
}

function mutateFocusSource(source, variant) {
  if (!variant || variant === 'none') return source;
  const bsdAnchor = '        let pid = app.processIdentifier\n' +
    '        var info = proc_bsdinfo()\n' +
    '        let size = Int32(MemoryLayout<proc_bsdinfo>.size)\n' +
    '        guard pid > 0, proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size,\n' +
    '              info.pbi_pid == UInt32(pid), info.pbi_status != 5,\n' +
    '              info.pbi_start_tvsec > 0, info.pbi_start_tvusec < 1_000_000 else { return nil }\n' +
    '        return "\\(info.pbi_start_tvsec).\\(info.pbi_start_tvusec)"';
  const variants = {
    // gopen5: the keyboard asks for the real-foreground comparison only on a tagged browser chord. This harness drives
    // TextEdit, so its witness turns the comparison on for every belief chord.
    'gopen5-real-foreground': [['realForeground: openLocation,', 'realForeground: true,']],
    // Mutant: the same, comparing the final foreground with the PID 0 sentinel again.
    'gopen5-sentinel': [['realForeground: openLocation,', 'realForeground: true,'],
      ['final?.same(realPrevious ?? previous) != true', 'final?.same(previous) != true']],
    'launch-date-start': [
      bsdAnchor,
      '        return app.launchDate.map { String($0.timeIntervalSince1970) }',
    ],
    'request-thread-workspace': [
      'if Thread.isMainThread { sample.finish(read); return sample.take(true) }',
      'if true { sample.finish(read); return sample.take(true) }',
    ],
    'ignore-frontmost-birth': [
      'guard pid == other.pid, processStart == other.processStart else { return false }',
      'guard pid == other.pid else { return false }',
    ],
    'timeout-worker-fallback': [
      '_ = sample.take(false)\n            throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=frontmost-timeout", site: .focusBeliefKeyFocusUnavailable)',
      '_ = sample.take(false)\n            return read()',
    ],
  };
  assert.ok(Object.hasOwn(variants, variant), `unknown GKF1 variant: ${variant}`);
  const pairs = Array.isArray(variants[variant][0]) ? variants[variant] : [variants[variant]];
  for (const [before, after] of pairs) {
    assert.ok(source.includes(before), `missing GKF1 seam for ${variant}`);
    source = source.replaceAll(before, after);
  }
  return source;
}

// The parent includes five Swift compiles on a shared host. Each compiler
// process keeps its own four-minute deadline.
test('GKF1 frontmost focus identity: launchd nil-launchDate evidence, real driver client and adversarial cases',
  { skip: process.platform !== 'darwin', timeout: 600000 }, async t => {
    const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gkf1-focus-')));
    t.after(() => rm(root, { recursive: true, force: true }));

    const baseSource = macDriverSource();
    const buildHash = /^let driverBuild = "([a-f0-9]{64})"/m.exec(baseSource)[1];
    const activeVariant = process.env.GKF1_VARIANT ?? 'none';
    const binaries = new Map();

    const compileVariant = async (variant = activeVariant) => {
      if (binaries.has(variant)) return binaries.get(variant);
      const mutated = seamSystemCalls(mutateFocusSource(baseSource, variant));
      const entryAt = mutated.lastIndexOf('\ndriverMain()');
      assert.ok(entryAt > 0);
      const file = join(root, `driver-${variant}.swift`);
      const binary = join(root, `driver-${variant}`);
      await writeFile(file, mutated.slice(0, entryAt) + '\n' + swiftHarness);
      const compiled = spawnSync('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc',
        '-module-cache-path', join(root, 'modules'), file, '-o', binary],
      { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 });
      assert.equal(compiled.status, 0, compiled.stderr);
      binaries.set(variant, binary);
      return binary;
    };

    const primaryBinary = await compileVariant(activeVariant);
    t.diagnostic(`gkf1 binaryBytes=${(await stat(primaryBinary)).size}`);

    const withClient = async (config, fn, variant = activeVariant) => {
      const binary = await compileVariant(variant);
      const statsPath = join(root, `stats-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
      const configPath = join(root, `cfg-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
      await writeFile(configPath, JSON.stringify({ ...config, statsPath }));
      const client = createDriverClient({
        driverPlatform: 'darwin',
        platform: 'darwin',
        requiredMethods: ['ping', 'getAXState', 'personState', 'typeText', 'pressKey', 'fixtureStats', 'fixtureRestoreCheck'],
        prepare: async () => ({
          status: 'ready',
          build: buildHash,
          spawn({ nonce }) {
            return spawn(binary, ['--gkf1-config', configPath], {
              env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce },
              stdio: ['pipe', 'pipe', 'pipe'],
            });
          },
        }),
      });
      try {
        return await fn(client, async () => JSON.parse(await readFile(statsPath, 'utf8')));
      } finally {
        await client.close();
      }
    };

    for (const row of recordedEvidence) {
      await t.test(`recorded ${row.name} succeeds through real driver client with launchDate-less Finder frontmost`, async () => {
        await withClient({ ...row, noFrontWindow: true }, async client => {
          const binding = { windowId: row.windowId, processStart: row.processStart };
          const read = await client.request('getAXState', binding);
          const person = await client.request('personState', binding);
          const reply = await client.request(row.method, {
            ...binding,
            readId: read.readId,
            personToken: person.token,
            args: [row.arg],
          });
          assert.equal(reply.delivery, 'sent-unverified');
          assert.equal(reply.focusChanged, false);
          if (row.expectedCharacters !== undefined) {
            assert.equal(reply.charactersDelivered, row.expectedCharacters);
          }
          const stats = await client.request('fixtureStats', {});
          assert.ok(stats.posted.length >= 2);
          assert.ok(stats.posted.every(event => event.pid === row.pid));
          assert.equal(stats.offMainReads, 0, 'NSWorkspace frontmost must be sampled on the main run loop');
          assert.ok(stats.mainSamples >= 2);
        });
      });
    }

    await t.test('installed pid-only keyboard ignores other-app input and never reads its focus identity', async () => {
      for (const mode of ['person-typing-mid', 'recycled-frontmost-pid', 'frontmost-change-mid', 'focus-timeout']) {
        await withClient({ ...recordedEvidence[0], mode, targetScoped: true }, async client => {
          const binding = { windowId: recordedEvidence[0].windowId, processStart: recordedEvidence[0].processStart };
          const read = await client.request('getAXState', binding), person = await client.request('personState', binding);
          const result = await client.request('typeText', { ...binding, readId: read.readId, personToken: person.token, args: ['a'.repeat(40)] });
          assert.equal(result.charactersDelivered, 40); assert.equal(result.focusChanged, false);
          const stats = await client.request('fixtureStats', {}); assert.equal(stats.activateCalls, 0);
        });
      }
    });
    // gopen5 (Astra, PRE-EXISTING): an installed pid-only chord's owner is a PID 0 sentinel. The interval compares the
    // real foreground sampled before its activation, so focusChanged follows the real owner and not the sentinel.
    await t.test('an installed pid-only chord reports a focus change only when the real foreground moves', async () => {
      // D157 strip: the mid-call foreground samples are gone, so only the quiet case still reports (no change).
      for (const [extra, changed] of [[{}, false]]) {
        await withClient({ ...recordedEvidence[1], ...extra, targetScoped: true }, async client => {
          const binding = { windowId: recordedEvidence[1].windowId, processStart: recordedEvidence[1].processStart };
          const read = await client.request('getAXState', binding), person = await client.request('personState', binding);
          const result = await client.request('pressKey', { ...binding, readId: read.readId, personToken: person.token, args: ['cmd+Left'] })
            .catch(error => error);
          assert.equal(result.focusChanged, changed, JSON.stringify({ extra, result }));
          const stats = await client.request('fixtureStats', {});
          assert.ok(stats.posted.some(event => event.type === 'keyDown'), 'the chord posted');
        }, activeVariant === 'gopen5-sentinel' ? activeVariant : 'gopen5-real-foreground');
      }
    });
    await t.test('legacy idle changes alone do not stop pid-only keyboard input through the real client', async () => {
      await withClient({ ...recordedEvidence[0], mode: 'person-typing-mid', targetScoped: true, targetInput: true, changeAtPost: 2 }, async client => {
        const binding = { windowId: recordedEvidence[0].windowId, processStart: recordedEvidence[0].processStart };
        const read = await client.request('getAXState', binding), person = await client.request('personState', binding);
        const result = await client.request('typeText', { ...binding, readId: read.readId, personToken: person.token, args: ['a'.repeat(40)] });
        assert.equal(result.charactersDelivered, 40);
        const stats = await client.request('fixtureStats', {});
        assert.equal(stats.posted.filter(event => event.type === 'keyDown').length, 40);
      });
    });

    await t.test('accidental target activation still restores a launchDate-less original frontmost app when kernel start matches', async () => {
      await withClient({ ...recordedEvidence[0], noFrontWindow: true }, async client => {
        const check = await client.request('fixtureRestoreCheck', {});
        assert.equal(check.changed, true);
        assert.equal(check.restored, true);
        assert.equal(check.activateCalls, 1);
        assert.equal(check.mainFrontPid, recordedEvidence[0].frontmostPid);
      });
    });

    // D157 strip (strip1a): the mid-call identity and foreground re-checks are gone (recycled frontmost or target pid,
    // a frontmost change), and so is the legacy non-scoped person path (targetPersonWatch false, which production never
    // selects: DriverFocusBelief.swift system providers set it true). Protection 2 runs through the gate's person
    // history (mac-driver-person-*, ggate-person-history, rt19b row 32).

    // D157 strip (strip1a): typeText no longer proves the frontmost app's kernel start, so a nil start everywhere and a
    // terminated front app type normally. A missing frontmost app still refuses before any post. strip2 F6: a main-loop
    // timeout of the frontmost sample returns nil and the person watch decides, so it no longer refuses by itself.
    await t.test('main-loop timeout of the frontmost sample no longer refuses typing', async () => {
      await withClient({ ...recordedEvidence[0], mode: 'main-timeout' }, async client => {
        const binding = { windowId: recordedEvidence[0].windowId, processStart: recordedEvidence[0].processStart };
        const read = await client.request('getAXState', binding);
        await client.request('typeText', { ...binding, readId: read.readId, personToken: 'unused', args: [recordedEvidence[0].arg] });
      });
    });
    for (const extra of [{ mode: 'no-frontmost' }]) {
      await t.test('adversarial: nil identity refuses with 0 posts: ' + JSON.stringify(extra), async () => {
        await withClient({ ...recordedEvidence[0], ...extra }, async client => {
          const binding = { windowId: recordedEvidence[0].windowId, processStart: recordedEvidence[0].processStart };
          const read = await client.request('getAXState', binding);
          const person = extra.mode === 'no-frontmost' || extra.mode === 'main-timeout'
            ? { token: 'unused' }
            : await client.request('personState', binding);
          await assert.rejects(
            client.request('typeText', { ...binding, readId: read.readId, personToken: person.token, args: [recordedEvidence[0].arg] }),
            error => {
              if (extra.mode === 'no-frontmost' || extra.mode === 'main-timeout') {
                return error.delivery === 'not-sent' && (error.code === 'DRIVER_INTERNAL' || error.code === 'PERSON_TOOK_OVER');
              }
              return error.code === 'KEY_FOCUS_UNAVAILABLE' && error.message === 'KEY_FOCUS_UNAVAILABLE step=frontmost' && error.delivery === 'not-sent';
            },
          );
          const stats = await client.request('fixtureStats', {});
          assert.equal(stats.posted.length, 0);
        });
      });
    }

    await t.test('adversarial: nil kernel start at focus snapshot refuses KEY_FOCUS_UNAVAILABLE step=frontmost with 0 posts', async () => {
      for (const mode of ['nil-start-mid']) {
        await withClient({
          ...recordedEvidence[1],
          mode,
          changeAtPost: 0,
        }, async client => {
          const binding = { windowId: recordedEvidence[1].windowId, processStart: recordedEvidence[1].processStart };
          const read = await client.request('getAXState', binding);
          const person = await client.request('personState', binding);
          await assert.rejects(
            client.request('pressKey', { ...binding, readId: read.readId, personToken: person.token, args: ['cmd+Left'] }),
            error => error.code === 'KEY_FOCUS_UNAVAILABLE' && error.message === 'KEY_FOCUS_UNAVAILABLE step=frontmost' && error.delivery === 'not-sent',
          );
          const stats = await client.request('fixtureStats', {});
          assert.equal(stats.posted.length, 0);
        });
      }
    });

    await t.test('focus-only main-loop timeout refuses step=frontmost-timeout with 0 posts', async () => {
      await withClient({ ...recordedEvidence[1], mode: 'focus-timeout' }, async client => {
        const binding = { windowId: recordedEvidence[1].windowId, processStart: recordedEvidence[1].processStart };
        const read = await client.request('getAXState', binding);
        const person = await client.request('personState', binding);
        await assert.rejects(client.request('pressKey', {
          ...binding, readId: read.readId, personToken: person.token, args: ['cmd+Left'],
        }), { code: 'KEY_FOCUS_UNAVAILABLE', message: 'KEY_FOCUS_UNAVAILABLE step=frontmost-timeout', delivery: 'not-sent' });
        const stats = await client.request('fixtureStats', {});
        assert.equal(stats.posted.length, 0);
        assert.equal(stats.offMainReads, 0);
      });
    });

    // D157 strip: a target that becomes frontmost mid-chunk is no longer re-checked.
    if (activeVariant === 'none') {
      await t.test('broken variant timeout-worker-fallback posts when only the focus main hop expires', async () => {
        await withClient({ ...recordedEvidence[1], mode: 'focus-timeout' }, async client => {
          const binding = { windowId: recordedEvidence[1].windowId, processStart: recordedEvidence[1].processStart };
          const read = await client.request('getAXState', binding);
          const person = await client.request('personState', binding);
          const result = await client.request('pressKey', {
            ...binding, readId: read.readId, personToken: person.token, args: ['cmd+Left'],
          });
          assert.equal(result.delivery, 'sent-unverified');
          const stats = await client.request('fixtureStats', {});
          assert.ok(stats.posted.length > 0);
          assert.ok(stats.offMainReads > 0);
        }, 'timeout-worker-fallback');
      });
      // D157 strip: the launch-date and request-thread frontmost variants pinned the deleted per-call frontmost check.

      await t.test('broken variant ignore-frontmost-birth fails recycled frontmost PID check', async () => {
        await withClient({
          ...recordedEvidence[0],
          arg: 'a'.repeat(40),
          mode: 'recycled-frontmost-pid',
          changeAtPost: 2,
        }, async client => {
          const binding = { windowId: recordedEvidence[0].windowId, processStart: recordedEvidence[0].processStart };
          const read = await client.request('getAXState', binding);
          const person = await client.request('personState', binding);
          const reply = await client.request('typeText', { ...binding, readId: read.readId, personToken: person.token, args: ['a'.repeat(40)] });
          assert.equal(reply.charactersDelivered, 40, 'ignoring processStart misses recycled frontmost PID');
        }, 'ignore-frontmost-birth');
      });
    }
  });
