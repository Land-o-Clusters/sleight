let data = try DriverJSON.decode(Data(readLine()!.utf8))
let core = DriverCore(fixture: data)
let runtime = DriverRuntime(core: core, nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!)
runtime.register(method: "ping") { _, _ in ["protocol": driverProtocol, "apiVersion": driverAPIVersion,
    "build": driverBuild, "platform": "darwin", "methods": runtime.methods] }
runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
runtime.register(method: "personState") { request, core in
    try core.person.state(window: core.inventory.bound(request.params))
}
runtime.register(method: "settle") { _, _ in ["settled": true, "reason": "quiet"] }
runtime.registerAction(method: "click") { request, core in
    let bound = try core.boundWindow(request.params, request: request)
    try request.admitInput()
    request.recordBrowserPost()
    request.recordBrowserPost()
    var fixture = core.inventory.fixture!
    fixture["trees"] = data["dialogTrees"]
    core.inventory.fixture = fixture
    return ["window": bound.window, "delivery": "sent-verified", "retry": "read-first"]
}
runtime.register(method: "fixtureProof") { request, core in
    let args = request.params["args"] as! [String]
    let mode = args[0]
    let before = core.maps["7"]!
    func endpoint(_ label: String) -> DriverElement {
        let child = before.elements.values.first { $0.label == label }!
        return before.elements.values.first { child.parent?.same($0.node) == true }!
    }
    let source = endpoint("Mentions"), destination = endpoint("Billing")
    let holder = source.parent!
    let siblings = before.elements.values.filter { $0.parent?.same(holder) == true }.sorted { $0.number < $1.number }
    var order = siblings
    if mode != "frame-only" {
        order.removeAll { $0.node.same(source.node) }
        order.insert(source, at: 0)
    }
    if mode == "other-reordered" { order.swapAt(2, 3) }
    if mode == "missing-row" { order.removeLast() }
    var afterRows = before.elements.filter { $0.value.parent?.same(holder) != true }
    for (slot, row) in zip(siblings, order) {
        let frame = mode == "frame-only" && row.node.same(source.node)
            ? row.frame?.offsetBy(dx: 0, dy: 10) : row.frame
        afterRows[slot.number] = DriverElement(number: slot.number, node: row.node, role: row.role,
            identifier: row.identifier, label: row.label, secure: row.secure, root: row.root,
            secondary: row.secondary, frame: frame, depth: row.depth, parent: row.parent, subrole: row.subrole)
    }
    let after = DriverReadMap(id: before.id + 1, processStart: before.processStart,
        root: before.root, elements: afterRows, truncated: mode == "truncated")
    let trace = DriverPointerTrace()
    trace.target = source
    trace.destination = destination
    trace.frames = [DriverPointerTrace.rect(source.frame!)]
    trace.points = [[20, 30], [20, 50]]
    let receipt = trace.dragReceipt(bounds: CGRect(x: 0, y: 0, width: 100, height: 100))!
    return ["proof": trace.outcome(["pointerReceipt": receipt], before: before, after: after, request: request)["pointerReceipt"]!]
}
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
