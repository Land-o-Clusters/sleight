import { cachedSwiftc } from '../bench/swift-cache.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { replaceOnce } from './helpers/replace-once.mjs';
import { DRIVER_CODES, MAC_DRIVER_CONTAINER_KEY_NOTICE } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { keyPlan, textPlan } from '../plugins/sleight/lib/mac-driver/keys.mjs';
import { nativeFocusGateTypes, nativeInputTicketSource, unusedFocusLaunchObserver,
  unusedRowWindowObservation } from './helpers/native-input-ticket-source.mjs';

// Only the OS boundary is fake. This entry point never creates NSApplication,
// enumerates real apps, reads the active input source or posts an event.
const harness = String.raw`
import Foundation
import ApplicationServices
import CryptoKit

let driverProtocol = "sleight.driver/1"
final class DriverRequest {
    let id = 1
    var inputTicketOwner: ObjectIdentifier { ObjectIdentifier(self) }
    let params: DriverObject; let method: String
    var operation: String { method }
    init(_ value: DriverObject) { params = value["params"] as? DriverObject ?? [:]; method = value["method"] as? String ?? "" }
    func keys(_ required: Set<String>, optional: Set<String> = []) throws {
        guard required.isSubset(of: Set(params.keys)), Set(params.keys).isSubset(of: required.union(optional)) else { throw DriverFault("INVALID_PARAMS") }
    }
    func check() throws { if expired { throw DriverFault("DEADLINE_EXCEEDED", unhealthy: true) } }
    var remaining: Double { 1 }
    var keyboardResponderCache: DriverKeyboardResponderCache?
    var addressBurst: Bool { control["addressBurst"] as? Bool == true }
    var focusBeliefActive = false
    var stopRequested: Bool { false } // This fixture has no Stop controller.
    var inputAdmitted = false
    func secureInputActive() -> Bool { false }
    func sheetAttached(selecting: Bool = false) -> Bool { false } // This fixture installs no sheet probe (gsafe10 G8.3).
    // gcell1 review round 1 (Astra 6): a case can say an earlier post of the request cleared its ticket.
    func inputTicketPosted() -> Bool { control["ticketPosted"] as? Bool == true }
    func recordWindowSelectionAttempt() { preconditionFailure("This fixture does not select a window") }
    var launchAdmission: (() throws -> Void)?
    func checkRepeatedKeyAdmission() throws { try launchAdmission?(); try personWatch?.admitPIDRoute() }
    func admitInput() throws { inputAdmitted = true }
    func beginPersonUnit() throws { try inputRelease?.beginUnit() }
    func deliveredCharacter(_ text: String) {}
    func recordBrowserPost() {}
    var browserPostReceipt: (count: Int, last: Double)? { nil }
    func checkClipboardAdmission() throws {}
    func checkClipboardStep(after step: Int) throws {}
    // RT32's action event feed is off in this fixture, as in production with no consumer.
    let actionEvent: FakeActionEvent? = nil
    let inputRelease: DriverInputRelease? = nil
    let ownSheet: Int? = nil // D157 deleted the GLS5 F5 own-sheet input grants.
    // GPX2: this planner fixture has no person watch, so strict mode is off.
    let personWatch: FixtureWatch? = nil
    let gatePersonHistory: FixtureHistory? = nil
    func resumePersonInput() throws { preconditionFailure("No person wait in the keyboard planner") }
}
struct FixtureHistory {
    enum Verdict { case takenOver }
    let verdict: Verdict
}
struct FixtureWatch {
    let strictMode = false
    func touch() { preconditionFailure("No person watch in the keyboard planner") }
    func admitPIDRoute() throws {} // The keyboard fixture does not install a PID-route witness.
}
// This planner has no browser fixture. The full address and closed-select
// routes are exercised separately through the real native client.
struct DriverAddressReturn {}
struct FixtureAddressRecording { func didPost(_ receipt: DriverAddressReturn?) {} }
final class DriverRecord {
    static let shared = DriverRecord()
    let address = FixtureAddressRecording()
    func input(request: DriverRequest, map: DriverReadMap?, key: CFTypeRef? = nil, hit: DriverNode? = nil,
               claim: Int? = nil, hitPID: pid_t? = nil) {}
    func beforeAddressReturn(_ key: DriverKeyboardEvent, receiver: CFTypeRef?, bound: DriverBoundWindow,
                             core: DriverCore, request: DriverRequest) -> DriverAddressReturn? { nil }
}
enum DriverClosedSelectKeys {
    func receiver() throws -> DriverKeyboardTarget { switch self {} }
    func beforeKey() throws { switch self {} }
    var sequenceKeyCount: Int? { switch self {} }
    var sequenced: Bool { switch self {} }
    func didPostKey() { switch self {} }
}
// D62 batch A stand-ins for the gate the production keyboard calls (ggconvA). This planner harness injects its own
// event sink, so the keyboard's gate edge stays inactive and none of these is reached at run time.
final class DriverGateTicket {}
final class DriverGateHold {}
enum DriverKeyboardReceiverProof { case unsampled, responder(CFTypeRef, root: CFTypeRef?), appCommand(DriverKeyboardMenuMatch) }
struct KeyStroke { init(keyCode: Int, flags: UInt64, receiver: DriverKeyboardReceiverProof = .unsampled) {} }
struct UnicodeChunk {
    enum Source { case layout, verified(DriverTextSnapshot), strict(DriverTextSnapshot) }
    init(text: String, keyCode: Int = 0, flags: UInt64 = 0, receiver: DriverKeyboardReceiverProof = .unsampled, source: Source = .layout) {}
}
struct ModifierKey {
    enum Edge: String { case flagsChanged, keyDown }
    init(keyCode: Int, mask: UInt64, flags: UInt64, receiver: DriverKeyboardReceiverProof = .unsampled, edge: Edge = .flagsChanged) {}
}
enum Intent {
    case key(KeyStroke), text(UnicodeChunk), modifier(ModifierKey), selectKey(DriverClosedSelectKeys.GateKey)
    case activation(witnessStarted: Double?), restoreFront(ArmedRestore), selectWindow(SelectStep)
    func limitingKeyboardSample(to deadline: Double) -> Intent { self }
}
final class DriverGateKeyboardStroke { init(_ spec: DriverKeyboardEvent) {} }
enum DriverGate {
    static func post(_ intent: Intent, _ ticket: DriverGateTicket, belief: DriverGateBeliefProof? = nil,
                     stroke: DriverGateKeyboardStroke? = nil) throws -> DriverGateHold? {
        throw DriverFault("DRIVER_INTERNAL")
    }
    enum Release { case posted, absent, unconfirmed }
    @discardableResult static func unhold(_ hold: DriverGateHold) throws -> Release { .absent }
    @discardableResult static func unhold(_ stroke: DriverGateKeyboardStroke) throws -> Release { .absent }
    static func abandonActivation(_ hold: DriverGateHold, foreground: DriverGateHoldBank.Process) throws {
        fatalError("Unexpected gated activation discard")
    }
    static func reserveKeyboard(_ plan: [DriverKeyboardEvent], for request: DriverRequest) throws { throw DriverFault("DRIVER_INTERNAL") }
}
enum DriverGateInputPolicy { static func nonPrintingKeyCodes(_ named: [String: Int]) -> Set<Int> { [] } }
extension DriverRequest {
    var deadline: Double { .infinity }
    var walkDeadline: Double? { nil }
    func boundedGateRead(before end: Double) -> DriverRequest {
        preconditionFailure("The keyboard planner has no Safari release registry")
    }
    func requireGateTicket() throws -> DriverGateTicket { throw DriverFault("DRIVER_INTERNAL") }
}
extension DriverClosedSelectKeys {
    struct GateKey { let planned: DriverKeyboardEvent; var isArrow: Bool { false } }
    var pendingGateKey: GateKey? { get { switch self {} } nonmutating set { switch self {} } }
    func prepareGateKey(_ key: String, planned: DriverKeyboardEvent) throws -> (DriverGateTicket, GateKey) { switch self {} }
}
final class FakeActionEvent { func prepare(window: DriverObject) {} }
typealias FakeRoot = DriverNode
struct DriverNode {
    let ax: AXUIElement?
    let fake: DriverObject?
    let path: String
    init(_ ax: AXUIElement) { self.ax = ax; fake = nil; path = "" }
    init(fake: DriverObject = [:], path: String = "7") { self.fake = fake; self.path = path; ax = nil }
    func attributes(_ names: [String], request: DriverRequest, strict: Bool, before deadline: Double?) throws -> DriverObject {
        preconditionFailure("The keyboard fixture has no live AX provider")
    }
}
enum DriverCompoundMenuValidation { static func validate(_ request: DriverRequest, core: DriverCore, number: Int) throws {} }
// Constructor labels match the production delivered-map witness. The defaults
// preserve this stdin dispatch harness's empty map and inert window identity.
struct DriverElement {
    let node: DriverNode; let role: String; let label: String; let secure: Bool; let number: Int
    init(number: Int, node: DriverNode, role: String, identifier: String, label: String,
         secure: Bool, root: FakeRoot, secondary: DriverObject) {
        self.number = number; self.node = node; self.role = role; self.label = label; self.secure = secure
    }
}
struct DriverReadMap {
    let elements: [Int: DriverElement]; let id: Int; let processStart: String; let root: FakeRoot
    let text: String? = "tree"; let truncated: Bool
    let textInputEpoch: (person: UInt64, tap: UInt64?)? = nil
    init(id: Int = 1, processStart: String = "start", root: FakeRoot = FakeRoot(),
         elements: [Int: DriverElement] = [:], truncated: Bool = false) {
        self.id = id; self.processStart = processStart; self.root = root
        self.elements = elements; self.truncated = truncated
    }
}
struct DriverBoundWindow { let window: DriverObject; let root = FakeRoot() }
final class DriverInventory {
    func checkKeyboardLaunchPost(_ request: DriverRequest) throws {} // No launched app in this inert planner.
    func knownProcessStart(_ pid: Int32) -> String? { !changed && pid == 42 ? "start" : nil }
    var changed = false
    var fixture: DriverObject? = [:]
    func checkProcess(_ pid: Int32, start: String) throws {
        guard !changed, pid == 42, start == "start" else { throw DriverFault("IDENTITY_CHANGED") }
    }
    func bound(_ params: DriverObject) throws -> DriverObject {
        if changed || params["windowId"] as? String != "7" || params["processStart"] as? String != "start" { throw DriverFault("IDENTITY_CHANGED") }
        return ["windowId": "7", "processStart": "start", "pid": 42, "identityVerified": true]
    }
}
final class DriverCore {
    let inventory = DriverInventory(); var maps = ["7": DriverReadMap()]
    let textRecovery = DriverTextRecovery()
    var keyboardCompletions: [String: DriverKeyboardCompletion] = [:]
    var keyboardAncestorAccess: DriverTextAccess = .system
    let person = FixturePerson()
    var keyboardBaselineFailures: [Int: String] = [:]
    var keyboardBaselines: [Int: DriverKeyboardBaseline] = [:]
    // The planner-only fixture keeps no read history, so a retained text epoch is never available (GREF2A).
    enum TextEpochRoute: Int { case keyboard = 1, direct }
    func publishedTextEpoch(read: Int?, bound: DriverBoundWindow, request: DriverRequest,
                            route: TextEpochRoute) -> (person: UInt64, tap: UInt64?)? { nil }
    func boundWindow(_ params: DriverObject, request: DriverRequest) throws -> DriverBoundWindow { DriverBoundWindow(window: try inventory.bound(params)) }
    func readTree(_ params: DriverObject, request: DriverRequest) throws -> DriverObject { [:] }
    // The planner-only fixture has no application menu. GKS1 uses the assembled driver.
    // GKS1B's menu match and text-receiver route also run only in the assembled driver.
    func keyboardOpenCommandMatch(_ args: DriverKeyboard.Arguments, layout: [String: DriverKeyboardMapping],
                                  bound: DriverBoundWindow, pid: Int32, request: DriverRequest) throws -> DriverKeyboardMenuMatch? {
        fatalError("Unexpected tagged browser command in the keyboard fixture")
    }
    func keyboardMenuEquivalent(_ args: DriverKeyboard.Arguments, layout: [String: DriverKeyboardMapping],
                                bound: DriverBoundWindow, pid: Int32, request: DriverRequest) throws -> DriverKeyboardMenuMatch? { nil }
    func keyboardTextReceiverFocused(bound: DriverBoundWindow, pid: Int32, request: DriverRequest) -> Bool { false }
    func keyboardAppCommand(_ match: DriverKeyboardMenuMatch, args: DriverKeyboard.Arguments, layout: [String: DriverKeyboardMapping],
                            bound: DriverBoundWindow, pid: Int32, request: DriverRequest) -> () throws -> Void { {} }
    func checkKeyboardCommandWindow(_ bound: DriverBoundWindow, pid: Int32, request: DriverRequest, before deadline: Double? = nil) throws {}
    func browserFocusedWindowChanged(_ id: String, pid: Int, request: DriverRequest) -> Bool { false }
    func keyboardCommandTarget(_ request: DriverRequest, bound: DriverBoundWindow, map: DriverReadMap,
                               pid: Int32, cache: DriverKeyboardResponderCache) throws -> (() throws -> DriverKeyboardTarget)? { nil }
    func ownSheetKeys(_ request: DriverRequest, map: DriverReadMap, keyboardRead: Int?, pid: Int) throws -> (target: DriverKeyboardTarget, check: (DriverKeyboardTarget) throws -> Void) { throw DriverFault("TARGET_CHANGED") }
}
struct DriverKeyboardMenuMatch { let title: String? }
struct FixturePerson {
    func inputSequence() -> UInt64 { 0 }
    func textInputSince(_ epoch: (person: UInt64, tap: UInt64?)?, pid: Int? = nil, drain: Bool) -> Bool? { false }
    func strictMode(_ pid: Int) -> (on: Bool, cause: String?) { (false, nil) }
    func textInputTapCheckpoint() -> UInt64? { nil }
    func textStopSource(_ epoch: (person: UInt64, tap: UInt64?)?, pid: Int, drain: Bool) -> DriverTextInputSource { .quiet }
    func textTapObserved(since checkpoint: UInt64?) -> Bool { false }
    func textInputAffects(_ pid: Int, after checkpoint: UInt64?) -> Bool { false }
}
// This planner-only harness never supplies a target sampler. Refuse if a new
// browser proof path is reached unexpectedly; GBR3 runs that path through the
// assembled production driver and real client in gbr3-keys.test.mjs.
enum DriverBrowserKeys {
    static let textRoles: Set<String> = ["AXTextField", "AXTextArea"]
    static func readWitness(_ map: DriverReadMap, keyboardBaseline: Bool = false) -> DriverReadMap { map }
    static func reference(_ node: DriverNode) -> CFTypeRef { node.path as CFString }
}
struct DriverKeyboardCompletion {
    let token = UUID().uuidString
    let target: CFTypeRef
    let digest: Data
    let sequence: UInt64
    static func hash(_ text: String) -> Data { Array(text.utf16).withUnsafeBytes { Data(SHA256.hash(data: Data($0))) } }
}
final class DriverRuntime {
    let inputRelease = DriverInputRelease()
    var releaseHeldInput: () throws -> Void = {}
    typealias Handler = (DriverRequest, DriverCore) throws -> DriverObject
    var handlers: [String: Handler] = [:]
    func register(method: String, handler: @escaping Handler) { handlers[method] = handler }
    func registerAction(method: String, handler: @escaping Handler,
        afterObservation: ((DriverRequest, DriverCore, DriverObject) throws -> DriverObject)? = nil) { handlers[method] = handler }
}
let core = DriverCore(), runtime = DriverRuntime()
do {
    let bound = DriverBoundWindow(window: ["windowId": "7"])
    for index in [0, 1] {
        core.inventory.fixture = ["axFocusedWindow": index, "axWindows": [DriverObject(), ["key": "other"]]]
        let matches = try core.probeFocusedIsBound(bound, pid: 42, request: DriverRequest([:]))
        precondition(matches == (index == 0))
    }
    core.inventory.fixture = [:]
}
var emitted = [DriverObject](), prepared = 0, attempted = 0, guards = 0
var control: DriverObject = [:]
var expired = false
var activeLayout: [String: DriverKeyboardMapping] = [:]
var layoutSamples = 0, translations = 0
// Synthetic TIS bytes and translator. The live sample changes independently of the planned events.
func sampleLayout() -> CFData {
    layoutSamples += 1
    var bytes = Data(repeating: 0, count: 128)
    if layoutSamples >= 3 {
        if control["profile"] as? String == "bytes" { bytes[127] = 1 }
        if control["profile"] as? String == "unavailable" { bytes = Data() }
    }
    return bytes as CFData
}
func sampleKeyboardType() -> UInt32 {
    layoutSamples >= 3 && control["profile"] as? String == "type" ? 2 : 1
}
let keyboard = DriverKeyboard(layout: {
    if control["profile"] != nil { return try DriverKeyboard.systemLayout() }
    return activeLayout
}, makeEvent: { spec in
    prepared += 1
    if prepared == driverInteger(control["failPrepare"]) { throw DriverKeyboardIssue("EVENT_CREATE_FAILED") }
    return { pid in
        attempted += 1
        if attempted == driverInteger(control["failPost"]) { throw DriverKeyboardIssue("POST_FAILED") }
        // Model the gate's second layout lookup for each down. Its own receiver
        // and person checks run separately in ggate-core and keys-interval.
        if control["profile"] != nil, spec.type == "keyDown" {
            let live = try DriverKeyboard.systemLayout()
            guard DriverKeyboard.clipboardKeyCodes(live).contains(44),
                  live["a"]?.keyCode == 12 else { throw DriverFault("TARGET_CHANGED") }
        }
        var row = spec.json; row["pid"] = Int(pid); emitted.append(row)
    }
}, ladder: { control["strategy"] as? String }, pause: { pauses += 1; if control["expireAfterPause"] as? Bool == true { expired = true } }, beforeInput: { _, _ in
    guards += 1
    if guards == driverInteger(control["expireAtGuard"]) { expired = true }
    let point: String
    if emitted.isEmpty { point = "initial-input" }
    else if emitted.last?["type"] as? String == "flagsChanged", driverInteger(emitted.last?["keyCode"]) == 55 { point = "after-meta-down" }
    else if emitted.last?["type"] as? String == "flagsChanged", driverInteger(emitted.last?["keyCode"]) == 56,
            driverInteger(emitted.last?["flags"]) == 0 { point = "after-shift-up" }
    else { point = "later-input" }
    let takeover = keyboardMutation == "ordinal-guard"
        ? guards == 2 && control["takeoverWhen"] as? String == "after-meta-down"
        : point == control["takeoverWhen"] as? String
    if takeover { throw DriverFault("PERSON_TOOK_OVER") }
    if point == control["identityWhen"] as? String { core.inventory.changed = true }
})
keyboard.register(in: runtime, fault: { $0 })
// Real default pacing, fake layout and event sink. Include event preparation and dispatch in the clock.
let paced = DriverKeyboard(layout: { activeLayout }, makeEvent: { spec in
    { pid in var row = spec.json; row["pid"] = Int(pid); emitted.append(row) }
}, beforeInput: { _, _ in })
var pauses = 0
while let line = readLine() {
    pauses = 0
    do {
        let value = try JSONSerialization.jsonObject(with: Data(line.utf8)) as! DriverObject
        control = value["control"] as? DriverObject ?? [:]
        emitted = []; prepared = 0; attempted = 0; guards = 0; expired = false; core.inventory.changed = false
        if let layout = value["layout"] as? DriverObject {
            activeLayout = [:]
            for (char, raw) in layout {
                let map = raw as! DriverObject
                activeLayout[char] = DriverKeyboardMapping(keyCode: driverInteger(map["keyCode"])!, modifiers: map["modifiers"] as? [String] ?? [])
            }
        }
        let request = DriverRequest(value)
        let result: DriverObject
        let began = ProcessInfo.processInfo.systemUptime
        if control["paced"] as? Bool == true {
            result = try paced.handle(request, core: core)
        } else if control["nativeTransport"] as? Bool == true {
            result = try DriverKeyboard(beforeInput: { _, _ in throw DriverFault("UNEXPECTED_NATIVE_GUARD") }).handle(request, core: core)
        } else { result = try runtime.handlers[request.method]!(request, core) }
        let out: DriverObject = ["ok": true, "sendMs": (ProcessInfo.processInfo.systemUptime - began) * 1000,
                                 "result": result, "events": emitted, "attempted": attempted, "prepared": prepared, "pauses": pauses,
                                 "guards": guards, "samples": layoutSamples, "translations": translations]
        print(String(data: try JSONSerialization.data(withJSONObject: out, options: [.sortedKeys]), encoding: .utf8)!)
    } catch {
        let fault = error as? DriverKeyboardFault
        let out: DriverObject = ["ok": false, "error": fault?.json ?? ["code": (error as? DriverFault)?.code ?? "UNKNOWN"], "events": emitted, "attempted": attempted, "prepared": prepared,
                                 "guards": guards, "samples": layoutSamples, "translations": translations]
        print(String(data: try! JSONSerialization.data(withJSONObject: out, options: [.sortedKeys]), encoding: .utf8)!)
    }
}
`;
const binding = { windowId: '7', processStart: 'start', readId: 1 };
const layout = { a: { keyCode: 12, modifiers: [] }, A: { keyCode: 12, modifiers: ['shift'] }, q: { keyCode: 0, modifiers: [] }, s: { keyCode: 1, modifiers: [] }, g: { keyCode: 5, modifiers: [] }, '+': { keyCode: 24, modifiers: ['shift'] }, '@': { keyCode: 19, modifiers: ['alt'] } };
const request = (method, args, extra = {}) => ({ method, params: { ...binding, args }, layout, ...extra });

