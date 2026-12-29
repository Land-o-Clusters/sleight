// Providers and sinks are inert. Recorded AX structure arrives on stdin.
// Timing, person input and process loss below are adversarial controls.
setbuf(stdin, nil)
let data = try DriverJSON.decode(Data(readLine()!.utf8))
let scenario = CommandLine.arguments.dropFirst().first ?? "normal"
final class GKB2Log {
    private let lock = NSLock()
    private var rows = [DriverObject]()
    func add(_ event: String, _ fields: DriverObject = [:]) {
        lock.lock(); defer { lock.unlock() }
        var row = fields; row["event"] = event; row["at"] = ProcessInfo.processInfo.systemUptime
        rows.append(row)
        var bytes = try! JSONSerialization.data(withJSONObject: row); bytes.append(10)
        FileHandle.standardError.write(bytes)
    }
    func all() -> [DriverObject] { lock.lock(); defer { lock.unlock() }; return rows }
}
let log = GKB2Log()
func gkb2Deadline(_ value: Double) -> Double { log.add("deadline-budget", ["seconds": value]); return value }
if scenario.hasPrefix("direct-") {
    let mode = String(scenario.dropFirst(7)), registry = DriverInputRelease()
    if mode == "generation" {
        try registry.runLegacyDispatch("belief", release: { log.add("first-clear") }) {}
        _ = registry.armBeliefDeadline()
        try registry.unwind("belief") { log.add("first-clear") }
        Thread.sleep(forTimeInterval: 0.1)
        try registry.runLegacyDispatch("belief", release: { log.add("second-clear") }) {}
        Thread.sleep(forTimeInterval: 0.35)
        let before = log.all()
        try registry.unwind("belief") { log.add("second-clear") }
        print(String(data: try JSONSerialization.data(withJSONObject: ["events": before]), encoding: .utf8)!)
        exit(0)
    }
    if mode == "person-guard" {
        var clock = 100.0
        let providers = DriverPersonProviders(sample: { DriverPersonSample(at: clock, quietAge: 0, frontmostPID: 42, pointerPID: 42, held: true) },
            now: { clock }, wait: { clock += max(0.1, $0) })
        let core = DriverCore(fixture: data, personProviders: providers)
        let nonce = String(repeating: "a", count: 64)
        let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": 1,
            "method": "pressKey", "params": ["windowId": "7", "processStart": "1.2", "args": ["cmd+b"]],
            "deadline": Int(Date().timeIntervalSince1970 * 1000) + 30000], nonce: nonce, previous: 0)
        request.focusBeliefActive = true
        var result: DriverObject = [:]
        do { try core.checkPerson(request, waitBeforeAdmission: true) }
        catch let fault as DriverFault { result["fault"] = fault.code }
        catch { result["fault"] = "person-wait" }
        result["events"] = log.all()
        print(String(data: try JSONSerialization.data(withJSONObject: result), encoding: .utf8)!)
        exit(0)
    }
    var time = 0.0, active = false, person = false, front = false, alive = true, reads = [Double]()
    let focus = DriverFocusBelief(providers: DriverFocusProviders(heldModifiers: { 0 },
        snapshot: { _ in DriverFocusSnapshot(pid: 90, processStart: "owner", window: nil) },
        belief: { _, budget in
            if active { return mode != "never-true" }
            reads.append(budget)
            if mode == "hung" { time += budget; throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=belief-timeout") }
            if mode == "late-proof" || mode == "proof-reserve" {
                time += min(0.06, budget)
                if budget < 0.06 { throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=belief-timeout") }
            }
            return false
        }, makeEvent: { state in { pid in active = state; log.add(state ? "activate" : "deactivate", ["pid": Int(pid), "virtual": time]) } },
        now: { time }, pause: { time += $0 }, restore: { _, _, _ in false },
        frontmost: {
            log.add("frontmost")
            if mode == "frontmost-failure" && person { throw DriverFault("KEY_FOCUS_UNAVAILABLE") }
            return DriverFocusSnapshot(pid: front ? 42 : 90, processStart: front ? "1.2" : "owner", window: nil)
        },
        personInputSince: { _ in person }, targetPersonWatch: true), trace: { log.add("trace", $0) })
    var result: DriverObject = [:]
    do {
        result = try focus.run(pid: 42, background: false, restoreFocus: false,
            check: { if person && mode != "other-person" { throw DriverFault("PERSON_TOOK_OVER") } }, identity: {},
            cleanupIdentity: { log.add("identity"); if !alive { throw DriverFault("IDENTITY_CHANGED") } },
            remaining: { max(0, 30 - time) }, cleanupAfterInterval: true, keyInterval: true, inputRelease: registry,
            stopRequested: { registry.revoked },
            admit: { if mode == "person-before" { registry.yieldForPerson() } }) { guardInput, _ in
                if mode == "late-proof" { time += 0.45; try guardInput() }
                if mode == "proof-reserve" { time += 0.35 }
                if mode == "stop-read" { _ = registry.stop(); throw DriverFault("USER_STOPPED") }
                if mode == "hung" { time += 0.1; throw DriverFault("KEY_FOCUS_UNAVAILABLE", unhealthy: true) }
                if mode == "identity" { alive = false; _ = registry.stop(); try guardInput() }
                for index in 0..<4 {
                    try registry.runLegacyDispatch("keyboard", release: { log.add("key-release") }, finishing: index == 3) { log.add("key", ["pid": 42]) }
                    if index == 0 && ["person", "other-person", "frontmost-failure"].contains(mode) {
                        person = true; front = mode != "other-person"
                        if front { registry.yieldForPerson() }
                    }
                    try guardInput()
                }
                return [:]
            }
    } catch let failure as DriverFocusFault {
        result = ["fault": (failure.cause as? DriverFault)?.code ?? "unknown", "unhealthy": failure.unhealthy,
            "beliefCleared": failure.beliefCleared, "targetFrontmost": failure.targetFrontmost]
    }
    result["events"] = log.all(); result["clearBudgets"] = reads
    print(String(data: try JSONSerialization.data(withJSONObject: result), encoding: .utf8)!)
    exit(0)
}
let core = DriverCore(fixture: data)
let runtime = DriverRuntime(core: core, nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!)
var active = scenario == "recovery", stalled = false, posted = 0
let focus = DriverFocusBelief(providers: DriverFocusProviders(heldModifiers: { 0 },
    snapshot: { _ in DriverFocusSnapshot(pid: 90, processStart: "owner", window: nil) },
    belief: { _, budget in
        if !active { log.add("clear-read", ["budget": budget]) }
        return active
    }, makeEvent: { state in { pid in active = state; log.add(state ? "activate" : "deactivate", ["pid": Int(pid)]) } },
    now: { ProcessInfo.processInfo.systemUptime }, pause: { Thread.sleep(forTimeInterval: $0) },
    restore: { _, _, _ in false }, frontmost: {
        if scenario == "frontmost-failure" && posted > 0 { log.add("frontmost-failed"); throw DriverFault("KEY_FOCUS_UNAVAILABLE") }
        return DriverFocusSnapshot(pid: 90, processStart: "owner", window: nil)
    }, personInputSince: { _ in scenario == "frontmost-failure" && posted > 0 }, targetPersonWatch: true))
let keys = DriverKeyboard(layout: { ["b": DriverKeyboardMapping(keyCode: 11, modifiers: [])] },
    makeEvent: { spec in { pid in posted += 1; log.add(spec.type, ["pid": Int(pid), "flags": spec.flags]) } },
    pause: {}, focus: focus, intervalGuards: { request, _ in
        return (check: { try request.check() }, identity: {
            if scenario == "frontmost-failure" && active && posted > 0 {
                request.inputRelease?.yieldForPerson()
                throw DriverFault("PERSON_TOOK_OVER")
            }
            if active && posted > 0 && !stalled && ["stop", "retire", "deadline"].contains(scenario) {
                stalled = true; log.add("sample-stalled")
                if scenario == "deadline" { Thread.sleep(forTimeInterval: 0.7) }
                else {
                    for _ in 0..<(scenario == "retire" ? 5 : 1) { Thread.sleep(forTimeInterval: 0.1) }
                }
                log.add("sample-returned")
            }
        })
    }, beforeInput: { _, _ in })
keys.register(in: runtime) { failure in
    var fault = DriverFault(failure.code, unhealthy: failure.unhealthy)
    fault.disposition["delivery"] = failure.delivery; fault.disposition["retry"] = failure.delivery == "not-sent" ? "safe" : "read-first"
    return fault
}
let semantic = DriverSemantic(beforeInput: { _, _ in }, menuFocus: focus)
runtime.register(method: "ping") { _, _ in ["protocol": driverProtocol, "apiVersion": driverAPIVersion, "build": driverBuild, "methods": runtime.methods] }
runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
runtime.register(method: "verifyWindowIdentity") { request, core in ["window": try core.boundWindow(request.params, request: request).window] }
runtime.registerSettleAndPerson()
runtime.register(method: "recoverMenuBelief") { request, core in
    log.add("recover", request.params)
    return try semantic.recoverMenuBelief(request, core: core)
}
runtime.register(method: "fixtureStats") { _, _ in ["events": log.all()] }
DispatchQueue.global().async { runtime.serve() }
RunLoop.main.run()
