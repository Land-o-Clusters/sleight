import { cachedSwiftc } from '../bench/swift-cache.mjs';
// Real RT2 binding and retained-map adapter, with fake inventory and a recording sink.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { batchChild } from './helpers/batch-child.mjs';
import { mkdtempSync, writeFileSync, readFileSync, statSync, mkdirSync, chmodSync, symlinkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { normalizeMacDriverError, formatMacDriverError } from '../plugins/sleight/lib/mac-driver/errors.mjs';
import { clipboardClientReply } from './fixtures/mac-driver-clipboard-client.mjs';
import { fakeInventory, coordinate, changedTargets, coordinateReplayCases } from './fixtures/uc2d-coordinate.mjs';
import { replayCoordinates } from '../bench/replay/coordinate-targets.mjs';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { recordedCoordinates } from './fixtures/glr1c-coordinates.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';

const ancestryDetail = "The target's accessibility tree is incomplete. Try another element from a read or a keyboard route.";

const darwin = process.platform === 'darwin';
const nativeTest = (name, fn) => test(name, { skip: !darwin && 'Swift core fixture needs macOS' }, fn);
let executable;
const fixtureProcess = batchChild(() => executable);
after(() => fixtureProcess.close());

const fixture = String.raw`
import Foundation
import AppKit

enum NSPasteboard {
    struct Board { var changeCount: Int { fatalError("real board adapter forbidden") } }
    static var general: Board { Board() }
}

final class CoreRecordingSink: DriverPointerSink, DriverPointerPrepared {
    var posts = 0, releases = 0, prepares = 0
    var points: [[Double]] = []
    var window: DriverPointerWindow?
    var steps: [DriverPointerStep] = []
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared {
        prepares += 1
        self.steps = steps; self.window = window; return self
    }
    func send(_ index: Int) throws {
        posts += 1; points.append([steps[index].event.point.x, steps[index].event.point.y])
    }
    func release(_ index: Int) throws { releases += 1 }
}

// Native AX calls are replaced only in the coordinate-hit block. This runs
// that production branch with no host AX traffic and a recording event sink.
var coordinateSystemMode = false
var coordinateSystemNode: DriverNode?
var coordinateSystemPID: pid_t = 321
var coordinateSystemStatus: AXError = .success
var coordinateSystemNil = false
var coordinatePIDError: AXError = .success
var coordinateOwnProcess = "other"
var coordinateRealMetadata = false
var coordinateRawBundle = "test.hit.bundle"
var coordinateCacheRoot = ""
var coordinateProcessPath = ""
var coordinateRootKinds: [Bool] = []
var coordinateTimeouts: [Float] = []
var coordinateSystemTrace: [String] = []
func coordinateAXRoot(_ system: Bool) -> AXUIElement {
    coordinateRootKinds.append(system)
    return AXUIElementCreateApplication(321)
}
@discardableResult func coordinateAXTimeout(_ app: AXUIElement, _ value: Float) -> AXError {
    if coordinateBrokenCheck == "timeout-reset" && value == 0 { return .success }
    coordinateTimeouts.append(value); coordinateSystemTrace.append(value == 0 ? "reset" : "timeout")
    return .success
}
func coordinateAXHit(_ app: AXUIElement, _ x: Float, _ y: Float, _ element: inout AXUIElement?) -> AXError {
    coordinateSystemTrace.append("hit")
    element = coordinateSystemNil ? nil : app
    return coordinateSystemStatus
}
func coordinateAXPID(_ element: AXUIElement, _ pid: inout pid_t) -> AXError {
    coordinateSystemTrace.append("pid")
    pid = coordinateBrokenCheck == "system-pid" || coordinateRootKinds.last == false ? 321 : coordinateSystemPID
    return coordinatePIDError
}
func coordinateProcess(_ pid: pid_t) -> (bundle: String, own: String) {
    if coordinateRealMetadata { return DriverPointer.coordinateProcessMetadata(pid) }
    return (DriverPointer.coordinateBundleID(coordinateRawBundle), coordinateOwnProcess)
}

// Batch cases (tests/helpers/batch-child.mjs) end as a fresh process would: every queued diagnostic written and the
// per-process diagnostic caps cleared. Then the case end is marked on both streams.
extension DriverInputDiagnostics {
    func endBatchCase() {
        flushPopupForFixture(); writer.sync {}
        lock.lock(); count = 0; verifyPending = 0; verifyCount = 0; lock.unlock()
        print("\u{1E}SLEIGHT-CASE-END"); fflush(stdout); fputs("\u{1E}SLEIGHT-CASE-END\n", stderr)
    }
}

@main struct CoreFixture {
    static func main() {
        let nonce = String(repeating: "a", count: 64)
        while let line = readLine() {
            defer { DriverInputDiagnostics.shared.endBatchCase() }
            do {
                let input = try DriverJSON.decode(Data(line.utf8))
                let inventory = input["fixture"] as! DriverObject
                let tree = (inventory["trees"] as! DriverObject)["42"] as! DriverObject
                let core = DriverCore(fixture: inventory)
                coordinateBrokenCheck = input["brokenCheck"] as? String ?? ""
                coordinateGeometryBroken = input["brokenGeometry"] as? Bool == true
                coordinateSystemMode = input["systemHit"] as? Bool == true
                coordinateSystemPID = pid_t(input["systemPID"] as? Int ?? 321)
                coordinateSystemStatus = input["systemError"] as? Bool == true ? .cannotComplete : .success
                coordinateSystemNil = input["systemNil"] as? Bool == true
                coordinatePIDError = input["pidError"] as? Bool == true ? .cannotComplete : .success
                coordinateOwnProcess = input["ownProcess"] as? String ?? "other"
                coordinateRealMetadata = input["realProcessMetadata"] as? Bool == true
                coordinateRawBundle = input["rawBundle"] as? String ?? "test.hit.bundle"
                coordinateCacheRoot = input["cacheRoot"] as? String ?? ""
                coordinateProcessPath = input["processPath"] as? String ?? "/outside-cache"
                if input["classifyProcess"] as? Bool == true {
                    let value = DriverPointer.coordinateProcessMetadata(999)
                    print(String(data: try JSONSerialization.data(withJSONObject: ["bundle": value.bundle, "own": value.own]), encoding: .utf8)!)
                    continue
                }
                coordinateRootKinds = []; coordinateTimeouts = []; coordinateSystemTrace = []
                var systemHit = (tree["children"] as! [DriverObject]).first ?? tree; systemHit["AXParent"] = tree
                coordinateSystemNode = DriverNode(fake: systemHit, path: "42/0")
                func request(_ id: Int, _ method: String, _ params: DriverObject) throws -> DriverRequest {
                    try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": id,
                        "method": method, "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000],
                        nonce: nonce, previous: id - 1)
                }
                let binding: DriverObject = ["windowId": "42", "processStart": "fake-start"]
                _ = try core.readTree(binding, request: request(1, "getAXState", binding))
                var params = binding; params["readId"] = 1; params["args"] = input["args"] ?? [1]
                if input["coordinateTest"] as? Bool == true {
                    core.coordinateMaps[1] = core.maps["42"]
                    if input["partialMap"] as? Bool == true { core.coordinateMaps[1]?.truncated = true }
                    params["coordinateReadId"] = 1
                }
                if let overrides = input["params"] as? DriverObject { params.merge(overrides) { _, new in new } }
                if input["evict"] as? Bool == true { core.maps.removeAll() }
                if input["replaceRoot"] as? Bool == true, let map = core.maps["42"] {
                    core.maps["42"] = DriverReadMap(id: map.id, processStart: map.processStart,
                        root: DriverNode(fake: tree, path: "other-root"), elements: map.elements)
                }
                if let status = input["coordinateStatus"] as? String {
                    let node = input["nilHit"] as? Bool == true ? nil : DriverNode(fake: tree, path: "42")
                    var result: DriverObject
                    do { _ = try DriverPointer.checkedCoordinateHit(status == "noValue" ? .noValue : .success, node); result = ["ok": true] }
                    catch let error as DriverPointerFault { result = ["ok": false, "code": error.code] }
                    print(String(data: try JSONSerialization.data(withJSONObject: result), encoding: .utf8)!)
                    continue
                }
                let sink = CoreRecordingSink()
                var personChecks = 0, coordinateChecks = 0
                var output: DriverObject
                do {
                    let action = try request(2, input["method"] as? String ?? "click", params)
                    action.startGatePersonHistory(core.person.startRequestHistory(parentToken: nil))
                    let recorded = input["captureGeometry"] as? DriverObject
                    let geometry: DriverPointerGeometry? = input["withCapture"] as? Bool == true
                        ? DriverPointerGeometry(bounds: recorded.flatMap { driverRect($0["bounds"]) } ?? CGRect(x: -200, y: 100, width: 400, height: 300),
                            pixelWidth: DriverPointer.number(recorded?["pixelWidth"]) ?? 800,
                            pixelHeight: DriverPointer.number(recorded?["pixelHeight"]) ?? 600) : nil
                    let context = try DriverPointer.context(request: action, core: core, geometry: geometry, checkPerson: {
                        let index = personChecks; personChecks += 1
                        if input["personAt"] as? Int == index { throw DriverFault("PERSON_TOOK_OVER") }
                    }, hitTest: coordinateSystemMode ? nil : { _ in
                        coordinateChecks += 1
                        let coordinate = input["coordinateTest"] as? Bool == true
                        let threshold = input["hitAfterCheck"] as? Int ?? 1
                        var hit: DriverObject
                        let changed = (input["hitAfterPosts"] as? Int).map { sink.posts >= $0 } ?? (coordinateChecks > threshold)
                        if changed, let after = input["hitAfter"] as? DriverObject { hit = after }
                        else if let supplied = input["hit"] as? DriverObject { hit = supplied }
                        else if coordinate {
                            hit = (tree["children"] as! [DriverObject])[0]
                            hit["AXParent"] = tree
                        } else {
                            hit = ["AXRole": "AXButton", "AXTitle": "Press", "pid": 321,
                                   "AXParent": ["AXRole": "AXWindow", "pid": 321]]
                        }
                        var parentDepth = 0, ancestor = hit
                        while let parent = ancestor["AXParent"] as? DriverObject, parentDepth < 70 {
                            parentDepth += 1; ancestor = parent
                        }
                        if hit["parentReadFailure"] as? Bool == true { hit.removeValue(forKey: "AXParent") }
                        let path = input["hitPath"] as? String ?? (coordinate ? "42/0" : "42" + String(repeating: "/0", count: parentDepth))
                        let node = DriverNode(fake: hit, path: path)
                        return node
                    }, pixelCheck: { _ in input["pixelsMatch"] as? Bool ?? true })
                    let result: DriverObject
                    if input["coordinateOnce"] as? Bool == true { try context.checkCoordinate?(CGPoint(x: -160, y: 130), {}); result = [:] }
                    else { result = try DriverPointer.perform(method: action.method, args: params["args"] as! [Any], context: context, sink: sink) }
                    output = ["ok": true, "result": result]
                } catch let error as DriverPointerFault { output = ["ok": false, "error": error.json] }
                output["posts"] = sink.posts; output["releases"] = sink.releases
                output["prepares"] = sink.prepares
                output["personChecks"] = personChecks; output["points"] = sink.points
                output["sinkPID"] = sink.window?.pid ?? 0
                if coordinateSystemMode {
                    output["systemRoots"] = coordinateRootKinds; output["timeouts"] = coordinateTimeouts
                    output["systemTrace"] = coordinateSystemTrace
                }
                let data = try JSONSerialization.data(withJSONObject: output, options: [.sortedKeys])
                print(String(decoding: data, as: UTF8.self))
            } catch { fputs("Invalid core fixture input.\n", stderr); exit(65) }
        }
    }
}
`;

before(async () => {
  if (!darwin) return;
  const directory = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-pointer-core-')));
  const main = join(directory, 'PointerCoreFixture.swift');
  executable = join(directory, 'pointer-core-fixture');
  const composed = macDriverSource();
  const at = composed.lastIndexOf('\ndriverMain()');
  assert.notEqual(at, -1);
  // Parent identities and lookup failures are supplied by fixture data.
  // Keep the production parent walk unchanged.
  let body = composed.slice(0, at);
  // Keep the production classifier, regex, canonical-path and lstat checks.
  // Only OS lookup results and the account cache root come from fixture data.
  const metadataStart = body.indexOf('    static func coordinateProcessMetadata(');
  const metadataEnd = body.indexOf('    static let dragActionableRoles', metadataStart);
  let metadata = body.slice(metadataStart, metadataEnd);
  for (const [from, to] of [
    ['NSRunningApplication(processIdentifier: pid)?.bundleIdentifier ?? "none"', 'coordinateRawBundle'],
    ['let path = driverProcessPath(pid), driverProcessInfo(pid)?.uid == getuid()', 'let path = Optional(coordinateProcessPath), getuid() == getuid()'],
    ['String(cString: home) + "/Library/Caches/sleight/turbo-host"', 'coordinateCacheRoot'],
  ]) {
    assert.equal(metadata.split(from).length, 2, from);
    metadata = metadata.replace(from, to);
  }
  body = body.slice(0, metadataStart) + metadata + body.slice(metadataEnd);
  body=body.replace('if fake != nil { return self.pid().map { $0 == pid_t(pid) } ?? true }',
    'if fake != nil { if fake?["belongsFailure"] as? Bool == true { return false }; if fake?["belongsOverride"] as? Bool == true { return true }; return self.pid().map { $0 == pid_t(pid) } ?? true }');
  const hitStart = body.indexOf('        func coordinateHit('), hitEnd = body.indexOf('        var elementWitness', hitStart);
  let nativeHit = body.slice(hitStart, hitEnd)
    .replace('core.inventory.fixture != nil', 'core.inventory.fixture != nil && !coordinateSystemMode')
    .replace('AXUIElementCreateSystemWide()', '(coordinateBrokenCheck == "app-scoped" ? coordinateAXRoot(false) : coordinateAXRoot(true))')
    .replace('AXUIElementCreateApplication(pid_t(pid))', 'coordinateAXRoot(false)')
    .replaceAll('AXUIElementSetMessagingTimeout(', 'coordinateAXTimeout(')
    .replace('AXUIElementCopyElementAtPosition(', 'coordinateAXHit(')
    .replace('element.map(DriverNode.init)', 'element.map { _ in coordinateSystemNode! }')
    .replace('if let element = checked?.ax', 'if let element = element')
    .replace('AXUIElementGetPid(element, &actual)', 'coordinateAXPID(element, &actual)')
    .replace('coordinateProcessMetadata(actual)', 'coordinateProcess(actual)')
    .replace('return DriverNode(element)', 'return checked');
  body = body.slice(0, hitStart) + nativeHit + body.slice(hitEnd);
  const mutations = [
    ['raw.allSatisfy({ allowed.contains($0) })',
      '(coordinateBrokenCheck == "bundle-newline" ? raw.range(of: "^[A-Za-z0-9_.-]+$", options: .regularExpression) != nil : raw.allSatisfy({ allowed.contains($0) }))'],
    ['return raw.utf8.count <= 80 ? raw : String(raw.prefix(77)) + "..."',
      'return coordinateBrokenCheck == "bundle-cap" || raw.utf8.count <= 80 ? raw : String(raw.prefix(77)) + "..."'],
    ['return (bundle, parts[1] == "consent-host" ? "host" : "helper")',
      'return (bundle, coordinateBrokenCheck == "cache-class" ? "other" : parts[1] == "consent-host" ? "host" : "helper")'],
    ['coordinateHit: error.disposition["coordinateHit"] as? [String: Any]',
      'coordinateHit: coordinateBrokenCheck == "core-diagnostic" ? nil : error.disposition["coordinateHit"] as? [String: Any]'],
    ['guard pidStatus == .success else', 'guard coordinateBrokenCheck == "pid-error" || pidStatus == .success else'],
    ['if actual != pid_t(pid) {', 'if coordinateBrokenCheck != "foreign-pid" && actual != pid_t(pid) {'],
    ['error.coordinateHit = ["case": "get-pid-failed", "axError": Int(pidStatus.rawValue)]',
      'if coordinateBrokenCheck != "pid-diagnostic" { error.coordinateHit = ["case": "get-pid-failed", "axError": Int(pidStatus.rawValue)] }'],
    ['error.coordinateHit = ["case": "foreign-pid", "pid": Int(actual), "bundleId": process.bundle, "sleightProcess": process.own]',
      'if coordinateBrokenCheck != "foreign-diagnostic" { error.coordinateHit = ["case": "foreign-pid", "pid": Int(actual), "bundleId": process.bundle, "sleightProcess": process.own] }'],
    ['guard status == .success else { throw fault("AX_UNAVAILABLE", "The coordinate target could not be checked.") }',
      'guard coordinateBrokenCheck == "hit-status" || status == .success else { throw fault("AX_UNAVAILABLE", "The coordinate target could not be checked.") }'],
    ['guard node != nil else { throw fault("AX_UNAVAILABLE", "The coordinate target could not be checked.") }',
      'guard coordinateBrokenCheck == "hit-node" || node != nil else { throw fault("AX_UNAVAILABLE", "The coordinate target could not be checked.") }'],
  ];
  for (const [from, to] of [
    ['let matches = attrs[kAXRoleAttribute] as? String == "AXLink" &&',
      'let matches = (coordinateBrokenCheck == "checkout-role" || attrs[kAXRoleAttribute] as? String == "AXLink") &&'],
    ['address?.utf8.elementsEqual(checkoutURL.utf8) == true',
      '(coordinateBrokenCheck == "checkout-url" || address?.utf8.elementsEqual(checkoutURL.utf8) == true)'],
  ]) {
    assert.equal(body.split(from).length, 2, from);
    body = body.replace(from, to);
  }
  for (const [from, to] of mutations) {
    assert.equal(body.split(from).length, 2, from);
    body = body.replace(from, to);
  }
  writeFileSync(main, body + '\nvar coordinateBrokenCheck = ""; var coordinateGeometryBroken = false\n' + fixture);
  const compile = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-parse-as-library',
    '-module-cache-path', join(directory, 'module-cache'), main, '-o', executable], { killSignal: 'SIGKILL', timeout: 600000, encoding: 'utf8' });
  assert.equal(compile.status, 0, compile.stderr || String(compile.error));
  console.log(`CB1K pointerFixtureBytes=${statSync(executable).size} swiftcExit=${compile.status}`);
});

