import Foundation

// Shape: rt11d-notes-own-write.json's recorded TextEdit tree. Focus, selection,
// geometry changes, event timing and event sinks below are explicit test inputs.
var gpClock = 100.0
var gpMode = ""
var gpVariant = ""
var gpValue = ""
var gpDelayedText = ""
var gpRootBarPath = ""
var gpRange: [Int] = [0, 0]
var gpHeld = false
var gpPointerHeld = false
var gpPointer = 42
var gpReleasedAt = 0.0
var gpListening = true
var gpTouched = false
var gpShift = 0.0
var gpPersonScrolls = 0
var gpSelected = false
var gpCheckbox = "1"
var gpPosts: [DriverObject] = []
var gpCounters: [String: Int] = [:]
var gpNonce: Int64?
var gpWitness: DriverInputWitness!
var gpCore: DriverCore!
var gpTicks = 0
var gpStop: DriverStopTicket?
var gpSlowParent = false
// GPX2: injected HID onset counters and the time of each type's last advance.
var gpHID: [UInt32: UInt64] = [:]
var gpHIDAt: [UInt32: Double] = [:]
func gpAdvance(_ type: UInt32) { gpHID[type, default: 0] += 1; gpHIDAt[type] = gpClock }
// Strict mode rows (VoiceOver on, target frontmost) replace the no-grant effect rows.
// GPX2 recorded stops: the field changes at character gpAt. "gpx-key" adds one
// in-scope key-down onset there; the strict modes turn on one assistive input.
var gpAt = 0, gpTextUps = 0, gpFront = 42
let gpxAssist: [String: DriverAssistiveState] = [
    "gpx-vo": DriverAssistiveState(voiceOver: true, switchControl: false, speech: false),
    "gpx-sc": DriverAssistiveState(voiceOver: false, switchControl: true, speech: false),
    "gpx-speech": DriverAssistiveState(voiceOver: false, switchControl: false, speech: true),
    "gpx-mic-fail": DriverAssistiveState(voiceOver: false, switchControl: false, speech: nil)]
