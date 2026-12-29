// Inert AX and input providers. Production core, registrar and action wrapper.
let data = try DriverJSON.decode(Data(readLine()!.utf8))
var personSequence: UInt64 = 0
var providers = DriverPersonProviders.fixture
providers.inputSequence = { personSequence }
let core = DriverCore(fixture: data, personProviders: providers)
core.observeRead = { _ in DriverReadObservation(sample: { 0 }) }
let nonce = ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!
let runtime = DriverRuntime(core: core, nonce: nonce)
var presses = [String]()
// ggconvC menu checkpoint: the presses that arrived through the gate's AX effect hook, not the base access layer.
var gatePresses = [String]()
var gateCancels = 0
var openedMenus = [String]()
var openedPaths = Set<String>()
var labelSwap = false
var menuCancelled = false
// Opening outcomes are explicit inert controls, not additional recorded AX
// fields. Rebuild the fixture inventory so post-action reads see the same state.
func menuState(_ node: DriverNode) -> DriverNode {
    guard var fake = node.fake else { return node }
    if menuCancelled, fake["AXRole"] as? String == "AXMenu" || fake["AXRole"] as? String == "AXMenuBarItem" {
        fake["AXExpanded"] = false; fake["AXSelected"] = false
    }
    if openedPaths.contains(node.path) {
        fake["AXExpanded"] = true
        if fake["AXRole"] as? String == "AXMenuBarItem" { fake["AXSelected"] = true }
    }
    if openedPaths.contains(where: { node.path.hasPrefix($0 + "/") }) {
        if fake["AXRole"] as? String == "AXMenu" { fake["AXExpanded"] = true }
        if (data["validateOnOpen"] as? [String] ?? []).contains(node.path) { fake["AXEnabled"] = true }
    }
    return DriverNode(fake: fake, path: node.path)
}
func publishMenuState() {
    func rewrite(_ fake: DriverObject, _ path: String) -> DriverObject {
        var updated = menuState(DriverNode(fake: fake, path: path)).fake!
        updated["children"] = (fake["children"] as? [DriverObject] ?? []).enumerated().map { rewrite($0.element, path + "/\($0.offset)") }
        return updated
    }
    var fixture = core.inventory.fixture!
    fixture["menu"] = rewrite(fixture["menu"] as! DriverObject, "7/menu")
    core.inventory.fixture = fixture
}
func parent(_ node: DriverNode) -> DriverNode? {
    guard let slash = node.path.lastIndex(of: "/") else { return nil }
    let path = String(node.path[..<slash])
    return core.maps.values.flatMap { $0.elements.values }.first { $0.node.path == path }?.node
}
// ggconvC: the gate's fixture hook carries no request, so the last request this provider saw stands in for it.
var gmn1LastRequest: DriverRequest?
let access = DriverSemanticAccess(attributes: { node, names, request in
    gmn1LastRequest = request
    var attrs = try menuState(node).attributes(names, request: request)
    // Adversarial change to the recorded Table label between read and press.
    if labelSwap && node.fake?["AXIdentifier"] as? String == "_NS:717", names.contains(kAXTitleAttribute) {
        attrs[kAXTitleAttribute] = "Changed command"
    }
    return attrs
},
    isSettable: { _, _, _ in false }, set: { _, _, _, _ in throw DriverFault("DRIVER_INTERNAL") },
    actionNames: { node, _ in node.fake?["AXRole"] as? String == "AXMenuBarItem" ? ["AXPress"] : node.fake?["actions"] as? [String] ?? [] },
    secondaryActions: { try $0.secondaryActions($1) },
    perform: { node, action, _ in
        if action == kAXCancelAction {
            menuCancelled = true
            openedPaths.removeAll()
            var fixture = core.inventory.fixture!; fixture["menu"] = data["menu"]; core.inventory.fixture = fixture
            return
        }
        if node.fake?["AXRole"] as? String == "AXMenuBarItem" {
            openedMenus.append(node.fake?["AXTitle"] as? String ?? "")
            menuCancelled = false
            openedPaths.insert(node.path); publishMenuState()
        } else {
            presses.append(node.fake?["AXTitle"] as? String ?? "")
            if !openedPaths.isEmpty {
                menuCancelled = true
                openedPaths.removeAll()
                var fixture = core.inventory.fixture!; fixture["menu"] = data["menu"]; core.inventory.fixture = fixture
            }
        }
    },
    parent: { node, _ in parent(node) }, children: { try $0.children($1, limit: 3000).0 },
    focused: { _, _ in nil })
