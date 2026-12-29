// Timing from the GKB2 row ids; all providers and posts are inert.
let control = try DriverJSON.decode(Data(readLine()!.utf8))
if control["launch"] as? Bool == true {
    let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": "fixture", "id": 1,
        "method": "pressKey", "params": [:], "deadline": Int(Date().timeIntervalSince1970 * 1000) + 30000], nonce: "fixture", previous: 0)
    let identity = try DriverAppIdentity(["bundleId": "org.test.Editor", "path": "/fixture/Editor.app",
        "executablePath": "/fixture/Editor.app/Contents/MacOS/Editor", "codeIdentifier": "org.test.Editor",
        "teamIdentifier": "FIXTURE123", "cdHash": String(repeating: "a", count: 40)])
    var full = 0, cheap = 0, moved = false, alive = true
    func snapshot() -> DriverLaunchSnapshot {
        DriverLaunchSnapshot(focus: DriverFocusSnapshot(pid: moved ? 42 : 1, processStart: "start", window: nil),
            revision: 0, activations: [:], spaceRevision: 0, onActiveSpace: true, app: nil)
    }
    let service = DriverAppLaunch(DriverAppLaunchProviders(disk: { _ in identity }, running: { _, _ in identity },
        snapshot: { _ in full += 1; return snapshot() }, start: { _ in alive ? "start" : nil }, launchApp: { _, _ in (42, nil) },
        keySnapshot: { _ in cheap += 1; return snapshot() }))
    _ = try service.launch(identity, request: request)
    let before = full
    moved = control["moved"] as? Bool == true; alive = control["lost"] as? Bool != true
    var output: DriverObject = [:]
    do { try service.checkKeyPost(request) } catch let fault as DriverFault { output["error"] = fault.code }
    output["full"] = full - before; output["cheap"] = cheap
    print(String(data: try JSONSerialization.data(withJSONObject: output), encoding: .utf8)!); exit(0)
}
var time = 0.0, active = false, person = false, keys = 0, activations = 0, fullActive = 0
var traces = [DriverObject](), recoveryRecords = [String]()
var sampleElapsed = 0.0, deactivation: Double?
func gkb2bNow() -> Double { time }
let hungAccess = DriverTextAccess(application: { _ in "app" as CFString }, isElement: { _ in true }, pid: { _ in 42 },
    copy: { _, _, budget in time += min(0.1, max(0, budget)); var fault = DriverFault("AX_UNAVAILABLE"); fault.axError = -25204; throw fault }, settable: { _, _, _ in false })
let registry = DriverInputRelease()
// The guard is suspended until another thread has actually tried the
// recursive registry lock. A busy lock is an observation, never a timeout.
extension DriverInputRelease {
    func stopFromGuardProbe() -> Bool {
        guard lock.try() else { return false }
        defer { lock.unlock() }
        _ = stop()
        return true
    }
}
let guardProbe = DispatchSemaphore(value: 0)
let guardReturned = DispatchSemaphore(value: 0)
let stopFinished = DispatchSemaphore(value: 0)
var stopStarted = false, stopBeforeActivation = false
let focus = DriverFocusBelief(providers: DriverFocusProviders(heldModifiers: { 0 },
    snapshot: { _ in DriverFocusSnapshot(pid: 1, processStart: "owner", window: nil) },
    belief: { _, budget in
        if !active && control["sampleHung"] as? Bool == true {
            time += budget; throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=belief-timeout")
        }
        time += (control[active ? "establish" : "cleanup"] as? Double ?? 0) / 1000
        return active
    }, makeEvent: { state in { _ in
        active = state
        if !state { deactivation = time }
        if state && control["stopActivated"] as? Bool == true { _ = registry.stop() }
        if state { activations += 1; time += (control["activation"] as? Double ?? 0) / 1000 }
    } }, now: { time }, pause: { time += $0 }, restore: { _, _, _ in false },
    frontmost: { DriverFocusSnapshot(pid: 1, processStart: "owner", window: nil) },
    personInputSince: { _ in false }, targetPersonWatch: true), trace: { traces.append($0) })
var output: DriverObject = [:]
do {
    output = try focus.run(pid: 42, background: false, restoreFocus: false,
        check: { if active { fullActive += 1 }; time += (control["witness"] as? Double ?? 0) / 1000 }, identity: {},
        cheapCheck: {
            if control["stopDuringGuard"] as? Bool == true && !stopStarted {
                stopStarted = true
                DispatchQueue.global().async {
                    if let ms = control["hostMs"] as? Int { Thread.sleep(forTimeInterval: Double(ms) / 1000) }
                    stopBeforeActivation = registry.stopFromGuardProbe()
                    guardProbe.signal()
                    if !stopBeforeActivation {
                        precondition(guardReturned.wait(timeout: .now() + 2) == .success)
                        _ = registry.stop()
                    }
                    stopFinished.signal()
                }
                precondition(guardProbe.wait(timeout: .now() + 2) == .success)
                defer { guardReturned.signal() }
                if stopBeforeActivation { throw DriverFault("USER_STOPPED") }
            }
            if registry.revoked { throw DriverFault("USER_STOPPED") } }, witnessStarted: 0,
        cleanupReserve: { (control["reserveMs"] as? Double ?? 20) / 1000 },
        clickInterval: control["click"] as? Bool == true, cleanupAfterInterval: true, keyInterval: control["click"] as? Bool != true, inputRelease: registry,
        willActivate: { recoveryRecords.append("begin"); time += (control["recordMs"] as? Double ?? 0) / 1000 },
        admit: { person = control["personAtAdmit"] as? Bool == true }) { guardInput, _ in
            if control["sampleHung"] as? Bool == true {
                let began = time
                defer { sampleElapsed = time - began }
                _ = try DriverKeyboardTarget.sample(42, windowID: "7", budget: 30, root: "7" as CFString, access: hungAccess)
            }
            for _ in 0..<4 { try guardInput(); keys += 1 }; return [:]
        }
    if recoveryRecords.last == "begin" { recoveryRecords.append("cleared") }
} catch let fault as DriverFocusFault {
    output["error"] = (fault.cause as? DriverFault)?.message ?? "unknown"; output["beliefCleared"] = fault.beliefCleared
    output["unhealthy"] = fault.unhealthy
    if (fault.beliefCleared || fault.activationCancelled) && recoveryRecords.last == "begin" { recoveryRecords.append("cleared") }
}
catch let fault as DriverFault { output["error"] = fault.message }
if stopStarted { precondition(stopFinished.wait(timeout: .now() + 2) == .success) }
output["stopBeforeActivation"] = stopBeforeActivation
output["sampleElapsedMs"] = sampleElapsed * 1000; output["deactivationMs"] = deactivation.map { $0 * 1000 }
output["recoveryRecords"] = recoveryRecords
output["registryConfirmed"] = registry.confirmed
output["keys"] = keys; output["activations"] = activations; output["fullActive"] = fullActive
if let trace = traces.last { output["fakeActiveMs"] = trace["fakeActiveMs"]; output["beliefCleared"] = trace["beliefCleared"] }
print(String(data: try JSONSerialization.data(withJSONObject: output), encoding: .utf8)!)
