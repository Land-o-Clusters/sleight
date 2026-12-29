// Compiled only into the inert pointer replay. Retain private sources so their
// addresses cannot be recycled. Count actual posts separately from construction.
var rowSources = [CGEventSource]()
var rowPoints = [[Double]]()
var rowMode = input["cut"] as? String
var rowRequest: DriverRequest?
var rowRelease: Bool?
var rowStopLocked = false
let rowBundle = (input["bundle"] as? String).map { URL(fileURLWithPath: $0) }
var rowNonces = Set<Int64>()
var rowStopStart: Double?
var rowLatency: Double?
var rowRace: RowRace?
var rowAtOrigin: String?

// Same-file access in the inert binary only. A writer must actually encounter
// its lock held during the post. A merely slow background queue cannot pass.
extension DriverGate {
    static var rowSealLock: NSLock { lock.withLock { current!.terminalLock } }
}
extension DriverInputControl { var rowLock: NSLock { lock } }
extension DriverRequest { var rowCancelLock: NSLock { control.rowLock } }
extension DriverGatePersonHistory { var rowLock: NSLock { lock } }
extension DriverUserStop { var rowLock: NSLock { lock } }

final class RowRace: @unchecked Sendable {
    let attempted = DispatchSemaphore(value: 0), written = DispatchSemaphore(value: 0), done = DispatchSemaphore(value: 0)
    let writer: String, first: Bool
    let request: DriverRequest, stop: DriverUserStop, bank: DriverInputRelease
    let history: DriverGatePersonHistory, seal: NSLock
    init(_ name: String, _ request: DriverRequest, _ runtime: DriverRuntime) {
        writer = String(name.split(separator: "-").last!)
        first = name.hasPrefix("before-")
        self.request = request
        stop = runtime.userStop; bank = runtime.inputRelease
        history = request.gatePersonHistory!; seal = DriverGate.rowSealLock
    }
    func wait(_ signal: DispatchSemaphore) {
        precondition(signal.wait(timeout: .now() + 2) == .success, "blocked " + writer)
    }
    func start() {
        DispatchQueue.global(qos: .userInitiated).async { self.write() }
        wait(attempted)
        if first && writer != "deadline" { wait(written) }
        if !first && writer == "deadline" { wait(written) }
    }
    func write() {
        defer { done.signal() }
        if writer == "deadline" && first {
            // Expire while admission waits for history, after taking the seal lock.
            history.rowLock.lock(); defer { history.rowLock.unlock() }
            attempted.signal()
            let until = DispatchTime.now() + 2
            while seal.try() {
                seal.unlock()
                precondition(DispatchTime.now() < until, "never reached final check")
                Thread.sleep(forTimeInterval: 0.0001)
            }
            GateReplayClock.wait(21)
            return
        }
        if !first && writer != "deadline" {
            let lock: NSLock
            switch writer {
            case "stop", "escape": lock = stop.rowLock
            case "touch": lock = history.rowLock
            case "cancel": lock = request.rowCancelLock
            case "seal": lock = seal
            default: fatalError(writer)
            }
            precondition(!lock.try(), "writer entered during post: " + writer)
        }
        attempted.signal()
        switch writer {
        case "stop": precondition(stop.cancel(2))
        case "escape": precondition(stop.escape())
        case "cancel": request.cancelInput()
        case "touch": history.observeTap(.keyboard, sequence: 1, at: GateReplayClock.now())
        case "seal":
            // The test hook signals written just after the real seal, before registry cleanup.
            _ = DriverGate.finish(request, .fault(DriverFault("DEADLINE_EXCEEDED", site: .gateReleaseUnconfirmed)))
            return
        case "deadline": GateReplayClock.wait(21)
        default: fatalError(writer)
        }
        written.signal()
        if writer == "stop" || writer == "escape" { _ = bank.stop() }
        if writer == "touch" { bank.yieldForPerson() }
    }
}

