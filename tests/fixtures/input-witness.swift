// Inert metadata and held-state adapters. Event metadata follows
// giw1-away-20261111/metadata.jsonl. Media, gesture and failure rows are injected
// adversarial inputs, never live receipts. No AX window-number property is used.
var witnessClock = 100.0
let witnessMutation = CommandLine.arguments.dropFirst().first ?? "none"
var witnessPID = 300
final class WitnessWorld {
    let pid: Int
    var at = 100.0 { didSet { witnessClock = at } }
    var listen = true, taps = true, secure = false, enabled = true, drainOK = true, drainDelay = 0.0
    var installs = 0, front: Int, pointer: Int, key = false, button = false, sampleDelay = 0.0
    // GPX2: injected HID onset counters and per-type ages (seconds since).
    var counters: [UInt32: UInt64] = Dictionary(uniqueKeysWithValues: DriverHIDOnsets.all.map { ($0, UInt64(5)) })
    var ages: [UInt32: Double] = Dictionary(uniqueKeysWithValues: DriverHIDOnsets.all.map { ($0, 3600.0) })
    var ageReads = 0
    var hidAge = 194195.0, deviceAge = 600.0, sessionAge = 600.0
    var fallbackProviders: DriverPersonProviders {
        var p = providers
        p.fallbackAge = DriverInputAge(witness: witness, read: {
            self.ageReads += 1
            return (self.hidAge, self.sessionAge, self.deviceAge)
        }).age
        return p
    }
    var callback: ((UInt32, Double) -> Void)?
    // gpx2e: the counter reader returns nothing (a provider that can fail).
    var countersFail = false
    init() { witnessPID += 1; pid = witnessPID; front = pid; pointer = pid; witnessClock = at }
    lazy var witness = DriverInputWitness(providers: DriverWitnessProviders(
        preflight: { self.listen }, install: { self.installs += 1; self.callback = $0; return self.taps },
        enabled: { self.enabled }, secure: { self.secure }, drain: { self.at += self.drainDelay; return self.drainOK }, now: { self.at }))
    var providers: DriverPersonProviders {
        var providers = DriverPersonProviders(sample: { self.sample() }, now: { self.at }, wait: { self.at += $0 }, witness: witness)
        providers.hidCounters = { self.countersFail ? nil : self.counters }; providers.hidAges = { self.ages }
        return providers
    }
    func sample() -> DriverPersonSample {
        let result = DriverPersonSample(at: at, quietAge: 10, frontmostPID: front, pointerPID: pointer,
            held: key || button, keyboardHeld: key, pointerHeld: button)
        at += sampleDelay
        return result
    }
    func watch() throws -> DriverPersonWatch {
        let sample = try providers.targetSample(pid)
        return DriverPersonWatch(sample: sample, pid: pid, providers: providers, fresh: true)
    }
    func event(_ type: UInt32 = 10, age: Double = 0, scoped: Bool = true) {
        at += 0.001
        witness.receive(type, at: at - age, frontmostPID: front, pointerPID: pointer, scoped: scoped)
    }
    var window: DriverObject { ["windowId": "42", "pid": pid, "processStart": "start"] }
}
var rows: [DriverObject] = []
func row(_ name: String, _ body: () throws -> Bool) rethrows {
    guard witnessMutation == "none" || witnessMutation == name else { return }
    do { rows.append(["name": name, "pass": try body()]) }
    catch { rows.append(["name": name, "pass": false, "error": String(describing: error)]) }
}
try row("frozen-table") {
    let w = WitnessWorld(); w.listen = false
    w.front = 999; w.pointer = 999
    w.hidAge = 600
    let person = DriverPerson(providers: w.fallbackProviders)
    guard try person.quietAge(window: w.window) == 3600 else { return false }
    w.hidAge = 194195; w.sessionAge = 0; w.deviceAge = 0
    guard try person.quietAge(window: w.window) == 0 else { return false }
    w.at += 5; w.sessionAge = 5; w.deviceAge = 5
    guard try person.quietAge(window: w.window) == 5 else { return false }
    w.hidAge = 0; w.counters[10]! += 1; w.ages[10] = 0
    return try person.quietAge(window: w.window) == 3600
}
try row("frozen-witness") {
    let idle = WitnessWorld(), provider = idle.fallbackProviders
    guard provider.fallbackAge?() == nil, idle.ageReads == 0 else { return false }
    idle.at += 600
    idle.witness.invalidate("tap-disabled")
    guard provider.fallbackAge?() == 600, idle.ageReads == 1 else { return false }
    for type: UInt32 in [10, 1, 22] {
        let w = WitnessWorld(), p = w.fallbackProviders
        let watch = DriverPersonWatch(sample: try p.targetSample(w.pid), pid: w.pid, providers: p, fresh: true)
        for scope in [999, w.pid] {
            w.at += 0.001
            w.deviceAge = 0; w.sessionAge = 0
            w.witness.receive(type, at: w.at, sourcePID: 0, nonce: 0, frontmostPID: scope, pointerPID: scope, scoped: true)
            if (try watch.check() != nil) != (scope == w.pid) { return false }
        }
    }
    return true
}
for name in ["frozen-post", "frozen-watch"] {
    try row(name) {
        let w = WitnessWorld(); w.listen = false
        let p = w.fallbackProviders
        let history = DriverGatePersonHistory(.init(at: w.at, counters: w.counters, keyboardHeld: false,
            pointerHeld: false, touchEpoch: DriverPersonTouches.shared.epoch, strict: false, tap: nil, parentToken: nil))
        let watch = DriverPersonWatch(sample: try p.targetSample(w.pid), pid: w.pid, providers: p, fresh: true,
            requestHistory: history)
        try watch.checkPostLatch()
        w.at += 0.1; w.deviceAge = 0; w.sessionAge = 0
        if name == "frozen-watch" {
            guard try watch.check() != nil, history.verdict == .pointerPause else { return false }
            w.at += 0.6; w.deviceAge = 0.6; w.sessionAge = 0.6
            _ = try watch.waitForQuiet(remaining: { 2 }, checkpoint: {}, waiting: { _ in })
            guard let quiet = watch.proveGateQuiet(), history.resume(quiet) else { return false }
            try watch.checkPostLatch()
            return history.verdict == .quiet
        }
        do { try watch.checkPostLatch(); return false }
        catch let fault as DriverFault { return fault.code == "PERSON_TOOK_OVER" }
    }
}
row("preflight") {
    let w = WitnessWorld(); w.listen = false
    return !w.witness.proof().up && w.installs == 0
}
row("partial-tap") {
    let w = WitnessWorld(); w.taps = false
    return !w.witness.proof().up && w.installs == 1
}
for loss in ["secure", "drain-timeout", "drain-slow", "clock-invalid", "event-lag", "tap-timeout", "tap-user", "tap-disabled", "grant-lost"] {
    try row(loss) {
        let w = WitnessWorld(), watch = try w.watch()
        _ = try watch.check()
        switch loss {
        case "secure": w.secure = true
        case "drain-timeout": w.drainOK = false
        case "drain-slow": w.drainDelay = 0.060
        case "clock-invalid": w.event(age: -0.01)
        case "event-lag": w.event(age: 0.300)
        case "tap-timeout": w.witness.receive(CGEventType.tapDisabledByTimeout.rawValue, at: w.at)
        case "tap-user": w.witness.receive(CGEventType.tapDisabledByUserInput.rawValue, at: w.at)
        case "grant-lost": w.listen = false
        default: w.enabled = false
        }
        let reason = try watch.check(), proof = w.witness.proof()
        // GPX2: the tap is advisory. Its loss is reported, never a pause or unknown.
        guard reason == nil, !watch.inputUnknown, !proof.up else { return false }
        let release = DriverInputRelease(); release.setWitnessPostCheck { try watch.checkPostLatch() }
        var posts = 0
        try release.beginUnit(); try release.runLegacyDispatch("key", release: nil) { posts += 1 }; release.endUnit()
        return posts == 1
    }
}
try row("stale-post") {
    // GPX2 mutant 15: an onset advance between the unit check and the post.
    let w = WitnessWorld(), watch = try w.watch(), release = DriverInputRelease()
    _ = try watch.check()
    release.setWitnessPostCheck { try watch.checkPostLatch() }
    w.counters[10]! += 1
    var posts = 0
    do { try release.beginUnit(); try release.runLegacyDispatch("key", release: nil) { posts += 1 }; return false }
    catch let fault as DriverFault {
        guard posts == 0, fault.disposition["reason"] as? String == "person-active" else { return false }
    }
    w.ages[10] = 0
    guard try watch.check() != nil, !watch.inputUnknown else { return false }
    let waited = try watch.waitForQuiet(remaining: { 22 }, checkpoint: {}, waiting: { _ in })
    try release.beginUnit(); release.endUnit()
    return waited >= 499
}
try row("no-grant-stale-post") {
    // GPX2 mutant 10: no grant, a 300 ms old sample, flat counters: the post goes.
    let w = WitnessWorld(); w.listen = false
    let watch = try w.watch(); _ = try watch.check(); w.at += 0.300
    do { try watch.checkPostLatch(); return !w.witness.proof().up } catch { return false }
}
try row("held-sample-age") {
    // A held key closes the post latch; the next post refuses.
    let w = WitnessWorld(), watch = try w.watch()
    w.key = true
    guard try watch.check() != nil else { return false }
    do { try watch.checkPostLatch(); return false }
    catch let fault as DriverFault { return fault.disposition["personTookOver"] as? Bool == true }
}
for invalid in [false, true] {
    try row(invalid ? "post-clock-invalid" : "post-clock-backward") {
        // GPX2 mutant 16: a counter below its last sample is one unknown pause and a new baseline.
        let w = WitnessWorld(), watch = try w.watch()
        _ = try watch.check()
        if invalid { w.counters[1] = 0 } else { w.counters[10]! -= 1 }
        guard try watch.check() == "input-source-unknown", watch.inputUnknown else { return false }
        let waited = try watch.waitForQuiet(remaining: { 22 }, checkpoint: {}, waiting: { _ in })
        guard waited >= 499, try watch.check() == nil else { return false }
        do { try watch.checkPostLatch(); return true } catch { return false }
    }
}
try row("boundary-hook") {
    let w = WitnessWorld(), watch = try w.watch(), release = DriverInputRelease()
    _ = try watch.check()
    let nonce = String(repeating: "a", count: 64)
    let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce,
        "id": 1, "method": "typeText", "params": [:], "deadline": Int(Date().timeIntervalSince1970 * 1000) + 10000], nonce: nonce, previous: 0)
    request.inputRelease = release
    var samples = 0
    // No ticker and no clock advancement: only beginPersonUnit can sample.
    request.personUnitCheck = { samples += 1; _ = try watch.check() }
    release.setWitnessPostCheck { try watch.checkPostLatch() }
    try request.beginPersonUnit()
    try request.beginPersonUnit() // A chord already in progress stays atomic.
    release.endUnit()
    try request.beginPersonUnit(); release.endUnit()
    return samples == 2
}
try row("first-down-age") {
    let w = WitnessWorld(), watch = try w.watch(), release = DriverInputRelease()
    _ = try watch.check()
    release.setWitnessPostCheck { try watch.checkPostLatch() }
    try release.beginUnit()
    w.counters[22]! += 1 // A person scrolls while admission or the hit test stalls after boundary.
    var posts = 0
    do { try release.runLegacyDispatch("key", release: nil) { posts += 1 }; return false }
    catch let fault as DriverFault {
        guard posts == 0, fault.disposition["reason"] as? String == "person-active" else { return false }
    }
    release.endUnit()
    let fresh = WitnessWorld(), freshWatch = try fresh.watch(), pair = DriverInputRelease()
    _ = try freshWatch.check(); pair.setWitnessPostCheck { try freshWatch.checkPostLatch() }
    try pair.beginUnit(); try pair.runLegacyDispatch("key", release: { posts += 1 }) { posts += 1 }
    fresh.counters[10]! += 1
    try pair.runLegacyDispatch("key", release: nil, finishing: true) { posts += 1 }; pair.endUnit()
    return posts == 2 // An advance after the down must still allow the matching up.
}
try row("narrow-mask") {
    for type: UInt32 in [1, 2, 6, 10, 11, 12, 14, 22, 23, 24, 32, 35, 36, 38] {
        let w = WitnessWorld(), watch = try w.watch(); w.event(type)
        if try watch.check() == nil { return false }
    }
    return true
}
try row("caps-lock") {
    let w = WitnessWorld()
    guard !DriverPersonProviders.heldKeys({ $0 == 57 }) else { return false }
    let watch = try w.watch(); _ = try watch.check()
    // The physical toggle is a touch, the toggled state is not a held modifier.
    w.event(12)
    guard try watch.check() != nil else { return false }
    return try watch.waitForQuiet(remaining: { 22 }, checkpoint: {}, waiting: { _ in }) >= 499
}
try row("overlapping-target") {
    let w = WitnessWorld(), watch = try w.watch()
    w.front = 999; w.pointer = 999; w.event(10, scoped: false)
    return try watch.check() != nil
}
try row("other-app-and-motion") {
    let w = WitnessWorld(), watch = try w.watch()
    w.front = 999; w.pointer = 999
    for type: UInt32 in [10, 1, 22, 5] { w.event(type) }
    return try watch.check() == nil
}
try row("nonce-zero") {
    let w = WitnessWorld(), watch = try w.watch()
    let nonce = DriverOwnPosts.shared.record(type: 10, target: Int32(w.pid))
    w.witness.receive(10, at: w.at, sourcePID: Int64(getpid()), nonce: 0, frontmostPID: w.pid, pointerPID: w.pid, scoped: true)
    return try nonce > 0 && watch.check() != nil && w.witness.proof().sequence == 1
}
try row("continuation-no-grant") {
    // GPX2: quiet is finite without a tap, from the HID ages in scope.
    let w = WitnessWorld(); w.listen = false
    let person = DriverPerson(providers: w.providers)
    w.at += 10; w.ages[10] = 1.5
    let state = try person.state(window: w.window), quiet = try person.quietAge(window: w.window)
    return quiet >= 1.499 && quiet <= 1.501 && state["quietSeconds"] as? Double == quiet && JSONSerialization.isValidJSONObject(state)
}
try row("continuation-down-history") {
    // A down tap's retained history is no evidence. Quiet comes from the HID ages
    // (a click 3 s ago), the same rule as the watch's first sample.
    let w = WitnessWorld(); w.event(); w.enabled = false; w.ages[1] = 3
    let person = DriverPerson(providers: w.providers)
    let quiet = try person.quietAge(window: w.window)
    let state = try person.state(window: w.window)
    return quiet >= 2.999 && quiet <= 3.001 && state["quietSeconds"] is Double
}
try row("continuation-new-monitor") {
    // Motion (5) never dates quiet; a key in another app is out of scope.
    let w = WitnessWorld(), person = DriverPerson(providers: w.providers)
    w.ages[1] = 0.2
    let first = try person.quietAge(window: w.window)
    w.ages[1] = 3600; w.front = 999; w.ages[10] = 0.1
    let second = try person.quietAge(window: w.window)
    return first >= 0.199 && first <= 0.201 && second == 3600
}
try row("quiet-age-held") {
    let w = WitnessWorld(), person = DriverPerson(providers: w.providers)
    w.key = true
    return try person.quietAge(window: w.window) == 0
}
try row("quiet-age-touch") {
    let w = WitnessWorld(), person = DriverPerson(providers: w.providers)
    guard w.witness.proof().up else { return false }
    w.event(22)
    return try person.quietAge(window: w.window) == 0
}
try row("route-quiet") {
    let w = WitnessWorld(), routes = DriverWitnessRoutes(), route = DriverWitnessRoute(routes, key: "fixture")
    let watch = DriverPersonWatch(sample: try w.providers.targetSample(w.pid), pid: w.pid, providers: w.providers, fresh: true, route: route)
    for _ in 0..<3 { route.posted(at: w.at); route.echo(at: w.at + 0.01); route.finish() }
    do { try route.admit(); return false } catch {}
    _ = try watch.check()
    do { try route.admit(); return true } catch { return false }
}
try row("interrupted-unit") {
    let release = DriverInputRelease(); var downs = 0, ups = 0
    try release.beginUnit(); try release.runLegacyDispatch("key", release: { ups += 1 }) { downs += 1 }
    release.yieldForPerson()
    Thread.sleep(forTimeInterval: 0.15)
    do { try release.runLegacyDispatch("next", release: nil) { downs += 1 }; return false }
    catch let fault as DriverFault where fault.code == "PERSON_TOOK_OVER" {}
    release.preparePersonWait()
    try release.resumePerson()
    try release.beginUnit()
    try release.runLegacyDispatch("next", release: nil) { downs += 1 }
    return downs == 2 && ups == 1
}
final class StampClock {
    let lock = NSLock(), entered = DispatchSemaphore(value: 0), second = DispatchSemaphore(value: 0)
    var calls = 0
    func now() -> Double {
        lock.lock(); calls += 1; let number = calls; lock.unlock()
        if number == 1 { entered.signal(); _ = second.wait(timeout: .now() + 0.1) }
        return number == 1 ? 100 : 100.01
    }
}
row("record-order") {
    let clock = StampClock(), done = DispatchSemaphore(value: 0)
    let ledger = DriverOwnPosts(pid: 42, now: clock.now)
    ledger.observe(42) { if $0 > 100 { clock.second.signal() } }
    let source = CGEventSource(stateID: .privateState)!
    let first = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true)!
    let second = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true)!
    DispatchQueue.global().async { ledger.stamp(first, target: 42); done.signal() }
    guard clock.entered.wait(timeout: .now() + 1) == .success else { return false }
    DispatchQueue.global().async { ledger.stamp(second, target: 42); done.signal() }
    guard done.wait(timeout: .now() + 1) == .success, done.wait(timeout: .now() + 1) == .success else { return false }
    return [first, second].allSatisfy { ledger.consume(type: 10, sourcePID: 42,
        nonce: $0.getIntegerValueField(.eventSourceUserData), at: Double($0.timestamp) / 1_000_000_000) }
}
// GPX2 mutants at the watch, each row with its own broken variant of the same name.
func gpxWorld(_ assist: DriverAssistiveState = .off, posts: DriverHIDPosts? = nil) -> (WitnessWorld, DriverPersonProviders) {
    let w = WitnessWorld(); w.listen = false
    var providers = w.providers
    providers.assistive = { assist }
    if let posts = posts { providers.hidPosts = posts }
    return (w, providers)
}
try row("scope-other-front") {
    // Mutant 3: a key with another app frontmost, a click and a scroll over another app.
    // gpx2f: the other app is frontmost and under the pointer from the first
    // sample on. A change from the target between two reads is the
    // key-down-before-first-look and button-down-before-first-look rows.
    for type: UInt32 in [10, 12, 1, 3, 22] {
        let (w, providers) = gpxWorld()
        w.front = 999; w.pointer = 999
        let watch = DriverPersonWatch(sample: try providers.targetSample(w.pid), pid: w.pid, providers: providers, fresh: true)
        w.counters[type]! += 1; w.ages[type] = 0
        if try watch.check() != nil { return false }
    }
    return true
}
try row("scope-unknown-front") {
    // Mutant 4: an advance while the frontmost lookup times out must pause.
    let (w, base) = gpxWorld()
    var providers = base; providers.frontmost = { nil }; providers.pointerOwner = { nil }
    let watch = DriverPersonWatch(sample: try providers.targetSample(w.pid), pid: w.pid, providers: providers, fresh: true)
    w.front = 999; w.counters[10]! += 1
    return try watch.check() != nil
}
try row("motion") {
    // Mutant 6: counter 5 advancing for 30 s over the target, 0 pauses.
    let (w, providers) = gpxWorld()
    let watch = DriverPersonWatch(sample: try providers.targetSample(w.pid), pid: w.pid, providers: providers, fresh: true)
    for _ in 0..<30 {
        w.at += 1; w.counters[5, default: 0] += 1; w.ages[5] = 0
        if try watch.check() != nil { return false }
    }
    return true
}
try row("ups") {
    // Mutant 7: the GPAUSE1 case 6 signature (0 and 32 to 63 six times, 2 three
    // times) plus 4, 11, 14 and 26, 0 pauses.
    let (w, providers) = gpxWorld()
    let watch = DriverPersonWatch(sample: try providers.targetSample(w.pid), pid: w.pid, providers: providers, fresh: true)
    for index in 0..<6 {
        for type in [UInt32(0)] + Array(UInt32(32)...63) { w.counters[type, default: 0] += 1; w.ages[type] = 0 }
        if index % 2 == 0 { w.counters[2, default: 0] += 1; w.ages[2] = 0 }
        for type: UInt32 in [4, 11, 14, 26] { w.counters[type, default: 0] += 1; w.ages[type] = 0 }
        if try watch.check() != nil { return false }
    }
    return true
}
try row("own-hid-click") {
    // Mutant 8: Glide's own menu-bar click advances counter 1 once, 0 pauses.
    let posts = DriverHIDPosts(now: { witnessClock })
    let (w, providers) = gpxWorld(posts: posts)
    let watch = DriverPersonWatch(sample: try providers.targetSample(w.pid), pid: w.pid, providers: providers, fresh: true)
    posts.register(type: 1); posts.register(type: 2)
    w.at += 0.010; w.counters[1]! += 1; w.ages[1] = 0.010
    return try watch.check() == nil
}
try row("own-hid-unbounded") {
    // Mutant 9: a second advance of counter 1 inside the 250 ms window pauses,
    // and so does one after the window.
    let posts = DriverHIDPosts(now: { witnessClock })
    let (w, providers) = gpxWorld(posts: posts)
    let watch = DriverPersonWatch(sample: try providers.targetSample(w.pid), pid: w.pid, providers: providers, fresh: true)
    posts.register(type: 1)
    w.at += 0.010; w.counters[1]! += 2
    guard try watch.check() != nil else { return false }
    let (late, lateProviders) = gpxWorld(posts: posts)
    let lateWatch = DriverPersonWatch(sample: try lateProviders.targetSample(late.pid), pid: late.pid, providers: lateProviders, fresh: true)
    posts.register(type: 1)
    late.at += 0.260; late.counters[1]! += 1
    return try lateWatch.check() != nil
}
let gpxStrict: [DriverAssistiveState] = [DriverAssistiveState(voiceOver: true, switchControl: false, speech: false),
    DriverAssistiveState(voiceOver: false, switchControl: true, speech: false),
    DriverAssistiveState(voiceOver: false, switchControl: false, speech: true)]