function run(input = {}) {
  function withPID(node) {
    return { pid: 321, ...node, ...node.AXParent && typeof node.AXParent === 'object' && !Array.isArray(node.AXParent)
      ? { AXParent: withPID(node.AXParent) } : {} };
  }
  if (input.hit) input = { ...input, hit: withPID(input.hit) };
  const result = fixtureProcess.run([], JSON.stringify({ fixture: fakeInventory, ...input }) + '\n', { timeout: 5000 });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  return JSON.parse(result.stdout);
}

function refusal(input, code) {
  const reply = run(input);
  assert.equal(reply.ok, false, JSON.stringify(reply));
  assert.equal(reply.error.code, code, JSON.stringify(reply));
  assert.equal(reply.error.delivery, 'not-sent');
  assert.equal(reply.posts, 0);
  return reply;
}

nativeTest('RT2 adapter resolves an element from a real retained fake read', () => {
  const reply = run();
  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.equal(reply.posts, 2);
  assert.equal(reply.sinkPID, 321);
  assert.deepEqual(reply.points, [[-160, 130], [-160, 130]]);
  assert.equal(reply.result.window.identityVerified, true);
  assert.ok(reply.personChecks >= 3);
});

nativeTest('UC2D the unchanged retained object and state allow one down/up pair', () => {
  const reply = run(coordinate);
  assert.equal(reply.ok, true, JSON.stringify(reply)); assert.equal(reply.posts, 2);
});

