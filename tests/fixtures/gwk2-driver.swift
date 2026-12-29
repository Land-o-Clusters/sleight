// Inert OS replies over recorded Word shapes. Only the sink and AX providers
// are replaced; requests use the production runtime, pointer and key paths.
let data = try DriverJSON.decode(Data(readLine()!.utf8))
var sequence: UInt64 = 0
var personProviders = DriverPersonProviders.fixture
personProviders.inputSequence = { sequence }
let core = DriverCore(fixture: data, personProviders: personProviders)
let runtime = DriverRuntime(core: core, nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!)
let setup = data["control"] as! DriverObject
var records = [String: DriverObject](), parents = [String: String](), children = [String: [String]]()
func collect(_ node: DriverObject, _ path: String, _ parent: String? = nil) {
    records[path] = node; parents[path] = parent
    children[path] = (node["children"] as? [DriverObject] ?? []).indices.map { path + "/\($0)" }
    for (i, child) in (node["children"] as? [DriverObject] ?? []).enumerated() { collect(child, path + "/\(i)", path) }
}
collect((data["trees"] as! DriverObject)["7"] as! DriverObject, "7")
var sampleCount = 0
var responder = setup["before"] as? String
let clickedPath = setup["clicked"] as! String
var control = DriverObject(), events = [DriverObject](), pointerPosts = 0, hitTests = 0
var activeMethod = "", secureInput = false, active = false
var gkw3ClockOffset = 0.0, gkw3Refusals = [String]()
func gkw3Now() -> Double { ProcessInfo.processInfo.systemUptime + gkw3ClockOffset }
var reads = [String: Int](), ancestorReads = [String: Int](), censusNodes = Set<String>()
func apply(_ patch: DriverObject) {
    for key in ["hit", "hitAgain", "hitPatch", "afterSample", "sampleAt", "twice", "sheet", "otherWindow", "parentFailure", "childrenFailure", "childrenAbsent", "nameFailure", "noIdentifier", "censusCopySeconds"] {
        if let value = patch[key] { control[key] = value }
    }
    if let path = patch["responder"] as? String { responder = path }
    if patch["person"] as? Bool == true { sequence += 1 }
    if let secure = patch["secureInput"] as? Bool { secureInput = secure }
    for (path, values) in patch["patches"] as? [String: DriverObject] ?? [:] {
        for (name, value) in values { records[path]?[name] = value }
    }
    for (path, value) in patch["parents"] as? [String: String] ?? [:] { parents[path] = value }
    for (path, value) in patch["children"] as? [String: [String]] ?? [:] { children[path] = value }
    if let old = patch["rebuild"] as? String {
        let new = old + "-rebuilt"
        records[new] = records[old]; parents[new] = parents[old]; children[new] = children[old]
        if let position = patch["rebuiltPosition"] { records[new]?["fixturePosition"] = position }
        for path in children[old] ?? [] { parents[path] = new }
        responder = new
    }
}
let access = DriverTextAccess(application: { _ in "app" as CFString },
    isElement: { CFGetTypeID($0) == CFStringGetTypeID() }, pid: { _ in 42 }, copy: { raw, name, _ in
        DriverGuardPhases.axCopy() // Inert stand-in for one system AX copy.
        let path = raw as! String
        reads[name, default: 0] += 1
        if activeMethod == "click" && pointerPosts == 0 && setup["missingBefore"] as? Bool == true && name == kAXFocusedUIElementAttribute { throw DriverFault("AX_UNAVAILABLE") }
        if name == kAXFocusedWindowAttribute { return (control["otherWindow"] as? Bool == true ? "other" : "7") as CFString }
        if name == kAXFocusedUIElementAttribute {
            if path == "7", let conflict = control["windowFocus"] as? String { return conflict as CFString }
            return responder.map { $0 as CFString }
        }
        if name == kAXFocusedAttribute { return path == responder ? kCFBooleanTrue : kCFBooleanFalse }
        if name == "AXSheets" { return (control["sheet"] as? Bool == true ? ["sheet"] : []) as CFArray }
        if name == "AXWindowNumber" { return nil } // Not exposed by these recordings.
        if name == kAXParentAttribute {
            if control["parentFailure"] as? String == path { throw DriverFault("AX_UNAVAILABLE") }
            return parents[path].map { $0 as CFString }
        }
        if name == kAXChildrenAttribute {
            if control["childrenFailure"] as? String == path { throw DriverFault("AX_UNAVAILABLE") }
            if control["childrenAbsent"] as? String == path { return nil }
            return (children[path] ?? []) as CFArray
        }
        if name == kAXPositionAttribute {
            let xy = records[path]?["fixturePosition"] as? [Double] ?? [0, 0]
            var p = CGPoint(x: xy[0], y: xy[1]); return AXValueCreate(.cgPoint, &p)
        }
        if name == kAXSizeAttribute { var s = CGSize(width: 100, height: 100); return AXValueCreate(.cgSize, &s) }
        if control["noIdentifier"] as? Bool == true && name == kAXIdentifierAttribute { return nil }
        if control["nameFailure"] as? String == path && name == kAXHelpAttribute { throw DriverFault("AX_UNAVAILABLE") }
        return records[path]?[name].map { $0 as CFTypeRef }
    }, settable: { raw, _, _ in records[raw as! String]?["settable"] as? Bool == true })
