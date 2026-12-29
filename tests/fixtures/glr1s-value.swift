// Inert providers for the recorded Safari trees. No AppKit app, screen capture,
// clipboard, key event or pointer sink is started. Only AXValue writes to records.
let data = try DriverJSON.decode(Data(readLine()!.utf8))
var epoch: UInt64 = 0
var person = DriverPersonProviders.fixture
person.inputSequence = { epoch }
let core = DriverCore(fixture: data, personProviders: person)
let nonce = ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!
let runtime = DriverRuntime(core: core, nonce: nonce)
var records = [String: DriverObject](), parents = [String: String]()
func collect(_ object: DriverObject, _ path: String, _ parent: String? = nil) {
    records[path] = object; parents[path] = parent
    for (index, child) in (object["children"] as? [DriverObject] ?? []).enumerated() { collect(child, path + "/\(index)", path) }
}
let tree = (data["trees"] as! DriverObject)["7"] as! DriverObject
collect(tree, data["axWindows"] == nil ? "7" : "7/candidate/0")
var control = DriverObject(), writes = 0, guards = 0, focusReads = 0, valueReads = 0, roleReads = 0
var lastPath = ""
func node(_ path: String) -> DriverNode? { records[path].map { DriverNode(fake: $0, path: path) } }
func change(_ path: String, _ patch: DriverObject) {
    for (key, value) in patch { records[path]?[key] = value }
}
func fixtureValueWrite(_ node: DriverNode, _ name: String, _ value: Any) throws {
    guard name == kAXValueAttribute else { throw DriverFault("DRIVER_INTERNAL") }
    writes += 1; lastPath = node.path
    if control["writeFails"] as? Bool == true { throw DriverFault("ACTION_UNCONFIRMED") }
    if control["ignoreWrite"] as? Bool != true { records[node.path]?[name] = control["rewrite"] ?? value }
    if let patch = control["afterPatch"] as? DriverObject { change(node.path, patch) }
}
#if SLEIGHT_DRIVER_FIXTURES
DriverGateFixtureCounter.shared.setAXEffect { node, name, value in
    guard let value else { throw DriverFault("DRIVER_INTERNAL") }
    try fixtureValueWrite(node, name, value)
}
#endif
let access = DriverSemanticAccess(attributes: { node, names, request in
    // Model a late attribute change at the controlled field's n-th role read.
    if names.contains(kAXRoleAttribute), node.path == control["path"] as? String {
        roleReads += 1
        if let at = control["changeOnRoleRead"] as? Int, at == roleReads, let patch = control["patch"] as? DriverObject { change(node.path, patch) }
    }
    if names.contains(kAXValueAttribute), control["noSecureValueRead"] as? Bool == true, let record = records[node.path],
       [record[kAXRoleAttribute] as? String, record[kAXSubroleAttribute] as? String].contains("AXSecureTextField") {
        throw DriverFault("DRIVER_INTERNAL")
    }
    if names.contains(kAXValueAttribute) {
        valueReads += 1
        if control["personAtValueRead"] as? Int == valueReads { epoch += 1 }
        if control["noValueRead"] as? Bool == true { throw DriverFault("DRIVER_INTERNAL") }
        if let at = control["changeOnValueRead"] as? Int, at == valueReads,
           let patch = control["patch"] as? DriverObject { change(node.path, patch) }
    }
    if let name = control["errorAttribute"] as? String, names.contains(name) { throw DriverFault("AX_UNAVAILABLE") }
    return try DriverNode(fake: records[node.path] ?? [:], path: node.path).attributes(names, request: request, strict: true)
}, isSettable: { node, name, _ in
    if control["unsettable"] as? Bool == true { return false }
    return records[node.path]?["settable"] as? Bool == true
}, set: { node, name, value, _ in
    try fixtureValueWrite(node, name, value)
}, actionNames: { _, _ in [] }, secondaryActions: { _, _ in [] },
perform: { _, _, _ in throw DriverFault("DRIVER_INTERNAL") },
parent: { current, _ in
    if current.path == control["parentPath"] as? String {
        if control["missingParent"] as? Bool == true { return nil }
        if let path = control["newParent"] as? String { return node(path) }
    }
    return parents[current.path].flatMap(node)
}, children: { _, _ in [] }, focused: { _, _ in focusReads += 1; return nil })
let semantic = DriverSemantic(access: access, beforeInput: { request, core in
    guards += 1
    if let count = control["stopAtGuard"] as? Int, guards == count { throw DriverFault("PERSON_TOOK_OVER") }
    if let count = control["changeAtGuard"] as? Int, guards == count,
       let path = control["path"] as? String, let patch = control["patch"] as? DriverObject { change(path, patch) }
    try core.checkPersonBeforeInput(request)
})
runtime.register(method: "ping") { _, _ in
    ["protocol": driverProtocol, "apiVersion": driverAPIVersion, "build": driverBuild, "platform": "darwin", "methods": runtime.methods]
}
runtime.register(method: "resolveApp") { request, core in try core.inventory.resolve(request.params["selector"]!, launch: false, request: request) }
runtime.register(method: "verifyWindowIdentity") { request, core in ["window": try core.boundWindow(request.params, request: request).window] }
runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
runtime.registerSettleAndPerson()
runtime.register(method: "settle") { _, _ in ["settled": true, "reason": "quiet"] }
runtime.registerRuntimeInputs(semantic: semantic)
runtime.register(method: "fixtureControl") { request, _ in
    control = (request.params["args"] as! [DriverObject])[0]
    guards = 0; valueReads = 0; roleReads = 0
    if let path = control["path"] as? String, let patch = control["immediate"] as? DriverObject { change(path, patch) }
    return ["ok": true]
}
runtime.register(method: "fixtureStats") { _, _ in
    ["writes": writes, "guards": guards, "valueReads": valueReads, "focusReads": focusReads, "path": lastPath]
}
var previous = 0
while let line = readLine() {
    let raw = try DriverJSON.decode(Data(line.utf8))
    let request = try DriverRequest(raw, nonce: nonce, previous: previous); previous = request.id
    let output: DriverObject
    do { output = runtime.replyEnvelope(request, result: try runtime.handle(request)) }
    catch let fault as DriverFault { output = runtime.replyEnvelope(request, error: fault) }
    catch { output = runtime.replyEnvelope(request, error: DriverFault("DRIVER_INTERNAL")) }
    print(String(data: try JSONSerialization.data(withJSONObject: output), encoding: .utf8)!); fflush(stdout)
}
