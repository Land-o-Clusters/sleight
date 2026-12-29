// Offline providers only: the fixture tree, a refusing pointer sink and a
// counting perform. No event is posted and no app is read.
let data = try DriverJSON.decode(Data(readLine()!.utf8))
let core = DriverCore(fixture: data, personProviders: DriverPersonProviders(sample: {
    DriverPersonSample(at: ProcessInfo.processInfo.systemUptime, quietAge: 10, frontmostPID: 99, pointerPID: nil)
}, inputSequence: { 0 }))
let runtime = DriverRuntime(core: core, nonce: String(repeating: "a", count: 64))
var performed: [String] = []
DriverGateFixtureCounter.shared.setAXEffect { _, action, value in
    guard value == nil else { throw DriverFault("DRIVER_INTERNAL") }
    performed.append(action)
}
let semantic = DriverSemantic(access: DriverSemanticAccess(attributes: { try $0.attributes($1, request: $2) },
    isSettable: { _, _, _ in false }, set: { _, _, _, _ in throw DriverFault("DRIVER_INTERNAL") },
    actionNames: { node, _ in node.fake?["actions"] as? [String] ?? [] }, secondaryActions: { try $0.secondaryActions($1) },
    perform: { _, action, _ in performed.append(action) }, parent: { node, _ in
        guard let slash = node.path.lastIndex(of: "/") else { return nil }
        let path = String(node.path[..<slash])
        return core.maps["7"]?.elements.values.first(where: { $0.node.path == path })?.node
    }, children: { try $0.children($1, limit: 256).0 }, focused: { _, _ in nil }), beforeInput: { _, _ in })
final class RefusingSink: DriverPointerSink, DriverPointerPrepared {
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared { throw DriverFault("DRIVER_INTERNAL") }
    func send(_ index: Int) throws { throw DriverFault("DRIVER_INTERNAL") }
    func release(_ index: Int) throws {}
}
runtime.register(method: "settle") { _, _ in ["settled": true, "reason": "quiet", "personTookOver": false] }
runtime.registerRuntimeInputs(pointerSink: RefusingSink(), semantic: semantic)
runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
var previous = 0
while let line = readLine() {
    var raw = try DriverJSON.decode(Data(line.utf8))
    if ["click", "performSecondaryAction"].contains(raw["method"] as? String), var params = raw["params"] as? DriverObject {
        params["personToken"] = try core.person.state(window: core.inventory.bound(params))["token"]
        raw["params"] = params
        if let window = params["windowId"] as? String, let map = core.maps[window], map.id == driverInteger(params["readId"]),
           let token = map.inputLineage?.token {
            raw["readLineages"] = ["input": token]
        }
    }
    let request = try DriverRequest(raw, nonce: String(repeating: "a", count: 64), previous: previous); previous = request.id
    if request.isAction { request.inputRelease = runtime.inputRelease }
    var reply: DriverObject
    do { reply = runtime.replyEnvelope(request, result: try runtime.handle(request)) }
    catch let fault as DriverFault { reply = runtime.replyEnvelope(request, error: fault) }
    catch { reply = runtime.replyEnvelope(request, error: DriverFault("DRIVER_INTERNAL")) }
    reply["performed"] = performed
    print(String(data: try JSONSerialization.data(withJSONObject: reply), encoding: .utf8)!)
}
