// The fixture driver records gate events in memory. No desktop providers.
var results = DriverObject()
let bounds: DriverObject = ["x": 0, "y": 0, "width": 100, "height": 100]
let window: DriverObject = ["windowId": "42", "pid": 321, "processStart": "start", "bounds": bounds,
                            "onScreen": true, "layer": 0, "hidden": false]
let fixture: DriverObject = ["apps": [["id": "test.editor", "name": "Editor", "pid": 321, "processStart": "start"]],
    "windows": [window], "trees": ["42": ["AXRole": "AXWindow", "AXMinimized": false, "AXFullScreen": false,
    "pid": 321, "frame": bounds, "children": []]]]
var scenario = "", injected = false
let escapeLock = NSLock()
var escape = false
var pulse: (() -> Void)?
var fixtureFrame = Data(), fixtureReply = Data()
var pauseReadStop: (() -> Void)?
let fixtureCenter = NotificationCenter(), fixturePosts = DriverOwnPosts(now: { 10.05 })
struct FixtureApp { let processIdentifier: Int32 }
let revoked = DispatchSemaphore(value: 0), resumeCallback = DispatchSemaphore(value: 0)
func pauseCallback() {
    if scenario.hasPrefix("watchdog") { revoked.signal(); resumeCallback.wait() }
}
var barrierWatch: DriverPersonWatch?
func beforeClaim() {
    guard let watch = barrierWatch else { return }
    barrierWatch = nil
    let sampled = DispatchSemaphore(value: 0)
    DispatchQueue.global().async {
        escapeLock.withLock { escape = true }
        _ = try? watch.check()
        escapeLock.withLock { escape = false }
        sampled.signal()
    }
    precondition(sampled.wait(timeout: .now() + 1) == .success)
    injected = true
}
func injectTouch(_ request: DriverRequest, _ stage: String, _ index: Int) {
    if stage == "beforeGate", index == 2, !injected {
        if scenario == "pulse" { injected = true; pulse?(); return }
        if scenario == "barrier" { barrierWatch = request.personWatch; return }
    }
    if scenario == "escape", stage == "beforeGate", index == 2, !injected {
        injected = true
        escapeLock.withLock { escape = true }
        _ = try? request.personWatch!.check()
        escapeLock.withLock { escape = false }
        return
    }
    guard index == 2, stage == scenario, !injected else { return }
    injected = true
    request.gatePersonHistory!.observe(.pointer, at: ProcessInfo.processInfo.systemUptime)
    request.personWatch!.touch()
    request.inputRelease!.yieldForPerson()
}
func typeThree() throws -> DriverObject {
    var providers = DriverPersonProviders(sample: {
        DriverPersonSample(at: ProcessInfo.processInfo.systemUptime, quietAge: 10,
                           frontmostPID: scenario == "pulse" ? 999 : 321, pointerPID: 321)
    })
    providers.escapeHeld = { escapeLock.withLock { escape } }
    providers.installEscape = { pulse = $0 }
    let core = DriverCore(fixture: fixture, personProviders: providers)
    let nonce = String(repeating: "a", count: 64)
    let runtime = DriverRuntime(core: core, nonce: nonce)
    let stop = runtime.userStop, ticket = stop.enqueue(1), queued = stop.enqueue(2)
    stop.begin(1)
    let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": 1,
        "method": "typeText", "params": ["windowId": "42", "processStart": "start", "args": ["abc"]],
        "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000], nonce: nonce, previous: 0)
    request.stopCheck = { try ticket.check() }
    let registry = runtime.inputRelease
    request.inputRelease = registry
    request.startGatePersonHistory(core.person.startRequestHistory())
    request.attachGateRuntime(DriverGateRuntime(core: core, stop: stop, releases: registry))
    defer { request.personWatch?.finish(); DriverGate.retire(request) }
    let keyboard = DriverKeyboard(layout: { ["a": .init(keyCode: 0, modifiers: []), "b": .init(keyCode: 11, modifiers: []),
                                            "c": .init(keyCode: 8, modifiers: [])] }, makeEvent: { spec in
            { _ in precondition(spec.type == "keyUp") }
        }, pause: {},
        beforeInput: { request, core in
            if !request.personInputChecked { try core.checkPersonBeforeInput(request) }
        })
    var code = "done"
    do { _ = try keyboard.handle(request, core: core) }
    catch let fault as DriverKeyboardFault { code = fault.message ?? fault.code }
    catch let fault as DriverFault { code = fault.message }
    results["queued-" + scenario] = (try? queued.check()) == nil
    return ["code": code, "injected": injected, "quiet": request.waitedForPersonMs >= 499,
            "released": registry.confirmed, "events": DriverGateFixtureCounter.shared.drainKeyboardEvents().map { Array($0.prefix(2)) }]
}
for stage in ["control", "beforeRegistry", "beforeGate", "afterGate", "escape", "pulse", "barrier"] {
    scenario = stage; injected = false
    results[stage] = try typeThree()
}
for mode in ["current", "inherited", "watchdog", "watchdogBlocked"] {
    let inherited = mode == "inherited"
    scenario = "late"
    var providers = DriverPersonProviders.fixture
    providers.escapeHeld = { escape }
    providers.installEscape = { pulse = $0 }
    let core = DriverCore(fixture: fixture, personProviders: providers), nonce = String(repeating: "a", count: 64)
    let runtime = DriverRuntime(core: core, nonce: nonce), stop = runtime.userStop, registry = runtime.inputRelease
    let keyboard = DriverKeyboard(layout: { ["a": .init(keyCode: 0, modifiers: [])] }, makeEvent: { _ in { _ in } },
        pause: {}, beforeInput: { request, core in if !request.personInputChecked { try core.checkPersonBeforeInput(request) } })
    keyboard.register(in: runtime) { $0 }
    func run(_ id: Int, late: Bool) throws -> DriverObject {
        let args: [Any] = id == 1 ? [["keys": ["meta"], "state": "down"]] : ["a"]
        let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": id,
            "method": id == 1 ? "modifiers" : "pressKey", "params": ["windowId": "42", "processStart": "start", "args": args],
            "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000], nonce: nonce, previous: id-1)
        let ticket = stop.enqueue(id)
        stop.begin(id)
        defer { stop.end(id); request.personWatch?.finish(); escape = false }
        request.stopCheck = { try ticket.check() }
        request.inputRelease = registry
        request.startGatePersonHistory(core.person.startRequestHistory())
        request.attachGateRuntime(DriverGateRuntime(core: core, stop: stop, releases: registry))
        var data = Data()
        request.progressReply = { data = $0 }
        let result = try keyboard.handle(request, core: core)
        request.finishInputRequest(registry: registry)
        scenario = late ? "late" : "normal"
        _ = runtime.reply(request, result: result)
        return try DriverJSON.decode(data)
    }
    var reply = try run(1, late: mode == "current")
    if mode.hasPrefix("watchdog") {
        scenario = mode
        let resumeLegacy = DispatchSemaphore(value: 0)
        if mode == "watchdogBlocked" { try registry.retain("legacy") { resumeLegacy.wait() } }
        let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": 2,
            "method": "pressKey", "params": ["windowId": "42", "processStart": "start", "args": ["a"]],
            "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000], nonce: nonce, previous: 1)
        let ticket = stop.enqueue(2), completion = DriverCompletion(request: 2)
        stop.begin(2)
        request.stopCheck = { try ticket.check() }
        request.inputRelease = registry
        var replies = 0, events: [[UInt64]] = [], data = Data()
        request.progressReply = { bytes in
            replies += 1; data = bytes; events = DriverGateFixtureCounter.shared.drainKeyboardEvents()
        }
        let stalled = DispatchSemaphore(value: 0), proceed = DispatchSemaphore(value: 0), done = DispatchGroup()
        DispatchQueue.global().async(group: done) {
            stalled.signal(); proceed.wait()
            _ = runtime.reply(request, result: [:], completion: completion)
        }
        stalled.wait()
        DispatchQueue.global().async(group: done) { pulse?() }
        precondition(revoked.wait(timeout: .now() + 1) == .success)
        let began = ProcessInfo.processInfo.systemUptime
        _ = runtime.reply(request, error: DriverFault("DEADLINE_EXCEEDED", unhealthy: true),
                          checkClipboard: false, completion: completion)
        let ms = (ProcessInfo.processInfo.systemUptime - began) * 1000
        resumeLegacy.signal(); proceed.signal(); resumeCallback.signal(); done.wait()
        let fault = try DriverJSON.decode(data)["error"] as? DriverObject
        results[mode] = ["code": fault?["code"] ?? "ok", "release": fault?["stopRelease"] ?? "none",
            "events": events, "replies": replies, "ms": ms]
        _ = DriverGateFixtureCounter.shared.drain()
        continue
    }
    if inherited { reply = try run(2, late: true) }
    let fault = reply["error"] as? DriverObject
    let released = registry.confirmed, events = DriverGateFixtureCounter.shared.drainKeyboardEvents()
    try stop.receive(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "control": "prompt"], nonce: nonce)
    registry.prompt()
    if released { _ = try run(3, late: false) }
    results["late-\(inherited)"] = ["code": fault?["code"] ?? "ok", "release": fault?["stopRelease"] ?? "none",
        "confirmed": released, "events": events, "fresh": DriverGateFixtureCounter.shared.drainKeyboardEvents()]
}
// A scroll in another app forces a second foreground lookup after binding.
// A full key pair in the target precedes a programmatic switch during that lookup.
for initial in [321, 999] {
    var counts = Dictionary(uniqueKeysWithValues: (DriverHIDOnsets.all + [11, 2, 4, 26]).map { ($0, UInt64(0)) })
    var now = 20.0, front = initial, armed = false, moved = false
    let providers = DriverPersonProviders(sample: {
        DriverPersonSample(at: now, quietAge: 10, frontmostPID: nil, pointerPID: 999, counters: counts,
                           pointerLocation: CGPoint(x: 10, y: 10))
    }, now: { now }, hidCounters: { counts }, requestHIDCounters: { counts }, frontmost: {
        if armed {
            armed = false; moved = true
            counts[10] = 1; counts[11] = 1; front = 999
        }
        return front
    }, pointerOwner: { 999 }, pointerOwnerAt: { _ in 999 })
    let person = DriverPerson(providers: providers), history = person.startRequestHistory()
    let watch = try person.beginGateScope(pid: 321, history: history)
    _ = try watch.check()
    counts[22] = 1; armed = true; now += 0.1
    _ = try watch.check()
    precondition(moved)
    now += 0.1
    _ = try watch.check()
    let allowed = history.recordEffectStart()
    now += 0.499
    let premature = watch.proveGateQuiet() != nil
    now += 0.002
    let resumed = watch.proveGateQuiet().map { history.resume($0) && history.recordEffectStart() } ?? false
    results["later-\(initial)"] = [allowed, premature, resumed, history.effectCount == 1]
}
for (name, initial) in [("target", 321), ("unknown", 0), ("activated", 999), ("lookup", 321), ("other", 999),
                        ("transient", 999), ("noKeys", 999)] {
    var counts = Dictionary(uniqueKeysWithValues: (DriverHIDOnsets.all + [11, 2, 4, 26]).map { ($0, UInt64(0)) })
    var now = 10.0, front = initial
    let providers = DriverPersonProviders(sample: {
        DriverPersonSample(at: now, quietAge: 10, frontmostPID: nil, pointerPID: nil, counters: counts)
    }, now: { now }, hidCounters: { counts }, requestHIDCounters: { counts }, frontmost: {
        if name == "lookup" { counts[10] = 1; counts[11] = 1; front = 999 }
        return front == 0 ? nil : front
    },
       pointerOwner: { 999 }, activatedSince: { pid, since in
           if name == "transient" || name == "noKeys" { return DriverActivationHistory.shared.activated(pid, since: since) }
           return name == "activated" && pid == 321 && since <= 10.05
       })
    let person = DriverPerson(providers: providers), history = person.startRequestHistory()
    if name == "transient" || name == "noKeys" {
        _ = DriverActivationHistory.shared
        front = 321
        fixturePosts.record(type: 13, target: 321)
        let epoch = DriverPersonTouches.shared.epoch
        fixtureCenter.post(name: NSWorkspace.didActivateApplicationNotification, object: nil,
                           userInfo: [NSWorkspace.applicationUserInfoKey: FixtureApp(processIdentifier: 321)])
        results["ownFiltered"] = fixturePosts.causedActivation(321) && DriverPersonTouches.shared.epoch == epoch
    }
    if name != "noKeys" { counts[10] = 1; counts[11] = 1 }
    front = 999; now = 10.1
    let watch = try person.beginGateScope(pid: 321, history: history)
    _ = try watch.check()
    let allowed = history.recordEffectStart()
    now += 0.499
    let premature = watch.proveGateQuiet() != nil
    now += 0.002
    let resumed = watch.proveGateQuiet().map { history.resume($0) && history.recordEffectStart() } ?? false
    results[name] = [allowed, premature, resumed]
}
// System samples defer resolving scope until input changes. A flags change in
// another app must not override a completed launch at the publication check.
for front in [999, 321, 0] {
    var counts = Dictionary(uniqueKeysWithValues: (DriverHIDOnsets.all + [11, 2, 4, 26]).map { ($0, UInt64(0)) })
    let providers = DriverPersonProviders(sample: {
        DriverPersonSample(at: 10, quietAge: 10, frontmostPID: nil, pointerPID: nil, counters: counts)
    }, now: { 10 }, hidCounters: { counts }, requestHIDCounters: { counts }, frontmost: { front == 0 ? nil : front }, pointerOwner: { 999 })
    let person = DriverPerson(providers: providers), history = person.startRequestHistory()
    let watch = try person.beginGateScope(pid: 321, history: history)
    _ = try watch.check()
    _ = history.recordEffectStart()
    counts[12] = 1
    do { try watch.checkWorkspaceLatch(); results["workspace-\(front)"] = "ok" }
    catch let fault as DriverFault { results["workspace-\(front)"] = fault.code }
    _ = try watch.check()
    results["flags-\(front)"] = history.withPublishEvidence { person, _ in person }
}
for name in ["launchControl", "launchStop", "launchHeld", "lookup", "pause", "pauseRead", "watchdogText", "finalCheck", "lateSuccess"] {
    scenario = name
    var providers = DriverPersonProviders.fixture
    var held = false
    pulse = nil
    providers.escapeHeld = { held }
    if name != "launchHeld" { providers.installEscape = { pulse = $0 } }
    let core = DriverCore(fixture: fixture, personProviders: providers), nonce = String(repeating: "a", count: 64)
    let runtime = DriverRuntime(core: core, nonce: nonce)
    pulse?()
    let idle = !runtime.userStop.stopped
    let identity = try DriverAppIdentity(["bundleId": "org.test.Editor", "path": "/fixture/Editor.app",
        "executablePath": "/fixture/Editor.app/Contents/MacOS/Editor", "codeIdentifier": "org.test.Editor",
        "teamIdentifier": "FIXTURE123", "cdHash": String(repeating: "a", count: 40)])
    let typing = ["pause", "pauseRead", "watchdogText", "finalCheck", "lateSuccess"].contains(name), launching = name.hasPrefix("launch")
    let params: DriverObject = typing ? ["windowId": "42", "processStart": "start", "read": "none",
        "args": [String(repeating: "a", count: 100)]] : ["launch": launching, "selector": "Editor", "approvedIdentity": identity.object]
    var reserved = false, bound = false
    let sink = DriverGateFixtureCounter.shared
    _ = sink.drain()
    sink.setAppKitReservation {
        reserved = true
        if name == "launchStop" { pulse?() }
        if name == "launchHeld" { held = true }
    }
    runtime.register(method: "resolveApp") { request, _ in
        bound = request.stopCheck != nil
        if launching {
            let ticket = try DriverGate.admit(request)
            _ = try DriverGate.post(.launch(DiskIdentity(identity)), ticket)
        }
        return [:]
    }
    runtime.registerAction(method: "typeText") { request, _ in
        try request.admitInput()
        request.deliveredCharacter(String(repeating: "a", count: 80))
        if name == "pause" || name == "pauseRead" {
            var pause = DriverPersonPause("Pause")
            pause.disposition = ["delivery": "not-sent", "retry": "read-first"]
            if name == "pause" { pause.disposition["text"] = "fixture" }
            else { pauseReadStop = { runtime.userStop.cancel(request.id) } }
            throw pause
        }
        if name == "finalCheck" { runtime.userStop.cancel(request.id) }
        return ["delivery": "sent-unverified", "retry": "read-first", "charactersDelivered": 80, "charactersPosted": 83]
    }
    let object: DriverObject = ["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": 1,
        "method": typing ? "typeText" : "resolveApp", "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000]
    fixtureFrame = try JSONSerialization.data(withJSONObject: object); fixtureFrame.append(10)
    fixtureReply = Data()
    if name == "watchdogText" {
        let request = try DriverRequest(object, nonce: nonce, previous: 0)
        request.progressReply = { fixtureReply = $0 }
        request.deliveredCharacter(String(repeating: "a", count: 80))
        _ = runtime.reply(request, error: DriverFault("DEADLINE_EXCEEDED", unhealthy: true),
                          checkClipboard: false, completion: DriverCompletion(request: request.id))
        results[name] = try DriverJSON.decode(fixtureReply)["error"]
        continue
    }
    runtime.serve()
    if name == "pauseRead" { precondition(pauseReadStop == nil) }
    sink.setAppKitReservation(nil)
    let reply = try DriverJSON.decode(fixtureReply)
    let payload = (reply["error"] ?? reply["result"]) as! DriverObject
    if name == "launchStop" { results["escapeReceipt"] = payload["physicalEscape"] as? Bool ?? false }
    if typing { results[name] = payload }
    else if launching {
        results[name] = ["idle": idle, "reserved": reserved, "invoked": sink.drain().filter { $0 == "workspace:launch" }.count,
                         "bound": bound, "code": payload["code"] ?? "ok"]
    } else { results["lookupBound"] = bound }
}
print(String(decoding: try JSONSerialization.data(withJSONObject: results), as: UTF8.self))