for (const [field, value] of [['AXFocused', true], ['AXSelected', true], ['AXValue', 'changed by the previous click']])
  nativeTest(`GLR1C the same text area admits ${field} drift without a pixel capture`, () => {
    const fixture = structuredClone(fakeInventory);
    fixture.trees[42].children[0].AXRole = 'AXTextArea';
    const hit = { ...fixture.trees[42].children[0], [field]: value, AXParent: fixture.trees[42] };
    const reply = run({ ...coordinate, fixture, hit, pixelsMatch: false });
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.equal(reply.posts, 2);
  });

nativeTest('UC2D a focused pointer target resolves uniquely and refuses an ambiguous focus', () => {
  const fixture = structuredClone(fakeInventory); fixture.trees[42].children[0].AXFocused = true;
  const args = { fixture, args: [{ focused: true }] };
  assert.equal(run(args).posts, 2);
  fixture.trees[42].AXFocused = true;
  refusal(args, 'AMBIGUOUS_ELEMENT');
});

nativeTest('RT2 adapter resolves exact id and label selectors', () => {
  for (const target of [{ id: 'press' }, { label: 'Press' }]) assert.equal(run({ args: [target] }).ok, true);
});

nativeTest('RT2 adapter refuses reused process and missing window bindings', () => {
  refusal({ params: { processStart: '999.999' } }, 'INVALID_PARAMS');
  refusal({ params: { windowId: '43' } }, 'WINDOW_NOT_FOUND');
});