func rowPosted(_ event: CGEvent, _ pid: pid_t) {
    guard [.mouseMoved, .leftMouseDown, .leftMouseDragged, .leftMouseUp].contains(event.type) else { return }
    precondition(pid == 42)
    if event.type == .leftMouseUp {
        if let rowStopStart { rowLatency = (Foundation.ProcessInfo.processInfo.systemUptime - rowStopStart) * 1000 }
        rowStopLocked = runtime.userStop.dispatchLockedForFixture()
    }
    let nonce = event.getIntegerValueField(.eventSourceUserData)
    precondition(nonce != 0 && rowNonces.insert(nonce).inserted)
    func own(_ source: Int64) -> Bool {
        DriverOwnPosts.shared.consume(type: event.type.rawValue, sourcePID: source, nonce: nonce,
                                      at: Double(event.timestamp) / 1_000_000_000)
    }
    precondition(!own(-1) && own(Int64(getpid())) && !own(Int64(getpid())))
    if event.type == .leftMouseUp, let race = rowRace, !race.first { race.start() }
    rowPoints.append([Double(event.location.x), Double(event.location.y)])
}

// Outside the registry, after the 12th accepted move or after the up.
func rowBetweenSteps(_ index: Int) throws {
    if index == 28 && rowMode == "drop-first" { runtime.userStop.cancel(2) }
    guard index == 13 else { return }
    switch rowMode {
    case "stop", "escape", "scroll", "cover":
        if rowMode == "scroll" {
            for item in core.maps["7"]!.elements.values {
                guard let key = item.node.fake?["key"] as? String, key.hasPrefix("row"),
                      var frame = item.node.fake?["frame"] as? DriverObject, let y = frame["y"] as? Int else { continue }
                frame["y"] = y - 100
                item.node.fake!["frame"] = frame
                if driverRect(frame)?.contains(CGPoint(x: 180, y: 120)) == true { rowAtOrigin = key }
            }
        }
        if rowMode == "cover" {
            var windows = core.inventory.fixture!["windows"] as! [DriverObject]
            var cover = windows[0]; cover["pid"] = 99; cover["windowId"] = "8"
            windows.insert(cover, at: 0)
            core.inventory.fixture!["windows"] = windows
            rowAtOrigin = "window8"
        }
        rowStopStart = Foundation.ProcessInfo.processInfo.systemUptime
        if rowMode == "escape" { runtime.userStop.escape() } else { runtime.userStop.cancel(2) }
        rowRelease = runtime.inputRelease.stop()
    case "watchdog":
        rowStopStart = Foundation.ProcessInfo.processInfo.systemUptime
        rowRelease = runtime.inputRelease.releaseBeforeExit()
    case "timeout": GateReplayClock.wait(21)
    case "error": throw DriverPointer.fault("EVENT_BUILD_FAILED", "fixture")
    case "person":
        rowStopStart = Foundation.ProcessInfo.processInfo.systemUptime
        runtime.inputRelease.yieldForPerson()
    default: break
    }
}

// The bank has removed the token. No other thread can spend it now.
func rowBeforeCheck() {
    if let mode = rowMode, mode.hasPrefix("before-") || mode.hasPrefix("during-") {
        let race = RowRace(mode, rowRequest!, runtime)
        rowRace = race
        if race.first { race.start() }
    }
    if rowMode == "bad-source" { DriverGateFixtureCounter.shared.setPointerFlags(true) }
    if rowMode == "cancel" { rowRequest?.cancelInput() }
    if rowMode == "stop-first" { runtime.userStop.cancel(2) }
    if rowMode == "tap" { rowRequest?.gatePersonHistory?.observeTap(.keyboard, sequence: 1, at: GateReplayClock.now()) }
}

func rowReply(_ request: DriverRequest, result: DriverObject? = nil, fault: DriverFault? = nil) throws -> DriverObject {
    if let race = rowRace { race.wait(race.done) }
    var data = Data()
    request.progressReply = { data = $0 }
    request.finishInputRequest(registry: runtime.inputRelease)
    _ = runtime.reply(request, result: result, error: fault)
    return try DriverJSON.decode(data)
}
