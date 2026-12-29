// The real helper over one fake checkbox, radio button or switch, in a web page or not. The real input gate records
// every Accessibility effect. No OS input is sent.
let data = try DriverJSON.decode(Data(readLine()!.utf8))
var records = [String: DriverObject](), parents = [String: String](), effects = [String]()
func collect(_ node: DriverObject, _ path: String, _ parent: String? = nil) {
    records[path] = node; parents[path] = parent
    for (i, child) in (node["children"] as? [DriverObject] ?? []).enumerated() { collect(child, "\(path)/\(i)", path) }
}
collect((data["trees"] as! DriverObject)["7"] as! DriverObject, "7")
var access = DriverSemanticAccess.system
access.parent = { node, _ in parents[node.path].map { DriverNode(fake: records[$0]!, path: $0) } }
DriverGateFixtureCounter.shared.setAXEffect { _, name, _ in effects.append(name) }
let core = DriverCore(fixture: data, personProviders: DriverPersonProviders.fixture)
let runtime = DriverRuntime(core: core, nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!)
runtime.register(method: "ping") { _, _ in ["protocol": driverProtocol, "apiVersion": driverAPIVersion,
    "build": driverBuild, "platform": "darwin", "methods": runtime.methods] }
runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
runtime.registerSettleAndPerson()
runtime.register(method: "settle") { _, _ in ["settled": true, "reason": "quiet"] }
runtime.registerRuntimeInputs(semantic: DriverSemantic(access: access, beforeInput: { _, _ in }))
runtime.register(method: "fixtureState") { _, _ in ["effects": effects] }
var previous = 0
while let line = readLine() {
    let raw = try DriverJSON.decode(Data(line.utf8))
    let request = try DriverRequest(raw, nonce: runtime.nonce, previous: previous); previous = request.id
    let output: DriverObject
    do { output = runtime.replyEnvelope(request, result: try runtime.handle(request)) }
    catch let fault as DriverFault { output = runtime.replyEnvelope(request, error: fault) }
    catch { output = runtime.replyEnvelope(request, error: DriverFault("DRIVER_INTERNAL")) }
    print(String(data: try JSONSerialization.data(withJSONObject: output), encoding: .utf8)!); fflush(stdout)
}
