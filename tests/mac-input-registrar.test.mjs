import { spawnDriver } from './fixtures/spawn-driver.mjs';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import test, { after } from 'node:test';
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import { createHash } from 'node:crypto';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { recordSemanticValueWrite } from './helpers/ggate-replay-source.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { DRIVER_ACTION_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
const parentMutations = {
  capability: ['mac-driver/input-registrar.mjs', 'registrars.get(value) === driver', 'true'],
  forbidden: ['mac-safety.mjs', 'if ((host || forbidden) && !lifted)', 'if (false)'],
  protected: ['mac-safety.mjs', 'if (isOwnHost(id, app.app, app.name, app.path))', 'if (false)'],
};
let mutationHook;
if (process.env.GL1_PARENT_MUTANT) {
  const [file, before, after] = parentMutations[process.env.GL1_PARENT_MUTANT];
  const target = new URL('../plugins/sleight/lib/' + file, import.meta.url).href;
  mutationHook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (url !== target) return loaded;
    assert.ok(String(loaded.source).includes(before), 'parent mutation anchor');
    return { ...loaded, source: String(loaded.source).replace(before, after) };
  } });
}
const { prepareMacInputRegistrar, MAC_INPUT_GATE_NOTICES } = await import('../plugins/sleight/lib/mac-driver/input-registrar.mjs');
const { createMacSafety, MAC_WINDOW_REFUSALS } = await import('../plugins/sleight/lib/mac-safety.mjs');
const { createMacRuntimeTools } = await import('../plugins/sleight/lib/mac-driver/runtime-tools.mjs');
const { createOwnRuntime } = await import('../plugins/sleight/lib/runtime-select.mjs');
const { createEvaluator } = await import('../plugins/sleight/lib/repl/worker.mjs');
mutationHook?.deregister();
import { nativeToolsSkip } from './fixtures/mac-driver-tools.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const window = { windowId: '42', pid: 321, processStart: '100.25', bundleId: 'org.test.fixture', app: 'Fixture',
  title: 'Draft', onScreen: true, minimized: false, layer: 0, hidden: false, identityVerified: true,
  bounds: { x: 0, y: 0, width: 400, height: 300 } };
const binding = { windowId: window.windowId, processStart: window.processStart };
const inventory = { apps: [{ id: window.bundleId, name: window.app, pid: window.pid, processStart: window.processStart }],
  windows: [window], trees: { 42: { AXRole: 'AXWindow', AXTitle: 'Draft', AXMinimized: false, AXFullScreen: false,
    pid: 321, frame: window.bounds,
    children: [{ AXRole: 'AXButton', AXTitle: 'Press', pid: 321, frame: { x: 20, y: 20, width: 40, height: 20 } }] } } };