test('Swift keyboard dispatch over stdin with fake layout and sink', { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-keyboard-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'keyboard.swift'), binary = join(root, 'keyboard');
  const codes = 'let driverContainerKeyNote = ' + JSON.stringify(MAC_DRIVER_CONTAINER_KEY_NOTICE) + '\n' + 'let keyboardMutation = CommandLine.arguments.dropFirst().first ?? "none"\nlet driverErrorCodes: [String: (next: String, unhealthy: Bool)] = [\n' +
    Object.entries(DRIVER_CODES).map(([code, row]) => `"${code}": ("${row.next}", ${row.unhealthy})`).join(',\n') + '\n]\n';
  const native = new URL('../plugins/sleight/lib/mac-driver/native/', import.meta.url);
  const swift = name => readFile(new URL(name + '.swift', native), 'utf8');
  const protocol = await swift('DriverProtocol');
  const invalidParams = /^    func invalidParams\([\s\S]*?^    \}/m.exec(protocol)?.[0];
  assert.ok(invalidParams, 'production invalid-parameter fault');
  const tree = await swift('DriverTree');
  const same = /^    func same\(_ other: DriverNode\)[\s\S]*?^    \}/m.exec(tree)?.[0];
  const fixtureWindow = /^    private func probeFixtureWindow\([\s\S]*?^    \}/m.exec(tree)?.[0];
  const focused = /^    func probeFocusedIsBound\([\s\S]*?^    \}/m.exec(tree)?.[0];
  assert.ok(same && fixtureWindow && focused, 'production focused-window identity probe');
  const fullKeyboard = await swift('DriverKeyboard');
  const rowEditor = /\nextension DriverKeyboard \{\n    func registeredSemantic\([\s\S]*?\n\}/;
  assert.match(fullKeyboard, rowEditor, 'production Finder row-editor extension');
  let keyboard = fullKeyboard.replace(rowEditor, '');
  keyboard = replaceOnce(keyboard, /guard let source = TISCopyCurrentKeyboardLayoutInputSource[\s\S]*?takeUnretainedValue\(\)/,
    'let data = sampleLayout()');
  keyboard = replaceOnce(keyboard, 'UInt32(LMGetKbdType())', 'sampleKeyboardType()');
  keyboard = replaceOnce(keyboard, /var dead: UInt32 = 0, length = 0, chars = \[UniChar\][\s\S]*?return nil\n            }/,
    `translations += 1
                if carbon == UInt32(cmdKey), code == 44 { return "c" }
                if carbon == 0, code == (keyboardType == 1 && bytes[127] == 0 ? 12 : 13) { return "a" }
                return nil
            }`);
  for (const [from, to] of [
    ['if sent > 0 || uncertain {', 'if sent > 0 || uncertain || keyboardMutation == "release-inherited" && !held.isEmpty {'],
    ['cleanup = []\n            try beforeInput', 'cleanup = keyboardMutation == "release-inherited" ? try Self.releases(pending).map(makeEvent) : []\n            try beforeInput'],
    // gcell1 review round 1 (Astra 6): the keyboard counts only its own keys again.
    ['func keyboardSentNothing(_ sent: Int) -> Bool { sent == 0 && !inputTicketPosted() }',
      'func keyboardSentNothing(_ sent: Int) -> Bool { sent == 0 && (keyboardMutation == "sent-only" || !inputTicketPosted()) }'],
  ]) {
    assert.ok(keyboard.includes(from), `missing mutation anchor: ${from}`);
    keyboard = keyboard.replace(from, to);
  }
  const settle = await swift('DriverSettle');
  const valueStart = settle.indexOf('final class DriverValueObservation {');
  const valueEnd = settle.indexOf('enum DriverSettleNotification', valueStart);
  assert.ok(valueStart >= 0 && valueEnd > valueStart, 'production value-observer source');
  const compound = await swift('DriverCompound');
  // The enum's own closing brace ends the slice; the harness appends it back.
  const boundary = /^enum DriverCompoundBoundary \{[\s\S]*?(?=^\})/m.exec(compound)?.[0];
  const textInputSource = /^enum DriverTextInputSource: Int \{[\s\S]*?^\}/m.exec(await swift('DriverPerson'))?.[0];
  assert.ok(boundary && textInputSource, 'production label normalization and text input source');
  const dependencies = await Promise.all(['DriverOwnPosts', 'DriverStop', 'DriverValues', 'DriverRefusalSites', 'DriverFocusBelief',
    'DriverCompoundBackground', 'DriverAXComparison', 'DriverTextRecovery'].map(swift));
  await writeFile(source, [codes, unusedRowWindowObservation, nativeInputTicketSource(), nativeFocusGateTypes(), unusedFocusLaunchObserver,
    settle.slice(valueStart, valueEnd), boundary + '}', textInputSource, ...dependencies, keyboard, harness,
    `extension DriverNode {\n${same}\n}\nextension DriverCore {\n${fixtureWindow}\n${focused}\n}`,
    `extension DriverRequest {\n${invalidParams}\n}`].join('\n'));
  const compile = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(root, 'modules'), source, '-o', binary], { killSignal: 'SIGKILL', encoding: 'utf8', timeout: 240000, maxBuffer: 65536 });
  assert.equal(compile.status, 0, compile.stderr);
  t.diagnostic(`binaryBytes=${(await stat(binary)).size}`);
  const run = (rows, variant) => {
    const result = spawnSync(binary, variant ? [variant] : [], { input: rows.map(JSON.stringify).join('\n') + '\n', killSignal: 'SIGKILL', encoding: 'utf8', timeout: 10000, maxBuffer: 8 * 1024 * 1024 });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    return result.stdout.trim().split('\n').map(JSON.parse);
  };
  await t.test('address bursts change only the pauses and keep the takeover guard between keys', () => {
    const url = 'http://127.0.0.1:5420/t/smoke-red/shop/';
    const send = control => request('typeText', [url], { control });
    const [normal, fast, stopped, paced, burst] = run([send({}), send({ addressBurst: true }),
      send({ addressBurst: true, takeoverWhen: 'later-input' }), send({ paced: true }), send({ paced: true, addressBurst: true })]);
    assert.equal(normal.pauses, url.length);
    assert.equal(fast.pauses, Math.floor(url.length / 8));
    assert.deepEqual(fast.events, normal.events);
    assert.equal(fast.guards, normal.guards);
    assert.equal(stopped.error.code, 'PERSON_TOOK_OVER');
    assert.ok(stopped.events.length < normal.events.length);
    assert.deepEqual(burst.events, paced.events);
    t.diagnostic(JSON.stringify({ normalMs: paced.sendMs, burstMs: burst.sendMs, guards: fast.guards }));
  });
  await t.test('default pacing keeps every down, up, modifier, grapheme and Return in order', () => {
    const texts = ['http://127.0.0.1:5420/t/smoke-red/shop/', 'aaAA+@@界e\u0301👩🏽‍💻\r\n', 'a'.repeat(64)];
    const steps = texts.flatMap(value => [['typeText', value], ['pressKey', 'Return']]);
    const rows = run(steps.map(([method, arg]) => request(method, [arg], { control: { paced: true } })));
    assert.equal(rows.length, steps.length);
    const map = new Map(Object.entries(layout));
    for (const [i, [method, value]] of steps.entries()) {
      assert.ok(rows[i].ok, JSON.stringify(rows[i].error));
      const expected = (method === 'typeText' ? textPlan : keyPlan)(value, map);
      assert.deepEqual(rows[i].events, expected.map(e => ({ ...e, pid: 42 })));
      if (method === 'typeText')
        assert.equal(rows[i].events.filter(e => e.type === 'keyDown').map(e => e.unicode).join(''), value);
    }
    t.diagnostic('pipe1 paced sendMs ' + JSON.stringify(rows.map(row => +row.sendMs.toFixed(3))));
    const interval = Number(/pause: @escaping .*?Thread\.sleep\(forTimeInterval: ([\d.]+)/.exec(fullKeyboard)?.[1]);
    assert.ok(interval > 0 && interval <= 0.001, 'default typing interval ' + interval);
  });
  for (const text of ['https://example.test/', 'plain text', 'a界e\u0301👩🏽‍💻']) {
    const profile = () => run([request('typeText', [text], { control: { profile: 'stable' } }),
      request('pressKey', ['Return'], { control: { profile: 'stable' } })]);
    await t.test('keeps every layout sample, exact text and one Return for ' + text, () => {
      const [typed, submit] = profile();
      assert.ok(typed.ok && submit.ok, JSON.stringify([typed, submit]));
      const downs = typed.events.filter(e => e.type === 'keyDown');
      assert.equal(downs.map(e => e.unicode).join(''), text);
      assert.equal(typed.events.length, 2 * downs.length);
      assert.ok(typed.events.every(e => e.flags === 0 && e.keyCode !== 36));
      assert.deepEqual(submit.events.map(e => [e.type, e.keyCode, e.flags]), [['keyDown', 36, 0], ['keyUp', 36, 0]]);
      assert.equal(typed.samples, 1 + downs.length);
      assert.equal(submit.samples, typed.samples + 1);
      assert.ok(typed.guards >= typed.events.length);
      t.diagnostic(JSON.stringify({ text, downs: downs.length, guards: typed.guards, samples: submit.samples,
        translations: submit.translations }));
    });
    await t.test('stable layout translates six modifier states only once for ' + text, () => {
      const [, submit] = profile();
      assert.equal(submit.translations, 6 * 128);
    });
  }
  for (const profile of ['bytes', 'type', 'unavailable']) await t.test('layout drift stops the suffix on ' + profile, () => {
    const [row] = run([request('typeText', ['aaa'], { control: { profile } })]);
    assert.equal(row.ok, false);
    assert.equal(row.samples, 3);
    assert.deepEqual(row.events.filter(e => e.type === 'keyDown').map(e => e.unicode), ['a']);
    assert.equal(row.error.retry, 'read-first');
  });
  await t.test('mapped chords, bare modifiers, named keys and ladder match the pure planner', () => {
    for (const chord of ['super+s', 'cmd+shift+g', 'control+alt', 'A', 'q', 'ctrl+Page_Down', 'F12', 'plus', 'alt+at']) {
      for (const strategy of ['flags-changed', 'flags-only', 'key-events']) {
        const [reply] = run([request('pressKey', [chord], { control: { strategy } })]);
        assert.equal(reply.ok, true, JSON.stringify(reply));
        assert.deepEqual(reply.events, keyPlan(chord, new Map(Object.entries(layout)), { strategy }).map(e => ({ ...e, pid: 42 })));
        assert.equal(reply.result.delivery, 'sent-unverified'); assert.equal(reply.result.retry, 'read-first');
      }
    }
  });
  await t.test('text at the caret uses mapped keys and Unicode chunks with no target', () => {
    for (const text of ['aA@', '界'.repeat(31) + '🪄' + '界'.repeat(34), 'a\nq', '']) {
      const [reply] = run([request('typeText', [text])]);
      assert.equal(reply.ok, true, JSON.stringify(reply));
      assert.deepEqual(reply.events, textPlan(text, new Map(Object.entries(layout))).map(e => ({ ...e, pid: 42 })));
      assert.equal(reply.result.delivery, text ? 'sent-unverified' : 'not-sent');
    }
  });
  await t.test('a printable character does not inherit a physical submit key from the layout', () => {
    for (const keyCode of [36, 49, 76]) {
      const [reply] = run([request('typeText', ['x'], { layout: { x: { keyCode, modifiers: [] } } })]);
      assert.equal(reply.ok, true, JSON.stringify(reply));
      assert.deepEqual(reply.events, ['keyDown', 'keyUp'].map(type => ({ type, keyCode: 0, flags: 0, unicode: 'x', pid: 42 })));
    }
  });
  await t.test('native default text refuses C0 controls without preparing a prefix', () => {
    for (const value of ['\t', '\x03', '\x19']) {
      const [reply] = run([request('typeText', ['a' + value + 'q'])]);
      assert.equal(reply.ok, false);
      assert.equal(reply.error.code, 'INVALID_PARAMS');
      assert.equal(reply.prepared, 0);
    }
  });
  await t.test('all arguments validate before preparing an event or accessing the sink', () => {
    const rows = [request('pressKey', ['ctrl+s+a']), request('pressKey', ['s', {}]), request('typeText', [1]), request('typeText', ['a\0b']), request('pressKey', ['constructor']), request('modifiers', [{ keys: ['shift', 'shift'], state: 'down' }]), request('pressKey', ['s'], { control: { strategy: 'all' } })];
    for (const reply of run(rows)) {
      assert.equal(reply.ok, false); assert.equal(reply.error.code, 'INVALID_PARAMS'); assert.equal(reply.attempted, 0); assert.equal(reply.prepared, 0);
    }
  });
  await t.test('changed process and pre-input takeover refuse without delivery', () => {
    const rows = [request('pressKey', ['s'], { params: { ...binding, processStart: 'other', args: ['s'] } }), request('pressKey', ['s'], { control: { takeoverWhen: 'initial-input' } })];
    const replies = run(rows);
    assert.deepEqual(replies.map(r => r.error.code), ['IDENTITY_CHANGED', 'PERSON_TOOK_OVER']);
    for (const reply of replies) { assert.equal(reply.events.length, 0); assert.equal(reply.error.delivery, 'not-sent'); assert.equal(reply.error.retry, 'safe'); }
  });
  await t.test('every event and cleanup release is prepared before the first post', () => {
    const [reply] = run([request('pressKey', ['super+s'], { control: { failPrepare: 3 } })]);
    assert.equal(reply.error.code, 'EVENT_CREATE_FAILED'); assert.equal(reply.attempted, 0); assert.equal(reply.error.delivery, 'not-sent');
  });
  await t.test('mid-chord takeover releases pending modifier and never sends the character', () => {
    const [reply] = run([request('pressKey', ['super+s'], { control: { takeoverWhen: 'after-meta-down' } })]);
    assert.equal(reply.error.code, 'PERSON_TOOK_OVER'); assert.equal(reply.error.delivery, 'sent-unverified');
    assert.deepEqual(reply.events.map(e => [e.type, e.keyCode, e.flags]), [['flagsChanged', 55, 1048576], ['flagsChanged', 55, 0]]);
  });
  await t.test('an uncertain post cleans up key and modifiers without replaying', () => {
    const [reply] = run([request('pressKey', ['super+s'], { control: { failPost: 2 } })]);
    assert.equal(reply.error.delivery, 'unknown'); assert.equal(reply.error.retry, 'read-first');
    assert.deepEqual(reply.events.map(e => [e.type, e.keyCode]), [['flagsChanged', 55], ['keyUp', 1], ['flagsChanged', 55]]);
  });
  await t.test('held modifiers persist only for the exact binding and release explicitly', () => {
    const replies = run([request('modifiers', [{ keys: ['shift'], state: 'down' }]), request('pressKey', ['s']), request('modifiers', [{ keys: ['shift'], state: 'up' }])]);
    assert.deepEqual(replies[0].events.map(e => [e.keyCode, e.flags]), [[56, 131072]]);
    assert.deepEqual(replies[1].events.map(e => [e.type, e.keyCode, e.flags]), [['keyDown', 1, 131072], ['keyUp', 1, 131072]]);
    assert.deepEqual(replies[2].events.map(e => [e.keyCode, e.flags]), [[56, 0]]);
  });
  await t.test('held state refuses text and a different window without sending', () => {
    const replies = run([request('modifiers', [{ keys: ['meta'], state: 'down' }]), request('typeText', ['a']), request('pressKey', ['s'], { params: { ...binding, windowId: '8', args: ['s'] } }), request('modifiers', [{ keys: ['meta'], state: 'up' }])]);
    assert.equal(replies[1].error.code, 'MODIFIERS_HELD'); assert.equal(replies[2].error.code, 'IDENTITY_CHANGED');
    assert.equal(replies[1].events.length, 0); assert.equal(replies[2].events.length, 0); assert.equal(replies[3].ok, true);
  });
  await t.test('a pre-input takeover preserves modifiers held by an earlier call', () => {
    const replies = run([request('modifiers', [{ keys: ['shift'], state: 'down' }]), request('pressKey', ['s'], { control: { takeoverWhen: 'initial-input' } }), request('pressKey', ['s']), request('modifiers', [{ keys: ['shift'], state: 'up' }])]);
    assert.equal(replies[1].error.code, 'PERSON_TOOK_OVER');
    assert.deepEqual(replies[1].events, []);
    assert.equal(replies[1].error.delivery, 'not-sent');
    assert.deepEqual(replies[2].events.map(e => e.flags), [131072, 131072]);
    assert.deepEqual(replies[3].events.map(e => e.flags), [0]);
  });
  await t.test('mid-chord cleanup releases only this call downs and preserves earlier modifier flags', () => {
    const replies = run([request('modifiers', [{ keys: ['shift'], state: 'down' }]),
      request('pressKey', ['super+s'], { control: { takeoverWhen: 'after-meta-down' } }), request('pressKey', ['s'])]);
    assert.deepEqual(replies[1].events.map(e => [e.type, e.keyCode, e.flags]),
      [['flagsChanged', 55, 1179648], ['flagsChanged', 55, 131072]]);
    assert.deepEqual(replies[2].events.map(e => e.flags), [131072, 131072]);
  });
  await t.test('an explicit earlier hold release remains released if a person interrupts after its key up', () => {
    const replies = run([request('modifiers', [{ keys: ['shift'], state: 'down' }]),
      request('modifiers', [{ keys: ['shift'], state: 'up' }], { control: { takeoverWhen: 'after-shift-up' } }), request('pressKey', ['s'])]);
    assert.equal(replies[1].error.code, 'PERSON_TOOK_OVER');
    assert.deepEqual(replies[1].events.map(e => [e.keyCode, e.flags]), [[56, 0]]);
    assert.deepEqual(replies[2].events.map(e => e.flags), [0, 0]);
  });
  await t.test('a failed cleanup is unknown and does not strand later calls in held state', () => {
    const replies = run([request('pressKey', ['super+s'], { control: { takeoverWhen: 'after-meta-down', failPost: 2 } }), request('pressKey', ['s'])]);
    assert.equal(replies[0].error.cleanupComplete, false); assert.equal(replies[0].error.delivery, 'unknown');
    assert.deepEqual(replies[1].events.map(e => e.flags), [0, 0]);
  });
  await t.test('repeated holds are idempotent and a bare pulse preserves an existing hold', () => {
    const replies = run([request('modifiers', [{ keys: ['shift'], state: 'down' }]), request('modifiers', [{ keys: ['shift'], state: 'down' }]), request('pressKey', ['shift']), request('modifiers', [{ keys: ['shift'], state: 'up' }])]);
    assert.equal(replies[1].events.length, 0); assert.equal(replies[1].result.delivery, 'not-sent');
    assert.equal(replies[2].events.length, 0); assert.deepEqual(replies[3].events.map(e => e.flags), [0]);
  });
  await t.test('a deadline expiring inside the guard stops before the next post', () => {
    const [reply] = run([request('pressKey', ['super+s'], { control: { expireAtGuard: 1 } })]);
    assert.equal(reply.error.code, 'DEADLINE_EXCEEDED'); assert.equal(reply.error.unhealthy, true);
    assert.equal(reply.error.delivery, 'not-sent'); assert.equal(reply.events.length, 0);
  });
  // gcell1 review round 1 (Astra 6): no key went out, but an earlier post of the request (a focus write or an
  // activation) cleared its ticket, so the refusal is maybe-sent.
  await t.test('a refusal before the first key after another post of the request is maybe-sent', () => {
    const [reply] = run([request('pressKey', ['super+s'], { control: { expireAtGuard: 1, ticketPosted: true } })]);
    assert.equal(reply.error.code, 'DEADLINE_EXCEEDED'); assert.equal(reply.events.length, 0);
    assert.equal(reply.error.delivery, 'sent-unverified'); assert.equal(reply.error.retry, 'read-first');
    const [broken] = run([request('pressKey', ['super+s'], { control: { expireAtGuard: 1, ticketPosted: true } })], 'sent-only');
    assert.equal(broken.error.delivery, 'not-sent', 'the sent-only mutant is caught');
  });
  await t.test('expiry during final text pacing retains partial-delivery disposition', () => {
    const [reply] = run([request('typeText', ['a'], { control: { expireAfterPause: true } })]);
    assert.equal(reply.ok, false); assert.equal(reply.error.code, 'DEADLINE_EXCEEDED');
    assert.equal(reply.error.delivery, 'sent-unverified'); assert.equal(reply.error.retry, 'read-first');
    assert.deepEqual(reply.events.map(e => e.type), ['keyDown', 'keyUp']);
  });
  await t.test('a fixture cannot reach the native layout or posting adapters', () => {
    const [reply] = run([request('pressKey', ['s'], { control: { nativeTransport: true } })]);
    assert.equal(reply.error.code, 'KEYBOARD_FIXTURE_REQUIRES_FAKE');
    assert.equal(reply.error.delivery, 'not-sent'); assert.equal(reply.attempted, 0);
  });
  await t.test('each request uses a fresh layout snapshot', () => {
    const replies = run([request('pressKey', ['a']), request('pressKey', ['a'], { layout: { a: { keyCode: 0, modifiers: [] } } })]);
    assert.deepEqual(replies.map(r => r.events[0].keyCode), [12, 0]);
  });
  await t.test('broken variant detected: cleanup releases an earlier call modifier during person refusal', () => {
    const replies = run([request('modifiers', [{ keys: ['shift'], state: 'down' }]),
      request('pressKey', ['s'], { control: { takeoverWhen: 'initial-input' } })], 'release-inherited');
    assert.notDeepEqual(replies[1].events, []);
    assert.equal(replies[1].events[0].keyCode, 56);
  });
  await t.test('broken variant detected: ordinal guard fires before the named modifier-down boundary', () => {
    const [reply] = run([request('pressKey', ['super+s'], { control: { takeoverWhen: 'after-meta-down' } })], 'ordinal-guard');
    assert.notDeepEqual(reply.events.map(e => [e.type, e.keyCode, e.flags]),
      [['flagsChanged', 55, 1048576], ['flagsChanged', 55, 0]]);
    assert.equal(reply.error.delivery, 'not-sent');
  });
  await t.test('PID identity change during a chord stops before the next post', () => {
    const [reply] = run([request('pressKey', ['super+s'], { control: { identityWhen: 'after-meta-down' } })]);
    assert.equal(reply.error.code, 'IDENTITY_CHANGED'); assert.equal(reply.error.retry, 'read-first');
    assert.equal(reply.events.length, 1); // Never release into a reused PID.
  });
});