let semantic = DriverSemantic(access: access, beforeInput: { request, core in
    try core.checkPersonBeforeInput(request)
})
// Gated menu presses and cancellations apply the same fake menu transitions as the legacy provider, on the worker
// that issued the gate's decision (core b0b36afe1, DriverGateFixtureCounter.setAXEffect).
#if SLEIGHT_DRIVER_FIXTURES
DriverGateFixtureCounter.shared.setAXEffect { node, action, _ in
    guard let request = gmn1LastRequest else { throw DriverFault("DRIVER_INTERNAL") }
    if action == kAXPressAction { gatePresses.append(node.fake?["AXTitle"] as? String ?? "") }
    if action == kAXCancelAction { gateCancels += 1 }
    try access.fixtureAction(node, action, request)
}
#endif
final class NoPointer: DriverPointerSink, DriverPointerPrepared {
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared { self }
    func send(_ index: Int) throws { throw DriverFault("DRIVER_INTERNAL", "unexpected pointer input") }
    func release(_ index: Int) throws {}
}
runtime.register(method: "ping") { _, _ in
    ["protocol": driverProtocol, "apiVersion": driverAPIVersion, "build": driverBuild, "platform": "darwin", "methods": runtime.methods]
}
runtime.register(method: "resolveApp") { request, core in try core.inventory.resolve(request.params["selector"]!, launch: false, request: request) }
runtime.register(method: "verifyWindowIdentity") { request, core in ["window": try core.boundWindow(request.params, request: request).window] }
runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
runtime.register(method: "fixtureStats") { _, core in
    let window = (core.inventory.fixture!["windows"] as! [DriverObject])[0]
    return ["presses": presses, "gatePresses": gatePresses, "openedMenus": openedMenus, "retained": core.menuInspection.active(window, sequence: personSequence)]
}
runtime.register(method: "fixtureLabelSwap") { _, _ in labelSwap = true; return [:] }
runtime.register(method: "fixtureRelaunch") { _, core in
    var fixture = core.inventory.fixture!
    var windows = fixture["windows"] as! [DriverObject], apps = fixture["apps"] as! [DriverObject]
    windows[0]["processStart"] = "relaunch"; apps[0]["processStart"] = "relaunch"
    fixture["windows"] = windows; fixture["apps"] = apps; core.inventory.fixture = fixture
    return [:]
}
runtime.register(method: "fixtureCapacity") { request, core in
    let map = core.maps["7"]!, title = map.elements.values.first { $0.role == "AXMenuBarItem" && $0.label == "Format" }!
    let original = (core.inventory.fixture!["windows"] as! [DriverObject])[0]
    let windows: [DriverObject] = (1...129).map { index in var w = original; w["windowId"] = "\(index)"; return w }
    var fixture = core.inventory.fixture!
    let missing = (request.params["args"] as? [Bool])?.first == true
    fixture["windows"] = missing ? windows.filter { $0["windowId"] as? String != "120" } : windows
    core.inventory.fixture = fixture
    for window in windows { try core.menuInspection.record(title, window: window, sequence: personSequence, inventory: core.inventory) }
    let present = windows.filter { core.menuInspection.active($0, sequence: personSequence) }
    let attrs = try title.node.attributes(driverCoordinateAttributes, request: request)
    return ["count": present.count, "oldest": present.contains { $0["windowId"] as? String == "1" },
        "newest": present.contains { $0["windowId"] as? String == "129" },
        "requested": core.menuInspection.requested(title.node, root: title.root, attrs: attrs, window: windows.last!, sequence: personSequence),
        "missing": missing && present.contains { $0["windowId"] as? String == "120" }]
}
runtime.register(method: "fixtureReadCost") { request, _ in
    let core = DriverCore(fixture: data, personProviders: providers)
    core.observeRead = { _ in DriverReadObservation(sample: { 0 }) }
    var params: DriverObject = ["windowId": "7", "processStart": "1.2", "reuseIfUnchanged": 0]
    let first = try core.readTree(params, request: request)
    let retained = (request.params["args"] as? [Bool])?.first == true
    let title = core.maps["7"]!.elements.values.first { $0.role == "AXMenuBarItem" && $0.label == "Format" }!
    var total = 0.0, bytes = 0, retiredReads = 0
    for _ in 0..<20 {
        // Every retained-arm sample starts with an entry, so the mean measures
        // its read cost instead of diluting one inspected read with 19 others.
        if retained { try core.menuInspection.record(title, window: first["window"] as! DriverObject,
            sequence: personSequence, inventory: core.inventory) }
        let began = ProcessInfo.processInfo.systemUptime
        let read = try core.readTree(params, request: request)
        total += (ProcessInfo.processInfo.systemUptime - began) * 1000
        bytes += (read["text"] as! String).utf8.count
        if !core.menuInspection.active(first["window"] as! DriverObject, sequence: personSequence) { retiredReads += 1 }
        params["reuseIfUnchanged"] = read["readId"]
    }
    return ["retained": retained, "reads": 20, "totalMs": total, "meanMs": total / 20, "bytes": bytes,
        "retiredReads": retiredReads,
        "retainedAtEnd": core.menuInspection.active(first["window"] as! DriverObject, sequence: personSequence)]
}
var stopAtLeaf = false
runtime.register(method: "fixtureArmStop") { _, _ in stopAtLeaf = true; return [:] }
runtime.register(method: "fixturePersonInput") { _, _ in personSequence += 1; return [:] }
runtime.registerSettleAndPerson()
runtime.register(method: "settle") { _, _ in ["settled": true, "reason": "quiet"] }
runtime.registerRuntimeInputs(pointerSink: NoPointer(), semantic: semantic)
var previous = 0
while let line = readLine() {
    let raw = try DriverJSON.decode(Data(line.utf8))
    let request = try DriverRequest(raw, nonce: nonce, previous: previous)
    previous = request.id
    if stopAtLeaf && request.isAction {
        request.stopCheck = { throw DriverFault("USER_STOPPED") }
    }
    let output: DriverObject
    do { output = runtime.replyEnvelope(request, result: try runtime.handle(request)) }
    catch let fault as DriverFault { output = runtime.replyEnvelope(request, error: fault) }
    catch { output = runtime.replyEnvelope(request, error: DriverFault("DRIVER_INTERNAL")) }
    print(String(data: try JSONSerialization.data(withJSONObject: output), encoding: .utf8)!)
    fflush(stdout)
}