try row("strict-due") {
    // Mutant 12: each of VoiceOver, Switch Control and speech input, target frontmost.
    for assist in gpxStrict {
        let (w, providers) = gpxWorld(assist)
        let watch = DriverPersonWatch(sample: try providers.targetSample(w.pid), pid: w.pid, providers: providers, fresh: true)
        guard try watch.check() == nil, watch.strictMode else { return false }
    }
    return true
}
try row("strict-away") {
    // Mutant 13: the same three with the target not frontmost.
    for assist in gpxStrict {
        let (w, providers) = gpxWorld(assist)
        w.front = 999
        let watch = DriverPersonWatch(sample: try providers.targetSample(w.pid), pid: w.pid, providers: providers, fresh: true)
        guard try watch.check() == nil, !watch.strictMode else { return false }
    }
    return true
}
try row("mic-fail") {
    // Mutant 14: a failed microphone read counts as capturing.
    let (w, providers) = gpxWorld(DriverAssistiveState(voiceOver: false, switchControl: false, speech: nil))
    let watch = DriverPersonWatch(sample: try providers.targetSample(w.pid), pid: w.pid, providers: providers, fresh: true)
    return try watch.check() == nil && watch.strictMode && DriverAssistive.speechProcess("com.apple.inputmethod.ironwood") &&
        !DriverAssistive.speechProcess("us.zoom.xos") && !DriverAssistive.speechProcess("")
}
try row("quiet-held") {
    // Mutant 18: resume only 0.5 s after the last advance and never while held.
    let (w, providers) = gpxWorld()
    let watch = DriverPersonWatch(sample: try providers.targetSample(w.pid), pid: w.pid, providers: providers, fresh: true)
    w.counters[10]! += 1; w.ages[10] = 0
    guard try watch.check() != nil else { return false }
    let first = try watch.waitForQuiet(remaining: { 22 }, checkpoint: {}, waiting: { _ in })
    guard first >= 499 else { return false }
    w.counters[12]! += 1; w.ages[12] = 0; w.key = true
    guard try watch.check() != nil else { return false }
    let start = w.at
    var held = providers; held.wait = { interval in w.at += interval; if w.at - start >= 1 { w.key = false } }
    let heldWatch = DriverPersonWatch(sample: try held.targetSample(w.pid), pid: w.pid, providers: held, fresh: true)
    guard try heldWatch.check() != nil else { return false }
    let second = try heldWatch.waitForQuiet(remaining: { 22 }, checkpoint: {}, waiting: { _ in })
    return second >= 1499
}
// gpx2c fix 1: dictation or Voice Control on its own microphone. The decision
// reads the per-process capture list; the default device is never a gate.
row("speech-own-mic") {
    let voiceControl = [DriverSpeechCapture(running: false, names: ["coreaudiod"]),
        DriverSpeechCapture(running: true, names: ["com.apple.VoiceControl", "VoiceControl"])]
    let call = [DriverSpeechCapture(running: true, names: ["us.zoom.xos", "zoom.us"])]
    return DriverAssistive.speechCapturing(processes: { voiceControl }) == true &&
        DriverAssistive.speechCapturing(processes: { call }) == false &&
        DriverAssistive.speechCapturing(processes: { nil }) == nil &&
        DriverAssistiveState(voiceOver: false, switchControl: false, speech: nil).active
}
// gpx2c fix 3: a drag that began in the target before the call and then moves
// over another app keeps the pause until the button is up and 0.5 s pass.
try row("drag-leaves-target") {
    let w = WitnessWorld(); w.listen = false; w.button = true
    var providers = w.providers
    let start = w.at
    providers.wait = { interval in
        w.at += interval
        if w.at - start < 1 { w.pointer = 999; w.counters[6, default: 0] += 1; w.ages[6] = 0 } else { w.button = false }
    }
    let watch = DriverPersonWatch(sample: try providers.targetSample(w.pid), pid: w.pid, providers: providers, fresh: true)
    guard try watch.check() != nil else { return false }
    return try watch.waitForQuiet(remaining: { 22 }, checkpoint: {}, waiting: { _ in }) >= 1499
}
// gpx2e fix 1 (gckf P4): a key held in the target through Cmd-Tab. The Tab
// onset lands with another app frontmost; the held modifier keeps the pause
// until it is released at 1.5 s.
try row("key-held-leaves-front") {
    let w = WitnessWorld(); w.listen = false; w.key = true
    var providers = w.providers
    let start = w.at
    var switched = false
    providers.wait = { interval in
        w.at += interval
        if w.at - start >= 0.2 && !switched { switched = true; w.front = 999; w.counters[10, default: 0] += 1; w.ages[10] = 0 }
        if w.at - start >= 1.5 { w.key = false }
    }
    let watch = DriverPersonWatch(sample: try providers.targetSample(w.pid), pid: w.pid, providers: providers, fresh: true)
    guard try watch.check() != nil else { return false }
    return try watch.waitForQuiet(remaining: { 22 }, checkpoint: {}, waiting: { _ in }) >= 1499
}
// gpx2e fix 2 (gckf P4): a button held in the target, dragged out for 0.1 s,
// then held still over another app (no drag counters) until 1.5 s.
try row("button-still-leaves-target") {
    let w = WitnessWorld(); w.listen = false; w.button = true
    var providers = w.providers
    let start = w.at
    providers.wait = { interval in
        w.at += interval
        let since = w.at - start
        if since >= 0.2 { w.pointer = 999 }
        if since >= 0.2 && since < 0.3 { w.counters[6, default: 0] += 1; w.ages[6] = 0 }
        if since >= 1.5 { w.button = false }
    }
    let watch = DriverPersonWatch(sample: try providers.targetSample(w.pid), pid: w.pid, providers: providers, fresh: true)
    guard try watch.check() != nil else { return false }
    return try watch.waitForQuiet(remaining: { 22 }, checkpoint: {}, waiting: { _ in }) >= 1499
}
// gpx2e fix 3 (gckf P2): a key onset, then a counter read that returns nil at
// the post check. The post refuses. A missing reader or baseline is unreadable too.
try row("post-counters-nil") {
    let w = WitnessWorld(); w.listen = false
    let watch = try w.watch(), release = DriverInputRelease()
    guard try watch.check() == nil else { return false }
    release.setWitnessPostCheck { try watch.checkPostLatch() }
    w.counters[10]! += 1; w.countersFail = true
    var posts = 0
    do { try release.beginUnit(); try release.runLegacyDispatch("key", release: nil) { posts += 1 }; return false }
    catch let fault as DriverFault { guard posts == 0, fault.code == "PERSON_TOOK_OVER" else { return false } }
    guard case .unreadable = DriverPostCounters.of(base: [10: 1], reader: nil),
          case .unreadable = DriverPostCounters.of(base: nil, reader: { [10: 1] }),
          case .unreadable = DriverPostCounters.of(base: [10: 1], reader: { nil }),
          case .notUsed = DriverPostCounters.of(base: nil, reader: nil) else { return false }
    return true
}
// gpx2e fix 3, the 10 ms check: a nil read is one unknown pause that ends once
// reads return with no onset, and a watch whose first read is nil starts closed.
try row("tick-counters-nil") {
    let w = WitnessWorld(); w.listen = false
    let watch = try w.watch()
    guard try watch.check() == nil else { return false }
    w.countersFail = true
    guard try watch.check() != nil, watch.inputUnknown else { return false }
    w.countersFail = false
    guard try watch.waitForQuiet(remaining: { 22 }, checkpoint: {}, waiting: { _ in }) >= 499 else { return false }
    let v = WitnessWorld(); v.listen = false; v.countersFail = true
    let first = try v.watch()
    guard first.inputUnknown else { return false }
    do { try first.checkPostLatch(); return false } catch { return true }
}
// gpx2f: providers that read the way the system's do. A sample carries no
// scope until it is looked up, and records its pointer location (x is the owner).
func lookupProviders(_ w: WitnessWorld) -> DriverPersonProviders {
    var providers = w.providers
    providers.sample = {
        var sample = w.sample(); sample.frontmostPID = nil; sample.pointerPID = nil
        sample.pointerLocation = CGPoint(x: Double(w.pointer), y: 0); return sample
    }
    providers.frontmost = { w.front }; providers.pointerOwner = { w.pointer }; providers.pointerOwnerAt = { Int($0.x) }
    return providers
}
// gpx2f fix 1 (gpx2e review finding 1): a key that goes down in the target and
// leaves it before the watch's first look. Scope is taken at both ends of the
// interval, so the onset counts and the hold keeps the pause until release.
try row("key-down-before-first-look") {
    // The token path: 2 s after personState, Cmd went down in the target 1 s
    // ago, then another app came front and Tab went down, Cmd still held.
    let w = WitnessWorld(); w.listen = false
    var providers = w.providers, release = Double.infinity
    providers.wait = { interval in w.at += interval; if w.at >= release { w.key = false } }
    let person = DriverPerson(providers: providers)
    let token = try person.state(window: w.window)["token"] as! String
    w.at += 2; w.key = true; w.counters[12]! += 1; w.ages[12] = 1.0
    w.front = 999; w.counters[10]! += 1; w.ages[10] = 0.5
    let watch = try person.begin(window: w.window, token: token)
    release = w.at + 1.5
    guard try watch.check() != nil, try watch.waitForQuiet(remaining: { 22 }, checkpoint: {}, waiting: { _ in }) >= 1499 else { return false }
    // A tap in the target, then another app front, no hold: one pause.
    let v = WitnessWorld(); v.listen = false
    let tapPerson = DriverPerson(providers: v.providers)
    let tapToken = try tapPerson.state(window: v.window)["token"] as! String
    v.at += 2; v.counters[10]! += 1; v.ages[10] = 0.8; v.front = 999
    guard try tapPerson.begin(window: v.window, token: tapToken).check() != nil else { return false }
    // Between two 10 ms reads with lookups: the key goes down in the target and
    // the other app comes front before the next read.
    let u = WitnessWorld(); u.listen = false
    let lookup = lookupProviders(u)
    let ticks = DriverPersonWatch(sample: try lookup.targetSample(u.pid), pid: u.pid, providers: lookup, fresh: true)
    u.at += 0.01; guard try ticks.check() == nil else { return false }
    u.at += 0.01; u.key = true; u.counters[12]! += 1; u.ages[12] = 0.005; u.front = 999
    guard try ticks.check() != nil else { return false }
    // Non-vacuity: released, quiet, then a key in the other app does not pause.
    u.key = false
    _ = try ticks.waitForQuiet(remaining: { 22 }, checkpoint: {}, waiting: { _ in })
    u.at += 0.01; guard try ticks.check() == nil else { return false }
    u.at += 0.01; u.counters[10]! += 1; u.ages[10] = 0
    return try ticks.check() == nil
}
// gpx2f fix 1, the button: pressed in the target and dragged out over another
// app before the watch's first look, held until 1.5 s.
try row("button-down-before-first-look") {
    let w = WitnessWorld(); w.listen = false
    var providers = w.providers, release = Double.infinity
    providers.wait = { interval in w.at += interval; if w.at >= release { w.button = false } }
    let person = DriverPerson(providers: providers)
    let token = try person.state(window: w.window)["token"] as! String
    w.at += 2; w.button = true; w.counters[1]! += 1; w.ages[1] = 1.0
    w.pointer = 999; w.counters[6, default: 0] += 3; w.ages[6] = 0
    let watch = try person.begin(window: w.window, token: token)
    release = w.at + 1.5
    guard try watch.check() != nil, try watch.waitForQuiet(remaining: { 22 }, checkpoint: {}, waiting: { _ in }) >= 1499 else { return false }
    // Between two 10 ms reads with lookups: the owner of the previous read's
    // pointer location is the target.
    let u = WitnessWorld(); u.listen = false
    let lookup = lookupProviders(u)
    let ticks = DriverPersonWatch(sample: try lookup.targetSample(u.pid), pid: u.pid, providers: lookup, fresh: true)
    u.at += 0.01; guard try ticks.check() == nil else { return false }
    u.at += 0.01; u.button = true; u.counters[1]! += 1; u.ages[1] = 0.005; u.pointer = 999
    guard try ticks.check() != nil else { return false }
    // Non-vacuity: released, quiet, then a click over the other app does not pause.
    u.button = false
    _ = try ticks.waitForQuiet(remaining: { 22 }, checkpoint: {}, waiting: { _ in })
    u.at += 0.01; guard try ticks.check() == nil else { return false }
    u.at += 0.01; u.counters[1]! += 1; u.ages[1] = 0
    return try ticks.check() == nil
}
// gpx2f fix 2 (finding 2): an ages read that returns nothing at the call's
// first look refuses, and personState reports the input source unknown.
try row("ages-nil-first-look") {
    let w = WitnessWorld(); w.listen = false
    var providers = w.providers; providers.hidAges = { nil }
    let watch = DriverPersonWatch(sample: try providers.targetSample(w.pid), pid: w.pid, providers: providers, fresh: true)
    guard watch.inputUnknown else { return false }
    do { try watch.checkPostLatch(); return false } catch {}
    let person = DriverPerson(providers: providers)
    let state = try person.state(window: w.window)
    return try person.quietAge(window: w.window) == 0 && state["reason"] as? String == "input-source-unknown"
}
// gpx2f fix 3 (finding 3): a watch whose first counter read is nil stays
// paused until 0.5 s of good reads, not one 20 ms wait.
try row("first-read-nil-pause") {
    let w = WitnessWorld(); w.listen = false; w.countersFail = true
    let watch = try w.watch()
    guard watch.inputUnknown else { return false }
    w.countersFail = false
    return try watch.waitForQuiet(remaining: { 22 }, checkpoint: {}, waiting: { _ in }) >= 499
}
// gpx2c: trackpad gestures over the target pause, and the real reader reads all 17 types.
try row("gesture-onsets") {
    for type: UInt32 in [18, 19, 20, 29, 30, 31] {
        let w = WitnessWorld(); w.listen = false
        let watch = DriverPersonWatch(sample: try w.providers.targetSample(w.pid), pid: w.pid, providers: w.providers, fresh: true)
        w.counters[type, default: 0] += 1; w.ages[type] = 0
        if try watch.check() == nil { return false }
    }
    return Set(DriverHIDOnsets.counters().keys) == Set(DriverHIDOnsets.all) && DriverHIDOnsets.all.count == 17
}
// gpx2c: a cached speech answer older than 0.5 s is unknown, which counts as capturing.
row("speech-stale") {
    DriverAssistive.cached(false, at: 10, now: 10.3) == false && DriverAssistive.cached(false, at: 10, now: 10.6) == nil &&
        DriverAssistive.cached(true, at: 10, now: 9) == nil && DriverAssistive.cached(nil, at: 10, now: 10.1) == nil
}
// gpx2d: captureList itself, through a fake CoreAudio reader. Process 3 has no
// bundle id and is found by executable name; any failed read makes the list unknown.
func gpxAudio(objects: [AudioObjectID]?, failInput: AudioObjectID? = nil, failPID: AudioObjectID? = nil) -> DriverAudioReader {
    DriverAudioReader(objects: { objects }, runningInput: { $0 == failInput ? nil : $0 != 1 },
        bundle: { [2: "com.apple.VoiceControl", 4: "us.zoom.xos"][$0] },
        pid: { $0 == failPID ? nil : pid_t(10 + Int32($0)) },
        name: { [12: "VoiceControl", 13: "corespeechd", 14: "zoom.us"][$0] })
}
row("capture-list") {
    guard let list = DriverAssistive.captureList(gpxAudio(objects: [1, 2, 3, 4])), list.count == 4,
          !list[0].running, list[1].names == ["com.apple.VoiceControl", "VoiceControl"], list[2].names == ["corespeechd"],
          list[3].names == ["us.zoom.xos", "zoom.us"] else { return false }
    return DriverAssistive.speechCapturing(processes: { DriverAssistive.captureList(gpxAudio(objects: [1, 2, 3, 4])) }) == true &&
        DriverAssistive.speechCapturing(processes: { DriverAssistive.captureList(gpxAudio(objects: [3])) }) == true &&
        DriverAssistive.speechCapturing(processes: { DriverAssistive.captureList(gpxAudio(objects: [1, 4])) }) == false &&
        DriverAssistive.captureList(gpxAudio(objects: [])).map { $0.isEmpty } == true &&
        DriverAssistive.captureList(gpxAudio(objects: nil)) == nil &&
        DriverAssistive.captureList(gpxAudio(objects: [1, 3], failInput: 3)) == nil &&
        DriverAssistive.captureList(gpxAudio(objects: [2], failPID: 2)) == nil
}
// Exercise the actual request check, including HID and tap reconciliation,
// with one deterministic clock. No concurrent timer, desktop or sleeping.
func proofCase(ms: Int, drained: Bool, inject: String = "") throws -> Bool {
    let world = WitnessWorld()
    world.at = 0
    for type: UInt32 in [11, 2, 4, 26] { world.counters[type] = 0 }
    var armed = false
    var witness: DriverInputWitness!
    witness = DriverInputWitness(providers: .init(preflight: { true }, install: { _ in true },
        enabled: { true }, secure: { false }, now: { world.at }, rebuild: { _ in true },
        measuredDrain: { timing in
            guard armed else { return true }
            armed = false
            world.at = Double(ms) / 1000
            timing.queueMs = 2; timing.pumpMs = 3; timing.callerWakeMs = Double(ms) - 5
            switch inject {
            case "keyboard": witness.receive(10, at: world.at, frontmostPID: world.pid, scoped: true)
            case "pointer": witness.receive(1, at: world.at, pointerPID: world.pid, scoped: true)
            case "gap":
                for _ in 0..<4097 { witness.receive(1, at: world.at, pointerPID: 999, scoped: true) }
            case "hid": world.counters[11]! += 2
            default: break
            }
            return drained
        }))
    defer { witness = nil }
    var providers = world.providers
    providers.witness = witness
    providers.requestHIDCounters = { world.counters }
    let history = DriverPerson(providers: providers).startRequestHistory()
    let baseline = try providers.targetSample(world.pid)
    guard history.first.tap?.up == true, baseline.witness?.up == true else { return false }
    if inject == "stale" { providers.hidAges = { world.at += 0.101; return world.ages } }
    let watch = DriverPersonWatch(sample: baseline, pid: world.pid, providers: providers, fresh: true, requestHistory: history)
    armed = true
    let stop = try watch.check()
    let cause = !drained ? 1 : ms > 50 ? 2 : inject == "stale" ? 3 : inject == "gap" ? 5 : inject.isEmpty ? 0 : 4
    let verdict: DriverGatePersonHistory.Verdict = cause == 0 ? .quiet : cause == 4 ? .pointerPause : .takenOver
    guard history.verdict == verdict, (stop == nil) == (cause == 0) else {
        throw DriverFault("DRIVER_PROTOCOL", "proof \(inject) \(ms) \(history.verdict) \(stop ?? "-")")
    }
    let record = watch.proofTrace.record(call: 7, history: history, refused: cause != 0, delivery: "not-sent")
    let events = inject == "gap" ? 4097 : ["keyboard", "pointer"].contains(inject) ? 1 : 0
    guard record["cause"] as? Int == cause, record["stage"] as? Int == 1, record["delivery"] as? Int == 1,
          record["eventDelta"] as? Int == events, record["hidDelta"] as? Int == (inject == "hid" ? 2 : 0),
          record["generationChanged"] as? Int == ([1, 2].contains(cause) ? 1 : 0),
          record["queueMs"] as? Double == 2, record["pumpMs"] as? Double == 3,
          record["callerWakeMs"] as? Double == Double(ms) - 5,
          abs((record["totalMs"] as? Double ?? -1) - Double(ms)) < 0.000001 else { return false }
    if cause == 0 {
        try watch.checkPostLatch()
        guard history.recordEffectStart() else { return false }
        world.counters[10]! += 1
        do { try watch.checkPostLatch(); return false }
        catch let fault as DriverFault {
            let post = watch.proofTrace.record(call: 7, history: history, refused: true, delivery: "sent-unverified")
            return fault.code == "PERSON_TOOK_OVER" && post["cause"] as? Int == 4 && post["hidDelta"] as? Int == 1
        }
    }
    do { try watch.checkPostLatch(); return false }
    catch let fault as DriverFault {
        guard fault.code == "PERSON_TOOK_OVER", fault.disposition["personTookOver"] as? Bool == true else { return false }
    }
    guard !history.recordEffectStart(), !history.effectWasStarted else { return false }
    if cause == 1 || cause == 2 {
        witness.rebuildIfDown()
        guard witness.gateCheckpoint()?.up == true else { return false }
        world.at += 1
        _ = try watch.check()
        let late = watch.proofTrace.record(call: 7, history: history, refused: true, delivery: "sent-unverified")
        guard late["cause"] as? Int == cause, late["delivery"] as? Int == 3,
              history.verdict == .takenOver, !history.recordEffectStart(), !history.effectWasStarted else { return false }
    }
    return true
}
try row("proof-boundary") {
    for ms in [49, 50, 51, 60] {
        for drained in [true, false] {
            if try !proofCase(ms: ms, drained: drained) { return false }
        }
    }
    return true
}
try row("proof-causes") {
    for injection in ["stale", "keyboard", "pointer", "gap", "hid"] {
        if try !proofCase(ms: 49, drained: true, inject: injection) { throw DriverFault("DRIVER_PROTOCOL", "proof \(injection)") }
    }
    return try proofCase(ms: 51, drained: true, inject: "keyboard") && proofCase(ms: 49, drained: false, inject: "pointer")
}
row("proof-phases") {
    let drain = DriverWitnessDrain()
    var pending = DriverProofTiming(), complete = DriverProofTiming(), missed = DriverProofTiming()
    drain.start(0.007)
    guard !drain.read(queued: 0, woke: 0.012, signaled: false, timing: &pending),
          pending.queueMs == 7, pending.pumpMs == -1, pending.callerWakeMs == -1 else { return false }
    drain.finish(true, at: 0.020)
    guard !drain.read(queued: 0, woke: 0.025, signaled: false, timing: &missed), missed.callerWakeMs == -1,
          drain.read(queued: 0, woke: 0.025, signaled: true, timing: &complete) else { return false }
    return complete.queueMs == 7 && abs(complete.pumpMs - 13) < 0.000001 && abs(complete.callerWakeMs - 5) < 0.000001
}
for result in rows { FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result) + Data([10])) }