nativeTest('RT2 adapter refuses geometry supplied as an input parameter', () => {
  refusal({ params: { geometry: { pixelWidth: 800, pixelHeight: 600 } } }, 'INVALID_PARAMS');
});

nativeTest('RT2 adapter requires trusted capture geometry for coordinate input', () => {
  refusal({ args: [[80, 120]] }, 'CAPTURE_GEOMETRY_REQUIRED');
  const reply = run(coordinate);
  assert.equal(reply.ok, true);
  assert.deepEqual(reply.points, [[-160, 130], [-160, 130]]);
});

nativeTest('RT2 adapter resolves missing elements without posting', () => {
  refusal({ args: [{ id: 'gone' }] }, 'STALE_ELEMENT');
});

nativeTest('RT2 adapter requires the person guard before input', () => {
  const reply = refusal({ personAt: 0 }, 'PERSON_TOOK_OVER');
  assert.equal(reply.error.personTookOver, true);
});

nativeTest('RT2 adapter releases a held button when the person guard changes during spacing', () => {
  const reply = run({ personAt: 1 });
  assert.equal(reply.ok, false);
  assert.equal(reply.error.personTookOver, true);
  assert.equal(reply.error.delivery, 'unknown');
  assert.equal(reply.posts, 1);
  assert.equal(reply.releases, 1);
  assert.equal(reply.error.buttonCleanup, 'released');
});

