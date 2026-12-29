import { cachedSwiftc } from '../bench/swift-cache.mjs';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from './helpers/native-launch.mjs';
import { macDriverReplaySource, recordSemanticSelectionWrite, recordSemanticValueWrite } from './helpers/ggate-replay-source.mjs';
import { replaceOnce } from './helpers/replace-once.mjs';
import { STRICT_TEXT_CONTROL_REFUSAL } from '../plugins/sleight/lib/mac-driver/preserve.mjs';
import { refusalDiagnostic } from '../plugins/sleight/lib/mac-driver/refusal-diagnostics.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { fixture as replayRuntime } from './fixtures/gls2-runtime.mjs';
import { DRIVER_ACTION_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import safariValueFocus from './fixtures/gsfw1-safari-value-focus.json' with { type: 'json' };

test('conditional control-character refusal has a separate notice pin', async () => {
  const source = await readFile(new URL('../plugins/sleight/lib/mac-driver/native/DriverStrictText.swift', import.meta.url), 'utf8');
  const notice = /static let controlRefusal = "([^"]+)"/.exec(source)[1];
  assert.equal(notice, STRICT_TEXT_CONTROL_REFUSAL);
  const baseline = JSON.parse(await readFile(new URL('./fixtures/prompt-default.json', import.meta.url), 'utf8'));
  assert.equal(createHash('sha256').update(notice).digest('hex'), baseline.strictTextControlNotice);
  assert.ok(Buffer.byteLength(notice) <= 200);
});

