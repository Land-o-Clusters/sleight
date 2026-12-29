// Recorded Word roles and ancestry come from gai2-word-brief.txt,
// gaikw-live-word-brief-r3 transcript T:8. Inventory, geometry, clocks, input and
// focus below are inert provider controls. No AXWindowNumber is added.
let data = try DriverJSON.decode(Data(readLine()!.utf8))
let scenario = data["scenario"] as! String
var personWaits = 0, personTime = 100.0
let personProviders = DriverPersonProviders(sample: {
    DriverPersonSample(at: personTime,
        quietAge: 10, frontmostPID: 90, pointerPID: nil)
}, now: { personTime }, wait: { seconds in personWaits += 1; personTime += seconds })
let core = DriverCore(fixture: data, personProviders: personProviders)
core.observeRead = { _ in DriverReadObservation(sample: { 0 }) }
let runtime = DriverRuntime(core: core, nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!)
var active = scenario == "recovery-only", now = 0.0, posts = [DriverObject](), releases = 0, releaseActive = [Bool]()
var registry: DriverInputRelease?
var activeRequest: DriverRequest?
final class GAI3StopClock {
    private let lock = NSLock()
    private var began: Double?
    var elapsedMs: Double {
        lock.lock(); defer { lock.unlock() }
        return began.map { max(0, (ProcessInfo.processInfo.systemUptime - $0) * 1000) } ?? -1
    }
    func start() { lock.lock(); began = ProcessInfo.processInfo.systemUptime; lock.unlock() }
}
let stopClock = GAI3StopClock()
var stopScheduled = false
var beliefBudgets = [Double](), inflightPolls = 0, activeBeliefReads = 0
var afterClearSamples = 0
let realBegan = ProcessInfo.processInfo.systemUptime
var beliefEvents = [Bool](), beliefPids = [Int32](), frontmost: Int32 = scenario == "frontmost" ? 42 : 90
let focus = DriverFocusBelief(providers: DriverFocusProviders(
    heldModifiers: { 0 }, snapshot: { _ in
        precondition(!active, "click guards use no frontmost AX snapshot inside the interval")
        return DriverFocusSnapshot(pid: frontmost, processStart: String(frontmost), window: nil)
    }, belief: { _, budget in
        if active { activeBeliefReads += 1 }
        if active && scenario == "wedged-click" { FileHandle.standardError.write(Data("wedged-click\n".utf8)); Thread.sleep(forTimeInterval: 2) }
        if active && scenario == "inflight-slow" {
            inflightPolls += 1
            if inflightPolls == 1 {
                beliefBudgets.append(budget)
                Thread.sleep(forTimeInterval: min(0.09, max(0, budget)))
                return false
            }
            Thread.sleep(forTimeInterval: min(0.08, max(0, budget)))
            if budget < 0.08 { throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=belief-read-budget") }
        }
        beliefBudgets.append(budget)
        if ["stop-during-belief", "stop-never-clear"].contains(scenario) {
            if active && !stopScheduled {
                stopScheduled = true
                DispatchQueue.global().asyncAfter(deadline: .now() + 0.02) { stopClock.start(); _ = registry?.stop() }
            }
            // Inert IPC honors the exact budget the production provider receives.
            Thread.sleep(forTimeInterval: min(0.6, max(0, budget)))
        }
        // Inject the observed GAI2KW refusal and an exhausted interval. This is
        // an adversarial clock/provider control, not a measured Word duration.
        if active && scenario == "belief-budget-cleared" {
            now = 1.81
            throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=belief-read-budget")
        }
        guard budget > 0 else { throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=belief-read-budget") }
        if active && ["polled-slow", "slow-belief", "slow-success", "body-budget"].contains(scenario) {
            let target = ["slow-belief", "polled-slow"].contains(scenario) ? 0.85 : 0.2
            if now < target { now = min(target, now + budget); return now >= target }
        }
        return scenario == "stop-never-clear" ? true : active
    }, makeEvent: { value in { pid in
        beliefEvents.append(value); beliefPids.append(pid)
        if value && ["person-under-belief", "person"].contains(scenario) { activeRequest?.personWatch?.touch() }
        if value && scenario == "activation-budget" { now = 0.385 }
        if value && scenario == "timeout" { now = 1.81 }
        if value || scenario != "clear-failure" { active = value }
    } }, now: { ["stop-never-clear", "inflight-slow"].contains(scenario) ? ProcessInfo.processInfo.systemUptime - realBegan : now }, pause: { if ["stop-never-clear", "inflight-slow"].contains(scenario) { Thread.sleep(forTimeInterval: $0) } else { now += $0 } },
    restore: { _, _, _ in throw DriverFault("DRIVER_INTERNAL", "real activation forbidden") },
    frontmost: {
        if scenario == "stop-during-belief" && stopClock.elapsedMs >= 0 { Thread.sleep(forTimeInterval: 0.05) }
        if !active && beliefEvents.count == 2 { afterClearSamples += 1 }
        if scenario == "final-frontmost-failure" && afterClearSamples >= 2 { throw DriverFault("KEY_FOCUS_UNAVAILABLE") }
        if scenario == "target-after-clear" && afterClearSamples >= 2 { frontmost = 42 }
        if scenario == "cleanup-frontmost-failure" && active { throw DriverFault("KEY_FOCUS_UNAVAILABLE") }
        return DriverFocusSnapshot(pid: frontmost, processStart: String(frontmost), window: nil)
    },
    personInputSince: { _ in active && (scenario == "person" || ["person-after-down", "target-takeover"].contains(scenario) && !posts.isEmpty) }), trace: { record in driverInputDiagnostic(record) })
final class GAI1Prepared: DriverPointerPrepared {
    let steps: [DriverPointerStep]
    private let lock = NSLock()
    private var pending: Int?
    init(steps: [DriverPointerStep]) { self.steps = steps }

    func send(_ index: Int) throws {
        lock.withLock { pending = steps[index].release == nil ? nil : index }
        posts.append(["type": Int(steps[index].event.type.rawValue), "count": Int(steps[index].event.clickCount),
            "active": active, "requestBelief": activeRequest?.focusBeliefActive == true, "pid": 42])
        if active && scenario == "fast-overrun" && posts.count == 2 { now = 0.45 }
        if steps[index].release != nil {
            switch scenario {
            case "focus-change": frontmost = 91
            case "target-takeover": frontmost = 42
            case "slow-success": now = 1.05
            case "body-budget": now = 1.25
            case "timeout-after-down", "stall-after-down": now = 1.81
            case "window-change":
                var fixture = core.inventory.fixture!, windows = fixture["windows"] as! [DriverObject]
                var bounds = windows[0]["bounds"] as! DriverObject
                bounds["x"] = (bounds["x"] as! NSNumber).doubleValue + 1
                windows[0]["bounds"] = bounds
                fixture["windows"] = windows
                core.inventory.fixture = fixture
                _ = core.inventory.state()
            default: break
            }
        }
        if scenario == "person-after-down" { activeRequest?.personWatch?.touch() }
    }
    func release(_ index: Int) throws {
        lock.withLock {
            // The production Prepared spends the same Hold only once.
            guard pending == index else { return }
            pending = nil
            releases += 1; releaseActive.append(active)
        }
    }
}
struct GAI1Sink: DriverPointerSink {
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared {
        guard window.pid == 42 else { throw DriverFault("IDENTITY_CHANGED") }
        return GAI1Prepared(steps: steps)
    }
}
func gai1AfterPointerArm() {
    guard posts.count == 1 else { return }
    if scenario == "registry-stop" { _ = registry?.stop() }
    if scenario == "registry-person" {
        registry?.yieldForPerson()
        Thread.sleep(forTimeInterval: 0.12)
    }
}
runtime.register(method: "ping") { _, _ in ["protocol": driverProtocol, "apiVersion": driverAPIVersion,
    "build": driverBuild, "platform": "darwin", "methods": runtime.methods] }
runtime.register(method: "resolveApp") { request, core in try core.inventory.resolve(request.params["selector"]!, launch: false, request: request) }
runtime.register(method: "verifyWindowIdentity") { request, core in ["window": try core.boundWindow(request.params, request: request).window] }
runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
runtime.registerSettleAndPerson()
runtime.register(method: "settle") { _, _ in ["settled": true, "reason": "quiet"] }
runtime.registerRuntimeInputs(pointerSink: GAI1Sink(), pointerFocus: focus,
    geometry: { _ in DriverPointerGeometry(bounds: CGRect(x: 0, y: 0, width: 100, height: 100), pixelWidth: 100, pixelHeight: 100) },
    coordinateHitTest: { _ in
        // Same recorded root identity, adversarial foreign pid. The real
        // coordinate matcher, rather than this provider, decides the refusal.
        let root = core.maps["7"]!.root
        return DriverNode(fake: root.fake!.merging(["pid": 43]) { _, new in new }, path: root.path)
    })
runtime.register(method: "fixtureBeliefState") { _, _ in ["active": active] }
runtime.register(method: "fixtureCoordinate") { _, core in
    let map = core.maps["7"]!
    // Inert capture witness with only the root under the point. Real capture
    // witness and overlap admission also run in mac-input-registrar tests.
    core.coordinateMaps[map.id] = DriverReadMap(id: map.id, processStart: map.processStart,
        root: map.root, elements: map.elements.filter { $0.value.node.same(map.root) }, truncated: false)
    return [:]
}
runtime.register(method: "fixtureCoordinateMismatch") { request, core in
    let map = core.maps["7"]!
    let root = map.root
    var replacement = root.fake!
    replacement["key"] = "inert-replacement"
    replacement["forbidReads"] = [kAXTitleAttribute, kAXValueAttribute, kAXDescriptionAttribute, kAXIdentifierAttribute]
    let hit = DriverNode(fake: replacement, path: root.path)
    let rootOnly = DriverReadMap(id: map.id, processStart: map.processStart, root: root,
        elements: map.elements.filter { $0.value.node.same(root) }, truncated: false)
    var last: DriverFault?
    for _ in 0..<10 {
        do { _ = try DriverPointer.coordinateNeedsPixels(map: rootOnly, hit: hit, point: CGPoint(x: 50, y: 50), pid: 42, request: request) }
        catch let fault as DriverFault { last = fault }
    }
    if var fault = last {
        fault.disposition["delivery"] = "not-sent"; fault.disposition["retry"] = "safe"; throw fault
    }
    return [:]
}
var previous = 0
while let line = readLine() {
    let raw = try DriverJSON.decode(Data(line.utf8))
    let request = try DriverRequest(raw, nonce: runtime.nonce, previous: previous); previous = request.id
    if ["registry-stop", "registry-person", "stop-during-belief", "stop-never-clear"].contains(scenario) {
        registry = DriverInputRelease(); request.inputRelease = registry
    }
    request.stopCheck = {
        if registry?.revoked == true { throw DriverFault("USER_STOPPED") }
        if active && scenario == "deadline-cleared" { throw DriverFault("DEADLINE_EXCEEDED", unhealthy: true) }
        if active && (scenario == "stop" || scenario == "stop-after-down" && !posts.isEmpty) { throw DriverFault("USER_STOPPED") }
    }
    activeRequest = request

    let output: DriverObject
    do { output = runtime.replyEnvelope(request, result: try runtime.handle(request)) }
    catch let fault as DriverFault { output = runtime.replyEnvelope(request, error: fault) }
    catch { output = runtime.replyEnvelope(request, error: DriverFault("DRIVER_INTERNAL")) }
    driverFlushInputDiagnosticsForFixture()
    let stats: DriverObject = ["gai1": true, "events": beliefEvents, "pids": beliefPids,
        "posts": posts, "releases": releases, "releaseActive": releaseActive, "personWaits": personWaits, "active": active, "frontmost": Int(frontmost), "stopElapsedMs": stopClock.elapsedMs, "beliefBudgets": beliefBudgets,
        "activeBeliefReads": activeBeliefReads]
    var bytes = try JSONSerialization.data(withJSONObject: stats); bytes.append(10); FileHandle.standardError.write(bytes)
    print(String(data: try JSONSerialization.data(withJSONObject: output), encoding: .utf8)!); fflush(stdout)
}