let root;
const binaries = new Map();
const harness = String.raw`
final class InputRecordingSink: DriverPointerSink, DriverPointerPrepared {
    var posts = 0
    var lastPoint: CGPoint?
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared {
        lastPoint = steps.first?.event.point; return self
    }
    func send(_ index: Int) throws { posts += 1 }
    func release(_ index: Int) throws { posts += 1 }
}
final class InputDroppingSink: DriverPointerSink, DriverPointerPrepared {
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared { self }
    func send(_ index: Int) throws {}
    func release(_ index: Int) throws {}
}
final class InputSyntheticCapture: DriverCaptureBackend {
    var scale = 2, blue = false, patch = 0, subtle = false, reportSize = false, p3 = false
    var frames = 0
    var moveAfterCapture = false
    var duringCapture: ((DriverRequest) -> Void)?
    func preflight() -> Bool { true }
    func currentPixelSize(_ target: DriverCaptureTarget, request: DriverRequest) throws -> (Int, Int)? {
        reportSize ? (400 * scale, 300 * scale) : nil
    }
    func capture(_ target: DriverCaptureTarget, request: DriverRequest) throws -> DriverCapturedImage {
        frames += 1
        if fixture["interruptCapture"] as? Bool == true { throw DriverFault("USER_STOPPED") }
        duringCapture?(request)
        defer {
            if moveAfterCapture { blue.toggle(); moveAfterCapture = false }
        }
        let width = 400 * scale, height = 300 * scale
        // Display P3 stands for a wide-gamut display: its reds 255 and 253 both become sRGB 255 (probed).
        let space = p3 ? CGColorSpace(name: CGColorSpace.displayP3)! : CGColorSpaceCreateDeviceRGB()
        let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
            space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        context.setFillColor(p3 ? CGColor(colorSpace: space, components: [1, 0, 0, 1])!
            : blue ? CGColor(red: 0, green: 0, blue: 1, alpha: 1) : CGColor(red: 1, green: 0, blue: 0, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        // A small asymmetric mark exercises patch clipping and orientation.
        if patch > 0 {
            context.setFillColor(CGColor(red: 0, green: 1, blue: 0, alpha: 1))
            let x = patch == 1 ? 35 : 250, y = patch == 1 ? 25 : 200
            context.fill(CGRect(x: x * scale, y: (300 - y - 3) * scale, width: 7 * scale, height: 3 * scale))
        }
        // One native pixel (half a point at 2x), two levels off the stored fill (255, 38, 0
        // in this device space; probed), at point (41, 31).
        if subtle {
            context.setFillColor(CGColor(colorSpace: space, components: p3 ? [253.0 / 255, 0, 0, 1] : [253.0 / 255, 38.0 / 255, 0, 1])!)
            context.fill(CGRect(x: 41 * scale, y: (300 - 31) * scale - 1, width: 1, height: 1))
        }
        return DriverCapturedImage(image: context.makeImage()!, target: target)
    }
}
let fixture = try DriverJSON.decode(Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
let core = DriverCore(fixture: fixture, personProviders: DriverPersonProviders(sample: {
    let at = ProcessInfo.processInfo.systemUptime
    return DriverPersonSample(at: at, quietAge: at, frontmostPID: 999, pointerPID: nil)
}))
let runtime = DriverRuntime(core: core, nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!, clipboardCount: { 10 })
let sink = InputRecordingSink()
let capture = InputSyntheticCapture()
var keyPosts = 0
var keyEvents = [DriverObject]()
let keys = DriverKeyboard(layout: { ["c": DriverKeyboardMapping(keyCode: 8, modifiers: []), "x": DriverKeyboardMapping(keyCode: 7, modifiers: [])] }, makeEvent: { spec in { _ in
    keyPosts += 1; keyEvents.append(spec.json)
    if spec.type == "keyDown" && fixture["stopAfterPost"] as? Bool == true {
        try runtime.userStop.receive(["protocol": driverProtocol, "platform": "darwin", "nonce": ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!, "control": "release"], nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!)
    }
} }, ladder: { "flags-changed" },
    pause: {}, beforeInput: { request, core in try core.checkPersonBeforeInput(request) })
var semanticPosts = 0
var semanticValue: Any = false
var semanticAccess = DriverSemanticAccess.system
semanticAccess.attributes = { node, names, request in
    var result = try node.attributes(names, request: request)
    if names.contains(kAXValueAttribute) { result[kAXValueAttribute] = semanticValue }
    return result
}
semanticAccess.isSettable = { _, _, _ in true }
semanticAccess.fixtureWrite = { _, _, value, _ in semanticPosts += 1; semanticValue = value }
semanticAccess.parent = { node, request in
    let root = try core.boundWindow(["windowId": "42", "processStart": "100.25"], request: request).root
    return node.same(root) ? nil : root
}
let semantics = DriverSemantic(access: semanticAccess, beforeInput: { request, core in try core.checkPersonBeforeInput(request) })
var coordinateChanges: DriverObject = [:]
runtime.registerSettleAndPerson()
runtime.registerRuntimeInputs(pointerSink: sink, keyboard: keys, semantic: semantics, captureBackend: capture,
    coordinateHitTest: fixture["coordinateHits"] as? Bool == true ? { _ in
        let root = (core.inventory.fixture!["trees"] as! DriverObject)["42"] as! DriverObject
        let child = (root["children"] as! [DriverObject])[0]
        return DriverNode(fake: child.merging(["AXParent": root]) { _, new in new }.merging(coordinateChanges) { _, new in new }, path: "42/0")
    } : nil)
runtime.register(method: "fixtureCapture") { request, _ in
    let options = (request.params["args"] as? [DriverObject])?.first ?? [:]
    if let bounds = options["bounds"] as? DriverObject {
        var windows = fixture["windows"] as! [DriverObject], trees = fixture["trees"] as! DriverObject
        var root = trees["42"] as! DriverObject
        windows[0]["bounds"] = bounds; root["frame"] = bounds; trees["42"] = root
        core.inventory.fixture?["windows"] = windows; core.inventory.fixture?["trees"] = trees
    }
    capture.blue = driverBoolean(options["blue"]) ?? false
    capture.moveAfterCapture = driverBoolean(options["moveAfterCapture"]) ?? false
    capture.patch = driverInteger(options["patch"]) ?? 0
    capture.subtle = driverBoolean(options["subtle"]) ?? false
    capture.reportSize = driverBoolean(options["reportSize"]) ?? false
    capture.p3 = driverBoolean(options["p3"]) ?? false
    capture.scale = driverInteger(options["scale"]) ?? 2
    capturePixelsBroken = driverBoolean(options["breakPixels"]) ?? false
    captureScaleBroken = driverBoolean(options["breakScale"]) ?? false
    captureWitnessBroken = driverBoolean(options["breakWitness"]) ?? false
    captureDiagnosticBroken = driverBoolean(options["breakDiagnostics"]) ?? false
    // A sibling appears after the numbered read and disappears during capture.
    // The old numbered tree and the final tree agree, but the frame spans a change.
    if options["witness"] as? String == "transient" {
        var data = fixture, trees = data["trees"] as! DriverObject
        var root = trees["42"] as! DriverObject, children = root["children"] as! [DriverObject]
        children.append(["AXRole": "AXButton", "pid": 321, "frame": ["x": 200.0, "y": 200.0, "width": 30.0, "height": 20.0]])
        root["children"] = children; trees["42"] = root; data["trees"] = trees
        core.inventory.fixture = data
    }
    capture.duringCapture = { captureRequest in
        guard var data = core.inventory.fixture, var trees = data["trees"] as? DriverObject,
              var root = trees["42"] as? DriverObject, var children = root["children"] as? [DriverObject] else { return }
        if let change = options["witness"] as? String {
            switch change {
            case "transient": children.removeLast()
            case "frame": children[0]["frame"] = ["x": 21.0, "y": 20.0, "width": 40.0, "height": 20.0]
            case "role": children[0]["AXRole"] = "AXGroup"
            case "identifier": children[0]["AXIdentifier"] = "changed-during-capture"
            case "value": children[0]["AXValue"] = "changed-during-capture"
            case "selected": children[0]["AXSelected"] = true
            case "focused": children[0]["AXFocused"] = true
            case "count": children.append(["AXRole": "AXButton", "pid": 321, "frame": ["x": 200.0, "y": 200.0, "width": 30.0, "height": 20.0]])
            case "truncated": children[0].removeValue(forKey: "AXRole")
            default: break
            }
            // A real AX root serves live children. This fake stores a value
            // snapshot, so release that snapshot when replacing its tree.
            captureRequest.invalidateWindowBinding()
        }
        root["children"] = children; trees["42"] = root; data["trees"] = trees
        core.inventory.fixture = data
        capture.duringCapture = nil
    }
    return [:]
}
var lastTree: DriverObject?
var walkFrames = [Int]()
runtime.register(method: "getAXState") { request, core in
    // Negative controls substitute the previous result on just one side of
    // the frame. Keep the real registrar, witness comparison and click path.
    let side = capture.frames == 0 ? "before" : "after"
    if fixture["reuseAt"] as? String == side, let lastTree { return lastTree }
    let tree = try core.readTree(request.params, request: request)
    if tree["reused"] as? Bool == false { walkFrames.append(capture.frames) }
    lastTree = tree
    return tree
}
runtime.register(method: "fixtureFrameStats") { _, core in
    ["walkFrames": walkFrames, "frames": capture.frames, "maps": core.coordinateMaps.keys.sorted()]
}
runtime.register(method: "fixtureReadStats") { _, core in ["walks": core.nextRead, "readId": core.maps["42"]?.id ?? 0] }
runtime.register(method: "fixtureMapDamage") { _, core in core.maps["42"]?.text = "Changed retained tree"; return [:] }
runtime.register(method: "fixtureCoordinateTarget") { request, _ in
    coordinateChanges = (request.params["args"] as? [DriverObject])?.first ?? [:]; return [:]
}
runtime.register(method: "fixtureCaptureCost") { request, core in
    let args = (request.params["args"] as? [DriverObject])?.first ?? [:]
    let walks = driverInteger(args["walks"]) ?? 0, samples = driverInteger(args["samples"]) ?? 5
    let binding: DriverObject = ["windowId": "42", "processStart": "100.25"]
    let service = DriverCaptureService(backend: capture)
    let captureRequest = DriverRequest(copying: request, method: "getScreenshot", params: binding)
    var durations: [Double] = []
    for _ in 0..<samples {
        let start = ProcessInfo.processInfo.systemUptime
        if walks > 0 { _ = try core.readTree(binding, request: request) }
        _ = try service.read(request: captureRequest, combined: false,
            bind: { try core.boundWindow(binding, request: request).window }, tree: { [:] })
        if walks > 1 { _ = try core.readTree(binding, request: request) }
        durations.append((ProcessInfo.processInfo.systemUptime - start) * 1000)
    }
    return ["durationsMS": durations, "walks": walks * samples]
}
runtime.register(method: "fixtureKeyEvents") { _, _ in ["events": keyEvents] }
runtime.register(method: "fixtureSemanticStats") { _, _ in ["writes": semanticPosts, "value": semanticValue] }
runtime.register(method: "fixtureStats") { _, _ in
    driverFlushInputDiagnosticsForFixture()
    return ["pointer": sink.posts, "keys": keyPosts]
}
runtime.register(method: "fixturePoint") { _, _ in sink.lastPoint.map { ["x": Double($0.x), "y": Double($0.y)] } ?? [:] }
runtime.register(method: "ping") { _, _ in ["protocol": driverProtocol, "platform": "darwin", "apiVersion": driverAPIVersion,
    "build": driverBuild, "healthy": true, "methods": runtime.methods] }
DispatchQueue.global().async { runtime.serve() }
RunLoop.main.run()
`;
function prepareRegistrarFixture(enabled) {
  if (binaries.has(enabled)) return;
  if (!root) root = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-input-registrar-')));
  const source = recordSemanticValueWrite(macDriverSource()), at = source.lastIndexOf('\ndriverMain()');
  assert.ok(at > 0);
  let body = source.slice(0, at)
    .replace('"changedPixels": count,', '"changedPixels": captureDiagnosticBroken ? 0 : count,')
    .replace('let fixture: DriverObject?', 'var fixture: DriverObject?')
    .replace('static func regionHash(image: CGImage, bounds: CGRect, point: CGPoint) throws -> Data {',
      'static func regionHash(image: CGImage, bounds: CGRect, point: CGPoint) throws -> Data { if capturePixelsBroken { return Data([0]) }')
    .replace('if !DriverPointer.coordinateCaptureMatches(beforeMap, map)', 'if !captureWitnessBroken && !DriverPointer.coordinateCaptureMatches(beforeMap, map)')
    .replace('guard driverInteger(oldCapture["sourcePixelWidth"]) == image.image.width,\n                                  driverInteger(oldCapture["sourcePixelHeight"]) == image.image.height else',
      'guard captureScaleBroken || (driverInteger(oldCapture["sourcePixelWidth"]) == image.image.width && driverInteger(oldCapture["sourcePixelHeight"]) == image.image.height) else');
  assert.notEqual(body, source.slice(0, at));
  const variants = {
    disabled: ['let driverInputGateEnabled = true', 'let driverInputGateEnabled = false'],
    keyboard: ['try post(originalPid)', '()'],
    semantic: ['try semantics.handle(request, core: core)', '[:]'],
    pointer: ['sink: pointerSink ?? DriverPointerNativeSink()', 'sink: InputDroppingSink()'],
    geometry: ['geometry: trustedGeometry,', 'geometry: nil,'],
    stop: ['if stopped { throw DriverFault("USER_STOPPED", site: .stopUserStopped7) }', 'if false { throw DriverFault("USER_STOPPED", site: .stopUserStopped7) }'],
    clipboard: ['try Self.refuseClipboardKeys(specs, layout: currentLayout)', '// broken clipboard admission'],
    person: ['try core.checkPersonBeforeInput(request)', '// broken person admission'],
  };
  if (enabled && process.env.GL1_NATIVE_MUTANT) {
    const [before, after] = variants[process.env.GL1_NATIVE_MUTANT];
    assert.ok(body.includes(before), 'native mutation anchor'); body = body.replaceAll(before, after);
  }
  if (!enabled) body = body.replace('let driverInputGateEnabled = true', 'let driverInputGateEnabled = false');
  const path = join(root, enabled ? 'fixture.swift' : 'disabled.swift');
  writeFileSync(path, body + '\nvar capturePixelsBroken = false, captureScaleBroken = false, captureWitnessBroken = false, captureDiagnosticBroken = false\n' + harness);
  {
    const binary = join(root, enabled ? 'gate' : 'preview');
    const result = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc',
      '-module-cache-path', join(root, 'modules'), path, '-o', binary],
    { killSignal: 'SIGKILL', encoding: 'utf8', timeout: 240000 });
    assert.equal(result.status, 0, result.stderr || String(result.error)); binaries.set(enabled, binary);
  }
}
after(() => { if (root) rmSync(root, { recursive: true, force: true }); });
let serial = 0;
function client(t, enabled, extraEnv = {}, fixture = inventory) {
  prepareRegistrarFixture(enabled);
  const path = join(root, `fixture-${++serial}.json`); writeFileSync(path, JSON.stringify(fixture));
  const value = createMacDriverClient({ platform: 'darwin', requiredMethods: ['ping', 'inputGateState'],
    stopControl: { begin: async () => () => {} },
    prepare: async () => ({ status: 'ready', spawn: ({ nonce }) => spawn(binaries.get(enabled), [path], {
      env: { ...process.env, ...extraEnv, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'],
    }) }) });
  t.after(() => value.close()); return value;
}
const native = (name, fn) => test(name, { skip: nativeToolsSkip }, fn);

test('input gate result notices have a separate conditional pin and no startup text', () => {
  const baseline = JSON.parse(readFileSync(new URL('./fixtures/prompt-default.json', import.meta.url), 'utf8'));
  assert.equal(createHash('sha256').update(JSON.stringify(MAC_INPUT_GATE_NOTICES)).digest('hex'), baseline.macInputGateNotices);
  assert.equal(Buffer.byteLength(Object.values(MAC_INPUT_GATE_NOTICES).join('\n')), 44);
});

native('broken disabled-input helper refuses all actions even with gate-looking environment values', async t => {
  const driver = client(t, false, { SLEIGHT_DRIVER_INPUT_GATE: '1', SLEIGHT_INPUT_GATE: '1', SLEIGHT_RUNTIME_INPUT: '1' });
  const hello = await driver.ping();
  assert.deepEqual(await driver.request('inputGateState', {}), { enabled: false });
  await assert.rejects(prepareMacInputRegistrar(driver, hello.build), /MAC_INPUT_GATE_DISABLED/);
  for (const method of [...DRIVER_ACTION_METHODS, 'stuckMenuEscape']) {
    assert.equal(hello.methods.includes(method), false, method);
    const args = method === 'paste' ? ['text'] : ['setValue', 'selectText', 'performSecondaryAction'].includes(method) ? [1, 'text'] : [];
    await assert.rejects(driver.request(method, { ...binding, readId: 1, args }), { code: 'DRIVER_VERSION_MISMATCH' });
  }
  for (const [script, params] of [['stuck-escape.js', {}], ['select-window.js', {}],
    ['menubar.js', { op: 'open' }], ['open-file-window.js', { op: 'open' }], ['front-restore.js', { action: 'finish' }]])
    await assert.rejects(driver.request('localTool', { args: [script, params] }), { code: 'METHOD_NOT_FOUND' });
  assert.deepEqual(await driver.request('fixtureStats', {}), { pointer: 0, keys: 0 });
  // Bypass the client's method advertisement check to exercise the actual
  // native refusal too. This executable has only fixture/recording providers.
  const path = join(root, `raw-${++serial}.json`); writeFileSync(path, JSON.stringify(inventory));
  const methods = [...DRIVER_ACTION_METHODS, 'stuckMenuEscape'];
  const nonce = 'a'.repeat(64);
  const requests = methods.map((method, index) => ({ protocol: 'sleight.driver/1', platform: 'darwin', nonce,
    id: index + 1, method, params: { ...binding, readId: 1, args: [], inputGate: true } }));
  const raw = await spawnDriver(binaries.get(false), [path], requests, { budget: 10000, env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce,
    SLEIGHT_DRIVER_INPUT_GATE: '1' }, timeout: 15000 });
  assert.equal(raw.status, 0, raw.stderr);
  const replies = raw.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(replies.length, methods.length);
  for (const reply of replies) assert.equal(reply.error?.code, 'METHOD_NOT_FOUND');
});