const pointerActions = target => [
  { method: 'click', args: [target] },
  { method: 'doubleClick', args: [target] },
  { method: 'rightClick', args: [target] },
  { method: 'click', args: [target, { mouseButton: 'right' }] },
  { method: 'click', args: [target, { mouseButton: 'middle' }] },
  { method: 'scroll', args: [target, 'down', { pixels: 10 }] },
  { method: 'drag', args: [target, 1] },
  { method: 'drag', args: [1, target] },
];
function clipboardRefusal(input) {
  const reply = refusal(input, 'ACTION_UNSUPPORTED');
  assert.equal(reply.error.retry, 'safe');
  assert.equal(reply.releases, 0);
  assert.equal(reply.prepares, 0);
}

nativeTest('CB1J every pointer method checks retained menu titles and descriptions without equivalents', () => {
  for (const label of ['Copy', 'Cut']) for (const field of ['AXTitle', 'AXDescription']) {
    const fixture = structuredClone(fakeInventory);
    Object.assign(fixture.trees[42].children[0], { AXRole: 'AXMenuItem', AXTitle: 'Neutral', [field]: label });
    for (const action of pointerActions(1)) clipboardRefusal({ fixture, ...action });
  }
});

nativeTest('CB1J coordinate menu hits and their children check labels for every pointer method', () => {
  for (const label of ['Copy', 'Cut']) for (const field of ['AXTitle', 'AXDescription']) {
    const window = { AXRole: 'AXWindow' };
    const item = { AXRole: 'AXMenuItem', [field]: label, AXParent: window };
    for (const hit of [item, { AXRole: 'AXStaticText', AXTitle: 'Neutral', AXParent: item },
      { AXRole: 'AXStaticText', [field]: label, AXParent: { AXRole: 'AXGroup', AXParent: { AXRole: 'AXMenu', AXParent: window } } }]) {
      for (const action of pointerActions([80, 120])) clipboardRefusal({ hit, withCapture: true, ...action });
    }
  }
});

nativeTest('CB1J non-menu and secure hit ancestry never reads labels', () => {
  const forbidReads = ['AXTitle', 'AXDescription', 'AXValue'];
  for (const hit of [
    { AXRole: 'AXStaticText', forbidReads, AXParent: { AXRole: 'AXWindow', forbidReads } },
    { AXRole: 'AXStaticText', forbidReads, AXParent: { AXRole: 'AXTextField', AXSubrole: 'AXSecureTextField', forbidReads } },
  ]) {
    const reply = run({ hit, withCapture: true, method: 'rightClick', args: [[80, 120]] });
    if (hit.AXParent.AXSubrole === 'AXSecureTextField') {
      assert.equal(reply.error?.code, 'SECURE_FIELD', JSON.stringify(reply));
      assert.equal(reply.posts, 0);
    } else assert.equal(reply.ok, true, JSON.stringify(reply));
  }
});

