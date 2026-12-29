import Foundation
import ApplicationServices

// A notification may arrive on the main loop during input, a walk or a
// wait. No AX call, element or value crosses this boundary. Check the
// revision and arm the wait under one lock so an early wake isn't lost.
final class DriverLiveSignal {
    private let condition = NSCondition()
    private var revision = 0
    private var changedAt = -Double.infinity
    private var stopped = false
    private var queued = false
    private let schedule: ((DriverLiveSignal, Double) -> Void)?
    let now: () -> Double
    init(now: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime },
         schedule: ((DriverLiveSignal, Double) -> Void)? = nil) {
        self.now = now
        self.schedule = schedule
    }

    func receive() {
        condition.lock()
        guard !stopped else { condition.unlock(); return }
        revision += 1
        changedAt = now()
        let enqueue = !queued
        queued = true
        condition.broadcast()
        condition.unlock()
        if enqueue { schedule?(self, 0.040) }
    }

    // At most one pending work item, even during a long AX event storm.
    func due() -> Int? {
        condition.lock()
        let remaining = changedAt + 0.040 - now()
        let ready = !stopped && queued && remaining <= 0
        let retry = !stopped && queued && !ready
        let value = revision
        if ready { queued = false }
        condition.unlock()
        if retry { schedule?(self, remaining) }
        return ready ? value : nil
    }

    func sample() -> (revision: Int, at: Double, stopped: Bool) {
        condition.lock(); defer { condition.unlock() }
        return (revision, changedAt, stopped)
    }

    func stop() {
        condition.lock(); defer { condition.unlock() }
        stopped = true
        condition.broadcast()
    }

    // Only an active request waits. The 20 ms slices service Stop/person
    // checkpoints even for a provider that never emits a notification.
    func wait(after baseline: Int, until deadline: Double, debounce: Double,
              pause: ((Double) -> Void)? = nil, check: () throws -> Bool) rethrows -> Int? {
        while try check() {
            let event = sample()
            if event.stopped { return nil }
            let changed = event.revision != baseline
            let end = changed ? min(deadline, event.at + debounce) : deadline
            let slice = min(0.020, end - now())
            guard slice > 0 else { return changed ? event.revision : nil }
            if let pause { pause(slice); continue }
            condition.lock()
            if revision == event.revision && !stopped {
                _ = condition.wait(until: Date(timeIntervalSinceNow: slice))
            }
            condition.unlock()
        }
        return nil
    }
}

// A rendered view has no authority to issue numbers. Only readTree's
// publication path advances nextRead, records a sheet or replaces a map.
struct DriverLiveView {
    let map: DriverReadMap
    let window: DriverObject
    let result: DriverObject
    let target: DriverKeyboardTarget?
    let uncertified: Bool
    let web: Bool
}

final class DriverLiveState {
    // The runtime's serial request queue owns everything except the signal.
    // Keep one approved process and one current view. Changing target drops
    // the old source. Only a notification schedules a refresh.
    let signal: DriverLiveSignal
    private let observation: DriverReadObservation
    let bound: DriverBoundWindow
    private var latest: (revision: Int, at: Double, view: DriverLiveView)?
    private(set) var baseline: Int
    private var pending: (request: Int, revision: Int, view: DriverLiveView)?

    init(_ bound: DriverBoundWindow, signal: DriverLiveSignal, observation: DriverReadObservation) {
        self.bound = bound
        self.signal = signal
        self.observation = observation
        baseline = signal.sample().revision
    }
    deinit { signal.stop() }

    func matches(_ other: DriverBoundWindow) -> Bool {
        driverInteger(bound.window["pid"]) == driverInteger(other.window["pid"]) &&
        ["windowId", "processStart", "bundleId"].allSatisfy { bound.window[$0] as? String == other.window[$0] as? String } &&
        bound.root.same(other.root)
    }

    static func standardRead(_ params: DriverObject, menus: [String]) -> Bool {
        Set(params.keys).isSubset(of: ["windowId", "processStart", "allowLocked", "menuRequests", "reuseIfUnchanged", "args"]) &&
        (params["menuRequests"] as? [String] ?? menus) == menus
    }

    func begin(revision: Int? = nil) {
        pending = nil
        latest = nil
        baseline = revision ?? signal.sample().revision
    }

    func update(_ view: DriverLiveView, revision: Int) {
        guard revision == signal.sample().revision, revision != baseline else { return }
        latest = (revision, signal.now(), view)
    }

    func consume(revision: Int, next: Int, person: UInt64) -> DriverLiveView? {
        defer { latest = nil }
        guard let latest, latest.revision == revision, revision == signal.sample().revision,
              latest.view.map.id == next, latest.view.map.personSequence == person,
              signal.now() - latest.at <= 0.040 else { return nil }
        return latest.view
    }

    func stage(_ view: DriverLiveView, request: Int, revision: Int) {
        pending = nil
        guard revision == signal.sample().revision, let source = view.map.actionWindow, matches(source),
              !view.map.truncated, view.map.subtreesComplete else { return }
        pending = (request, revision, view)
    }