native('the installed build installs real input handlers and preserves person/read/Space refusals', async t => {
  const driver = client(t, true);
  const hello = await driver.ping();
  for (const method of DRIVER_ACTION_METHODS)
    assert.equal(hello.methods.includes(method), method !== 'hover', method);
  assert.deepEqual(await driver.request('inputGateState', {}), { enabled: true });
  const read = await driver.request('getAXState', binding);
  const person = await driver.request('personState', binding);
  const params = { ...binding, readId: read.readId, args: [1], personToken: person.token };
  // D157 strip (strip1a): the native "Input requires personToken" guard and the "Person sample expired" refusal are gone.
  // A missing or unknown token now starts a fresh person sample (DriverPerson begin), so a touch from there still pauses;
  // mac-safety still refuses a personState reply with no token before any input.
  // D157 strip: read freshness is gone, so a newer readId no longer refuses with STALE_READ.
  const result = await driver.request('click', params);
  assert.equal(result.delivery, 'sent-unverified');
  await driver.request('pressKey', { ...params, args: ['Escape'] });
  assert.deepEqual(await driver.request('fixtureStats', {}), { pointer: 2, keys: 2 });
  await assert.rejects(driver.request('click', { ...params, args: [[80, 60]] }),
    { code: 'CAPTURE_GEOMETRY_CHANGED', delivery: 'not-sent', retry: 'safe' });
  const capture = await driver.request('getScreenshot', { ...binding, scale: 'point' });
  assert.equal(capture.geometry.pixelWidth, 400); assert.equal(capture.geometry.pixelHeight, 300);
  // The production registrar supplies no fake coordinate hit-test adapter.
  // CB1H must refuse this fixture before dispatch even after geometry is known.
  await assert.rejects(driver.request('click', { ...params, coordinateReadId: capture.coordinateReadId, args: [[80, 60]] }),
    { code: 'ACTION_UNSUPPORTED', message: 'Coordinate fixtures require an injected hit test.', delivery: 'not-sent', retry: 'safe' });
  assert.deepEqual(await driver.request('fixtureStats', {}), { pointer: 2, keys: 2 });
  await assert.rejects(driver.request('paste', { ...params, args: ['never touch the clipboard'] }), { code: 'ACTION_UNSUPPORTED' });
  // D157 strip: input goes to the approved app with no per-action window re-check, so an off-Space window is no longer
  // refused here (the same change as mac-driver-semantic-lifecycle and mac-driver-keys-menu).
});

