// GLF1A capture-binding harness. Inert providers only: no app, window, screen
// capture, pointer or key event. Fake nodes resolve live against the current
// fixture by path, and a node whose object changed (a new key) is dead, as a
// replaced AX object is. Only the test replaces this fixture between requests.
let data = try DriverJSON.decode(Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
var glf1aClock = 1000.0, glf1aCounter: UInt64 = 0
// GPX2: hardware input is an onset counter advance (a button down, type 1,
// with the pointer owner unknown, so in scope), dated by its per-type age.
var glf1aButtons: UInt64 = 0, glf1aButtonAt = -Double.infinity
var glf1aPerson = DriverPersonProviders(sample: {
    DriverPersonSample(at: glf1aClock, quietAge: 10, frontmostPID: 99, pointerPID: nil)
}, now: { glf1aClock }, wait: { glf1aClock += $0 }, inputSequence: { glf1aCounter })
glf1aPerson.hidCounters = { Dictionary(uniqueKeysWithValues: DriverHIDOnsets.all.map { ($0, $0 == 1 ? glf1aButtons : 0) }) }
glf1aPerson.hidAges = { Dictionary(uniqueKeysWithValues: DriverHIDOnsets.all.map { ($0, $0 == 1 && glf1aButtonAt.isFinite ? max(0, glf1aClock - glf1aButtonAt) : 3600) }) }
let core = DriverCore(fixture: data, personProviders: glf1aPerson)
let nonce = ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!
let runtime = DriverRuntime(core: core, nonce: nonce)
var glf1aPresses = 0, glf1aReads = 0, glf1aProofs = 0, glf1aAXCalls = 0, glf1aFailPerform = false
var glf1aParents: [String: String] = [:]
// GLF1C: a fixture that replaces the current one the first time a read reaches
// this node (a change during the walk), and the rows a broken variant reuses.
var glf1cSwapPath: String?, glf1cSwapFixture: DriverObject?
var glf1cRows = [String: DriverObject]()

func glf1aObject(_ path: String) -> DriverObject? {
    guard let fixture = core.inventory.fixture else { return nil }
    var parts = path.split(separator: "/").map(String.init)
    guard !parts.isEmpty else { return nil }
    var current: DriverObject?
    if parts[0] == "7" || parts[0] == "8", parts.count == 1 || parts[1] != "menu" {
        current = (fixture["trees"] as? DriverObject)?[parts.removeFirst()] as? DriverObject
    } else if parts.count >= 2, parts[1] == "menu" {
        current = fixture["menu"] as? DriverObject; parts.removeFirst(2)
    } else { return nil }
    for part in parts {
        guard let index = Int(part), let children = current?["children"] as? [DriverObject], index < children.count else { return nil }
        current = children[index]
    }
    return current
}
// Same object: the current fixture object at the node's path carries the same key.
func glf1aResolve(_ node: DriverNode) throws -> DriverObject? {
    guard let stored = node.stored else { return nil }
    guard let current = glf1aObject(node.path) else { return stored }
    guard current["key"] as? String == stored["key"] as? String else { throw DriverFault("STALE_ELEMENT") }
    return current
}
func glf1aParent(_ node: DriverNode) -> DriverNode? {
    if let path = glf1aParents[node.path] { return glf1aObject(path).map { DriverNode(fake: $0, path: path) } }
    guard let slash = node.path.lastIndex(of: "/") else { return nil }
    let path = String(node.path[..<slash])
    if path.hasSuffix("/menu") || !path.contains("/") && path != "7" && path != "8" { return nil }
    return glf1aObject(path).map { DriverNode(fake: $0, path: path) }
}
// Each closure below stands for one live AX call; the receipt hook counts the rest.
let access = DriverSemanticAccess(attributes: { try $0.attributes($1, request: $2) },
    isSettable: { _, _, _ in false }, set: { _, _, _, _ in throw DriverFault("DRIVER_INTERNAL") },
    actionNames: { node, _ in glf1aAXCalls += 1; return try glf1aResolve(node)?["actions"] as? [String] ?? [] },
    secondaryActions: { try $0.secondaryActions($1) },
    perform: { node, _, _ in
        glf1aAXCalls += 1
        _ = try glf1aResolve(node)
        if glf1aFailPerform { glf1aFailPerform = false; throw DriverFault("STALE_ELEMENT") }
        glf1aPresses += 1
    }, parent: { node, _ in glf1aAXCalls += 1; return glf1aParent(node) },
    children: { try $0.children($1, limit: 256).0 }, focused: { _, _ in nil })
let semantic = DriverSemantic(access: access, beforeInput: { request, core in
    try core.checkPersonBeforeInput(request)
    _ = try core.inventory.bound(request.params)
})
final class RefusingPointer: DriverPointerSink, DriverPointerPrepared {
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared { throw DriverFault("ACTION_UNSUPPORTED") }
    func send(_ index: Int) throws { throw DriverFault("DRIVER_INTERNAL") }
    func release(_ index: Int) throws {}
}
runtime.register(method: "ping") { _, _ in
    ["protocol": driverProtocol, "platform": "darwin", "apiVersion": driverAPIVersion,
     "build": driverBuild, "methods": runtime.methods]
}
for method in ["getState", "listApps"] { runtime.register(method: method) { _, core in core.inventory.state() } }
runtime.register(method: "resolveApp") { request, core in try core.inventory.resolve(request.params["selector"]!, launch: false, request: request) }
runtime.register(method: "verifyWindowIdentity") { request, core in ["window": try core.boundWindow(request.params, request: request).window] }
runtime.register(method: "getAXState") { request, core in glf1aReads += 1; return try core.readTree(request.params, request: request) }
runtime.register(method: "rendererRestore") { request, _ in
    let args = request.params["args"] as! [DriverObject], lease = args[0]["lease"] as! DriverObject
    return ["restored": true, "token": lease["token"]!]
}
runtime.registerSettleAndPerson()
var reviewPoints = [[Double]](), reviewEncodedX = [Double]()
let reviewSink: DriverPointerSink = data["reviewHits"] == nil ? RefusingPointer() : DriverPointerNativeSink()
runtime.registerRuntimeInputs(pointerSink: reviewSink, semantic: semantic, coordinateHitTest: { point in
    let index = reviewPoints.count
    reviewPoints.append([Double(point.x), Double(point.y)])
    let hits = data["reviewHits"] as? [String] ?? []
    let selected = index < hits.count ? hits[index] : data["hitPath"] as? String
    guard let path = selected, let row = glf1aObject(path) else { return nil }
    if index < 2, let next = data[index == 0 ? "afterFirstHit" : "afterSecondHit"] as? DriverObject {
        core.inventory.fixture = next
        _ = core.inventory.state()
    }
    return DriverNode(fake: row, path: path)
})
runtime.register(method: "fixtureSwap") { request, core in
    let params = (request.params["args"] as? [DriverObject])?.first ?? [:]
    if let fixture = params["fixture"] as? DriverObject { core.inventory.fixture = fixture; _ = core.inventory.state() }
    if let advance = params["clock"] as? Double { glf1aClock += advance }
    if let input = driverInteger(params["counter"]) {
        glf1aCounter += UInt64(input)
        if input > 0 { DriverPersonTouches.shared.touch(42, at: glf1aClock); glf1aButtons += 1; glf1aButtonAt = glf1aClock }
    }
    if let parents = params["parents"] as? [String: String] { glf1aParents = parents }
    if driverBoolean(params["failPerform"]) == true { glf1aFailPerform = true }
    if let during = params["during"] as? DriverObject {
        glf1cSwapPath = during["path"] as? String; glf1cSwapFixture = during["fixture"] as? DriverObject
    }
    return ["ok": true]
}
// D132: the D126 classifier preflight times, in milliseconds, since the last call.
runtime.register(method: "fixtureClassifierMs") { _, _ in ["ms": DriverGateFixtureCounter.shared.drainClassifierMs()] }
runtime.register(method: "fixtureStats") { _, _ in
    let events = DriverGateFixtureCounter.shared.drainPointerEvents()
    #if SLEIGHT_DRIVER_FIXTURES
    glf1aPresses += DriverGateFixtureCounter.shared.drain().filter { $0.hasSuffix(":AXPress") }.count
    #endif
    defer { glf1aAXCalls = 0 }
    return ["presses": glf1aPresses, "reads": glf1aReads, "axCalls": glf1aAXCalls,
            "reviewHits": reviewPoints, "events": events, "encodedX": reviewEncodedX]
}
DispatchQueue.global().async { runtime.serve() }
RunLoop.main.run()