// Only injected AX, clipboard and input providers run. No native registrar or desktop entry point runs.
const entry = String.raw`
let config = try! DriverJSON.decode(Data(readLine()!.utf8))
func ignoreGref2Trace(_ record: DriverObject) {}
let fixture = config["fixture"] as! DriverObject
var valueTime = 0.0, valueSampleTimes = [Double](), backingSampleTimes = [Double]()
var personTouchedDuringCensus = false
var lateCensusChange: String?
let providers = DriverPersonProviders(sample: {
    // The latch fixture injects the onset only through the post counter
    // reader. The full witness has its own injected sample and mutant.
    let census = config["focusCensus"] as? DriverObject
    let counters: [UInt32: UInt64]? = census?["personTouchesOn"] == nil ? nil : [CGEventType.keyDown.rawValue: 0]
    let frontmost: Int? = config["unknownFrontmost"] as? Bool == true ? nil : lateCensusChange == "frontmost" ? 43 : 42
    return DriverPersonSample(at: 10 + valueTime, quietAge: 10, frontmostPID: frontmost,
        pointerPID: nil, held: lateCensusChange == "witness-hold", counters: counters)
}, now: { 10 + valueTime },
    heldModifiers: { lateCensusChange == "modifier" ? 0x20000 : 0 },
    inputSequence: { lateCensusChange == "epoch" ? 1 : 0 }, hidCounters: {
    let latePerson = config["personAfterFinalSample"] as? Bool == true && valueSampleTimes.count >= 4
    let keyDowns: UInt64 = personTouchedDuringCensus || latePerson ||
        (config["personDuringReadback"] as? Bool == true && valueTime >= 0.150) ? 1 : 0
    return [CGEventType.keyDown.rawValue: keyDowns]
}, assistive: {
    lateCensusChange == "strict" ? DriverAssistiveState(voiceOver: true, switchControl: false, speech: false) : .off
})
let core = DriverCore(fixture: fixture, personProviders: providers, sessionProviders: DriverSessionProviders(
    dictionary: { fixture["session"] as? DriverObject ?? ["kCGSSessionOnConsoleKey": true, "kCGSessionLoginDoneKey": true,
        "CGSSessionScreenIsLocked": false] }, acquireSleep: { 1 }, releaseSleep: { _ in 0 },
    secureInput: { lateCensusChange == "secure-input" }))
if let probe = config["focusProbe"] as? String {
    core.keyboardAncestorAccess = DriverTextAccess(application: { _ in "app" as CFString },
        isElement: { CFGetTypeID($0) == CFStringGetTypeID() }, pid: { _ in 42 }, copy: { node, name, _ in
            let path = node as! String
            switch name {
            case kAXFocusedUIElementAttribute:
                if path == "app" { return "7/0" as CFString }
                if path == "7/0" && probe != "unresolved" { return probe as CFString }
                return nil
            case kAXRoleAttribute: return (path == "7/0" ? "AXWebArea" : "AXTextField") as CFString
            case kAXFocusedAttribute: return kCFBooleanTrue
            default: return nil
            }
        })
}
var nodes = [String: DriverNode](), records = [String: DriverObject](), parents = [String: DriverNode]()
func collect(_ node: DriverNode, _ parent: DriverNode? = nil) {
    nodes[node.path] = node; records[node.path] = node.fake!
    if let parent = parent { parents[node.path] = parent }
    for (i, raw) in (node.fake!["children"] as? [DriverObject] ?? []).enumerated() {
        collect(DriverNode(fake: raw, path: node.path + "/\(i)"), node)
    }
}
let fakeRoot = (fixture["axWindows"] as? [DriverObject])?.first
let rootPath = fakeRoot == nil ? "7" : "7/candidate/0"
collect(DriverNode(fake: fakeRoot ?? (fixture["trees"] as! DriverObject)["7"] as! DriverObject,
                   path: rootPath))
var fieldFocusPhase = 1, censusRows = [String](), sendFieldReads = 0
var censusPassMs = [Double](), censusFlagsMs = [Double]()
func fixtureValueFocusMap(_ source: DriverReadMap) -> DriverReadMap {
    // gint43 (G12.1): the fresh census map gives one row another parent than the earlier read did (a row number, or
    // none at all). The field element the write resolved keeps the earlier read's parent.
    if let reparent = config["censusReparent"] as? DriverObject, let number = driverInteger(reparent["row"]),
       var moved = source.elements[number] {
        moved.parent = driverInteger(reparent["to"]).flatMap { source.elements[$0]?.node }
        return DriverReadMap(id: source.id, processStart: source.processStart, root: source.root,
            elements: source.elements.merging([number: moved]) { _, fresh in fresh }, truncated: source.truncated,
            seeded: source.seeded, subtreesComplete: source.subtreesComplete)
    }
    guard let mode = config["censusMap"] as? String else { return source }
    var map = source
    switch mode {
    case "seeded": map.seeded = true
    case "truncated": map.truncated = true
    case "incomplete": map.subtreesComplete = false
    default:
        // Change just the census row's identity. Preflight sees the real mapped field.
        let target = map.elements[2]!
        let row = DriverElement(number: 2, node: target.node,
            role: mode == "role" ? "AXSearchField" : target.role,
            identifier: target.identifier, label: mode == "label" ? "Different label" : target.label,
            secure: mode == "secure", root: target.root, secondary: target.secondary, focused: target.focused,
            parent: target.parent, subrole: target.subrole)
        map = DriverReadMap(id: map.id, processStart: map.processStart, root: map.root,
            elements: map.elements.merging([2: row]) { _, live in live }, truncated: map.truncated,
            seeded: map.seeded, subtreesComplete: map.subtreesComplete)
    }
    return map
}
if let census = config["focusCensus"] as? DriverObject {
    core.keyboardAncestorAccess = DriverTextAccess(application: { _ in "app" as CFString },
        isElement: { CFGetTypeID($0) == CFStringGetTypeID() }, pid: { _ in 42 }, copy: { node, name, _ in
            let actual = node as! String
            let path = actual.hasPrefix(rootPath) ? "7" + actual.dropFirst(rootPath.count) : actual
            if path == "app" && name == kAXFocusedWindowAttribute {
                return (census["focusedWindow"] as? String ?? rootPath) as CFString
            }
            if name == kAXFocusedUIElementAttribute {
                if path == "7" && lateCensusChange == "window-focus" { return (rootPath + "/0/1") as CFString }
                if path == "7" && lateCensusChange == "window-focus-target" { return (rootPath + "/0/0") as CFString }
                if path == census["relation"] as? String &&
                    (census["relationPhase"] as? Int ?? 1) <= fieldFocusPhase {
                    // gsaf2: a recorded tree names its own paths. The synthetic default is the button 7/0/1, another
                    // element than the field (D51 counts a relation naming the field 7/0/0 as its focus).
                    return (rootPath + (census["relationTo"] as? String ?? "/0/1")) as CFString
                }
                return nil
            }
            if name == kAXFocusedAttribute {
                censusRows.append("\(fieldFocusPhase):\(path)")
                if path == census["unreadable"] as? String { throw DriverFault("AX_UNAVAILABLE", "fixture AXFocused fault") }
                if fieldFocusPhase == 2 && path == census["personTouchesOn"] as? String { personTouchedDuringCensus = true }
                if fieldFocusPhase == 2 && path == census["changeOn"] as? String {
                    lateCensusChange = census["change"] as? String
                }
                if fieldFocusPhase == 2 && path == census["losesFinalFlag"] as? String {
                    sendFieldReads += 1
                    if sendFieldReads == 2 { return kCFBooleanFalse }
                }
                if fieldFocusPhase == 2 && path == census["lostAtSend"] as? String { return kCFBooleanFalse }
                if let flags = census["liveFlags"] as? [String] { return flags.contains(path) ? kCFBooleanTrue : kCFBooleanFalse }
            }
            return records[actual]?[name].map { $0 as CFTypeRef }
        })
}
var pauses = 0
var qualificationTexts = [String]()
var vanished = false
var mutations = [String](), valueReads = 0, valueReadsAfterWrite = 0, guards = 0, clipboardWrites = 0, reservations = 0, settableCalls = 0
var siblingRoleReads = 0
var boardCount = 11, boardItems: [[String: Data]] = [["public.utf8-plain-text": Data("owner".utf8)], ["public.rtf": Data([0,1,255])]]
if let supplied = config["boardItems"] as? [[String: String]] {
    boardItems = supplied.map { $0.mapValues { Data(base64Encoded: $0)! } }
}
let originalBoardItems = boardItems
var boardReleased = false
var boundaryCounts = [String: Int]()
var externalTransitions = 0, lastExternalCount = boardCount
var lastExternalItems = boardItems
func boundary(_ kind: String) throws {
    boundaryCounts[kind, default: 0] += 1
    let label = "\(kind):\(boundaryCounts[kind]!)"
    if config["externalAt"] as? String == label {
        boardCount += 1; boardItems = [["external-version": Data((config["externalBytes"] as? String ?? "U").utf8)]]
        externalTransitions += 1; lastExternalCount = boardCount; lastExternalItems = boardItems
    }
    if config["countOnlyAt"] as? String == label {
        boardCount += 17; externalTransitions += 1; lastExternalCount = boardCount; lastExternalItems = boardItems
    }
    if config["cancelAt"] as? String == label { throw DriverFault("PERSON_TOOK_OVER") }
}
var access = DriverSemanticAccess(attributes: { node, names, request in
    try boundary("attributes")
    if names.contains("AXSheets"), let after = config["sheetAfterSample"] as? Int,
       valueReadsAfterWrite >= after { return ["AXSheets": [["AXRole": "AXSheet"]]] }
    if !mutations.isEmpty, names.contains("AXURL") || names.contains("AXFilename") { backingSampleTimes.append(valueTime) }
    if !mutations.isEmpty, let commit = config["commit"] as? DriverObject,
       let attribute = commit["attribute"] as? String, names.contains(attribute),
       node.path == commit["node"] as? String,
       valueTime >= (commit["at"] as? Double ?? 0) {
        var attrs = records[node.path] ?? [:]
        attrs[attribute] = config["revertCommit"] as? Bool == true && valueTime >= 0.1 ? attrs[attribute] : commit["value"]
        return attrs.filter { names.contains($0.key) }
    }
    if names.contains("AXRole"), node.path.hasPrefix("7/1/"), node.path != "7/1/0" { siblingRoleReads += 1 }
    if config["siblingRoleChanged"] as? Bool == true, node.path == "7/1/1", names.contains("AXRole") { return ["AXRole": "AXStaticText"] }
    if config["replaceBeforeExtraValueSample"] as? Bool == true,
       node.path == "7/0/0" || node.path == rootPath + "/0/0",
       valueReadsAfterWrite >= 2, valueTime >= 0.15 { throw DriverFault("STALE_ELEMENT") }
    if config["secureBeforeSendRecheck"] as? Bool == true, settableCalls == 1, valueReads == 1,
       node.path == "7/0/0", names.contains("AXRole") { records[node.path]?["AXSubrole"] = "AXSecureTextField" }
    if vanished { throw DriverFault("STALE_ELEMENT") }
    if names.contains("AXValue") {
        valueReads += 1
        if !mutations.isEmpty {
            valueReadsAfterWrite += 1; valueSampleTimes.append(valueTime)
            if let samples = config["valueSamples"] as? [Any], valueReadsAfterWrite <= samples.count {
                let sample = samples[valueReadsAfterWrite - 1]
                return sample is NSNull ? [:] : ["AXValue": sample]
            }
        }
        if records[node.path]?["AXSubrole"] as? String == "AXSecureTextField" { fatalError("secure value read") }
        if config["method"] as? String != "setValue" || !mutations.isEmpty,
           let count = config["readbackSize"] as? Int { return ["AXValue": String(repeating: config["readbackCharacter"] as? String ?? "a", count: count)] }
    }
    if names.contains("AXNumberOfCharacters"), let count = config["characterCount"] as? Int { return ["AXNumberOfCharacters": count] }
    if names.contains("AXNumberOfCharacters"), !mutations.isEmpty, config["oversizeAfterWrite"] as? Bool == true { return ["AXNumberOfCharacters": 1_048_577] }
    return (records[node.path] ?? [:]).filter { names.contains($0.key) }
}, isSettable: { node, name, _ in
    try boundary("settable")
    settableCalls += 1
    if config["unsettableAfterFinalSample"] as? Bool == true, valueReadsAfterWrite >= 4 { return false }
    return (records[node.path]?[name == "AXSelectedTextRange" ? "rangeSettable" : name == "AXSelectedText" ? "selectedTextSettable" : "settable"] as? Bool) ?? false
}, set: { node, name, value, _ in
    try boundary("set")
    mutations.append(name)
    if config["safariRedirect"] as? Bool == true, name == "AXValue" {
        let focused = config["focusPath"] as? String ?? "7/0/0"
        records[focused]?["AXValue"] = value
        return
    }
    if config["vanishAfterWrite"] as? Bool == true { vanished = true }
    if config["setFails"] as? Bool == true { throw DriverFault("ACTION_UNCONFIRMED") }
    if config["ignoreWrite"] as? Bool != true {
        if name == "AXSelectedText" {
            let before = records[node.path]!["AXValue"] as! String
            let range = records[node.path]!["AXSelectedTextRange"] as! [Int]
            let inserted = value as! String
            records[node.path]?["AXValue"] = (before as NSString).replacingCharacters(in: NSRange(location: range[0], length: range[1]), with: inserted)
            records[node.path]?["AXSelectedTextRange"] = [range[0] + inserted.utf16.count, 0]
        } else { records[node.path]?[name] = value }
        if config["numericBoolean"] as? Bool == true, let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() {
            records[node.path]?[name] = number.boolValue ? 1 : 0
        }
    }
    if config["secureAfterWrite"] as? Bool == true { records[node.path]?["AXSubrole"] = "AXSecureTextField" }
}, actionNames: { node, _ in
    if config["actionsFail"] as? Bool == true { throw DriverFault("AX_UNAVAILABLE") }
    return records[node.path]?["actions"] as? [String] ?? []
},
secondaryActions: { node, request in
    if config["actionChanged"] as? Bool == true { return [("Show menu", "AXDifferent")] }
    return try node.secondaryActions(request)
}, perform: { node, name, _ in
    mutations.append(name)
    if config["vanishAfterWrite"] as? Bool == true { vanished = true }
    if config["setFails"] as? Bool == true { throw DriverFault("ACTION_UNCONFIRMED") }
}, parent: { node, _ in parents[node.path] }, children: { node, _ in
    if config["childrenFail"] as? Bool == true { throw DriverFault("AX_UNAVAILABLE") }
    if config["largeGroup"] as? Bool == true { throw DriverFault("ACTION_UNSUPPORTED") }
    return nodes.values.filter { parents[$0.path]?.same(node) == true }.sorted { $0.path < $1.path }
}, focused: { _, request in
    fieldFocusPhase = request.inputAdmitted ? 2 : 1
    if let code = config["focusFault"] as? String { throw DriverFault(code, "fixture focus fault") }
    if request.inputAdmitted, let changed = config["focusDuringAdmission"] as? String { return nodes[changed] }
    let path = config["focusPath"] as? String ?? "7/0/0"
    return nodes[path.hasPrefix("7/") ? rootPath + path.dropFirst() : path]
})
if let attrs = config["strictFocus"] as? DriverObject {
    let app = DriverNode(fake: attrs, path: "app")
    access.fieldFocus = { _, request in
        fieldFocusPhase = request.inputAdmitted ? 2 : 1
        return try DriverSemanticAccess.readAppFocus(app, request: request, strict: true)
    }
}
let semantic = DriverSemantic(access: access, qualification: { _, _, path, text in
    qualificationTexts.append(text)
    return config["unqualified"] as? Bool != true && !(config["singleLineOnly"] as? Bool == true && DriverStrictText.hasTextControls(text))
},
    beforeInput: { request, core in
    try boundary("guard")
    guards += 1
    if config["personPause"] as? Bool == true {
        var pause = DriverPersonPause("Paused while the person used the app. Read again.")
        pause.disposition = ["personPaused": true, "delivery": "not-sent", "retry": "read-first"]
        throw pause
    }
    if config["deadlineAfterPaste"] as? Bool == true && mutations.contains("paste") { throw DriverFault("DEADLINE_EXCEEDED", unhealthy: true) }
    if let n = config["guardFailsAt"] as? Int, guards == n { throw DriverFault("PERSON_TOOK_OVER") }
    if config["replaceOnGuard"] as? Int == guards, let map = core.maps["7"], let row = map.elements[2] {
        var fake = row.node.fake!; fake["key"] = "replacement"
        let replacement = DriverElement(number: row.number, node: DriverNode(fake: fake, path: row.node.path),
            role: row.role, identifier: row.identifier, label: row.label, secure: row.secure,
            root: row.root, secondary: row.secondary, parent: row.parent)
        core.maps["7"] = DriverReadMap(id: map.id, processStart: map.processStart, root: map.root,
            elements: map.elements.merging([2: replacement]) { _, new in new })
    }
    if let n = config["secureOnGuard"] as? Int, guards == n { records["7/0/0"]?["AXSubrole"] = "AXSecureTextField" }
    if let n = config["changeValueOnGuard"] as? Int, guards == n { records["7/0/0"]?["AXValue"] = config["changedValue"] }
}, sendUnicode: { request, _, pid, text in
    try boundary("unicode")
    precondition(pid == 42)
    mutations.append("paste")
    if config["pasteNotSent"] as? Bool == true {
        var fault = DriverFault("KEY_FOCUS_UNAVAILABLE")
        fault.disposition = ["delivery": "not-sent", "retry": "safe"]
        throw fault
    }
    if config["clipboardConflict"] as? Bool == true { boardCount += 1; boardItems = [["owner-new": Data([9])]] }
    if config["pasteThrows"] as? Bool == true { throw DriverFault("ACTION_UNCONFIRMED") }
    if config["pasteUnconfirmed"] as? Bool != true {
        let before = records["7/0/0"]!["AXValue"] as! String
        let range = records["7/0/0"]!["AXSelectedTextRange"] as! [Int]

        records["7/0/0"]?["AXValue"] = (before as NSString).replacingCharacters(in: NSRange(location: range[0], length: range[1]), with: text)
        records["7/0/0"]?["AXSelectedTextRange"] = [range[0] + text.utf16.count, 0]
    }
}, valueClock: { valueTime }, valueWait: { valueTime += $0 }, pause: { _ in
    pauses += 1
    if config["settleAtPause"] as? Int == pauses {
        let before = records["7/0/0"]!["AXValue"] as! String
        let range = records["7/0/0"]!["AXSelectedTextRange"] as! [Int]
        let text = (config["args"] as! [Any])[0] as! String
        records["7/0/0"]?["AXValue"] = (before as NSString).replacingCharacters(in: NSRange(location: range[0], length: range[1]), with: text)
        records["7/0/0"]?["AXSelectedTextRange"] = [range[0] + text.utf16.count, 0]
    }
})
let nonce = String(repeating: "a", count: 64)
func request(_ id: Int, _ method: String, _ params: DriverObject) throws -> DriverRequest {
    try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": id,
        "method": method, "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 30000], nonce: nonce, previous: 0)
}
let binding: DriverObject = ["windowId": "7", "processStart": "start"]
let wireParams = config["wireParams"] as? DriverObject
if let id = driverInteger(wireParams?["readId"]) { core.nextRead = id - 1 }
let read = try! core.readTree(binding, request: request(1, "getAXState", binding))
if config["missingValueEpoch"] as? Bool == true { core.maps["7"]?.textInputEpoch = nil }
var params = binding; params["readId"] = read["readId"]; params["args"] = config["args"]!
for (key, value) in config["params"] as? DriverObject ?? [:] { params[key] = value }
let method = config["method"] as! String
let req = try! request(2, method, wireParams ?? params)
if req.maySendInput && config["throughRuntime"] as? Bool != true {
    req.startGatePersonHistory(core.person.startRequestHistory(parentToken: req.personToken as? String))
}
if driverBoolean(params["fillReadback"]) == true || config["watchPerson"] as? Bool == true {
    req.personWatch = try core.person.begin(window: ["windowId": "7", "processStart": "start", "pid": 42])
}
defer { req.personWatch?.finish() }
if let planText = config["unicodePlan"] as? String {
    var chunks = [String](), posts = [Int32](), checkpoints = 0, code: String?
    do {
        try DriverStrictText.postUnicode(req, pid: 42, text: planText, prepare: { supplied in
            chunks = supplied
            if config["prepareFails"] as? Bool == true { throw DriverFault("ACTION_UNCONFIRMED") }
            return supplied.map { _ in { pid in posts.append(pid) } }
        }, checkpoint: {
            checkpoints += 1
            if config["cancelAtPair"] as? Int == checkpoints { throw DriverFault("PERSON_TOOK_OVER") }
        })
    } catch let fault as DriverFault { code = fault.code } catch { code = "UNEXPECTED" }
    let out: DriverObject = ["chunks": chunks, "pids": posts, "checkpoints": checkpoints, "code": code as Any? ?? NSNull()]
    print(String(data: try! JSONSerialization.data(withJSONObject: out), encoding: .utf8)!); exit(0)
}
var out: DriverObject
// Semantic test registration is local to this fixture process.
do {
    let result: DriverObject?
    if method == "click" || method == "doubleClick" || method == "rightClick" { result = try semantic.trySiblingPress(req, core: core) }
    else if config["throughRuntime"] as? Bool == true {
        let runtime = DriverRuntime(core: core, nonce: nonce)
        semantic.register(in: runtime)
        result = try runtime.handle(req)
    } else { result = try semantic.handle(req, core: core) }
    out = ["ok": true, "result": result as Any? ?? NSNull()]
} catch let pause as DriverPersonPause {
    out = ["ok": true, "paused": true, "result": pause.disposition]
} catch let fault as DriverFault {
    out = ["ok": false, "error": fault.json]
} catch { out = ["ok": false, "error": ["code": "UNEXPECTED"]] }
if config["shutdown"] as? Bool == true { semantic.shutdown() }
out["qualificationTexts"] = qualificationTexts
out["pauses"] = pauses
out["mutations"] = mutations; out["valueReads"] = valueReads; out["guards"] = guards
out["valueReadsAfterWrite"] = valueReadsAfterWrite; out["valueSampleTimes"] = valueSampleTimes
out["backingSampleTimes"] = backingSampleTimes
out["siblingRoleReads"] = siblingRoleReads
out["admitted"] = req.inputAdmitted; out["clipboardWrites"] = clipboardWrites
out["clipboardRestored"] = boardItems == originalBoardItems
out["clipboardNewOwner"] = boardItems == [["owner-new": Data([9])]]
out["boundaryCounts"] = boundaryCounts
out["externalTransitions"] = externalTransitions
out["externalVersionsOverwritten"] = boardCount == lastExternalCount && boardItems == lastExternalItems ? 0 : 1
out["inputSends"] = mutations.count
out["censusRows"] = censusRows
out["personTouchedDuringCensus"] = personTouchedDuringCensus
out["lateCensusChange"] = lateCensusChange
out["censusPassMs"] = censusPassMs
out["censusFlagsMs"] = censusFlagsMs
out["released"] = boardReleased; out["reservations"] = reservations
if records["7/0/0"]?["AXSubrole"] as? String != "AXSecureTextField" { out["range"] = records["7/0/0"]?["AXSelectedTextRange"] }
if config["captureFillTrace"] as? Bool == true || config["focusProbe"] != nil || config["focusCensus"] != nil { driverFlushInputDiagnosticsForFixture() }
print(String(data: try! JSONSerialization.data(withJSONObject: out), encoding: .utf8)!)
`;
const frame = { x: 0, y: 0, width: 100, height: 100 };
const node = (AXRole, rest = {}) => ({ AXRole, frame, ...rest });
const makeFixture = () => ({
  apps: [{ id: 'test.fake', name: 'Fixture', pid: 42, processStart: 'start' }],
  windows: [{ windowId: '7', pid: 42, processStart: 'start', app: 'Fixture', title: 'Fixture', bounds: frame,
    onScreen: true, layer: 0, hidden: false }],
  trees: { 7: node('AXWindow', { AXTitle: 'Fixture', AXMinimized: false, AXFullScreen: false, children: [
    node('AXGroup', { children: [node('AXTextField', { AXValue: 'abc old xyz', AXFocused: true, AXEnabled: true, AXSelectedTextRange: [4, 3], settable: true, rangeSettable: true, selectedTextSettable: true }),
      node('AXSecureTextField', { forbidReads: ['AXValue'], settable: true })] }),
    node('AXGroup', { children: [node('AXButton', { AXTitle: 'One', AXEnabled: true, actions: ['AXPress', 'AXShowMenu'], actionDescriptions: { AXShowMenu: 'Show menu' } }),
      node('AXButton', { AXTitle: 'Two', actions: ['AXPress'] })] }),
  ] }) },
});