native('installed registrar types through the native keyboard and refuses Copy and Cut before posts', async t => {
  const driver = client(t, true);
  const read = await driver.request('getAXState', binding), person = await driver.request('personState', binding);
  const params = { ...binding, readId: read.readId, personToken: person.token };
  const typed = await driver.request('typeText', { ...params, args: ['glide'] });
  assert.equal(typed.delivery, 'sent-unverified');
  assert.deepEqual(await driver.request('fixtureStats', {}), { pointer: 0, keys: 10 });
  assert.deepEqual((await driver.request('fixtureKeyEvents', {})).events.map(event => event.unicode), [...'glide'].flatMap(char => [char, char]));
  for (const chord of ['Command+c', 'Command+x']) {
    await assert.rejects(driver.request('pressKey', { ...params, args: [chord] }),
      { code: 'ACTION_UNSUPPORTED', delivery: 'not-sent', clipboard: 'untouched' });
    assert.deepEqual(await driver.request('fixtureStats', {}), { pointer: 0, keys: 10 });
  }
});

native('installed registrar stops mid-type through DriverUserStop and refuses later input', async t => {
  const driver = client(t, true, {}, { ...inventory, stopAfterPost: true });
  const read = await driver.request('getAXState', binding), person = await driver.request('personState', binding);
  const params = { ...binding, readId: read.readId, personToken: person.token };
  await assert.rejects(driver.request('typeText', { ...params, args: ['a'.repeat(100)] }), { code: 'USER_STOPPED' });
  const stats = await driver.request('fixtureStats', {});
  assert.equal(stats.keys, 2, 'one attempted key down and its cleanup key up');
  await assert.rejects(driver.request('pressKey', { ...params, args: ['Escape'] }), { code: 'USER_STOPPED' });
  assert.deepEqual(await driver.request('fixtureStats', {}), stats);
});

