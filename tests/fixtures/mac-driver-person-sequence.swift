// All counters, clocks, AX and semantic delivery are injected. The only real
// event operation constructs and reads the activation carrier, without posting.
var sequenceCounts: [UInt32: UInt32] = [:]
var sequenceSession: [UInt32: UInt32]?
var sequenceDevice = 3600.0, sequenceHID = 3600.0, combinedAge = 3600.0, sequenceClock = 1000.0
// GPX2: no recent onset by age, a fixture clock for the sweep, and its scope.
func sequenceAge(_ state: CGEventSourceStateID, eventType: CGEventType) -> Double {
    if eventType.rawValue != UInt32.max { return 3600 }
    return state == .hidSystemState ? sequenceHID : combinedAge
}
var sequenceFront: Int? = 99, sequencePointer: Int? = 99
func sequenceCounter(_ state: CGEventSourceStateID, eventType: CGEventType) -> UInt32 {
    if state == .combinedSessionState, let counts = sequenceSession { return counts[eventType.rawValue, default: 0] }
    if eventType.rawValue == UInt32.max { return sequenceCounts.values.reduce(0, &+) }
    return sequenceCounts[eventType.rawValue, default: 0]
}
if CommandLine.arguments.contains("--clocks") {
    sequenceSession = [:]
    let p = DriverPersonProviders.system
    var rows: [String: Bool] = [:]
    func sample(_ hid: Double, _ session: Double, _ device: Double) -> Double? {
        sequenceHID = hid; combinedAge = session; sequenceDevice = device
        return p.fallbackAge?()
    }
    func fresh() { _ = sample(0, 0, 0); sequenceClock += 0.1 }
    rows["first frozen read"] = sample(197294, 1887.8, 1887.5) == 1887.8
    rows["our own typing with the person away"] = sample(208365, 1924.3, 0) == 1924.3
    fresh()
    for type: UInt32 in [10, 22] {
        sequenceCounts[type, default: 0] += 1
        sequenceSession![type, default: 0] += 1
        fresh()
        sequenceSession![type, default: 0] += 1
        rows[type == 10 ? "text expander" : "scroll smoother"] = sample(0.32, 0, 0.023) == nil
        fresh()
    }
    sequenceCounts[10, default: 0] += 1
    fresh()
    sequenceSession![10, default: 0] += 1
    rows["split HID and session edges"] = sample(0.297, 0, 0) == nil
    fresh()
    rows["resting finger"] = sample(400, 400, 0) == nil
    rows["post while idle"] = sample(400, 0, 400) == nil
    rows["strict margin for both ages"] = sample(5.25, 0.25, 0) == nil && sample(5.25, 0, 0.25) == nil
    rows["above margin"] = sample(5.251, 0.25, 0.25) == 0.25
    for echo in [false, true] {
        fresh()
        for _ in 0..<12 { DriverOwnPosts.shared.record(type: 10, target: 42) }
        sequenceSession![10, default: 0] += echo ? 12 : 0
        rows["typing burst, own echo \(echo)"] = sample(194195, 0, 600) == 600
        let prior = p.inputSequence()
        sequenceSession![10, default: 0] += 1
        sequenceClock += 0.1
        rows["person during burst, own echo \(echo)"] = sample(194195, 0, 0) == 0 && p.inputSequence() != prior
        let after = p.inputSequence()
        sequenceClock += 0.2
        rows["same device event, own echo \(echo)"] = sample(194195, 0.2, 0.2) == 0.2 && p.inputSequence() == after
        rows["HID recovery, own echo \(echo)"] = sample(0.32, 0, 0) == nil
    }
    print(String(data: try JSONSerialization.data(withJSONObject: rows), encoding: .utf8)!)
    exit(0)
}
if CommandLine.arguments.contains("--open-read") {
    // No input ticket is armed between open_file reads. Drive the real
    // scoped tap and Escape callback with in-memory edges, not error codes.
    var escape: (() -> Void)?
    let witness = DriverInputWitness(providers: DriverWitnessProviders(preflight: { true },
        install: { _ in true }, enabled: { true }, secure: { false }))
    let watches = DriverPersonProviders(sample: {
        DriverPersonSample(at: sequenceClock, quietAge: 10, frontmostPID: 42, pointerPID: 42)
    }, installEscape: { escape = $0 }, witness: witness)
    let reader = DriverRuntime(core: DriverCore(fixture: [:], personProviders: watches), nonce: "open")
    var checks = 0
    reader.register(method: "verifyWindowIdentity") { _, _ in
        checks += 1
        witness.receive(10, at: ProcessInfo.processInfo.systemUptime, frontmostPID: checks == 1 ? 99 : 42, scoped: true)
        return [:]
    }
    let start = Int(Date().timeIntervalSince1970 * 1000) - 100
    func attempt(_ pid: Int, first: Bool = false) throws -> String {
        let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": "open",
            "id": 1, "method": "verifyWindowIdentity", "deadline": start + 5000,
            "params": ["openRead": first ? [pid, start, 1] : [pid, start]]], nonce: "open", previous: 0)
        do { return try reader.handle(request)["personTookOver"] as? Bool == true ? "read with touch" : "read" }
        catch let fault as DriverFault { return fault.code }
    }
    var rows: DriverObject = [:]
    rows["otherApp"] = try attempt(42)
    rows["duringRead"] = try attempt(42)
    rows["beforeNextRead"] = try attempt(42)
    rows["firstRead"] = try attempt(42, first: true)
    rows["afterTouch"] = try attempt(42)
    escape?()
    rows["gapEscape"] = try attempt(43)
    rows["firstEscape"] = try attempt(42, first: true)
    rows["reads"] = checks
    rows["idleLatched"] = reader.userStop.stopped
    print(String(data: try JSONSerialization.data(withJSONObject: rows), encoding: .utf8)!)
    exit(0)
}
if CommandLine.arguments.contains("--selftest") {
    let source = CGEventSource(stateID: .privateState)!
    let rows: [DriverObject] = try [true, false].map { active in
        let cg = try DriverFocusProviders.activationEvent(active, source: source)
        let ns = NSEvent(cgEvent: cg)!
        return ["active": active, "cgType": cg.type.rawValue, "nsType": ns.type.rawValue, "subtype": ns.subtype.rawValue]
    }
    print(String(data: try JSONSerialization.data(withJSONObject: rows), encoding: .utf8)!)
    exit(0)
}
let sequenceFixture = try DriverJSON.decode(Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
// Creating the temporary system provider does no sampling. Its witness factory
// is replaced with nil by the test before compiling, and only its counter runs.
let systemSequence = DriverPersonProviders.system.inputSequence
let sequenceProviders = DriverPersonProviders(sample: {
    DriverPersonSample(at: sequenceClock, quietAge: 10, frontmostPID: 42, pointerPID: 42)
}, now: { sequenceClock }, inputSequence: systemSequence)
let sequenceCore = DriverCore(fixture: sequenceFixture, personProviders: sequenceProviders)
let sequenceRuntime = DriverRuntime(core: sequenceCore, nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!)
var sequenceParents: [String: DriverNode] = [:]
var sequenceMenu: DriverElement?, sequenceBefore: DriverReadMap?
var sequencePresses = 0
let sequenceAccess = DriverSemanticAccess(attributes: { try $0.attributes($1, request: $2) },
    isSettable: { _, _, _ in false }, set: { _, _, _, _ in throw DriverFault("DRIVER_INTERNAL") },
    actionNames: { node, _ in node.fake?["actions"] as? [String] ?? [] }, secondaryActions: { try $0.secondaryActions($1) },
    perform: { _, _, _ in throw DriverFault("DRIVER_INTERNAL") }, parent: { node, _ in sequenceParents[node.path] },
    children: { try $0.children($1, limit: 3000).0 }, focused: { _, _ in nil })
let sequenceSemantic = DriverSemantic(access: sequenceAccess, beforeInput: { request, core in try core.checkPersonBeforeInput(request) })
sequenceRuntime.register(method: "ping") { _, _ in
    ["protocol": driverProtocol, "apiVersion": driverAPIVersion, "build": driverBuild, "methods": sequenceRuntime.methods]
}
sequenceRuntime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
sequenceRuntime.register(method: "personState") { request, core in try core.person.state(window: core.inventory.bound(request.params)) }
sequenceRuntime.register(method: "fixtureStats") { _, _ in
    sequencePresses += DriverGateFixtureCounter.shared.drain().filter { $0.hasSuffix(":AXPress") }.count
    return ["presses": sequencePresses]
}
sequenceRuntime.register(method: "fixtureWitness") { request, _ in
    let args = (request.params["args"] as? [DriverObject])!.first!
    var at = 100.0
    var receive: ((UInt32, Double) -> Void)?
    let witness = DriverInputWitness(providers: DriverWitnessProviders(preflight: { true },
        install: { receive = $0; return true }, enabled: { true }, secure: { false }, drain: { true }, now: { at }))
    at += 0.501
    let providers = DriverPersonProviders(sample: {
        DriverPersonSample(at: at, quietAge: 10, frontmostPID: 42, pointerPID: 42)
    }, now: { at }, witness: witness)
    let watch = DriverPersonWatch(sample: try providers.targetSample(42), pid: 42, providers: providers, fresh: true)
    receive!(UInt32(driverInteger(args["type"])!), at - (args["age"] as? Double ?? 0))
    return ["stopped": try watch.check() != nil, "unknown": watch.inputUnknown]
}
sequenceRuntime.registerAction(method: "click") { request, core in
    guard let result = try sequenceSemantic.trySiblingPress(request, core: core) else { throw DriverFault("DRIVER_INTERNAL", "gated sibling press was not exercised") }
    return result
}
sequenceRuntime.register(method: "fixtureEvent") { request, _ in
    let args = (request.params["args"] as? [DriverObject])!.first!
    if let own = args["own"] as? String {
        // E5's session tap identified type 0 from Glide. The production carrier
        // itself is appKitDefined (13), as the no-post selftest proves. Retain
        // both possible counter effects, with no time advance.
        sequenceCounts[0, default: 0] &+= own == "both" ? 2 : 1
        sequenceCounts[13, default: 0] &+= own == "both" ? 2 : 1
    }
    let scope = args["scope"] as? String
    sequenceFront = scope == "target" ? 42 : scope == "unknown" ? nil : 99
    sequencePointer = sequenceFront
    if let type = driverInteger(args["type"]) { sequenceCounts[UInt32(type), default: 0] &+= 1 }
    return [:]
}
sequenceRuntime.register(method: "fixturePaths") { request, core in
    let map = core.maps["7"]!, window = core.inventory.fixture!["windows"] as! [DriverObject]
    if (request.params["args"] as? [String])!.first == "seed" {
        sequenceBefore = map
        sequenceParents = Dictionary(uniqueKeysWithValues: map.elements.values.compactMap { element in
            element.parent.map { (element.node.path, $0) }
        })
        let item = map.elements.values.first { $0.role == "AXMenuBarItem" }!
        sequenceMenu = item
        try core.menuInspection.record(item, window: window[0], sequence: core.person.inputSequence(), inventory: core.inventory)
        return [:]
    }
    let current = core.person.inputSequence()
    let menu = core.menuInspection.active(window[0], sequence: current)
    // This is DriverTree's actual capture witness, sampled through DriverPerson.
    let bound = try core.boundWindow(request.params, request: request)
    let tree = core.bindingWitness(bound, request: request)?.inputSequence == sequenceBefore!.binding?.witness.inputSequence
    return ["menu": menu, "tree": tree]
}
DispatchQueue.global().async { sequenceRuntime.serve() }
RunLoop.main.run()