    func take(_ bound: DriverBoundWindow, request: Int, next: Int, person: UInt64) -> DriverLiveView? {
        defer { pending = nil }
        guard let item = pending, item.request == request, item.view.map.id == next,
              item.view.map.personSequence == person, matches(bound),
              driverRect(item.view.window["bounds"]) == driverRect(bound.window["bounds"]),
              item.revision == signal.sample().revision else { return nil }
        baseline = item.revision
        return item.view
    }

    func discard() { pending = nil }

    // Observe the change during the send as well as afterwards. On silence
    // take the same full walk after one quiet interval. A newer revision
    // during that walk supersedes it, even if it names an unrelated row.
    func settle(_ options: DriverSettleOptions, before: DriverSettleTree?, request: DriverRequest, start: Double,
                check: () throws -> String?, walk: (Double) throws -> DriverLiveView?) throws -> DriverObject? {
        let end = start + options.capMs / 1000
        let quiet = min(options.quietMs, 40) / 1000
        var person: String?
        func checkpoint() throws -> Bool {
            person = try check()
            return person == nil
        }
        func result(_ reason: String, tree: DriverSettleTree? = nil, basis: String? = nil) -> DriverObject {
            var result: DriverObject = ["reason": reason, "settled": reason == "quiet", "personTookOver": person != nil,
                "elapsedMs": (signal.now() - start) * 1000, "capMs": options.capMs, "observer": true,
                "digestComplete": tree?.complete == true, "busyElements": tree?.busyElements ?? 0,
                "currentBusyElements": tree?.busyElements ?? 0]
            result["quietBasis"] = basis
            return result
        }
        var seen = baseline
        repeat {
            let event = try signal.wait(after: seen, until: min(end, signal.now() + quiet),
                                        debounce: quiet, check: checkpoint)
            if let person { return result(person) }
            let current = signal.sample()
            if current.stopped { return nil }
            if signal.now() >= end { return result("cap") }
            // A late event extends the debounce, never the caller's cap.
            if current.revision != seen && signal.now() < current.at + quiet {
                _ = try signal.wait(after: seen, until: end, debounce: quiet, check: checkpoint)
                if let person { return result(person) }
                if signal.now() >= end { return result("cap") }
            }
            let revision = signal.sample().revision
            guard let view = try walk(end), let tree = view.map.settleTree, tree.complete, !tree.faulted,
                  tree.busyElements == 0, tree.pageLoading == 0,
                  before?.webDocument == nil || tree.webDocument == before?.webDocument else { return nil }
            if let reason = try check() { person = reason; return result(reason) }
            stage(view, request: request.id, revision: revision)
            if pending != nil {
                if signal.now() >= end { discard(); return result("cap", tree: tree) }
                let changed = before?.complete == true && tree.digest != nil && before?.digest != tree.digest
                let basis = changed ? "digest" : event != nil || revision != baseline ? "notification" : "notification-none"
                request.stagedReadID = view.map.id
                return result("quiet", tree: tree, basis: basis)
            }
            seen = revision
        } while signal.now() < end
        return result("cap")
    }
}

extension DriverCore {
    @discardableResult
    func observeLive(_ bound: DriverBoundWindow, request: DriverRequest) -> DriverLiveState? {
        if let live, live.matches(bound) { return live }
        endLive()
        let signal = DriverLiveSignal(schedule: liveSchedule)
        let deadline = min(request.deadline, signal.now() + 0.040)
        let source = liveObserver.map { $0(bound, signal) } ??
            DriverReadObservation.live(bound, deadline: deadline, signal: signal)
        guard let source else { return nil }
        live = DriverLiveState(bound, signal: signal, observation: source)
        return live
    }

    func endLive() {
        live?.signal.stop()
        live = nil
    }

    // Run on the same queue as reads and sends. No concurrent AX access,
    // no images and no retained publication side effects. An unavailable
    // background sample is a cache miss, never a failure of a user action.
    func refreshLive(_ signal: DriverLiveSignal, stop: DriverUserStop) {
        guard let live, live.signal === signal, let revision = signal.due(), revision != live.baseline,
              let id = live.bound.window["windowId"] as? String,
              let start = live.bound.window["processStart"] as? String,
              let map = maps[id], !map.truncated, map.processStart == start, live.bound.root.same(map.root),
              !DriverRecord.shared.enabled, !DriverRecord.shared.address.awaitsPage(role: "AXWebArea") else { return }
        let params: DriverObject = ["windowId": id, "processStart": start]
        let request = DriverRequest(observing: params)
        request.stopCheck = {
            if stop.stopped || signal.sample().revision != revision || signal.sample().stopped { throw CancellationError() }
        }
        var view: DriverLiveView?
        do {
            try session.withPhasedDesktopRequest { check, lock in
                try request.withSessionCheck(check, lock: lock) {
                    let current = try boundWindow(params, request: request)
                    guard live.matches(current) else { return }
                    _ = try readTree(params, request: request, known: current, stage: { view = $0 })
                    try request.check()
                }
            }
            if let view { live.update(view, revision: revision) }
        } catch { return }
    }
}