native('installed registrar reaches the semantic AX sink', async t => {
  const data = structuredClone(inventory);
  data.trees[42].children[0].AXRole = 'AXCheckBox';
  const driver = client(t, true, {}, data);
  const read = await driver.request('getAXState', binding), person = await driver.request('personState', binding);
  const result = await driver.request('setValue', { ...binding, readId: read.readId, personToken: person.token, args: [1, true] });
  assert.equal(result.delivery, 'sent-unverified');
  assert.deepEqual(await driver.request('fixtureSemanticStats', {}), { writes: 1, value: true });
});

// D157 strip (strip1a): the coordinate capture witnesses, the attribute re-check of the target under a coordinate and
// the canvas pixel re-check are gone (GLR1C2 witness drift, changed control labels, canvas content and Retina drift).

for (const [name, options, fake = {}] of [['default JPEG point', {}], ['PNG point', { format: 'png', scale: 'point' }],
  ['PNG pixel', { format: 'png', scale: 'pixel' }], ['wide-gamut PNG pixel', { format: 'png', scale: 'pixel' }, { p3: true }]])
native(`GLR1C a ${name} frame admits a sub-point change on the same recipient`, async t => {
  const data = structuredClone(inventory);
  data.coordinateHits = true; data.trees[42].children[0].AXRole = 'AXTextArea';
  const driver = client(t, true, {}, data);
  await driver.request('fixtureCapture', { args: [fake] });
  const read = await driver.request('getAXState', binding), person = await driver.request('personState', binding);
  const capture = await driver.request('getScreenshot', { ...binding, ...options });
  assert.equal(capture.screenshot.mimeType, options.format === 'png' ? 'image/png' : 'image/jpeg');
  const point = options.scale === 'pixel' ? [82, 62] : [41, 31];
  const click = { ...binding, readId: read.readId, personToken: person.token, coordinateReadId: capture.coordinateReadId, args: [point] };
  await driver.request('fixtureCapture', { args: [{ ...fake, subtle: true }] });
  assert.equal((await driver.request('click', click)).delivery, 'sent-unverified');
  await driver.request('fixtureCapture', { args: [fake] });
  assert.equal((await driver.request('click', click)).delivery, 'sent-unverified');
  assert.deepEqual(await driver.request('fixtureStats', {}), { pointer: 4, keys: 0 });
});

function safety(driver, inputRegistrar) {
  const guard = createMacSafety({ driver, inputRegistrar,
    lease: { acquire: () => 'lease', renew() {}, release() {}, close() {} }, approve: async () => true,
    policy: () => ({ allow: true }), targetParents: () => [1], ancestry: () => [{ pid: 900, path: '/usr/bin/node' }],
    permissions: { app() {}, page() {}, sitesLimited: () => false } });
  guard.setPolicy({ checkPause() {}, beforeAction: async ({ args, personToken }) => ({ args, personToken }) });
  return guard;
}