nativeTest('CB1J menu ancestry exhaustion refuses before preparing any events', () => {
  let hit = { AXRole: 'AXMenu', AXTitle: 'Copy' };
  for (let i = 0; i < 66; i++) hit = { AXRole: 'AXGroup', AXParent: hit };
  ancestryRefusal(hit, 'ACTION_UNSUPPORTED');
});

function ancestryRefusal(hit, code, extra = {}) {
  for (const action of pointerActions([80, 120])) {
    const reply = refusal({ hit, withCapture: true, ...action, ...extra }, code);
    assert.equal(reply.prepares, 0);
    assert.equal(reply.releases, 0);
    if (code === 'ACTION_UNSUPPORTED') {
      assert.equal(reply.error.message, ancestryDetail);
      assert.equal(reply.error.pointerRefusal, 'incomplete-ancestry');
      const normalized = normalizeMacDriverError(reply, { action: true });
      assert.equal(normalized.message, ancestryDetail);
      assert.equal(normalized.delivery, 'not-sent');
      assert.equal(normalized.retry, 'read-first');
      assert.equal(normalized.next, 'none');
      assert.equal(normalized.unhealthy, false);
      const line = formatMacDriverError(reply, { action: true });
      assert.ok(line.includes(ancestryDetail));
      assert.match(line, /delivery=not-sent; retry=read-first;/);
      assert.match(line, /next=none: Do not retry this operation\./);
      assert.doesNotMatch(line, /retry-safe|retry only/);
    }
  }
}

// Native attributes drops per-attribute AXError, even when the batch succeeds.
for (const AXRole of ['AXStaticText', 'AXMenuItem']) {
  nativeTest(`CB1K failed parent read for ${AXRole} refuses before any event`, () => {
    ancestryRefusal({ AXRole, parentReadFailure: true,
      AXParent: { AXRole: 'AXMenuItem', AXTitle: 'Copy' } }, 'ACTION_UNSUPPORTED');
  });
}

for (const AXRole of [null, true, '']) {
  nativeTest(`CB1K unreadable role ${JSON.stringify(AXRole)} cannot hide a menu ancestor`, () => {
    ancestryRefusal({ AXRole, AXParent: { AXRole: 'AXWindow' } }, 'ACTION_UNSUPPORTED');
    ancestryRefusal({ AXRole: 'AXStaticText', AXParent: { AXRole, AXParent: { AXRole: 'AXWindow' } } }, 'ACTION_UNSUPPORTED');
  });
}

for (const pid of [999, null]) {
  nativeTest(`CB1K foreign or unreadable parent PID ${pid} refuses before any event`, () => {
    ancestryRefusal({ AXRole: 'AXStaticText', AXParent: { AXRole: 'AXWindow', pid } }, 'STALE_ELEMENT');
  });
}

nativeTest('CB1K cyclic parent identity refuses before any event', () => {
  ancestryRefusal({ AXRole: 'AXGroup', pid: 321, AXParent: { AXRole: 'AXGroup', pid: 321 } }, 'STALE_ELEMENT', { hitPath: '' });
});

nativeTest('CB1K a secure ancestor cannot allow an already detected menu hit', () => {
  ancestryRefusal({ AXRole: 'AXMenuItem', AXTitle: 'Neutral',
    AXParent: { AXRole: 'AXTextField', AXSubrole: 'AXSecureTextField', forbidReads: ['AXTitle', 'AXDescription', 'AXValue'] } },
  'ACTION_UNSUPPORTED');
});

nativeTest('CB1L missing role refuses with an incomplete-tree recovery', () => {
  ancestryRefusal({ AXParent: { AXRole: 'AXWindow' } }, 'ACTION_UNSUPPORTED');
  ancestryRefusal({ AXRole: 'AXGroup', AXParent: { AXParent: { AXRole: 'AXWindow' } } }, 'ACTION_UNSUPPORTED');
});

nativeTest('CB1L invalid parent type refuses with an incomplete-tree recovery', () => {
  for (const AXParent of [null, true, 'unreadable', []]) {
    ancestryRefusal({ AXRole: 'AXGroup', AXParent }, 'ACTION_UNSUPPORTED');
  }
});

nativeTest('CB1L non-menu walk allows a window at depth 65 and refuses depth 66', () => {
  let hit = { AXRole: 'AXWindow', forbidReads: ['AXTitle', 'AXDescription', 'AXValue'] };
  for (let i = 0; i < 65; i++) hit = { AXRole: 'AXGroup', AXParent: hit };
  const reply = run({ hit, withCapture: true, method: 'click', args: [[80, 120]] });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  ancestryRefusal({ AXRole: 'AXGroup', AXParent: hit }, 'ACTION_UNSUPPORTED');
});