let gpStrictModes = ["own-scroll", "late-own-scroll", "after-own-scroll", "person-scroll", "late-person-scroll", "unrelated-scroll"]
func gpTransform(_ original: DriverObject?, _ path: String) -> DriverObject? {
    guard var row = original else { return nil }
    if row[kAXRoleAttribute] as? String == "AXTextArea" {
        row[kAXFocusedAttribute] = true; row[kAXValueAttribute] = gpValue
        row[kAXSelectedTextRangeAttribute] = gpRange
        row[kAXSelectedAttribute] = gpSelected
        if ["mid-scroll", "own-scroll", "late-own-scroll", "after-own-scroll", "person-scroll", "late-person-scroll"].contains(gpMode), var frame = row["frame"] as? DriverObject { frame["y"] = (frame["y"] as? Double ?? 0) + gpShift; row["frame"] = frame }
    }
    // Recorded AXScrollBar role and float AXValue, with injected position changes.
    if row[kAXRoleAttribute] as? String == "AXScrollBar", ["own-scroll", "late-own-scroll", "after-own-scroll", "person-scroll", "late-person-scroll"].contains(gpMode) {
        row[kAXValueAttribute] = (row[kAXValueAttribute] as? Double ?? 0) + gpShift / 1000
    }
    if gpMode == "unrelated-scroll", path == gpRootBarPath {
        row[kAXValueAttribute] = (row[kAXValueAttribute] as? Double ?? 0) + gpShift / 1000
    }
    if gpMode == "out-of-view", gpTouched, let children = row["children"] as? [DriverObject] {
        row["children"] = children.filter { !($0[kAXRoleAttribute] as? String == "AXCheckBox" && $0[kAXTitleAttribute] as? String == "Replace") }
    }
    if row[kAXRoleAttribute] as? String == "AXCheckBox", row[kAXTitleAttribute] as? String == "Replace" {
        row[kAXValueAttribute] = gpCheckbox
        if var frame = row["frame"] as? DriverObject { frame["y"] = (frame["y"] as? Double ?? 0) + gpShift; row["frame"] = frame }
    }
    return row
}
func gpEvent(_ type: UInt32, other: Bool = false, own: Bool = false, reused: Bool = false) {
    let pid = other ? 999 : 42
    var nonce: Int64? = nil
    if own {
        nonce = DriverOwnPosts.shared.record(type: type, target: 42)
        // Use the post's real monotonic time for the ownership match; the
        // fixture clock is used only by the pause scheduler.
        gpNonce = nonce
    } else if reused { nonce = gpNonce }
    gpWitness.receive(type, at: own ? ProcessInfo.processInfo.systemUptime : gpClock,
        sourcePID: own || reused ? Int64(getpid()) : 999, nonce: nonce,
        frontmostPID: pid, pointerPID: pid, scoped: true)
}
if CommandLine.arguments.contains("--selftest") {
    let ledger = DriverOwnPosts(pid: 42, now: { gpClock })
    let nonce = ledger.record(type: 10, target: 12)
    precondition(!ledger.consume(type: 10, sourcePID: 3, nonce: nonce, at: gpClock))
    precondition(ledger.consume(type: 10, sourcePID: 42, nonce: nonce, at: gpClock))
    precondition(!ledger.consume(type: 10, sourcePID: 42, nonce: nonce, at: gpClock))
    let staleAt = gpClock, stale = ledger.record(type: 22, target: 12); gpClock += 0.251
    precondition(!ledger.consume(type: 22, sourcePID: 42, nonce: stale, at: gpClock))
    precondition(!ledger.consume(type: 22, sourcePID: 42, nonce: stale, at: staleAt))
    let fallback = ledger.record(type: 1, target: 12)
    precondition(fallback > 0 && !ledger.consume(type: 1, sourcePID: 42, nonce: nil, at: gpClock))
    precondition(!ledger.consume(type: 1, sourcePID: 42, nonce: 0, at: gpClock))
    precondition(ledger.consume(type: 1, sourcePID: 42, nonce: fallback, at: gpClock))
    for type in [UInt32(0), 5, 13, 39, 63] { precondition(!DriverWitnessEvent.personType(type)) }
    for type in [UInt32(1), 6, 10, 12, 14, 22, 23, 24, 29, 32, 38] { precondition(DriverWitnessEvent.personType(type)) }
    // GPAUSE1_SELFTEST_BEGIN
    let source = CGEventSource(stateID: .privateState)!
    let prepared = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true)!
    gpClock += 0.5
    ledger.stamp(prepared, target: 12)
    precondition(ledger.consume(type: prepared.type.rawValue, sourcePID: 42,
        nonce: prepared.getIntegerValueField(.eventSourceUserData), at: Double(prepared.timestamp) / 1_000_000_000))
    var installs = 0, enabled = true
    let missing = DriverInputWitness(providers: DriverWitnessProviders(preflight: { false }, install: { _ in installs += 1; return true },
        enabled: { true }, secure: { false }, drain: { true }, now: { gpClock }))
    precondition(!missing.proof().up && installs == 0)
    var losses = 0
    let listening = DriverInputWitness(providers: DriverWitnessProviders(preflight: { true }, install: { _ in installs += 1; return true },
        enabled: { enabled }, secure: { false }, drain: { true }, now: { gpClock }))
    let listener = listening.observe { _, loss in if loss != nil { losses += 1 } }
    precondition(listening.proof().up && installs == 1)
    enabled = false
    precondition(!listening.proof().up && !listening.proof().up && losses == 1)
    listening.removeObserver(listener)
    let routes = DriverWitnessRoutes(), route = DriverWitnessRoute(routes, key: "fixture")
    try! route.admit(); route.posted(at: gpClock); route.echo(at: gpClock + 0.010); route.finish()
    try! route.admit(); route.posted(at: gpClock); route.echo(at: gpClock + 0.010); route.finish()
    try! route.admit() // Two echoes cannot deny the pid route.
    route.posted(at: gpClock); route.finish() // A clean post resets the streak.
    for _ in 0..<2 { route.posted(at: gpClock); route.echo(at: gpClock + 0.010); route.finish(); try! route.admit() }
    route.posted(at: gpClock); route.echo(at: gpClock + 0.010)
    var denied = false
    do { try route.admit() } catch { denied = true }
    precondition(denied)
    // Sampling may drain a tap whose callback needs the release registry.
    // The registry's final post check must not acquire the sampling mutex.
    let sampled = DispatchSemaphore(value: 0), unblock = DispatchSemaphore(value: 0)
    let polled = DispatchSemaphore(value: 0), posted = DispatchSemaphore(value: 0)
    let sample = DriverPersonSample(at: 100, quietAge: 10, frontmostPID: 42, pointerPID: 42)
    let person = DriverPerson(providers: DriverPersonProviders(sample: { sample }, now: { 100 }))
    let requestHistory = person.startRequestHistory()
    precondition(requestHistory.first.parentToken == nil && requestHistory.verdict == .quiet)
    // D157 (strip1a): a key the helper did not post is a resumable pause, like a pointer touch.
    requestHistory.observe(.keyboard, at: 100)
    precondition(requestHistory.verdict == .pointerPause)
    var blockSample = false
    let watch = DriverPersonWatch(sample: sample, pid: 42, providers: DriverPersonProviders(sample: {
        if blockSample { sampled.signal(); unblock.wait() }; return sample
    }, now: { 100 }), fresh: false)
    _ = try! watch.check(); blockSample = true
    let registry = DriverInputRelease()
    registry.setWitnessPostCheck { try watch.checkPostLatch() }
    DispatchQueue.global().async { _ = try? watch.check(); polled.signal() }
    precondition(sampled.wait(timeout: .now() + 1) == .success)
    DispatchQueue.global().async { try! registry.beginUnit(); registry.endUnit(); posted.signal() }
    let independent = posted.wait(timeout: .now() + 0.3) == .success
    unblock.signal()
    precondition(polled.wait(timeout: .now() + 1) == .success)
    if !independent { _ = posted.wait(timeout: .now() + 1) }
    precondition(independent)
    // GPAUSE1_SELFTEST_END
    print("{\"pass\":true}"); exit(0)
}
let gpConfig = try DriverJSON.decode(Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
gpMode = gpConfig["mode"] as? String ?? "quiet"
gpAt = gpConfig["at"] as? Int ?? 0
if gpMode.hasSuffix("-away") { gpFront = 99 }
if gpMode == "policy-other" { gpPointer = 99 }
gpVariant = gpConfig["variant"] as? String ?? ""
gpRootBarPath = gpConfig["rootBarPath"] as? String ?? ""
let gpFixture = gpConfig["fixture"] as! DriverObject
gpValue = gpConfig["value"] as! String
gpRange = [gpValue.utf16.count, 0]
gpClock = 99
gpWitness = DriverInputWitness(providers: DriverWitnessProviders(preflight: { !gpMode.hasPrefix("policy-") && !["no-grant", "missed-checkbox", "mid-scroll", "own-scroll", "late-own-scroll", "after-own-scroll", "person-scroll", "late-person-scroll", "unrelated-scroll"].contains(gpMode) },
    install: { _ in true }, enabled: { gpListening }, secure: { false }, drain: {
        if gpTouched && gpMode == "proof-timeout" { return false }
        if gpTouched && gpMode == "proof-overrun" { gpClock += 0.060 }
        return true
    }, now: { gpClock }))
gpClock = 100
func gpPoint() -> CGPoint? { CGPoint(x: gpPointer, y: 1) }
func gpOwner(at point: CGPoint?) -> Int? {
    if gpMode == "policy-covered" && gpTouched { return 99 }
    return point.map { Int($0.x) }
}
struct GPForeground { let processIdentifier: Int32 }
func gpForeground() -> GPForeground? { GPForeground(processIdentifier: Int32(gpFront)) }
func gpOnsetCounters(types: [UInt32] = DriverHIDOnsets.all) -> [UInt32: UInt64] {
    Dictionary(uniqueKeysWithValues: types.map { ($0, gpHID[$0] ?? 0) })
}
func gpPolicyKey() {
    if gpHeld { return }
    gpHeld = true; gpAdvance(10); gpFront = 99; gpClock += 1
}
func gpDelayMarker() {
    guard gpMode == "policy-delayed" else { return }
    // The marker cannot rely on a touch queued behind it on stdin.
    for _ in 0..<100 {
        if FileManager.default.fileExists(atPath: CommandLine.arguments[1] + ".key") { gpPolicyKey(); return }
        Thread.sleep(forTimeInterval: 0.002)
    }
}
var gpProviders = DriverPersonProviders(sample: {
    DriverPersonSample(at: gpMode.hasPrefix("stale-unit") && gpTicks == 0 ? 100 : gpClock, quietAge: 10, frontmostPID: gpFront, pointerPID: gpPointer, held: gpHeld || gpPointerHeld,
        keyboardHeld: gpHeld, pointerHeld: gpPointerHeld)
}, now: { gpClock }, wait: { interval in
    gpClock += interval; gpTicks += 1
    if gpMode == "stale-unit-scroll" && gpTicks == 1 { gpShift = 25 }
    if ["continuous", "tail-read"].contains(gpMode) { gpEvent(22) }
    if gpMode.contains("policy-") && gpTicks == 3 {
        gpReleasedAt = gpClock
        gpAdvance(gpHeld ? 11 : 2)
    }
    if gpTicks >= 3 { gpHeld = false; gpPointerHeld = false }
    if gpMode == "stop" && gpTicks == 2 { gpStop?.stop() }
}, inputSequence: {
    // The retained provider slot deliberately exposes the measured HID bank.
    // A revived counter guard must fail case 6 even if its tap filters are right.
    gpMode == "own" ? gpCounters.values.reduce(UInt64(0)) { $0 + UInt64($1) } : DriverPersonTouches.shared.epoch
}, witness: gpWitness)
gpProviders.hidCounters = { Dictionary(uniqueKeysWithValues: DriverHIDOnsets.all.map { ($0, gpHID[$0] ?? 0) }) }
if gpMode.contains("policy-") {
    // GPAUSE1_ONSET
    gpProviders.pointerOwner = { gpPointer }
    gpProviders.pointerOwnerAt = { gpOwner(at: $0) }
    gpProviders.requestHIDCounters = {
        Dictionary(uniqueKeysWithValues: (DriverHIDOnsets.all + [11, 2, 4, 26]).map { ($0, gpHID[$0] ?? 0) })
    }
}
gpProviders.hidAges = { Dictionary(uniqueKeysWithValues: DriverHIDOnsets.all.map { ($0, gpHIDAt[$0].map { max(0, gpClock - $0) } ?? 3600) }) }
gpProviders.assistive = { gpStrictModes.contains(gpMode) ? DriverAssistiveState(voiceOver: true, switchControl: false, speech: false) :
    gpxAssist[gpMode.replacingOccurrences(of: "-away", with: "")] ?? .off }
gpCore = DriverCore(fixture: gpFixture, personProviders: gpProviders)
let gpRuntime = DriverRuntime(core: gpCore, nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!,
    clipboardCount: { gpMode == "clipboard" && gpTicks >= 2 ? 1 : 0 })
func gpTouchAfterPost(_ type: UInt32) {
    guard !gpTouched else { return }
    if gpMode == "mid-click" && type == 1 || gpMode == "mid-drag" && type == 6 {
        gpTouched = true; gpEvent(22)
    }
}
// DriverGate.dispatchFault and DriverGate.uncertain for a registry result that sent nothing.
func gpGateRefusal(_ result: DriverGateCGResult, _ request: DriverRequest) -> DriverFault {
    var fault: DriverFault
    switch result {
    case .stopped: fault = DriverFault("USER_STOPPED", site: .stopUserStopped)
    case .person: fault = DriverPersonWatch.historyRefusal()
    case .expired: fault = DriverFault("DEADLINE_EXCEEDED", unhealthy: true, site: .protocolDeadlineExceeded2)
    case .unresolved, .dispatched: fault = DriverFault("ACTION_UNCONFIRMED", unhealthy: true, site: .stopActionUnconfirmed)
    }
    // inputTicketPosted() includes the history's effectWasStarted, as DriverGate.uncertain does.
    if request.inputTicketPosted() {
        fault.disposition.merge(["delivery": "sent-unverified", "retry": "read-first", "requiresRead": true]) { _, new in new }
    } else if fault.disposition["delivery"] == nil {
        fault.disposition["delivery"] = "not-sent"
        if fault.disposition["retry"] == nil { fault.disposition["retry"] = "safe" }
    }
    return fault
}
// D157 (strip1a): a pointer down must leave the gate's own Hold, which the route's release tracking requires. The
// fixture therefore sends through the production sink (DriverPointerNativeSink), whose fixture build routes each
// effect to DriverGateFixtureCounter, and records the posted step here. Stop, person yield and unwind spend the Hold
// in production code.
struct GPPrepared: DriverPointerPrepared {
    let steps: [DriverPointerStep]
    let inner: DriverPointerPrepared
    func validate(_ index: Int) throws { try inner.validate(index) }
    func send(_ index: Int) throws {
        let spec = steps[index].event
        try inner.send(index)
        _ = DriverGateFixtureCounter.shared.drain()
        gpPosts.append(["type": spec.type.rawValue, "x": spec.point.x, "y": spec.point.y, "at": gpClock])
        gpTouchAfterPost(spec.type.rawValue)
    }
    func release(_ index: Int) throws {
        try inner.release(index)
        let posted = DriverGateFixtureCounter.shared.drain()
        guard !posted.isEmpty, let spec = steps[index].release else { return }
        gpPosts.append(["type": spec.type.rawValue, "x": spec.point.x, "y": spec.point.y, "at": gpClock, "release": true])
    }
}
// As DriverPointerNativeSink: a caller without a bound request has no ticket and sends nothing.
struct GPSink: DriverPointerSink {
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared {
        try prepare(steps, window: window, target: .unbound)
    }
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow,
                 target: DriverPointerGateTarget) throws -> DriverPointerPrepared {
        guard target.request != nil else { throw DriverInputTicket.missing("pointer-target") }
        return GPPrepared(steps: steps, inner: try DriverPointerNativeSink().prepare(steps, window: window, target: target))
    }
}
let gpKeyboard = DriverKeyboard(layout: { ["w": DriverKeyboardMapping(keyCode: 13, modifiers: [])] }, makeEvent: { spec in
    return { pid in
        gpPosts.append(spec.json.merging(["at": gpClock]) { _, new in new })
        if ["mid-chord", "mid-character"].contains(gpMode), spec.type == "keyDown", !gpTouched {
            gpTouched = true; gpEvent(10)
        }
        if spec.type == "keyUp", let text = spec.unicode, gpMode.hasPrefix("gpx-") {
            gpValue += text; gpRange = [gpValue.utf16.count, 0]; gpTextUps += 1
            // The recorded shape: the field changes by itself (or by a person) right after character gpAt.
            if gpTextUps == gpAt { gpValue += ".example"; gpRange = [gpValue.utf16.count, 0]; if gpMode == "gpx-key" { gpAdvance(10) } }
            return
        }
        if spec.type == "keyUp", let text = spec.unicode {
            if ["late-own-scroll", "late-person-scroll"].contains(gpMode) { gpDelayedText = text; return }
            gpValue += text; gpRange = [gpValue.utf16.count, 0]
            if gpMode == "mid-type", !gpTouched {
                gpTouched = true; gpValue += "person"; gpRange = [gpValue.utf16.count, 0]; gpEvent(10)
            }
            if gpMode == "resume-type", !gpTouched { gpTouched = true; gpEvent(22) }
            if ["own-scroll", "after-own-scroll", "unrelated-scroll", "person-scroll"].contains(gpMode) { gpShift += 10 }
            if gpMode == "person-scroll" && !gpTouched { gpTouched = true; gpPersonScrolls += 1; gpShift += 25 }
        }
    }
}, pause: {}, beforeInput: { request, core in try core.checkPersonBeforeInput(request) })
gpRuntime.registerRuntimeInputs(pointerSink: GPSink(), keyboard: gpKeyboard)
gpRuntime.register(method: "ping") { _, _ in ["protocol": driverProtocol, "apiVersion": driverAPIVersion, "build": driverBuild, "methods": gpRuntime.methods, "personStart": true] }
gpRuntime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
if gpMode == "replay-policy-cost" {
    gpRuntime.registerSettleAndPerson()
} else {
    gpRuntime.register(method: "personState") { request, core in try core.person.state(window: core.inventory.bound(request.params)) }
}
gpRuntime.register(method: "fixtureStats") { _, _ in ["posts": gpPosts, "ticks": gpTicks, "time": gpClock, "counters": gpCounters, "personScrolls": gpPersonScrolls, "releasedAt": gpReleasedAt] }
gpRuntime.register(method: "fixtureTouch") { request, _ in
    gpTouched = true
    switch gpMode {
    case "policy-delayed": gpPolicyKey()
    case "policy-drag", "policy-other", "tap-policy-drag", "policy-covered":
        gpPointerHeld = true; gpAdvance(1)
        if gpMode == "tap-policy-drag" { gpEvent(1) }
        gpPointer = 99; gpAdvance(6)
        gpClock += 1
    case "policy-key", "tap-policy-key":
        gpHeld = true; gpAdvance(10)
        if gpMode == "tap-policy-key" { gpEvent(10) }
        gpFront = 99
        gpClock += 1
    case "proof-timeout", "proof-overrun": break
    case "held-command": gpHeld = true; gpEvent(12)
    case "scroll", "out-of-view": gpShift = 25; gpEvent(22)
    case "selection": gpSelected = true; gpEvent(1)
    case "continuous": gpEvent(22)
    case "stop": gpEvent(22)
    case "other": for type in [UInt32(1), 22] { gpEvent(type, other: true) }
    case "other-key": gpEvent(10, other: true)
    case "motion": for _ in 0..<30 { gpClock += 1; gpEvent(5) }
    case "lost": gpListening = false; gpWitness.invalidate("tap-disabled")
    case "lost-key":
        gpListening = false; gpWitness.invalidate("tap-disabled")
        gpAdvance(10)
    case "lost-tap-key":
        gpEvent(10, other: true)
        gpListening = false; gpWitness.invalidate("tap-disabled")
    case "missed-checkbox": gpCheckbox = "0"; gpAdvance(1)
    case "no-grant": gpPointerHeld = true
    case "own":
        // hid.log measured counters, not tap event types. Replay its six
        // signatures in an inert OS bank. Production must never consult it.
        for index in 0..<6 {
            for type in [UInt32(0)] + Array(UInt32(32)...63) { gpCounters[String(type), default: 0] += 1 }
            gpEvent(13, own: true); gpEvent(0, own: true)
            if index % 2 == 0 {
                gpCounters["2", default: 0] += 1
                // A separately constructed release tests the ledger's type-2
                // path. The recording does not prove this tap echo occurs.
                gpEvent(2, own: true)
            }
        }
    case "reused": gpEvent(10, own: true); gpEvent(10, reused: true)
    default: gpEvent(UInt32(driverInteger((request.params["args"] as? [DriverObject])?.first?["type"]) ?? 10))
    }
    return [:]
}
DispatchQueue.global().async { gpRuntime.serve() }
RunLoop.main.run()