for (const [name, bundleId, code] of [
  ['Terminal', 'com.apple.Terminal', 'FORBIDDEN_TARGET'],
  ['consent-host', 'org.test.consent', 'OWN_HOST_REFUSED'],
]) test(`installed parent refuses ${name} before a read or input`, async () => {
  const calls = [], target = { ...window, bundleId, app: name };
  const driver = { ping: async () => ({ build: 'a'.repeat(64) }), request: async method => {
    calls.push(method);
    if (method === 'inputGateState') return { enabled: true };
    if (method === 'resolveApp') return { app: { id: bundleId, name, pid: target.pid, processStart: target.processStart }, windows: [target] };
    if (method === 'verifyWindowIdentity') return { window: target };
    return { window: target, readId: 1, text: '0 window\n1 button Always allow' };
  } };
  const guard = safety(driver, await prepareMacInputRegistrar(driver, 'a'.repeat(64)));
  try {
    await assert.rejects(guard.request('getApp', { selector: 'Fixture' }), { code });
    assert.equal(calls.includes('getAXState'), false);
    assert.equal(calls.some(method => DRIVER_ACTION_METHODS.includes(method)), false);
  } finally { await guard.close(); }
});
for (const reason of ['person-active', 'person-took-over', 'person-unknown'])
  test(`GPAUSE1 parent delegates validated activity to the native pause guard: ${reason}`, async () => {
    let inputs = 0;
    const driver = { ping: async () => ({ build: 'a'.repeat(64) }), async request(method) {
      if (method === 'inputGateState') return { enabled: true };
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid, processStart: window.processStart }, windows: [window] };
      if (method === 'verifyWindowIdentity') return { window };
      if (method === 'personState') return { token: 'host-token', personTookOver: true, reason };
      if (method === 'click') { inputs++; return { window, delivery: 'sent-unverified' }; }
      return { window, text: 'Window: Draft', readId: 1 };
    } };
    const guard = safety(driver, await prepareMacInputRegistrar(driver, 'a'.repeat(64)));
    await guard.request('getApp', { selector: 'Fixture' });
    await guard.request('click', { ...binding, readId: 1, args: [1] });
    assert.equal(inputs, 1);
  });
test('unregistered parent refuses all input methods and JSON/cell/context/option lookalikes before driver access', async () => {
  const calls = [], driver = { request: async (...args) => { calls.push(args); assert.fail('no driver access'); } };
  const forged = [undefined, true, {}, { enabled: true }, { inputGate: true }, runInNewContext('({enabled:true})')];
  for (const inputRegistrar of forged) {
    const guard = safety(driver, inputRegistrar);
    for (const method of DRIVER_ACTION_METHODS)
      await assert.rejects(guard.request(method, { ...binding, readId: 1, args: [], inputGate: true },
        { inputRegistrar, inputGate: true }), { code: 'METHOD_NOT_FOUND' });
    const local = createMacRuntimeTools({ driver: { ...driver, ping: async () => ({}) }, inputRegistrar });
    assert.deepEqual(local.localTools.tools, []);
  }
  assert.equal(calls.length, 0);
});

test('a host capability belongs to one driver and cannot be copied through JSON or cell code', async t => {
  const calls = [];
  const driver = { ping: async () => ({ build: 'a'.repeat(64) }), async close() {}, async request(method, params) {
    calls.push([method, params]);
    if (method === 'inputGateState') return { enabled: true };
    if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid, processStart: window.processStart }, windows: [window] };
    if (method === 'verifyWindowIdentity') return { window };
    if (method === 'personState') return { token: 'host-token', personTookOver: false };
    return { window, text: 'Window: Draft', readId: 1, delivery: method === 'click' ? 'sent-unverified' : undefined };
  } };
  const registrar = await prepareMacInputRegistrar(driver, 'a'.repeat(64));
  const guard = safety(driver, registrar);
  await guard.request('getApp', { selector: 'Fixture' });
  await guard.request('click', { ...binding, readId: 1, args: [1] });
  assert.equal(calls.at(-1)[1].personToken, 'host-token');
  await assert.rejects(guard.request('click', { ...binding, readId: 1, args: [1], personToken: 'model' }), { code: 'INVALID_PARAMS' });
  const gateTools = createMacRuntimeTools({ driver, inputRegistrar: registrar });
  assert.deepEqual(gateTools.localTools.tools.map(tool => tool.name).sort(), ['drag', 'menu_bar', 'notifications', 'open_file', 'select_window']);
  for (const [otherDriver, value] of [[driver, structuredClone(registrar)], [{ ...driver }, registrar]])
    await assert.rejects(safety(otherDriver, value).request('click', {}), { code: 'METHOD_NOT_FOUND' });
  const runtime = createOwnRuntime({ driver, inputRegistrar: registrar,
    lease: { release() {}, close() {} } });
  t.after(() => runtime.close());
  assert.deepEqual(runtime.localServices.localTools.tools.map(tool => tool.name).sort(), ['drag', 'menu_bar', 'notifications', 'open_file', 'select_window']);
  const source = readFileSync(new URL('../plugins/sleight/lib/mac-driver/build.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /SLEIGHT_DRIVER_INPUT_GATE/);
});

test('the registrar requires the exact expected helper source build', async t => {
  const build = 'a'.repeat(64);
  const driver = { ping: async () => ({ build }), request: async () => ({ enabled: true }) };
  await t.test('matching build passes', async () => {
    const registrar = await prepareMacInputRegistrar(driver, build);
    assert.deepEqual(createMacRuntimeTools({ driver, inputRegistrar: registrar }).localTools.tools.map(t => t.name).sort(),
      ['drag', 'menu_bar', 'notifications', 'open_file', 'select_window']);
  });
  for (const [name, actual] of [['mismatched', 'b'.repeat(64)], ['missing', undefined], ['null', null],
    ['number', 123], ['object', {}], ['array', [build]]])
    await t.test(`actual build ${name} refuses`, () =>
      assert.rejects(prepareMacInputRegistrar({ ...driver, ping: async () => ({ build: actual }) }, build), /MAC_INPUT_GATE_DISABLED/));
  for (const [name, expected] of [['missing', undefined], ['null', null], ['number', 123], ['object', {}], ['empty', ''], ['short', 'a']])
    await t.test(`expected build ${name} refuses`, () =>
      assert.rejects(prepareMacInputRegistrar(driver, expected), /MAC_INPUT_GATE_DISABLED/));
});