test('CB1O incomplete-tree recovery uses only its typed not-sent refusal', () => {
  const error = { code: 'ACTION_UNSUPPORTED', pointerRefusal: 'incomplete-ancestry', message: 'provider diagnostic', delivery: 'not-sent', retry: 'safe' };
  const normalized = normalizeMacDriverError(error, { action: true });
  assert.equal(normalized.message, ancestryDetail);
  assert.equal(normalized.retry, 'read-first');
  assert.equal(normalized.next, 'none');
  for (const overrides of [{ pointerRefusal: undefined }, { pointerRefusal: 'unknown' }, { code: 'AX_UNAVAILABLE' },
    { delivery: 'unknown' }, { delivery: 'sent-unverified' }]) {
    assert.notEqual(normalizeMacDriverError({ ...error, ...overrides }, { action: true }).message, ancestryDetail);
  }
});

nativeTest('CB1L native ancestry refusal survives the client and reaches the model formatter', async () => {
  for (const action of pointerActions([80, 120])) {
    const native = run({ hit: { AXRole: 'AXGroup' }, withCapture: true, ...action });
    assert.equal(native.ok, false);
    assert.equal(native.error.pointerRefusal, 'incomplete-ancestry');
    assert.equal(native.prepares, 0);
    assert.equal(native.posts, 0);
    assert.equal(native.releases, 0);
    // The registrar supplies the closed-table next value. The wire's safe
    // proves non-delivery; the model formatter supplies stricter recovery.
    const reply = await clipboardClientReply({ ...native, error: { ...native.error, next: DRIVER_CODES[native.error.code].next } }, { method: action.method });
    assert.equal(reply.ok, false);
    assert.equal(reply.error.code, 'ACTION_UNSUPPORTED');
    assert.equal(reply.error.pointerRefusal, 'incomplete-ancestry');
    assert.equal(reply.error.message, ancestryDetail);
    assert.equal(reply.error.delivery, 'not-sent');
    assert.equal(reply.error.retry, 'read-first');
    assert.equal(reply.error.next, 'none');
    assert.match(formatMacDriverError(reply), /Try another element from a read or a keyboard route\./);
  }
});

for (const [name,input] of [['hit-status',{coordinateStatus:'noValue'}],['hit-node',{coordinateStatus:'success',nilHit:true}]])
  nativeTest(`UC2D2 ${name} refuses and detects its own mutation`,()=>{
    assert.deepEqual(run(input),{ok:false,code:'AX_UNAVAILABLE'});
    assert.deepEqual(run({...input,brokenCheck:name}),{ok:true});
  });

for (const [name, extra, code] of [['success', {}, null], ['cover', { systemPID: 999 }, null],
  ['AX failure', { systemError: true }, 'AX_UNAVAILABLE'], ['nil hit', { systemNil: true }, 'AX_UNAVAILABLE']])
  nativeTest(`GLR1C2 system hit restores timeout before ${name} returns and kills reset mutant`, () => {
    const input = { ...coordinate, systemHit: true, ...extra };
    const reply = run(input);
    assert.equal(reply.ok, !code, JSON.stringify(reply));
    if (code) { assert.equal(reply.error.code, code); assert.equal(reply.posts, 0); }
    assert.equal(reply.timeouts.at(-1), 0, JSON.stringify(reply));
    assert.deepEqual(reply.systemTrace.slice(0, 3), ['timeout', 'hit', 'reset']);
    assert.notEqual(run({ ...input, brokenCheck: 'timeout-reset' }).timeouts.at(-1), 0);
  });

// GCP1 source: gkb1d-live/native-haiku-{word-memo,word-brief}-G-r1/
// transcript.jsonl, tree row 29 at line 8 and screenshot notes at lines 13/15.
// Only role, description, disabled/collapsed state, bounds, pixels and click are
// recorded. PIDs, AX object/parent identities and system hit results below are
// controlled counterfactuals. These recordings do not identify the foreign pid
// or establish whether AX returned an own overlay, so no exemption is tested.
const wordRecords = [
  ['word-memo', 'Memo-10dcab3b  -  Compatibility Mode'],
  ['word-brief', 'Brief-99bd6b4c  -  Compatibility Mode'],
];
function wordCoordinate(description, extra = {}) {
  const fixture = structuredClone(fakeInventory), root = fixture.trees[42];
  const bounds = { x: 130, y: 134, width: 1120, height: 720 };
  root.frame = bounds; fixture.windows[0].bounds = bounds;
  root.children = [{ AXRole: 'AXLayoutArea', AXDescription: description, AXEnabled: false,
    AXExpanded: false, pid: 321, frame: bounds }];
  return { fixture, ...coordinate, args: [[300, 167]], systemHit: true,
    captureGeometry: { bounds, pixelWidth: 1120, pixelHeight: 720 }, ...extra };
}
for (const [slot, description] of wordRecords) {
  nativeTest(`GCP1 ${slot} a counterfactual Word-owned hit preserves the coordinate route`, () => {
    const reply = run(wordCoordinate(description));
    assert.equal(reply.ok, true, JSON.stringify(reply)); assert.equal(reply.posts, 2);
    assert.deepEqual(reply.points, [[430, 301], [430, 301]]);
  });
  nativeTest(`GCP1 ${slot} GetPid failure keeps refusing with its AXError and kills guard/diagnostic mutants`, async () => {
    const input = wordCoordinate(description, { pidError: true });
    const reply = refusal(input, 'TARGET_CHANGED');
    const diagnostic = { case: 'get-pid-failed', axError: -25204 };
    assert.deepEqual(reply.error.coordinateHit, diagnostic);
    assert.match(reply.error.message, /case=get-pid-failed axError=-25204/);
    const client = await clipboardClientReply({ ...reply, error: { ...reply.error, next: DRIVER_CODES.TARGET_CHANGED.next } });
    assert.equal(client.error.delivery, 'not-sent'); assert.deepEqual(client.error.coordinateHit, diagnostic);
    assert.ok(formatMacDriverError(client.error).includes('hit=get-pid-failed axError=-25204;'));
    assert.equal(run({ ...input, brokenCheck: 'pid-error' }).posts, 2, 'ignoring the AXError would post');
    assert.notDeepEqual(run({ ...input, brokenCheck: 'pid-diagnostic' }).error.coordinateHit, diagnostic);
  });
}