// Share only the immutable executable. Each case still launches with its
// own fixture, retaining independent state and diagnostic streams.
const native = { skip: process.platform !== 'darwin', timeout: 600000 };
let run, failure, suiteRoot;
after(() => suiteRoot && rm(suiteRoot, { recursive: true, force: true }));
if (!native.skip) before(async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-semantic-')));
  suiteRoot = root;
  const source = join(root, 'semantic.swift'), binary = join(root, 'semantic');
  let composed = recordSemanticSelectionWrite(recordSemanticValueWrite(macDriverReplaySource()));
  // This suite exercises semantic verification around the fake AX store. The gate suite covers dispatch.
  for (const [before, recorded] of [
    ['let effect = Self.gateEffect(action: action)\n                let ticket = try request.requireGateTicket()\n                _ = try DriverGate.post(.ax(fresh.node, effect), ticket) // X3',
      'try access.fixtureAction(fresh.node, action, request)'],
    ['let ticket = try request.requireGateTicket()\n            _ = try DriverGate.post(.ax(element.node, .press), ticket) // X12',
      'try access.fixtureAction(element.node, kAXPressAction, request)'],
    ['let ticket = try request.requireGateTicket()\n                _ = try DriverGate.post(.ax(selectedElement!.node, .setSelectedText(text)), ticket) // X13',
      'try access.fixtureWrite(selectedElement!.node, kAXSelectedTextAttribute, text, request)'],
  ]) composed = replaceOnce(composed, before, recorded);
  const at = composed.lastIndexOf('\ndriverMain()');
  await writeFile(source, composed.slice(0, at) + '\n' + entry);
  const compile = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(root, 'modules'), source, '-o', binary],
    { killSignal: 'SIGKILL', encoding: 'utf8', timeout: 480000, maxBuffer: 65536 });
  assert.equal(compile.status, 0, JSON.stringify({ stderr: compile.stderr, signal: compile.signal, error: compile.error?.code, pid: compile.pid }));
  t.diagnostic(`semanticBinaryBytes=${(await stat(binary)).size}`);
  run = (method, args, options = {}, change = () => {}) => {
    const fixture = makeFixture(); change(fixture);
    const result = spawnSync(binary, [], { input: JSON.stringify({ fixture, method, args, ...options }) + '\n', killSignal: 'SIGKILL', encoding: 'utf8', timeout: 15000 });
    assert.equal(result.status, 0, result.stderr);
    const diagnostics = result.stderr.trim().split('\n').filter(Boolean).map(JSON.parse);
    const fillTrace = diagnostics.filter(row => row.event === 'fill-readback');
    const focusTrace = diagnostics.filter(row => row.event === 'safari-value-focus');
    assert.ok(diagnostics.every(row => (method === 'setValue' && row.event === 'fill-readback') ||
      (method === 'setValue' && ['safari-value-focus', 'safari-value-census'].includes(row.event)) ||
      (options.focusCensus?.change === 'witness-hold' && row.event === 'person-evidence') ||
      (options.throughRuntime && row.event === 'browser-input-window')), result.stderr);
    const row = JSON.parse(result.stdout);
    if (options.captureFillTrace) row.fillTrace = fillTrace;
    if (options.focusProbe || options.focusCensus) row.focusTrace = focusTrace;
    if (options.focusCensus) row.censusTrace = diagnostics.filter(entry => entry.event === 'safari-value-census');
    return row;
  };
  failure = (row, code, attempted = false) => {
    assert.equal(row.ok, false, JSON.stringify(row)); assert.equal(row.error.code, code, JSON.stringify(row));
    assert.equal(row.admitted, attempted);
    assert.equal(row.error.delivery, attempted ? 'unknown' : 'not-sent');
    assert.equal(row.error.retry, attempted ? 'read-first' : 'safe');
  };
}, { timeout: 600000 });

