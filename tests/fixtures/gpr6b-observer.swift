// Only operating-system boundaries are inert. The compiled production observer,
// launch guard and authenticated driver wire make every decision.
let gpr6Center = NotificationCenter()
var gpr6Scenario = "", gpr6Opened = false, gpr6Restored = false
var gpr6PostRestoreSamples = 0
var gpr6RestoreCount = 0, gpr6Samples = 0, gpr6Lists = 0, gpr6Raced = false
final class GPR6App: NSObject {
    let processIdentifier: Int32
    let isTerminated = false
    let localizedName: String? = "Fixture person app"
    init?(processIdentifier: Int32) { self.processIdentifier = processIdentifier }
    func activate(options: NSApplication.ActivationOptions) -> Bool {
        gpr6RestoreCount += 1; gpr6Restored = true
        gpr6Center.post(name: NSWorkspace.didActivateApplicationNotification, object: nil,
            userInfo: [NSWorkspace.applicationUserInfoKey: self])
        return true
    }
}
func gpr6Start(_ pid: Int32) -> String? { pid == 800 ? "1.1" : "100.25" }
func gpr6AppStart(_ app: GPR6App) -> String? { gpr6Start(app.processIdentifier) }
func gpr6Person(_ started: Double) -> Bool { false }
func gpr6Frontmost() throws -> DriverFocusSnapshot {
    gpr6Samples += 1
    if gpr6Restored {
        gpr6PostRestoreSamples += 1
        if gpr6Scenario == "restore-race" && gpr6PostRestoreSamples == 2 {
            gpr6Restored = false
            gpr6Center.post(name: NSWorkspace.didActivateApplicationNotification, object: nil,
                userInfo: [NSWorkspace.applicationUserInfoKey: GPR6App(processIdentifier: 50)!])
        }
    }
    if gpr6Opened && !gpr6Restored && ((!gpr6Raced && gpr6Scenario == "mid-sample") || gpr6Scenario == "sample-churn") {
        gpr6Raced = true
        gpr6Center.post(name: NSWorkspace.didActivateApplicationNotification, object: nil,
            userInfo: [NSWorkspace.applicationUserInfoKey: GPR6App(processIdentifier: 50)!])
    }
    let pid: Int32 = gpr6Opened && !gpr6Restored ? 50 : 800
    return DriverFocusSnapshot(pid: pid, processStart: gpr6Start(pid)!, window: nil)
}
func gpr6Window(_ pid: Int32) -> CFTypeRef? {
    if gpr6Scenario == "final-wrong-window" && gpr6Restored && pid == 800 { return "other-window" as CFString }
    if gpr6Scenario == "window-disappeared" && gpr6Opened && pid == 800 { return nil }
    if gpr6Scenario.hasPrefix("unknown-") { return nil }
    if pid == 800 && gpr6Opened && ["wrong-window", "window-disappeared"].contains(gpr6Scenario) { return "other-window" as CFString }
    return (pid == 800 ? "person-window" : "target-window") as CFString
}
func gpr6Snapshot(_ budget: Double) throws -> DriverFocusSnapshot {
    let front = try gpr6Frontmost()
    return DriverFocusSnapshot(pid: front.pid, processStart: front.processStart, window: gpr6Window(front.pid))
}
func gpr6Windows() -> CFArray? {
    gpr6Lists += 1
    func row(_ id: Int, _ pid: Int) -> DriverObject {
        [kCGWindowOwnerPID as String: pid, kCGWindowLayer as String: 0,
         kCGWindowNumber as String: id, kCGWindowIsOnscreen as String: true]
    }
    return ([row(gpr6Scenario == "unknown-changed" && gpr6Opened ? 81 : 80, 800)] + (gpr6Scenario == "unknown-multiple" ? [row(81, 800)] : []) + [row(42, 50)]) as CFArray
}
// ggconvD L1 (D105): production has no observer restore; the gate's restricted
// launch ticket restores. This is the base observer restore from b632fdef9,
// kept as a base replay (D83) with only the OS boundary swapped.
extension GPR6Observer {
    func restore(_ proof: DriverLaunchRestoration, _ budget: Double) throws -> Bool {
        let elapsed = ProcessInfo.processInfo.systemUptime - proof.started
        guard budget > 0, elapsed >= 0, elapsed < 600,
              let previous = GPR6App(processIdentifier: proof.before.focus.pid), !previous.isTerminated,
              gpr6AppStart(previous) == proof.before.focus.processStart,
              Self.windowMatches(proof.before, budget), !gpr6Person(proof.started),
              gpr6Start(proof.pid) == proof.processStart else { return false }
        let current = try sample(budget)
        guard current.focus.pid == proof.pid, current.focus.processStart == proof.processStart,
              current.revision == proof.current.revision, current.spaceRevision == proof.before.spaceRevision,
              gpr6AppStart(previous) == proof.before.focus.processStart,
              gpr6Start(proof.pid) == proof.processStart, Self.windowMatches(proof.before, budget),
              !gpr6Person(proof.started) else { return false }
        // No activateAllWindows or ignoringOtherApps option, and no Space API.
        guard previous.activate(options: []) else { return false }
        let until = ProcessInfo.processInfo.systemUptime + min(0.1, budget)
        repeat {
            if let front = try? sample(max(0, until - ProcessInfo.processInfo.systemUptime)),
               front.focus.pid == proof.before.focus.pid, front.focus.processStart == proof.before.focus.processStart,
               (proof.before.focus.window != nil ? front.focus.same(proof.before.focus) :
                proof.before.onlyWindow != nil && front.onlyWindow == proof.before.onlyWindow && front.onActiveSpace) { return true }
            Thread.sleep(forTimeInterval: 0.01)
        } while ProcessInfo.processInfo.systemUptime < until
        return false
    }
}
func gpr6ObserverCase(_ scenario: String, _ request: DriverRequest) throws -> DriverObject {
    gpr6Scenario = scenario; gpr6Opened = false; gpr6Restored = false
    gpr6RestoreCount = 0; gpr6PostRestoreSamples = 0; gpr6Samples = 0; gpr6Lists = 0; gpr6Raced = false
    let observer = GPR6Observer()
    let identity = try DriverAppIdentity(["bundleId": "org.test.Editor", "path": "/fixture/Editor.app",
        "executablePath": "/fixture/Editor.app/Contents/MacOS/Editor", "codeIdentifier": "org.test.Editor",
        "teamIdentifier": "FIXTURE123", "cdHash": String(repeating: "a", count: 40)])
    let service = DriverAppLaunch(DriverAppLaunchProviders(disk: { _ in identity }, running: { _, _ in identity },
        snapshot: observer.sample, start: gpr6Start, launchApp: { _, _ in gpr6Opened = true; return (50, nil) },
        personInputSince: gpr6Person, restore: observer.restore))
    var ok = true, inputs = 0
    do { _ = try service.launch(identity, request: request) } catch { ok = false }
    if scenario == "repeat-activation" && gpr6Restored {
        gpr6Restored = false
        gpr6Center.post(name: NSWorkspace.didActivateApplicationNotification, object: nil,
            userInfo: [NSWorkspace.applicationUserInfoKey: GPR6App(processIdentifier: 50)!])
    }
    for _ in 0..<3 {
        do { try service.checkTicketed(request); inputs += 1 } catch { ok = false }
    }
    let reads = gpr6Lists, samples = gpr6Samples
    var elapsed = 0.0, windowMs = 0.0, addedReads = 0
    if ok {
        let initial = gpr6Lists, began = ProcessInfo.processInfo.systemUptime
        for _ in 0..<1000 { try service.checkTicketed(request) }
        elapsed = (ProcessInfo.processInfo.systemUptime - began) * 1000 / 1000
        addedReads = gpr6Lists - initial
        let windowBegan = ProcessInfo.processInfo.systemUptime
        for _ in 0..<1000 {
            let rows = GPR6Observer.windows(800)
            _ = GPR6Observer.onActiveSpace(rows)
            _ = GPR6Observer.onlyWindow(rows)
        }
        windowMs = (ProcessInfo.processInfo.systemUptime - windowBegan) * 1000 / 1000
    }
    return ["scenario": scenario, "ok": ok, "inputs": inputs, "restores": gpr6RestoreCount,
        "samples": samples, "lists": reads, "fixtureMsPerInput": elapsed, "fixtureWindowCheckMsPerInput": windowMs, "listsPer1000Inputs": addedReads]
}

final class GPR6Capture: DriverCaptureBackend {
    func preflight() -> Bool { true }
    func capture(_ target: DriverCaptureTarget, request: DriverRequest) throws -> DriverCapturedImage {
        let context = CGContext(data: nil, width: 400, height: 300, bitsPerComponent: 8, bytesPerRow: 1600,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        return DriverCapturedImage(image: context.makeImage()!, target: target)
    }
}
