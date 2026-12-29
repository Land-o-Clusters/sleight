// Inert OS providers over recorded Safari demoid and Word brief trees.
// Focus relations, sheets and security faults are controlled replies, never
// invented attributes claimed to come from the recording. No OS input is sent.
let data = try DriverJSON.decode(Data(readLine()!.utf8))
var sequence: UInt64 = 0
var personProviders = DriverPersonProviders.fixture
personProviders.inputSequence = { sequence }
let core = DriverCore(fixture: data, personProviders: personProviders)
let runtime = DriverRuntime(core: core, nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!)
var records = [String: DriverObject](), parents = [String: String](), children = [String: [String]]()
func collect(_ node: DriverObject, _ path: String, _ parent: String? = nil) {
    records[path] = node; parents[path] = parent
    // Child edges are taken from the same recorded tree as the parent edges.
    children[path] = (node["children"] as? [DriverObject] ?? []).indices.map { path + "/\($0)" }
    for (i, child) in (node["children"] as? [DriverObject] ?? []).enumerated() { collect(child, path + "/\(i)", path) }
}
collect((data["trees"] as! DriverObject)["7"] as! DriverObject, "7")
let setup = data["control"] as! DriverObject
let clickedPath = setup["clicked"] as! String
var responder = setup["before"] as? String
var sampleCounts = [String: Int](), sampleMicros = [String: Double](), sampleCopies = [String: Int]()
var copies = 0
var activeMethod = ""
func measured<T>(_ phase: String, _ read: () throws -> T) rethrows -> T {
    let start = ProcessInfo.processInfo.systemUptime, count = copies
    defer {
        sampleCounts[phase, default: 0] += 1
        sampleMicros[phase, default: 0] += (ProcessInfo.processInfo.systemUptime - start) * 1_000_000
        sampleCopies[phase, default: 0] += copies - count
    }
    return try read()
}
var control = DriverObject(), events = [DriverObject](), pointerPosts = 0
var secureInput = false, wrongPID = false, active = false
let access = DriverTextAccess(application: { _ in "app" as CFString },
    isElement: { CFGetTypeID($0) == CFStringGetTypeID() }, pid: { raw in
        wrongPID && raw as! String == responder ? 43 : 42
    }, copy: { raw, name, _ in
        copies += 1
        let path = raw as! String
        if name == kAXRoleAttribute, setup["nestedText"] as? String == path { return "AXTextArea" as CFString }
        if name == kAXFocusedWindowAttribute { return (control["otherWindow"] as? Bool == true ? "other" : "7") as CFString }
        if name == kAXFocusedUIElementAttribute { return responder.map { $0 as CFString } }
        // This earlier suite varies the focus relation only. GBF1 exercises
        // positive own-row focus flags in its separate browser fixture.
        if name == kAXFocusedAttribute { return nil }
        if name == kAXParentAttribute { return parents[path].map { $0 as CFString } }
        if name == kAXChildrenAttribute { return (children[path] ?? []) as CFArray }
        if name == "AXSheets" { return (control["sheet"] as? Bool == true ? ["sheet"] : []) as CFArray }
        if name == "AXWindowNumber" { return nil } // Neither recording exposes it.
        if name == kAXPositionAttribute { var p = CGPoint.zero; return AXValueCreate(.cgPoint, &p) }
        if name == kAXSizeAttribute { var s = CGSize(width: 100, height: 100); return AXValueCreate(.cgSize, &s) }
        if name == kAXIdentifierAttribute, setup["noIdentifier"] as? Bool == true { return nil }
        let value = records[path]?[name]
        if (value as? DriverObject)?["axError"] != nil { throw DriverFault("AX_UNAVAILABLE") }
        return value.map { $0 as CFTypeRef }
    }, settable: { raw, _, _ in records[raw as! String]?["settable"] as? Bool == true })
core.keyboardTargetSnapshot = { pid, id, budget, _ in
    try measured(activeMethod == "click" ? "clickFocus" : "readFocus") { try DriverKeyboardTarget.baseline(pid, windowID: id, budget: budget, root: "7" as CFString, access: access) }
}
let focus = DriverFocusBelief(providers: DriverFocusProviders(heldModifiers: { 0 },
    snapshot: { _ in DriverFocusSnapshot(pid: 1, processStart: "owner", window: nil) }, belief: { _, _ in active },
    makeEvent: { state in { _ in active = state } }, now: { ProcessInfo.processInfo.systemUptime }, pause: { _ in },
    restore: { _, _, _ in false }, frontmost: { DriverFocusSnapshot(pid: 1, processStart: "owner", window: nil) }, personInputSince: { _ in false }))
