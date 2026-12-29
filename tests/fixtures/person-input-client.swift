let personMutation = CommandLine.arguments.dropFirst().first ?? "none"
func personRow(_ name: String, _ pass: Bool) {
    let row: DriverObject = ["name": name, "pass": pass]
    FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: row) + Data([10]))
}
func personRules() throws {
    func sample(_ at: Double = 100, idle: Double = 10, began: Double? = nil, sequence: UInt64 = 7,
                front: Int = 321, pointer: Int? = nil, held: Bool = false) -> DriverPersonSample {
        DriverPersonSample(at: at, quietAge: idle, frontmostPID: front, pointerPID: pointer, held: held)
    }
    func check(_ name: String, before: DriverPersonSample = sample(), after: DriverPersonSample, expected: String?) throws {
        let watch = DriverPersonWatch(sample: before, pid: 321, providers: DriverPersonProviders(sample: { after }, now: { after.at }), fresh: false)
        personRow(name, try watch.check() == expected)
    }
    try check("descheduling gap cannot manufacture input", after: sample(100.020, idle: 10, began: 100), expected: nil)
    try check("key exactly during own post revokes input", after: sample(100.001, idle: 0, sequence: 8), expected: "person-took-over")
    try check("pointer motion during drag revokes input", before: sample(front: 999), after: sample(100.001, idle: 0, sequence: 8, front: 999, pointer: 321), expected: "person-took-over")
    try check("down and up between polls revokes input", after: sample(100.002, idle: 0.002, sequence: 9), expected: "person-took-over")
    try check("person then synthetic same-type event still revokes input", after: sample(100.001, idle: 10.001, sequence: 9), expected: "person-took-over")
    try check("sub-three-ms event is retained by counter", after: sample(100.001, idle: 10, sequence: 8), expected: "person-took-over")
    try check("other app input has no effect", before: sample(front: 999), after: sample(100.001, idle: 0, sequence: 8, front: 999), expected: nil)
    try check("held key remains active without a counter change", after: sample(101, idle: 11, held: true), expected: "person-active")
    try check("counter wrap invalidates input", after: sample(101, idle: 11, sequence: 0), expected: "person-took-over")
    try check("quiet private input cannot change witness by scheduling", after: sample(102, idle: 12), expected: nil)
    for mode in ["expired", "incoherent"] {
        var after = sample(101, idle: 11); after.coherent = mode != "incoherent"
        let watch = DriverPersonWatch(sample: sample(), pid: 321,
            providers: DriverPersonProviders(sample: { after }, now: { mode == "expired" ? 101.501 : 101 }), fresh: false)
        do { _ = try watch.check(); personRow("sampling \(mode) refuses without asserting person input", false) }
        catch let fault as DriverFault { personRow("sampling \(mode) refuses without asserting person input", fault.code == "PERSON_TOOK_OVER" && fault.disposition["personTookOver"] as? Bool == false) }
    }

}
if !CommandLine.arguments.contains("--server") { try personRules(); exit(0) }

// The native runtime and actual driver client exchange authenticated stdin
// frames. Every desktop, session, clock, tree and post sink stays in memory.
var fixtureTime = 100.0, fixtureIdle = 10.0, fixtureSequence: UInt64 = 7, fixtureFront = 321, fixtureHeld = false
var fixtureCoherent = true, fixtureKeys: [Int] = [], fixtureModifiers: UInt64 = 0, fixtureEndFront: Int? = nil
var fixtureIncoherentOnce = false
let frame: DriverObject = ["x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0]
let fixtureWindow: DriverObject = ["windowId": "42", "pid": 321, "processStart": "start", "bundleId": "test.person", "app": "Person", "bounds": frame, "onScreen": true, "hidden": false, "layer": 0]
let fixture: DriverObject = ["apps": [["id": "test.person", "name": "Person", "pid": 321, "processStart": "start"]], "windows": [fixtureWindow],
    "trees": ["42": ["AXRole": "AXWindow", "AXMain": true, "AXMinimized": false, "AXFullScreen": false, "pid": 321, "frame": frame, "children": []]]]
let providers = DriverPersonProviders(sample: {
    let coherent = fixtureCoherent && !fixtureIncoherentOnce
    fixtureIncoherentOnce = false
    return DriverPersonSample(at: fixtureTime, quietAge: fixtureIdle, frontmostPID: fixtureFront, pointerPID: nil,
        held: fixtureHeld || DriverPersonProviders.heldKeys { fixtureKeys.contains(Int($0)) },
        endFrontmostPID: fixtureEndFront)
}, now: { fixtureTime }, wait: { seconds in fixtureTime += seconds; fixtureIdle += seconds })
let core = DriverCore(fixture: fixture, personProviders: providers)
let runtime = DriverRuntime(core: core, nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!)
var posts = 0
runtime.register(method: "ping") { _, _ in ["protocol": driverProtocol, "apiVersion": 2, "build": driverBuild, "methods": runtime.methods] }
runtime.register(method: "personState") { request, core in try core.person.state(window: core.inventory.bound(request.params)) }
runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
runtime.register(method: "fixtureChange") { request, _ in
    fixtureTime += 0.001; fixtureIdle = 0; fixtureSequence += 1
    fixtureFront = driverInteger((request.params["args"] as? [Any])?.first) ?? 321
    return [:]
}
runtime.register(method: "fixtureStats") { _, _ in ["posts": posts] }
runtime.register(method: "fixtureSet") { request, _ in
    let value = (request.params["args"] as? [DriverObject])?.first ?? [:]
    if let front = driverInteger(value["front"]) { fixtureFront = front }
    fixtureEndFront = driverInteger(value["endFront"])
    if let at = value["at"] as? Double { fixtureTime = at }
    if let idle = value["idle"] as? Double { fixtureIdle = idle }
    if let sequence = driverInteger(value["sequence"]) { fixtureSequence = UInt64(sequence) }
    if let coherent = value["coherent"] as? Bool { fixtureCoherent = coherent }
    fixtureIncoherentOnce = value["incoherentOnce"] as? Bool ?? false
    if let keys = value["keys"] as? [Int] { fixtureKeys = keys }
    if let flags = driverInteger(value["modifiers"]) { fixtureModifiers = UInt64(flags) }
    return [:]
}
runtime.registerAction(method: "pressKey") { request, core in
    var focus = DriverFocusProviders.system
    focus.secureInput = { false }; focus.heldModifiers = { fixtureModifiers }; focus.targetPersonWatch = true
    try DriverFocusBelief(providers: focus, trace: { _ in }).preflight()
    try core.checkPersonBeforeInput(request)
    try request.admitInput(); posts += 1
    return ["window": fixtureWindow, "delivery": "sent-unverified", "retry": "read-first"]
}
runtime.registerAction(method: "click") { request, core in
    try core.checkPersonBeforeInput(request)
    try request.admitInput(); posts += 1
    return ["window": fixtureWindow, "delivery": "sent-unverified", "retry": "read-first"]
}
DispatchQueue.global().async { runtime.serve() }
RunLoop.main.run()