test('extra keys in the gate reply refuse a registrar', async () => {
  const driver = { ping: async () => ({ build: 'a'.repeat(64) }),
    request: async () => ({ enabled: true, extra: true }) };
  await assert.rejects(prepareMacInputRegistrar(driver, 'a'.repeat(64)), /MAC_INPUT_GATE_DISABLED/);
});

test('the REPL context has no process or require and its worker imports no registrar', async t => {
  const evaluator = createEvaluator({ platform: 'darwin', request: () => assert.fail('no driver access') });
  t.after(() => evaluator.close());
  const result = await evaluator.evaluate('nodeRepl.write(JSON.stringify([typeof process, typeof require, "process" in globalThis, "require" in globalThis]))');
  assert.equal(result.isError, false);
  assert.deepEqual(result.content, [{ type: 'text', text: '["undefined","undefined",false,false]' }]);
  const source = readFileSync(new URL('../plugins/sleight/lib/repl/worker.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /input-registrar[.]mjs/);
});


// D157 strip: the walks that bracketed each capture (GI1G reuse and walk counts) are gone with the capture witnesses.

native('GI1G interrupted capture publishes no coordinate map', async t => {
  const driver = client(t, true, {}, { ...inventory, interruptCapture: true });
  await assert.rejects(driver.request('getScreenshot', binding), { code: 'USER_STOPPED' });
  assert.deepEqual((await driver.request('fixtureFrameStats', {})).maps, []);
  assert.deepEqual(await driver.request('fixtureStats', {}), { pointer: 0, keys: 0 });
});

// D157 strip: covered and evicted-map captures no longer refuse (no capture witness, no read freshness). The secure
// field still refuses and its value never reaches the result (protection 5).
for (const change of ['secure']) {
  native(`GI1G ${change} screenshot cannot authorize a click`, async t => {
    const data = structuredClone(inventory);
    data.coordinateHits = true;
    const children = data.trees[42].children;
    if (change === 'covered') children.push({ ...children[0], AXTitle: 'Cover' });
    if (change === 'secure') Object.assign(children[0], {
      AXRole: 'AXSecureTextField', AXValue: 'never-print-this', forbidReads: ['AXValue', 'AXSelectedText'],
    });
    const driver = client(t, true, {}, data);
    const read = await driver.request('getAXState', binding), person = await driver.request('personState', binding);
    const shot = await driver.request('getScreenshot', binding);
    assert.doesNotMatch(JSON.stringify([read, shot]), /never-print-this/);
    // The registrar retains at most sixteen images. Exercise actual eviction.
    if (change === 'stale') {
      for (let i = 0; i < 16; i++) await driver.request('getScreenshot', binding);
      assert.ok(!(await driver.request('fixtureFrameStats', {})).maps.includes(shot.coordinateReadId));
    }
    await assert.rejects(driver.request('click', { ...binding, readId: read.readId,
      personToken: person.token, coordinateReadId: shot.coordinateReadId, args: [[40, 30]] }), {
      delivery: 'not-sent', code: { covered: 'TARGET_CHANGED', secure: 'SECURE_FIELD', stale: 'STALE_READ' }[change],
    });
    assert.deepEqual(await driver.request('fixtureStats', {}), { pointer: 0, keys: 0 });
  });
}

native('a picture alone retains geometry without a walk, while site checks and combined reads walk', async t => {
  const driver = client(t, true);
  const read = await driver.request('getAXState', binding);
  const shot = await driver.request('getScreenshot', binding);
  const again = await driver.request('getScreenshot', binding);
  assert.equal(shot.text, undefined);
  assert.equal(shot.readId, undefined);
  assert.ok(shot.screenshot.data && shot.geometry.pixelWidth && read.readId < shot.coordinateReadId &&
    shot.coordinateReadId < again.coordinateReadId);
  assert.equal((await driver.request('fixtureReadStats', {})).readId, read.readId);
  driver.setSiteLimits(() => true);
  const limited = await driver.request('getScreenshot', binding);
  assert.ok(limited.coordinateReadId > again.coordinateReadId);
  assert.equal((await driver.request('fixtureReadStats', {})).readId, read.readId);
  driver.setSiteLimits(() => false);
  const combined = await driver.request('getAXStateAndScreenshot', binding);
  assert.ok(combined.text.includes('Press') && combined.readId > limited.coordinateReadId);
  assert.equal(combined.coordinateReadId, combined.readId);
  assert.deepEqual((await driver.request('fixtureFrameStats', {})).walkFrames, [0, 3, 4]);
});

native('UC2D2 screenshot cost with a 198-row recorded-shape tree and a synthetic image sink', async t => {
  const data=structuredClone(inventory);
  data.trees[42].children=Array.from({length:198},(_,i)=>({AXRole:'AXButton',AXTitle:'Row '+i,pid:321,frame:{x:20,y:20+i,width:40,height:1}}));
  const driver=client(t,true,{},data), result={};
  for (const walks of [0,1,2]) {
    const measured=await driver.request('fixtureCaptureCost',{args:[{walks,samples:10}]});
    assert.equal(measured.durationsMS.length,10); assert.equal(measured.walks,walks*10);
    result[walks]={meanMS:measured.durationsMS.reduce((sum,n)=>sum+n,0)/10,walks:measured.walks};
  }
  const start=performance.now(), before=await driver.request('fixtureFrameStats',{});
  for (let i=0;i<10;i++) await driver.request('getScreenshot',binding);
  const after=await driver.request('fixtureFrameStats',{});
  // A coordinate ID still advances the sequence. Count the actual walks.
  result.optimized={meanMS:(performance.now()-start)/10,walks:after.walkFrames.length-before.walkFrames.length};
  assert.equal(after.frames-before.frames,10);
  assert.equal(result.optimized.walks,0);
  console.log('UC2D2 screenshot cost '+JSON.stringify(result));
});

// D157 strip: the canvas pixel proof (local-mark refusal) is gone.
native('GLR1C a fresh screenshot ignores changes since the old numbered read through the real client', async t => {
  const data = structuredClone(inventory); data.coordinateHits = true;
  const driver = client(t, true, {}, data);
  const read = await driver.request('getAXState', binding), person = await driver.request('personState', binding);
  for (let turn = 0; turn < 2; turn++) {
    // A prior action can change the tree since the numbered read. It cannot
    // invalidate a later capture whose own before/after witnesses agree.
    await driver.request('fixtureMapDamage', {});
    const capture = await driver.request('getScreenshot', { ...binding, scale: 'point' });
    assert.equal((await driver.request('click', { ...binding, readId: read.readId,
      coordinateReadId: capture.coordinateReadId, args: [[40, 30]], personToken: person.token })).delivery, 'sent-unverified');
  }
  assert.deepEqual(await driver.request('fixtureStats', {}), { pointer: 4, keys: 0 });
});

native('GLR1C real client repeats text-area coordinates after focus, selection, value and pixel changes', async t => {
  const data = structuredClone(inventory); data.coordinateHits = true;
  data.trees[42].children[0].AXRole = 'AXTextArea';
  const driver = client(t, true, {}, data);
  const read = await driver.request('getAXState', binding), person = await driver.request('personState', binding);
  const capture = await driver.request('getScreenshot', binding);
  const params = { ...binding, readId: read.readId, coordinateReadId: capture.coordinateReadId,
    args: [[40, 30]], personToken: person.token };
  for (const changes of [{}, { AXFocused: true }, { AXFocused: true, AXSelected: true, AXValue: 'prior action' }]) {
    await driver.request('fixtureCoordinateTarget', { args: [changes] });
    await driver.request('fixtureCapture', { args: [{ blue: true, subtle: true }] });
    assert.equal((await driver.request('click', params)).delivery, 'sent-unverified');
  }
  // D157 strip: the target re-check after capture (role, sheet, identifier, pid, window) is gone.
  assert.deepEqual(await driver.request('fixtureStats', {}), { pointer: 6, keys: 0 });
});

// D157 strip: screenshots no longer bracket capture with walks (GLR1C walk counts).

for (const scale of ['point', 'pixel']) native('a retained ' + scale + ' frame follows translation but never stretches after an AX read', async t => {
  const driver = client(t, true, {}, { ...inventory, coordinateHits: true });
  const capture = await driver.request('getAXStateAndScreenshot', { ...binding, scale });
  const bounds = { ...window.bounds, x: -800, y: 50 };
  async function click(change) {
    await driver.request('fixtureCapture', { args: [{ bounds: { ...bounds, ...change } }] });
    const read = await driver.request('getAXState', binding);
    const person = await driver.request('personState', binding);
    return driver.request('click', { ...binding, readId: read.readId, coordinateReadId: capture.coordinateReadId,
      personToken: person.token, args: [scale === 'point' ? [200, 40] : [400, 80]] });
  }
  for (const change of [{}, { width: 600 }, { height: 250 }]) {
    assert.equal((await click(change)).delivery, 'sent-unverified');
    assert.deepEqual(await driver.request('fixturePoint', {}), { x: -600, y: 90 });
  }
  for (const change of [{ width: 200 }, { height: 40 }]) {
    await assert.rejects(click(change), { code: 'INVALID_PARAMS', message: 'The point is outside the window screenshot.', delivery: 'not-sent' });
    assert.deepEqual(await driver.request('fixtureStats', {}), { pointer: 6, keys: 0 });
  }
});

native('GLF4 default point JPEG binds clicks to its own frame scale and refuses a changed scale', async t => {
  const data = structuredClone(inventory);
  data.coordinateHits = true; data.trees[42].children[0].AXRole = 'AXCanvas';
  const driver = client(t, true, {}, data);
  const read = await driver.request('getAXState', binding), person = await driver.request('personState', binding);
  const base = { ...binding, readId: read.readId, personToken: person.token };
  const pixel = await driver.request('getScreenshot', { ...binding, format: 'png', scale: 'pixel' });
  const point = await driver.request('getScreenshot', binding);
  assert.equal(point.screenshot.mimeType, 'image/jpeg');
  assert.deepEqual([point.geometry.pixelWidth, point.geometry.pixelHeight, point.geometry.scaleX], [400, 300, 1]);
  assert.deepEqual([point.capture.format, point.capture.scale], ['jpeg', 'point']);
  assert.match(point.capture.note, /^Screenshot frame: click positions in this 400x300 window picture .* scale 1\.0000x1\.0000\.$/);
  // A point-frame click lands at the window origin plus those points.
  assert.equal((await driver.request('click', { ...base, coordinateReadId: point.coordinateReadId, args: [[40, 30]] })).delivery, 'sent-unverified');
  assert.deepEqual(await driver.request('fixturePoint', {}), { x: 40, y: 30 });
  // Retina-pixel coordinates sent against the point frame cannot be reinterpreted.
  await assert.rejects(driver.request('click', { ...base, coordinateReadId: point.coordinateReadId, args: [[500, 400]] }),
    { code: 'INVALID_PARAMS', message: 'The point is outside the window screenshot.', delivery: 'not-sent' });
  assert.equal((await driver.request('click', { ...base, coordinateReadId: pixel.coordinateReadId, args: [[82, 62]] })).delivery, 'sent-unverified');
  assert.deepEqual(await driver.request('fixturePoint', {}), { x: 41, y: 31 });
  assert.deepEqual(await driver.request('fixtureStats', {}), { pointer: 4, keys: 0 });
  // D157 strip: a display-scale change after capture is no longer re-checked before the click.
});
