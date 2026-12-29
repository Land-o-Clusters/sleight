// Inert Firefox/Safari AX provider. Only the gate's recorded reveal moves
// document content. The driver still owns addressing, dispatch and release.
let fixture = try DriverJSON.decode(Data(readLine()!.utf8))
let nonce = String(repeating: "a", count: 64)
let core = DriverCore(fixture: fixture, personProviders: DriverPersonProviders(sample: {
    DriverPersonSample(at: ProcessInfo.processInfo.systemUptime, quietAge: 10, frontmostPID: 99, pointerPID: nil)
}, inputSequence: { 0 }))
let runtime = DriverRuntime(core: core, nonce: nonce)
var offset = 0.0
var pendingFrames: [Double] = []
func contentOffset() -> Double {
    pendingFrames.isEmpty ? offset : pendingFrames.removeFirst()
}
DriverGateFixtureCounter.shared.setAXEffect { node, action, _ in
    if action == "AXScrollToVisible", let frame = driverRect(node.fake?["frame"]) {
        pendingFrames = node.fake?["pendingFrames"] as? [Double] ?? []
        offset = frame.midY - 502.5
    }
}
let semantic = DriverSemantic(access: DriverSemanticAccess(attributes: { try $0.attributes($1, request: $2) },
    isSettable: { _, _, _ in false }, set: { _, _, _, _ in throw DriverFault("DRIVER_INTERNAL") },
    actionNames: { node, _ in node.fake?["actions"] as? [String] ?? [] }, secondaryActions: { try $0.secondaryActions($1) },
    perform: { _, _, _ in throw DriverFault("DRIVER_INTERNAL") }, parent: { node, _ in
        core.maps["7"]?.elements.values.first(where: { $0.node.same(node) })?.parent
    }, children: { try $0.children($1, limit: 256).0 }, focused: { _, _ in nil }), beforeInput: { _, _ in })
runtime.register(method: "settle") { _, _ in ["settled": true, "reason": "quiet"] }
runtime.registerRuntimeInputs(pointerSink: DriverPointerNativeSink(), semantic: semantic)
runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
var previous = 0
while let line = readLine() {
    var raw = try DriverJSON.decode(Data(line.utf8))
    if var params = raw["params"] as? DriverObject, let map = core.maps["7"] {
        params["personToken"] = try core.person.state(window: core.inventory.bound(params))["token"]
        raw["params"] = params
        if let token = map.inputLineage?.token { raw["readLineages"] = ["input": token] }
    }
    let request = try DriverRequest(raw, nonce: nonce, previous: previous)
    defer { DriverGate.retire(request) }
    previous = request.id
    if request.isAction { request.inputRelease = runtime.inputRelease }
    var reply: DriverObject
    do { reply = runtime.replyEnvelope(request, result: try runtime.handle(request)) }
    catch let fault as DriverFault { reply = runtime.replyEnvelope(request, error: fault) }
    reply["offset"] = offset
    reply["points"] = DriverGateFixtureCounter.shared.drainPointerEvents().map { $0["point"]! }
    reply["events"] = DriverGateFixtureCounter.shared.drain().map { String($0.split(separator: ":").last!) }
    print(String(data: try JSONSerialization.data(withJSONObject: reply), encoding: .utf8)!)
}