let keys = DriverKeyboard(layout: { [:] }, makeEvent: { event in { pid in
    var row = event.json; row["pid"] = Int(pid); events.append(row)
    if events.count == 1, let patch = control["afterFirstPost"] as? DriverObject {
        for (name, value) in patch { records[responder!]?[name] = value }
    }
} }, pause: {}, focus: focus, targetSnapshot: { pid, id, budget, _, identity in
    try measured("key") { try DriverKeyboardTarget.sample(pid, windowID: id, budget: budget, root: "7" as CFString, access: access, identity: identity) }
}, beforeInput: { request, core in
    if control["stop"] as? Bool == true { throw DriverFault("USER_STOPPED") }
    try core.checkPersonBeforeInput(request)
})
struct GKB1Prepared: DriverPointerPrepared {
    let steps: [DriverPointerStep]
    func send(_ index: Int) throws {
        pointerPosts += 1
        if steps[index].event.type == .leftMouseUp, control["unverified"] as? Bool != true {
            responder = setup["focusAfter"] as? String ?? clickedPath
            if setup["churn"] as? Bool == true, let original = responder {
                let rebuilt = original + "-rebuilt"
                records[rebuilt] = records[original]; parents[rebuilt] = parents[original]
                children[rebuilt] = children[original]
                // Adversarial AX ancestry change using a copied recorded node.
                // The live recording is not claimed to have this extra parent.
                if setup["extraAncestor"] as? Bool == true, let parent = parents[original] {
                    let inserted = parent + "-inserted"
                    records[inserted] = records[parent]; parents[inserted] = parent
                    parents[rebuilt] = inserted
                }
                responder = rebuilt
            }
            if let patch = setup["destinationPatch"] as? DriverObject, let path = responder {
                for (name, value) in patch { records[path]?[name] = value }
            }
        }
    }
    func release(_ index: Int) throws {}
}
struct GKB1Sink: DriverPointerSink {
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared {
        if control["refuseClick"] as? Bool == true { throw DriverFault("TARGET_CHANGED") }
        return GKB1Prepared(steps: steps)
    }
}
runtime.register(method: "ping") { _, _ in ["protocol": driverProtocol, "apiVersion": driverAPIVersion,
    "build": driverBuild, "platform": "darwin", "methods": runtime.methods] }
runtime.register(method: "resolveApp") { request, core in try core.inventory.resolve(request.params["selector"]!, launch: false, request: request) }
runtime.register(method: "verifyWindowIdentity") { request, core in ["window": try core.boundWindow(request.params, request: request).window] }
runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
runtime.registerSettleAndPerson()
runtime.register(method: "settle") { _, _ in ["settled": true, "reason": "quiet"] }
runtime.registerRuntimeInputs(pointerSink: GKB1Sink(), keyboard: keys)
if setup["semanticPress"] as? Bool == true || setup["verifiedClick"] as? Bool == true {
    runtime.registerAction(method: "click") { request, core in
        try request.admitInput()
        responder = clickedPath
        return ["window": try core.boundWindow(request.params, request: request).window,
            "delivery": setup["verifiedClick"] as? Bool == true ? "sent-verified" : "sent-unverified",
            "retry": "read-first", "semanticPress": true]
    }
}
runtime.registerAction(method: "setValue") { request, core in
    try request.admitInput()
    return ["window": try core.boundWindow(request.params, request: request).window,
        "delivery": "sent-unverified", "retry": "read-first"]
}
runtime.register(method: "fixtureControl") { request, _ in
    control = (request.params["args"] as! [DriverObject])[0]
    if let path = control["responder"] as? String { responder = path }
    if control["resetMetrics"] as? Bool == true { sampleCounts = [:]; sampleMicros = [:]; sampleCopies = [:]; copies = 0 }
    if let patch = control["patch"] as? DriverObject {
        for (key, value) in patch { records[responder!]?[key] = value }
    }
    if control["person"] as? Bool == true { sequence += 1 }
    secureInput = control["secureInput"] as? Bool == true
    wrongPID = control["wrongPID"] as? Bool == true
    return [:]
}
runtime.register(method: "fixtureState") { _, _ in ["events": events, "pointerPosts": pointerPosts,
    "sampleCounts": sampleCounts, "sampleMicros": sampleMicros, "sampleCopies": sampleCopies] }
var previous = 0
while let line = readLine() {
    let raw = try DriverJSON.decode(Data(line.utf8))
    let request = try DriverRequest(raw, nonce: runtime.nonce, previous: previous); previous = request.id
    activeMethod = request.method
    let output: DriverObject
    do { output = runtime.replyEnvelope(request, result: try runtime.handle(request)) }
    catch let fault as DriverFault { output = runtime.replyEnvelope(request, error: fault) }
    catch { output = runtime.replyEnvelope(request, error: DriverFault("DRIVER_INTERNAL")) }
    print(String(data: try JSONSerialization.data(withJSONObject: output), encoding: .utf8)!); fflush(stdout)
}
