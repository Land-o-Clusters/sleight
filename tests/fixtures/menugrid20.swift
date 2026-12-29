// One read and one numbered click. The fixture transport records both ends of
// the Hold, including the local point the fixture's encode bridge received.
final class MenuTrace {
    private let lock = NSLock()
    private var local: [ObjectIdentifier: CGPoint] = [:]
    private(set) var events: [DriverObject] = []
    func encode(_ event: CGEvent, _ point: CGPoint) {
        lock.withLock { local[ObjectIdentifier(event)] = point }
    }
    func sent(_ event: CGEvent) {
        lock.withLock {
            let point = local[ObjectIdentifier(event)] ?? CGPoint(x: -1, y: -1)
            events.append(["type": event.type.rawValue, "pid": event.getIntegerValueField(.eventTargetUnixProcessID),
                "window91": event.getIntegerValueField(CGEventField(rawValue: event.type == .scrollWheel ? 51 : 91)!),
                "window92": event.getIntegerValueField(CGEventField(rawValue: 92)!),
                "screen": [event.location.x, event.location.y], "local": [point.x, point.y]])
        }
    }
}
let menuTrace = MenuTrace()
let fixture = try DriverJSON.decode(Data(readLine()!.utf8))
let documentID = (fixture["windows"] as! [DriverObject])[0]["windowId"] as! String
let nonce = String(repeating: "a", count: 64)
let witness = DriverInputWitness(providers: DriverWitnessProviders(preflight: { true },
    install: { _ in true }, enabled: { true }, secure: { false }, drain: { true }))
let providers = DriverPersonProviders(sample: {
    DriverPersonSample(at: ProcessInfo.processInfo.systemUptime, quietAge: 10, frontmostPID: 42, pointerPID: nil)
}, inputSequence: { witness.proof().sequence }, witness: witness)
let core = DriverCore(fixture: fixture, personProviders: providers)
let runtime = DriverRuntime(core: core, nonce: nonce)
let front = DriverFocusSnapshot(pid: 42, processStart: "1.2", window: nil)
let focus = DriverFocusBelief(providers: DriverFocusProviders(heldModifiers: { 0 },
    snapshot: { _ in front }, belief: { _, _ in false }, makeEvent: { _ in { _ in } },
    now: { ProcessInfo.processInfo.systemUptime }, pause: { _ in }, restore: { _, _, _ in false },
    frontmost: { front }, personInputSince: { _ in false }, targetPersonWatch: false))

// Sink preparation follows target resolution and precedes the first gated post.
struct MenuSink: DriverPointerSink {
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared {
        fatalError("Expected a bound click")
    }
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow,
                 target: DriverPointerGateTarget) throws -> DriverPointerPrepared {
        if let windows = fixture["beforeSend"] as? [DriverObject] { core.inventory.fixture!["cgWindows"] = windows }
        return try DriverPointerNativeSink().prepare(steps, window: window, target: target)
    }
}
var access = DriverSemanticAccess.system
access.actionNames = { node, _ in node.fake?["actions"] as? [String] ?? [] }
runtime.registerRuntimeInputs(pointerSink: MenuSink(), pointerFocus: focus,
    semantic: DriverSemantic(access: access, beforeInput: { _, _ in }), coordinateHitTest: { _ in nil })
runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
runtime.register(method: "settle") { _, _ in ["settled": true, "reason": "quiet"] }
var lineage: Any?
for (index, method) in ["getAXState", fixture["method"] as? String ?? "click"].enumerated() {
    var params: DriverObject = ["windowId": documentID, "processStart": "1.2"]
    if index == 1 {
        let rows = core.maps[documentID]!.elements.values
        let target = rows.first { $0.node.fake?["key"] as? String == "cell" }!
        precondition((fixture["surface"] != nil || rows.contains { $0.role == "AXMenu" && $0.expanded }) && target.frame != nil)
        if let key = fixture["lostFrame"] as? String {
            let lost = rows.first { $0.node.fake?["key"] as? String == key }!
            lost.node.fake!["frame"] = nil
        }
        if let windows = fixture["afterRead"] as? [DriverObject] { core.inventory.fixture!["cgWindows"] = windows }
        let person = try core.person.state(window: core.inventory.bound(params))
        params["personToken"] = person["token"]
        params["args"] = [target.number]
        if method == "scroll" { params["args"] = [target.number, "down", ["pixels": 20]] as [Any] }
        if method == "drag" { params["args"] = [target.number, rows.first { $0.node.fake?["key"] as? String == "end" }!.number] }
        params["readId"] = core.maps[documentID]!.id
        params["read"] = "none"
    }
    var raw: DriverObject = ["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": index + 1,
        "method": method, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 20000, "params": params]
    if let lineage { raw["readLineages"] = ["input": lineage] }
    let request = try DriverRequest(raw, nonce: nonce, previous: index)
    if index == 1 { request.inputRelease = runtime.inputRelease }
    request.parentAdmission = {}
    var reply: DriverObject
    do {
        let result = try request.withSessionCheck({}) { try runtime.handle(request) }
        lineage = result["inputLineage"]
        reply = runtime.replyEnvelope(request, result: result)
    } catch let fault as DriverFault {
        reply = runtime.replyEnvelope(request, error: fault)
        reply["gateChanged"] = fault.diagnosticSite == DriverSite.gateTargetChanged.rawValue
    }
    reply["posts"] = DriverGateFixtureCounter.shared.drain()
    reply["events"] = menuTrace.events
    print(String(decoding: try JSONSerialization.data(withJSONObject: reply), as: UTF8.self))
}