var censusAccess = access
censusAccess.copy = { node, name, budget in
    // Deterministic elapsed AX IPC for deadline tests, with no sleeping or IPC.
    gkw3ClockOffset += control["censusCopySeconds"] as? Double ?? 0
    ancestorReads[name, default: 0] += 1
    if name == kAXRoleAttribute { censusNodes.insert(node as! String) }
    return try access.copy(node, name, budget)
}
core.keyboardAncestorAccess = censusAccess
core.keyboardTargetSnapshot = { pid, id, budget, _ in
    try DriverKeyboardTarget.baseline(pid, windowID: id, budget: budget, root: "7" as CFString, access: access)
}
let focus = DriverFocusBelief(providers: DriverFocusProviders(heldModifiers: { 0 },
    snapshot: { _ in DriverFocusSnapshot(pid: 1, processStart: "owner", window: nil) }, belief: { _, _ in active },
    makeEvent: { state in { _ in active = state } }, now: { ProcessInfo.processInfo.systemUptime }, pause: { _ in },
    restore: { _, _, _ in false }, frontmost: { DriverFocusSnapshot(pid: 1, processStart: "owner", window: nil) }, personInputSince: { _ in sequence > 0 }))
let keys = DriverKeyboard(layout: { [:] }, makeEvent: { event in { pid in
    var row = event.json; row["pid"] = Int(pid); events.append(row)
    if events.count == 1, let after = control["afterPost"] as? DriverObject { apply(after) }
} }, pause: {}, focus: focus, targetSnapshot: { pid, id, budget, _, identity in
    sampleCount += 1
    if sampleCount == (control["sampleAt"] as? Int ?? -1), let patch = control["afterSample"] as? DriverObject { apply(patch) }
    return try DriverKeyboardTarget.sample(pid, windowID: id, budget: budget, root: "7" as CFString, access: access, identity: identity)
}, beforeInput: { request, core in try core.checkPersonBeforeInput(request) })

struct GKW2Prepared: DriverPointerPrepared {
    let steps: [DriverPointerStep]
    func send(_ index: Int) throws {
        pointerPosts += 1
        if steps[index].event.type == .leftMouseUp {
            responder = setup["focusAfter"] as? String
            if let patch = setup["onClick"] as? DriverObject { apply(patch) }
        }
    }
    func release(_ index: Int) throws {}
}
struct GKW2Sink: DriverPointerSink {
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared { GKW2Prepared(steps: steps) }
}
func hit(_ forcedPath: String? = nil) -> DriverNode? {
    hitTests += 1
    if hitTests == 2, let patch = control["hitPatch"] as? DriverObject { apply(patch) }
    let path = forcedPath ?? (hitTests > 1 ? control["hitAgain"] as? String : nil) ?? (control["hit"] as? String) ?? (pointerPosts == 0 ? (setup["hit"] as? String ?? clickedPath) : (setup["postHit"] as? String ?? clickedPath))
    if path == "nil" { return nil }
    guard records[path] != nil else { return nil }
    var chain = [path], current = path
    while let parent = parents[current], chain.count < 66 {
        if chain.contains(parent) { break }
        chain.append(parent); current = parent
    }
    var built: DriverObject?
    for item in chain.reversed() {
        var value = records[item]!
        if let parent = built { value[kAXParentAttribute] = parent; value["fixtureParentPath"] = parents[item] }
        built = value
    }
    return DriverNode(fake: built!, path: path)
}
func gkw3FallbackHit() -> DriverNode? { hit(clickedPath) }
runtime.register(method: "ping") { _, _ in ["protocol": driverProtocol, "apiVersion": driverAPIVersion,
    "build": driverBuild, "platform": "darwin", "methods": runtime.methods] }