test('semantic actions use retained bindings and injected providers only', native, async t => {
  await t.test('setValue sends string, numeric and boolean values without reading them back', () => {
    for (const value of ['replacement', 4.5, true]) {
      const row = run('setValue', [2, value]);
      assert.equal(row.ok, true); assert.equal(row.result.delivery, 'sent-unverified');
      assert.deepEqual(row.mutations, ['AXValue']); assert.equal(row.valueReads, 0);
      assert.equal(Object.hasOwn(row.result, 'value'), false); assert.equal(row.admitted, true);
    }
  });
  await t.test('setValue reports an AX write error without replaying the write', () => {
    failure(run('setValue', [2, 'v'], { setFails: true }), 'ACTION_UNCONFIRMED', true);
  });
  await t.test('selection and paste reject values above 1 MiB of UTF-8 before any write', () => {
    for (const [method, args] of [['selectText', [2, 'é']], ['paste', ['new']]]) {
      const row = run(method, args, { readbackSize: 524289, readbackCharacter: 'é' });
      failure(row, 'ACTION_UNSUPPORTED'); assert.deepEqual(row.mutations, []); assert.equal(row.clipboardWrites, 0);
    }
  });
  await t.test('secure fields, changed subroles and secure descendants never read a value', () => {
    const cases = [run('setValue', [3, 'v']), run('selectText', [3, 'secret']),
      run('setValue', [2, 'v'], { secureOnGuard: 1 }),
      run('setValue', [2, 'v'], {}, f => { f.trees[7].children[0].AXSubrole = 'AXSecureTextField'; })];
    for (const row of cases) { failure(row, 'SECURE_FIELD'); assert.equal(row.valueReads, 0); assert.deepEqual(row.mutations, []); }
    const after = run('setValue', [2, 'v'], { secureAfterWrite: true });
    assert.equal(after.valueReads, 0); assert.equal(after.valueReadsAfterWrite, 0);
  });
  await t.test('process replacement and person checks precede writes', () => {
    failure(run('setValue', [2, 'v'], { params: { processStart: 'recycled' } }), 'INVALID_PARAMS');
    failure(run('setValue', [2, 'v'], { guardFailsAt: 1 }), 'PERSON_TOOK_OVER');
  });
  await t.test('private person pause survives semantic and sibling adapters without a fallback write', () => {
    for (const [method, args] of [['setValue', [2, 'v']], ['paste', ['v']], ['click', [5]]]) {
      const row = run(method, args, { personPause: true });
      assert.equal(row.paused, true, JSON.stringify(row));
      assert.equal(row.result.personPaused, true); assert.equal(row.result.delivery, 'not-sent');
      assert.equal(row.inputSends, 0); assert.deepEqual(row.mutations, []);
    }
  });
  await t.test('selection finds exact text and verifies UTF-16 selected ranges', () => {
    for (const [selectionType, expected] of [['text', [3, 3]], ['cursor_before', [3, 0]], ['cursor_after', [6, 0]]]) {
      const row = run('selectText', [2, 'cat', { selectionType }], {}, f => { f.trees[7].children[0].children[0].AXValue = '🙂 cat dog'; });
      assert.equal(row.ok, true); assert.deepEqual(row.range, expected); assert.deepEqual(row.result.selectedRange, expected);
      assert.equal(row.result.matchCount, 1);
      assert.deepEqual(row.mutations, ['AXSelectedTextRange']); assert.equal(row.result.delivery, 'sent-verified');
    }
  });
  await t.test('duplicate and overlapping matches require exact adjacent prefix/suffix', () => {
    const change = f => { f.trees[7].children[0].children[0].AXValue = 'one cat two cat'; };
    const ambiguous = run('selectText', [2, 'cat'], {}, change);
    failure(ambiguous, 'AMBIGUOUS_ELEMENT'); assert.equal(ambiguous.error.matchCount, 2);
    const selected = run('selectText', [2, 'cat', { prefix: 'two ', suffix: '' }], {}, change);
    assert.equal(selected.ok, true); assert.deepEqual(selected.range, [12, 3]);
    failure(run('selectText', [2, 'CAT'], {}, change), 'STALE_ELEMENT');
    failure(run('selectText', [2, 'aa'], {}, f => { f.trees[7].children[0].children[0].AXValue = 'aaa'; }), 'AMBIGUOUS_ELEMENT');
    failure(run('selectText', [2, 'cat'], { ignoreWrite: true }, change), 'AMBIGUOUS_ELEMENT');
    failure(run('selectText', [2, 'old', { selectionType: 'cursor_after' }], { ignoreWrite: true }), 'ACTION_UNCONFIRMED', true);
    const literal = run('selectText', [2, 'cat', { prefix: 'a\u0327\u0301 ' }], {},
      f => { f.trees[7].children[0].children[0].AXValue = 'a\u0301\u0327 cat a\u0327\u0301 cat'; });
    assert.equal(literal.ok, true); assert.deepEqual(literal.range, [12, 3]);
  });
  await t.test('secondary actions must still match the retained printed action name', () => {
    const row = run('performSecondaryAction', [5, 'Show menu']);
    assert.equal(row.ok, true); assert.deepEqual(row.mutations, ['AXShowMenu']); assert.equal(row.result.delivery, 'sent-unverified');
    failure(run('performSecondaryAction', [5, 'AXShowMenu']), 'ACTION_UNSUPPORTED');
    failure(run('performSecondaryAction', [5, 'Show menu'], { actionChanged: true }), 'ACTION_UNSUPPORTED');
    failure(run('performSecondaryAction', [5, 'Press']), 'ACTION_UNSUPPORTED');
    failure(run('performSecondaryAction', [3, 'Show menu']), 'SECURE_FIELD');
  });
  await t.test('alternate UI actions cannot bypass the hover transaction', () => {
    for (const action of ['AXShowAlternateUI', 'AXShowDefaultUI']) {
      const row = run('performSecondaryAction', [5, 'Alternate UI'], {}, f => {
        const control = f.trees[7].children[1].children[0];
        control.actions = [action]; control.actionDescriptions = { [action]: 'Alternate UI' };
      });
      failure(row, 'ACTION_UNSUPPORTED'); assert.deepEqual(row.mutations, []);
    }
  });
  await t.test('only a plain left single click on sibling buttons or tabs can use AXPress', () => {
    const row = run('click', [5]); assert.equal(row.ok, true); assert.deepEqual(row.mutations, ['AXPress']);
    assert.equal(row.result.delivery, 'sent-unverified'); assert.equal(row.result.semanticPress, true);
    for (const [method, args] of [['doubleClick', [5]], ['rightClick', [5]], ['click', [5, { clickCount: 2 }]],
      ['click', [5, { mouseButton: 'right' }]], ['click', [[1, 2]]], ['click', [3]]]) {
      const skipped = run(method, args); assert.equal(skipped.result, null); assert.deepEqual(skipped.mutations, []);
    }
    const tab = run('click', [5], {}, f => { for (const n of f.trees[7].children[1].children) n.AXSubrole = 'AXTabButton'; });
    assert.deepEqual(tab.mutations, ['AXPress']);
    const lone = run('click', [5], {}, f => { f.trees[7].children[1].children.pop(); });
    assert.equal(lone.result, null); assert.deepEqual(lone.mutations, []);
    const large = run('click', [5], {}, f => {
      f.trees[7].children[1].children.push(...Array.from({ length: 255 }, () => node('AXButton', { actions: ['AXPress'] })));
    });
    assert.equal(large.result, null); assert.deepEqual(large.mutations, []);
    const foreign = run('click', [5], {}, f => { f.trees[7].children[1].children[1].pid = 99; });
    assert.equal(foreign.result, null); assert.deepEqual(foreign.mutations, []);
    assert.equal(run('click', [5], { guardFailsAt: 1 }).result, null);
  });
  await t.test('sibling press sends once for a 50-button group', () => {
    const row = run('click', [5], {}, f => {
      f.trees[7].children[1].children.push(...Array.from({ length: 48 }, () => node('AXButton', { actions: ['AXPress'] })));
    });
    assert.deepEqual(row.mutations, ['AXPress']);
  });
  await t.test('delivered semantic writes return sent-unverified when their target closes', () => {
    const write = run('setValue', [2, 'v'], { vanishAfterWrite: true });
    assert.equal(write.result.delivery, 'sent-unverified'); assert.equal(write.valueReadsAfterWrite, 0);
    for (const [method, args] of [['performSecondaryAction', [5, 'Show menu']], ['click', [5]], ['paste', ['new']]]) {
      const row = run(method, args, { vanishAfterWrite: true });
      assert.equal(row.ok, true, JSON.stringify(row)); assert.equal(row.result.delivery, 'sent-unverified');
      assert.equal(row.mutations.length, 1);
    }
  });
  await t.test('pre-press AX errors and ineligible groups leave pointer dispatch available', () => {
    for (const option of ['actionsFail', 'childrenFail', 'largeGroup']) {
      const row = run('click', [5], { [option]: true });
      assert.equal(row.ok, true, JSON.stringify(row)); assert.equal(row.result, null); assert.deepEqual(row.mutations, []);
    }
    for (const change of [f => { f.trees[7].children[1].AXRole = 'AXList'; },
      f => { f.trees[7].children[1].children[0].AXEnabled = false; },
      f => { f.trees[7].children[1].children[0].actions = []; }]) {
      const row = run('click', [5], {}, change); assert.equal(row.result, null); assert.deepEqual(row.mutations, []);
    }
    failure(run('click', [5], { setFails: true }), 'ACTION_UNCONFIRMED', true);
  });
  await t.test('strict selected-text insertion sends once without any clipboard access', () => {
    const row = run('paste', ['new']);
    assert.equal(row.ok, true, JSON.stringify(row)); assert.equal(row.result.delivery, 'sent-verified');
    assert.equal(row.result.clipboard, 'untouched'); assert.equal(row.result.textPath, 'ax-selected-text');
    assert.equal(row.result.semantics, 'replace-selection-plain-text');
    assert.deepEqual(row.range, [7, 0]); assert.deepEqual(row.mutations, ['AXSelectedText']);
    assert.equal(row.clipboardWrites, 0); assert.equal(row.reservations, 0);
    assert.equal(Object.hasOwn(row.result, 'text'), false);
  });
  await t.test('Unicode event preparation preserves scalars and every post uses the leased pid', () => {
    for (const [text, lengths] of [['😀'.repeat(17), Array(17).fill(2)], ['e\u0301', [2]], ['AB', [1, 1]]]) {
      const row = run('paste', ['unused'], { unicodePlan: text });
      assert.equal(row.chunks.join(''), text); assert.deepEqual(row.chunks.map(chunk => chunk.length), lengths);
      assert.ok(row.chunks.every(chunk => !/[\uD800-\uDBFF]$/.test(chunk) && !/^[\uDC00-\uDFFF]/.test(chunk)));
      assert.deepEqual(row.pids, lengths.map(() => 42)); assert.equal(row.code, null);
    }
    const oversized = run('paste', ['unused'], { unicodePlan: 'e' + '\u0301'.repeat(69) });
    assert.equal(oversized.code, 'ACTION_UNSUPPORTED'); assert.deepEqual(oversized.pids, []);
    const failed = run('paste', ['unused'], { unicodePlan: 'x'.repeat(70), prepareFails: true });
    assert.deepEqual(failed.pids, []); assert.equal(failed.code, 'ACTION_UNCONFIRMED');
    const stopped = run('paste', ['unused'], { unicodePlan: 'x'.repeat(70), cancelAtPair: 2 });
    assert.deepEqual(stopped.pids, [42]); assert.equal(stopped.code, 'PERSON_TOOK_OVER');
  });
  await t.test('strict Unicode route posts explicit text once to the leased pid', () => {
    for (const text of ['A😀e\u0301', 'plain text']) {
      const row = run('paste', [text], {}, f => { f.trees[7].children[0].children[0].selectedTextSettable = false; });
      assert.equal(row.ok, true, JSON.stringify(row)); assert.equal(row.result.delivery, 'sent-verified');
      assert.equal(row.result.textPath, 'unicode-pid'); assert.equal(row.result.clipboard, 'untouched');
      assert.deepEqual(row.mutations, ['paste']); assert.equal(row.clipboardWrites, 0);
    }
  });
  await t.test('LF, CRLF, Tab and trailing newline insert as selected text or refuse with zero Unicode events', () => {
    for (const text of ['\n', '\r\n', '\t', 'trailing\n', 'form\nsubmit']) {
      const inserted = run('paste', [text]);
      assert.equal(inserted.ok, true, JSON.stringify(inserted));
      assert.deepEqual(inserted.mutations, ['AXSelectedText']);
      assert.ok(inserted.qualificationTexts.every(value => value === text));
      const refused = run('paste', [text], {}, f => { f.trees[7].children[0].children[0].selectedTextSettable = false; });
      failure(refused, 'ACTION_UNSUPPORTED'); assert.deepEqual(refused.mutations, []);
      assert.match(refused.error.message, /Line breaks and tabs/);
      const form = run('paste', [text], { singleLineOnly: true });
      failure(form, 'ACTION_UNSUPPORTED'); assert.deepEqual(form.mutations, []);
    }
  });
  await t.test('selection insertion never splits a surrogate pair or normalizes combining text', () => {
    const change = (range, value) => f => { Object.assign(f.trees[7].children[0].children[0], { AXValue: value, AXSelectedTextRange: range }); };
    const split = run('paste', ['new'], {}, change([1, 0], '😀 old'));
    failure(split, 'ACTION_UNSUPPORTED'); assert.deepEqual(split.mutations, []);
    const full = run('paste', ['e\u0301'], {}, change([0, 2], '😀 old'));
    assert.equal(full.ok, true, JSON.stringify(full)); assert.deepEqual(full.range, [2, 0]);
    assert.equal(full.result.delivery, 'sent-verified'); assert.deepEqual(full.mutations, ['AXSelectedText']);
  });
  await t.test('unqualified targets and rich formats refuse before input with useful advice', () => {
    for (const [args, options] of [[['new'], { unqualified: true }], [['new', { format: 'html' }], {}], [['new', { format: 'md' }], {}]]) {
      const row = run('paste', args, options); failure(row, 'ACTION_UNSUPPORTED');
      assert.match(row.error.message, /Read again/); assert.deepEqual(row.mutations, []); assert.equal(row.clipboardWrites, 0);
    }
    const secure = run('paste', ['new'], { focusPath: '7/0/1' }); failure(secure, 'SECURE_FIELD');
    assert.equal(secure.valueReads, 0);
  });
  await t.test('failed AX insertion never falls back to Unicode or clipboard staging', () => {
    const row = run('paste', ['new'], { setFails: true }); failure(row, 'ACTION_UNCONFIRMED', true);
    assert.deepEqual(row.mutations, ['AXSelectedText']); assert.equal(row.clipboardWrites, 0);
  });
  await t.test('unknown delivery, observation timeout and cancellation are read-first and never replayed', () => {
    for (const option of ['pasteUnconfirmed', 'pasteThrows', 'deadlineAfterPaste']) {
      const row = run('paste', ['new'], { [option]: true, shutdown: true }, f => { f.trees[7].children[0].children[0].selectedTextSettable = false; });
      failure(row, option === 'deadlineAfterPaste' ? 'DEADLINE_EXCEEDED' : 'ACTION_UNCONFIRMED', true);
      assert.deepEqual(row.mutations, ['paste']); assert.equal(row.clipboardWrites, 0); assert.equal(row.reservations, 0);
    }
    const stopped = run('paste', ['new'], { guardFailsAt: 3 }); failure(stopped, 'PERSON_TOOK_OVER');
    assert.deepEqual(stopped.mutations, []); assert.equal(stopped.clipboardWrites, 0);
  });
  await t.test('Unicode observation settles within ten polls without resending input', () => {
    const unicode = f => { f.trees[7].children[0].children[0].selectedTextSettable = false; };
    const settled = run('paste', ['new'], { pasteUnconfirmed: true, settleAtPause: 3 }, unicode);
    assert.equal(settled.ok, true, JSON.stringify(settled));
    assert.equal(settled.result.delivery, 'sent-verified'); assert.equal(settled.pauses, 3);
    assert.deepEqual(settled.mutations, ['paste']);
    const expired = run('paste', ['new'], { pasteUnconfirmed: true }, unicode);
    failure(expired, 'ACTION_UNCONFIRMED', true); assert.equal(expired.pauses, 10);
    assert.deepEqual(expired.mutations, ['paste']);
    const takeover = run('paste', ['new'], { pasteUnconfirmed: true, guardFailsAt: 5 }, unicode);
    failure(takeover, 'PERSON_TOOK_OVER', true); assert.equal(takeover.pauses, 1);
    assert.deepEqual(takeover.mutations, ['paste']);
  });
  await t.test('post-send refusal and person takeover retain unknown delivery without a pre-input subreason', () => {
    const oversized = run('paste', ['new'], { oversizeAfterWrite: true });
    failure(oversized, 'ACTION_UNSUPPORTED', true); assert.equal(Object.hasOwn(oversized.error, 'textInput'), false);
    assert.equal(oversized.error.clipboard, 'untouched'); assert.deepEqual(oversized.mutations, ['AXSelectedText']);
    const stopped = run('paste', ['new'], { guardFailsAt: 4 }); failure(stopped, 'PERSON_TOOK_OVER', true);
    assert.equal(stopped.error.personTookOver, true); assert.deepEqual(stopped.mutations, ['AXSelectedText']);
  });
  await t.test('over-limit and secure values never become an insertion baseline', () => {
    const row = run('paste', ['new'], { characterCount: 1_048_577 }); failure(row, 'ACTION_UNSUPPORTED');
    assert.equal(row.valueReads, 0); assert.deepEqual(row.mutations, []);
    const secure = run('paste', ['new'], { secureOnGuard: 2 }); failure(secure, 'SECURE_FIELD');
    assert.deepEqual(secure.mutations, []);
  });
  await t.test('every clipboard representation is opaque to strict text delivery', () => {
    const bytes = value => Buffer.from(value).toString('base64');
    const originals = [[], [{ text: '' }], [{ 'public.utf8-plain-text': bytes('O'), 'public.rtf': bytes('rich') }, { 'public.png': bytes('image') }],
      [{ 'unknown.lazy': bytes('unreadable') }], [{ 'public.file-url': bytes('file:///fixture') }],
      [{ 'com.apple.pasteboard.promised-file-url': '' }], [{ 'custom.lazy-text': '' }],
      [{ 'org.nspasteboard.ConcealedType': '', text: bytes('secret') }], [{ 'org.nspasteboard.TransientType': '' }],
      [{ text: bytes('T'), 'translated.format': '' }], [{ 'over-budget-provider': bytes('not materialized') }]];
    for (const boardItems of originals) {
      const row = run('paste', ['new'], { boardItems });
      assert.equal(row.ok, true, JSON.stringify(row)); assert.equal(row.clipboardRestored, true);
      assert.equal(row.clipboardWrites, 0); assert.equal(row.reservations, 0);
    }
  });
  await t.test('malformed semantic arguments cannot reach input', () => {
    for (const [method, args] of [['setValue', [2, {}]], ['setValue', [true, 'v']], ['setValue', [2, null]],
      ['selectText', [2, '']], ['selectText', [2, 'old', { selectionType: 'all' }]], ['selectText', [2, 'old', { unknown: 1 }]],
      ['paste', ['new', { format: 'other' }]], ['paste', ['new', { preserve: false }]], ['performSecondaryAction', [5, '']]]) {
      const row = run(method, args); failure(row, 'INVALID_PARAMS'); assert.deepEqual(row.mutations, []); assert.equal(row.clipboardWrites, 0);
    }
  });
});