nativeTest('GCP1B real classifier recognizes the private helper-cache layout and rejects wrong layouts', () => {
  // Layout and modes: direct-browser/host.mjs createPrivateCache/validateBuild;
  // cache suffix: platform/paths.mjs. This is filesystem data, not an AX shape.
  const home = realpathSync(trackTemp(mkdtempSync(join(tmpdir(), 'sleight-gcp1b-cache-'))));
  const cacheRoot = join(home, 'Library/Caches/sleight/turbo-host');
  const key = 'a'.repeat(64), directory = join(cacheRoot, key);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(cacheRoot, 0o700); chmodSync(directory, 0o700);
  for (const [name, own] of [['consent-host', 'host'], ['peer-host', 'helper']]) {
    const processPath = join(directory, name);
    writeFileSync(processPath, '', { mode: 0o700 });
    const input = { classifyProcess: true, cacheRoot, processPath };
    assert.deepEqual(run(input), { bundle: 'test.hit.bundle', own });
    assert.equal(run({ ...input, brokenCheck: 'cache-class' }).own, 'other', 'wrong classification mutant detected');
    chmodSync(processPath, 0o755);
    assert.equal(run(input).own, 'unknown', 'a public binary must not classify as our host');
    chmodSync(processPath, 0o700);
    assert.equal(run({ ...input, cacheRoot: home }).own, 'other', 'a different cache layout must fail');
  }
  const newlineKey = join(cacheRoot, key + '\n');
  mkdirSync(newlineKey, { mode: 0o700 });
  writeFileSync(join(newlineKey, 'consent-host'), '', { mode: 0o700 });
  assert.equal(run({ classifyProcess: true, cacheRoot, processPath: join(newlineKey, 'consent-host') }).own, 'other');
  const linked = join(cacheRoot, 'b'.repeat(64));
  symlinkSync(directory, linked);
  assert.equal(run({ classifyProcess: true, cacheRoot, processPath: join(linked, 'consent-host') }).own, 'other');
  chmodSync(directory, 0o755);
  assert.equal(run({ classifyProcess: true, cacheRoot, processPath: join(directory, 'consent-host') }).own, 'unknown');
  chmodSync(directory, 0o700); chmodSync(cacheRoot, 0o755);
  assert.equal(run({ classifyProcess: true, cacheRoot, processPath: join(directory, 'consent-host') }).own, 'unknown');
});

nativeTest('C2 only a live AXLink with the exact admitted AXURL posts', async t => {
  // E5 Safari handoff T142 rows 7 and 39. Reuse the pointer harness geometry
  // and pid; the link role, title and AXURL come from the recording.
  const recorded = readFileSync(new URL('./fixtures/payment-gate/gcl1-safari-cart.txt', import.meta.url), 'utf8');
  const rows = recordedFixture(recorded).trees['7'];
  const findLink = node => node.AXURL?.endsWith('/checkout/address') ? node : node.children.map(findLink).find(Boolean);
  const link = findLink(rows);
  assert.equal(link.AXRole, 'AXLink');
  const address = link.AXURL;
  const input = (overrides = {}) => {
    const fixture = structuredClone(fakeInventory);
    const frame = fixture.trees[42].children[0].frame;
    fixture.trees[42].children[0] = { ...link, children: [], pid: 321, frame, ...overrides };
    return { fixture, params: { checkoutURL: address } };
  };
  assert.equal(run(input()).posts, 2);
  for (const [variant, brokenCheck] of [
    [input({ AXURL: undefined }), 'checkout-url'],
    [input({ AXURL: address + '2' }), 'checkout-url'],
    [input({ AXRole: 'AXButton' }), 'checkout-role'],
  ]) {
    const refused = refusal(variant, 'TARGET_CHANGED');
    const client = await clipboardClientReply({ ...refused, error: { ...refused.error, next: DRIVER_CODES.TARGET_CHANGED.next } });
    assert.equal(client.error.code, 'TARGET_CHANGED');
    assert.equal(client.error.delivery, 'not-sent');
    assert.equal(run({ ...variant, brokenCheck }).posts, 2, 'mutant sends without the live proof');
    t.diagnostic('killed=' + brokenCheck);
  }
});