runtime.register(method: "resolveApp") { request, core in try core.inventory.resolve(request.params["selector"]!, launch: false, request: request) }
runtime.register(method: "verifyWindowIdentity") { request, core in ["window": try core.boundWindow(request.params, request: request).window] }
runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
runtime.registerSettleAndPerson()
runtime.register(method: "settle") { _, _ in ["settled": true, "reason": "quiet"] }
runtime.registerRuntimeInputs(pointerSink: GKW2Sink(), geometry: { _ in DriverPointerGeometry(bounds: CGRect(x: 0, y: 0, width: 100, height: 100), pixelWidth: 100, pixelHeight: 100) }, keyboard: keys, coordinateHitTest: { _ in hit() })
// Pixel evidence and geometry are inert stand-ins. The production coordinate
// matcher, ancestry checks and dispatch run unchanged. No screen is captured.
runtime.registerAction(method: "click") { request, core in
    // strip1a deleted the direct coordinate matcher (DriverPointer.coordinateNeedsPixels) the "twice" control called.
    let context = try DriverPointer.context(request: request, core: core,
        geometry: DriverPointerGeometry(bounds: CGRect(x: 0, y: 0, width: 100, height: 100), pixelWidth: 100, pixelHeight: 100),
        checkPerson: { try core.checkPersonBeforeInput(request) }, hitTest: { _ in hit() }, pixelCheck: { _ in true })
    do { return try DriverPointer.perform(method: "click", args: request.params["args"] as! [Any], context: context, sink: GKW2Sink()) }
    catch let fault as DriverPointerFault { throw driverInputFault(fault.json) }
}
runtime.registerAction(method: "drag") { request, core in
    // strip1a deleted the direct coordinate matcher this defensive drag check called.
    return ["matched": true, "delivery": "not-sent"]
}
runtime.register(method: "fixtureControl") { request, _ in
    control = (request.params["args"] as! [DriverObject])[0]
    apply(control)
    if control["reset"] as? Bool == true { sampleCount = 0; events = []; reads = [:]; ancestorReads = [:]; censusNodes = [] }
    return [:]
}
runtime.register(method: "fixtureState") { _, _ in ["events": events, "pointerPosts": pointerPosts, "hitTests": hitTests,
    "reads": reads, "ancestorReads": ancestorReads, "censusNodes": censusNodes.count,
    "proofRefusals": gkw3Refusals, "clockOffset": gkw3ClockOffset, "samples": sampleCount] }
runtime.register(method: "fixtureMap") { request, core in
    let id = driverInteger(request.params["readId"])!
    core.coordinateMaps[id] = core.maps["7"]
    // strip1a deleted the gate capture stamp (DriverCore.keepGateCaptureStamp) this map used to keep.
    if (request.params["args"] as? [Bool])?.first == true, let map = core.maps["7"] {
        core.coordinateMaps[id] = DriverReadMap(id: map.id, processStart: map.processStart, root: map.root, elements: [:], truncated: false)
    }
    return [:]
}
runtime.register(method: "fixtureBaselineMap") { request, core in
    let options = (request.params["args"] as! [DriverObject])[0]
    let original = core.maps["7"]!
    var map = original
    if options["empty"] as? Bool == true { map = DriverReadMap(id: map.id, processStart: map.processStart, root: map.root, elements: [:], truncated: false) }
    if options["truncated"] as? Bool == true { map.truncated = true }
    if options["documentOnly"] as? Bool == true {
        map = DriverReadMap(id: map.id, processStart: map.processStart, root: map.root,
            elements: map.elements.filter { $0.value.role != "AXTextArea" }, truncated: map.truncated)
    }
    var witness = DriverKeyboardBaseline.readWitness(map)
    if options["wrongRoot"] as? Bool == true || options["wrongProcess"] as? Bool == true {
        witness = DriverReadMap(id: witness.id, processStart: options["wrongProcess"] as? Bool == true ? "other" : witness.processStart,
            root: options["wrongRoot"] as? Bool == true ? DriverNode(fake: [:], path: "other") : witness.root,
            elements: witness.elements, truncated: witness.truncated)
    }
    core.keyboardBaselines[original.id]?.readMap = witness
    if options["newRead"] as? Bool == true {
        map = DriverReadMap(id: original.id + 1, processStart: original.processStart, root: original.root, elements: original.elements, truncated: false)
    }
    core.maps["7"] = map
    return [:]
}
func gkw2PostHit() -> DriverElement? {
    _ = hit()
    let path = setup["postHit"] as? String ?? clickedPath
    return core.maps["7"]?.elements.values.first { $0.node.path == path }
}
var previous = 0
while let line = readLine() {
    let raw = try DriverJSON.decode(Data(line.utf8))
    let request = try DriverRequest(raw, nonce: runtime.nonce, previous: previous); previous = request.id
    activeMethod = request.method
    DriverRefusalDiagnostics.begin(request.id, request.method)
    let output: DriverObject
    do { output = runtime.replyEnvelope(request, result: try runtime.handle(request)) }
    catch let fault as DriverFault { output = runtime.replyEnvelope(request, error: fault) }
    catch { output = runtime.replyEnvelope(request, error: DriverFault("DRIVER_INTERNAL")) }
    driverFlushInputDiagnosticsForFixture()
    DriverRefusalDiagnostics.end()
    print(String(data: try JSONSerialization.data(withJSONObject: output), encoding: .utf8)!); fflush(stdout)
}
