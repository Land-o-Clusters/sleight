import Foundation
import ApplicationServices
import CryptoKit

struct DriverSettleOptions {
    let quietMs: Double
    let capMs: Double
    let busyCapMs: Double
    let extendForBusy: Bool
    let includeScroll: Bool
    let waitForWindow: Bool
    let actionObservation: Bool
    let priorEffect: Bool
    init(_ params: DriverObject) throws {
        func duration(_ key: String, _ fallback: Int) throws -> Double {
            guard let value = params[key] else { return Double(fallback) }
            guard let number = driverInteger(value), (1...30000).contains(number) else { throw DriverFault("INVALID_PARAMS", site: .settleInvalidParams) }
            return Double(number)
        }
        func flag(_ key: String, _ fallback: Bool) throws -> Bool {
            guard let value = params[key] else { return fallback }
            guard let flag = driverBoolean(value) else { throw DriverFault("INVALID_PARAMS", site: .settleInvalidParams2) }; return flag
        }
        actionObservation = try flag("actionObservation", false)
        quietMs = try duration("quietMs", actionObservation ? 60 : 120)
        capMs = try duration("capMs", actionObservation ? 180 : 1500)
        busyCapMs = try duration("busyCapMs", 5000)
        extendForBusy = try flag("extendForBusy", true); includeScroll = try flag("includeScroll", false)
        waitForWindow = try flag("waitForWindow", false)
        priorEffect = try flag("priorEffect", false)
    }
}

// When take rejects a view, the next walk can reuse its read number.
// Only the staged result carries the matching live receipt.
func driverPublishedSettle(_ sample: DriverObject, staged: Int?, tree: DriverObject = [:]) -> DriverObject {
    guard let staged, driverInteger(tree["readId"]) != staged ||
          (tree["receipt"] as? DriverObject)?["liveState"] as? Bool != true else { return sample }
    var result = sample
    result["settled"] = false
    result["reason"] = "view-discarded"
    result["quietBasis"] = nil
    return result
}

func driverSettleTiming(_ result: DriverObject) -> DriverObject {
    let fields = ["elapsedMs", "capMs", "reason", "quietBasis", "observer",
                  "digestComplete", "busyElements", "currentBusyElements", "settled", "pageLoading", "stillChanging"]
    return result.filter { fields.contains($0.key) }
}

// Only a notification from the written AX object can shorten its readback
// interval. Callers still read the exact target twice and compare the value.
final class DriverValueObservation {
    private let observer: AXObserver
    private let field: AXUIElement
    private let loop: CFRunLoop
    private var revision = 0

    init?(_ field: AXUIElement?) {
        guard let field = field else { return nil }
        var pid: pid_t = 0
        var observer: AXObserver?
        guard AXUIElementSetMessagingTimeout(field, 0.02) == .success,
              AXUIElementGetPid(field, &pid) == .success,
              AXObserverCreate(pid, { _, sender, _, context in
                  guard let context = context else { return }
                  let owner = Unmanaged<DriverValueObservation>.fromOpaque(context).takeUnretainedValue()
                  if CFEqual(sender, owner.field) { owner.revision += 1 }
              }, &observer) == .success, let observer = observer else { return nil }
        self.field = field
        self.observer = observer
        loop = CFRunLoopGetCurrent()
        guard AXObserverAddNotification(observer, field, kAXValueChangedNotification as CFString,
                  Unmanaged.passUnretained(self).toOpaque()) == .success else { return nil }
        CFRunLoopAddSource(loop, AXObserverGetRunLoopSource(observer), .defaultMode)
    }

    func checkpoint() -> Int {
        CFRunLoopRunInMode(.defaultMode, 0, true)
        return revision
    }

    deinit {
        CFRunLoopRemoveSource(loop, AXObserverGetRunLoopSource(observer), .defaultMode)
        AXObserverRemoveNotification(observer, field, kAXValueChangedNotification as CFString)
    }

    static func wait(request: DriverRequest, clock: () -> Double, pause: (Double) -> Void,
                     allowEarlyReturn: Bool = true, changed: () -> Bool) throws -> Bool {
        let start = clock(), minimumInterval = 0.060
        let end = start + 0.100
        while true {
            try request.check()
            let now = clock()
            if allowEarlyReturn, now - start >= minimumInterval, changed() { return true }
            if now >= end { return true }
            let slice = min(0.020, end - now)
            guard request.remaining > slice else { return false }
            pause(slice)
            // A stalled clock cannot prove a stable observation interval.
            if clock() <= now { return false }
        }
    }
}

enum DriverSettleNotification { case change, scroll }
struct DriverSettleProviders {
    var now: () -> Double // monotonic milliseconds
    var wait: (Double) throws -> Void
    var check: () throws -> Void
    var person: () throws -> String?
    var observe: (@escaping (DriverSettleNotification) -> Void) throws -> (() -> Void)
    var tree: (Double) throws -> DriverSettleTree // absolute monotonic deadline in milliseconds
    var capture: () throws -> String
    var primaryWindow: () throws -> String?
    var drain: () -> Void
}

private final class DriverSettleSignal {
    private let lock = NSLock()
    private var revision = 0
    private(set) var delivered = 0 // Every event, a scroll too. Only the wait's own thread reads and writes it.
    func arrived() { delivered += 1 }
    func receive() { lock.lock(); revision += 1; lock.unlock() }
    func sample() -> Int { lock.lock(); defer { lock.unlock() }; return revision }
}

// Private operator trace. Locations are child ordinals from the bound window.
// Only fixed labels, counts, clocks and provider status codes leave the helper.
final class DriverSettleDiagnostics {
    static let enabled = ProcessInfo.processInfo.environment["SLEIGHT_GLIDE_SETTLE_DIAGNOSTICS"] == "1"
    let call: Int
    private var rows = [DriverObject]()
    private var issues = [DriverObject]()
    private var counts = [String: Int]()
    private var previousChildren = [String: Int](), currentChildren = [String: Int]()
    private var startedMs = 0.0, omittedPolls = 0
    var location = "0", region = "window", stage = "root"

    init(call: Int) { self.call = call }

    func start() { startedMs = Date().timeIntervalSince1970 * 1000 }

    func issue(_ reason: String, at path: String? = nil, raw: Int32? = nil, site: Int? = nil, attribute: Int? = nil,
               prior: Int? = nil, current: Int? = nil) {
        counts[reason, default: 0] += 1
        // Preserve the first location of each cause even when another cause dominates the sample.
        guard issues.count < 24 || counts[reason] == 1 else { return }
        var row: DriverObject = ["reason": reason, "path": path ?? location, "region": region, "stage": stage]
        row["ax"] = raw; row["site"] = site; row["attribute"] = attribute
        row["prior"] = prior; row["current"] = current
        issues.append(row)
    }

    func children(_ path: String, count: Int) {
        currentChildren[path] = count
        if let prior = previousChildren[path], prior != count {
            issue("child-count-change", at: path, prior: prior, current: count)
        }
    }

    func sample(_ row: DriverObject) {
        if rows.count < 256 {
            var sample = row
            sample["issues"] = issues; sample["counts"] = counts
            rows.append(sample)
        } else { omittedPolls += 1 }
        issues.removeAll(); counts.removeAll()
        previousChildren = currentChildren; currentChildren.removeAll(keepingCapacity: true)
    }

    func finish(_ reason: String, elapsedMs: Double) {
        let row: DriverObject = ["event": "settle-diagnostic", "version": 1, "call": call,
            "startEpochMs": startedMs, "elapsedMs": elapsedMs, "reason": reason, "polls": rows,
            "omittedPolls": omittedPolls]
        guard let enqueue = driverReservePrivateDiagnostic() else { return }
        enqueue {
            if var data = try? JSONSerialization.data(withJSONObject: row, options: [.sortedKeys]) {
                data.append(10)
                try? FileHandle.standardError.write(contentsOf: data)
            }
        }
    }
}

enum DriverSettle {
    static let pollMs = 50.0
    static let captureMs = 100.0
    static let priorEffectObservationMs = 420.0
    static func primaryWindow(_ windows: [DriverObject], previous: Set<String>, bound: DriverObject,
                              inspect: (DriverObject) throws -> DriverObject) throws -> String? {
        var matches: [String] = []
        for window in windows {
            guard let id = window["windowId"] as? String, !previous.contains(id),
                  driverInteger(window["pid"]) == driverInteger(bound["pid"]),
                  window["processStart"] as? String == bound["processStart"] as? String else { continue }
            let attrs: DriverObject
            do { attrs = try inspect(window) }
            catch let fault as DriverFault where ["AX_UNAVAILABLE", "IDENTITY_UNVERIFIED", "WINDOW_NOT_FOUND"].contains(fault.code) { continue }
            if attrs[kAXRoleAttribute] as? String == "AXWindow", ["", "AXStandardWindow"].contains(attrs[kAXSubroleAttribute] as? String ?? ""),
               driverBoolean(attrs[kAXMainAttribute]) == true { matches.append(id) }
        }
        return matches.count == 1 ? matches[0] : nil
    }
    static func run(_ options: DriverSettleOptions, baseline: DriverSettleTree? = nil, inputAdmitted: Bool = false,
                    browserWindow: Bool = false, chromium: Bool = false, diagnostic: DriverSettleDiagnostics? = nil,
                    started: Double? = nil, initialTree: DriverSettleTree? = nil,
                    providers p: DriverSettleProviders) throws -> DriverObject {
        try p.check()
        let began = started ?? p.now(), signal = DriverSettleSignal()
        diagnostic?.start()
        var diagnosticReason = "aborted"
        defer { diagnostic?.finish(diagnosticReason, elapsedMs: max(0, p.now() - began)) }
        let stop: () -> Void
        var observing = true
        do { stop = try p.observe { event in
            signal.arrived()
            if event == .change || options.includeScroll { signal.receive() }
        } } catch let fault as DriverFault where fault.code == "AX_UNAVAILABLE" { stop = {}; observing = false }
        defer { stop() }
        var revision = 0, lastChange = began, nextPoll = began
        var previous = baseline
        // A repeated read may use AX quiet only when input already had an
        // effect witness and the retained map has a comparable digest.
        var stablePriorEffect = options.priorEffect && !options.waitForWindow && options.capMs > priorEffectObservationMs &&
            baseline?.complete == true && baseline?.digest != nil && baseline?.busyElements == 0
        var sawDigestChange = false, sawNotification = false, busy = 0, peakBusy = 0, extended = false, complete = false, limited = false, faulted = false
        var pageLoading = 0
        var loadingWebArea = false
        var extensionCapMs = options.busyCapMs
        var image: String?, imageAt = 0.0, primary: String?
        func result(_ reason: String, _ settled: Bool, person: Bool = false, basis: String? = nil, stillChanging: Bool = false) -> DriverObject {
            var value: DriverObject = ["settled": settled, "reason": reason, "elapsedMs": max(0, p.now() - began),
                "personTookOver": person, "busyElements": peakBusy, "currentBusyElements": busy,
                "digestComplete": complete, "observer": observing,
                "capMs": extended ? max(options.capMs, extensionCapMs) : options.capMs]
            if reason == "busy-cap" && loadingWebArea { value["pageLoading"] = true }
            if let primary = primary { value["primaryWindowId"] = primary }
            if let basis = basis { value["quietBasis"] = basis }
            if stillChanging { value["stillChanging"] = true }
            diagnosticReason = person ? "person" : reason
            return value
        }
        func personReason() throws -> String? {
            let reason: String?
            do { reason = try p.person() }
            catch { try p.check(); throw error }
            try p.check()
            return reason
        }
        if options.actionObservation {
            extensionCapMs = min(1200, options.busyCapMs)
            var nextSample = began
            var sampledAt = -Double.infinity
            var quietAt = began + options.quietMs
            var basis: String?
            var awaitingLoad = false
            var lastWebDocument = baseline?.webDocument
            // Two ready walks of the new document, with quietMs between walks,
            // can end a navigation while AX still reports changes. Any intervening
            // unready walk resets the hold. Ordinary quiet is handled below.
            let startingDocument = lastWebDocument
            var readyHold: (ended: Double, revision: Int, digest: String?, changed: Bool)?
            // settle2: after a page change the page itself says whether its document is there. No keeps the wait open. Yes ends
            // it once Accessibility is quiet, also when the look was cut short, unless something in the way was seen before.
            var pageChanged = false, newPage = false, obstacle = false, loaded = false, changedAt = began
            // One drain delivers one queued notification, so after a page change old ones kept arriving look after look and passed
            // for new ones. Once the page has a new web area the queue is emptied, up to a limit. Other waits are as before.
            func drain() {
                var passes = 0, before = 0
                repeat { before = signal.delivered; p.drain(); passes += 1 } while newPage && signal.delivered != before && passes < 64
            }
            // The 5 s page wait needs load evidence after the action: a URL
            // change, a Safari page that started loading, or more busy elements
            // than the pre-action read. A page already busy keeps the native cap.
            let baselineBusy = baseline?.busyElements ?? 0, baselinePage = baseline?.pageLoading ?? 0
            while true {
                try p.check()
                if let reason = try personReason() { return result(reason, false, person: true) }
                drain()
                var now = p.now()
                let received = signal.sample()
                if received != revision {
                    revision = received
                    quietAt = now + options.quietMs
                    changedAt = now
                    basis = "notification"
                    nextSample = now
                }
                let limit = began + (extended ? max(options.capMs, extensionCapMs) : options.capMs)
                // A completed event walk may itself have crossed the short
                // cap. Process its load facts before choosing the busy cap.
                let firstTree = sampledAt == -Double.infinity ? initialTree : nil
                if now >= limit && firstTree == nil { return result(awaitingLoad ? "busy-cap" : "cap", false) }
                if now >= nextSample || (basis != nil && now >= quietAt && sampledAt < quietAt && !(loaded && observing)) {
                    if options.waitForWindow && primary == nil { primary = try p.primaryWindow() }
                    let initialSample = sampledAt == -Double.infinity
                    let sampleBegan = now, sampleRevision = revision
                    let tree = try firstTree ?? p.tree(limit)
                    now = p.now()
                    sampledAt = now
                    complete = tree.complete
                    limited = tree.limited
                    faulted = tree.faulted
                    busy = tree.busyElements
                    peakBusy = max(peakBusy, busy)
                    let document = tree.webDocument
                    let priorDocument = browserWindow ? lastWebDocument : previous?.webDocument
                    let navigated = document != nil && priorDocument != nil && document != priorDocument
                    if let document = document { lastWebDocument = document }
                    let pageRose = tree.pageLoading > baselinePage
                    if (tree.hasWebArea || previous?.hasWebArea == true) && (navigated || pageRose || busy > baselineBusy) {
                        extensionCapMs = options.busyCapMs
                        loadingWebArea = true
                    }
                    pageChanged = pageChanged || navigated || pageRose
                    if navigated || complete { obstacle = false }
                    if busy > 0 || tree.pageLoading > 0 || tree.hasSheet { obstacle = true }
                    // The mark counts for a new web area only. An app that swaps its rows itself keeps the area, whose mark is from its
                    // first load, so its new address can stand over old rows. Measured in Chromium only, so elsewhere it says nothing.
                    let newArea = chromium && tree.webAreaNode.map { node in baseline?.webAreaNode?.same(node) == false } == true
                    newPage = newPage || pageChanged && newArea
                    let documentThere = newArea ? tree.documentThere(chromium: chromium) : nil, unloaded = pageChanged && documentThere == false
                    let ready = complete && !faulted && busy == 0 && tree.pageLoading == 0 && !tree.hasSheet && !unloaded
                    let sameURL = document != nil && document == previous?.webDocument
                    let wasLoaded = loaded
                    let there = pageChanged && documentThere == true && !obstacle && sameURL && (!faulted || tree.outOfTime)
                    loaded = there && !complete
                    if loaded { faulted = false }
                    let sameURLlessPage = lastWebDocument == nil && tree.webAreaURLAbsent && previous?.webAreaURLAbsent == true &&
                        tree.digest != nil && tree.digest == previous?.digest &&
                        tree.webAreaNode.map { node in previous?.webAreaNode?.same(node) == true } == true
                    let sameDocument = tree.hasWebArea && previous?.complete == true && previous?.faulted == false &&
                        (sameURL || sameURLlessPage)
                    if busy > 0 || navigated || pageRose || unloaded || (browserWindow && loadingWebArea && !loaded && (!ready || !sameDocument)) {
                        awaitingLoad = true
                        extended = options.extendForBusy
                    } else if loaded {
                        awaitingLoad = false
                        basis = "page-loaded"
                        // Without an observer only one more look can show that it's quiet.
                        if !wasLoaded { quietAt = (observing ? max(changedAt, sampleBegan) : now) + options.quietMs }
                    } else if awaitingLoad && (browserWindow ? ready : complete) {
                        awaitingLoad = false
                        basis = "digest"
                        quietAt = now + options.quietMs
                    }
                    if tree.hasSheet && previous?.hasSheet == false { extended = options.extendForBusy }
                    let comparable = tree.complete && previous?.complete == true && tree.digest != nil
                    if tree.axChanged || (comparable && tree.digest != previous?.digest) {
                        basis = "digest"
                        quietAt = now + options.quietMs
                    } else if comparable && options.priorEffect && !tree.hasSheet && basis == nil {
                        basis = "stable-digest"
                    }
                    if !initialSample && comparable && observing && basis == nil && !awaitingLoad &&
                       !tree.hasSheet && !options.waitForWindow && options.capMs <= 180 && now >= quietAt {
                        basis = "notification-none"
                    }
                    let documentMissing = lastWebDocument != nil && tree.hasWebArea && document == nil
                    // A provider without a URL may still establish the same
                    // web-area proxy and digest. Bound the unresolved case by
                    // the native cap once the page has stopped loading.
                    if browserWindow && ready && loadingWebArea && document == nil && !sameDocument {
                        extensionCapMs = min(1200, options.busyCapMs)
                    }
                    if faulted || busy > 0 || pageRose ||
                       (browserWindow && (!complete && !loaded || tree.pageLoading > 0 || awaitingLoad || documentMissing)) {
                        basis = nil; quietAt = now + options.quietMs
                    }
                    diagnostic?.sample(["startMs": sampleBegan - began, "endMs": now - began,
                        "nodes": tree.diagnosticNodeCount, "complete": complete, "limited": limited,
                        "faulted": faulted, "busy": busy, "pageLoading": tree.pageLoading,
                        "hasSheet": tree.hasSheet, "hasWebArea": tree.hasWebArea, "hasDocument": document != nil,
                        "documentChanged": navigated, "sameDocument": sameDocument, "ready": ready,
                        "digestChanged": comparable && tree.digest != previous?.digest, "revision": revision,
                        "awaitingLoad": awaitingLoad, "basis": basis ?? "none", "pageLoaded": tree.pageLoaded.map { $0 ? "yes" : "no" } ?? "none",
                        "loadingProgress": tree.loadingProgress ?? -1])
                    if browserWindow && !options.waitForWindow && ready && sameDocument && !navigated && !tree.hasPopover,
                       let document = document, startingDocument != nil && document != startingDocument && tree.webContentNodes > 0 {
                        if var hold = readyHold {
                            hold.changed = hold.changed || tree.axChanged || tree.digest != hold.digest
                            hold.digest = tree.digest
                            readyHold = hold
                        } else {
                            readyHold = (now, sampleRevision, tree.digest, tree.axChanged)
                        }
                    } else if there && tree.webContentNodes > 0 && document != startingDocument && !options.waitForWindow && !tree.hasPopover {
                        // A page with a ticker or an ad never goes quiet. Only a change in the latest look says so, not one before it.
                        readyHold = (readyHold?.ended ?? now, sampleRevision, tree.digest,
                                     tree.axChanged || (!observing && comparable && tree.digest != previous?.digest))
                    } else { readyHold = nil }
                    previous = tree
                    // Silent providers still need another sample when loading, or when
                    // the first sample did not establish an effect. Otherwise the
                    // observer wakes this loop for changes, including during a walk.
                    nextSample = now + ((awaitingLoad || !observing || basis == nil) ? 120 : .infinity)
                    if browserWindow && loadingWebArea && !awaitingLoad && now < quietAt { nextSample = min(nextSample, quietAt) }
                    if initialSample && observing && !awaitingLoad && options.capMs <= 180 { nextSample = min(nextSample, quietAt) }
                    if let hold = readyHold, sampleBegan < hold.ended + options.quietMs {
                        nextSample = min(nextSample, hold.ended + options.quietMs)
                    }
                    try p.check()
                    if let reason = try personReason() { return result(reason, false, person: true) }
                    drain()
                    // The person and binding checks above ran after this sample.
                    // The next action still takes its own admission read.
                    now = p.now()
                    if now >= began + (extended ? max(options.capMs, extensionCapMs) : options.capMs) {
                        return result(awaitingLoad ? "busy-cap" : "cap", false)
                    }
                    if let hold = readyHold, sampleBegan - hold.ended >= options.quietMs,
                       hold.changed || signal.sample() != hold.revision {
                        return result("navigation-ready", true, basis: "navigation-ready", stillChanging: true)
                    }
                    if signal.sample() != revision { continue }
                }
                let deadline = began + (extended ? max(options.capMs, extensionCapMs) : options.capMs)
                if now >= deadline { return result(awaitingLoad ? "busy-cap" : "cap", false) }
                if let basis = basis, now >= quietAt, !awaitingLoad, !faulted,
                   complete || loaded || (!browserWindow && basis == "notification" && limited && observing),
                   !browserWindow || (busy == 0 && previous?.pageLoading == 0),
                   !options.waitForWindow || primary != nil {
                    return result("quiet", true, basis: basis)
                }
                var wake = min(deadline, nextSample)
                if quietAt > now { wake = min(wake, quietAt) }
                try p.wait(min(20, max(0.001, wake - now)))
            }
        }
        while true {
            try p.check()
            if let reason = try personReason() { return result(reason, false, person: true) }
            p.drain()
            var now = p.now()
            let currentRevision = signal.sample()
            if revision != currentRevision {
                revision = currentRevision; lastChange = now; sawNotification = true; image = nil
            }
            var limit = began + (extended ? max(options.capMs, extensionCapMs) : options.capMs)
            if now >= limit { return result(extended ? "busy-cap" : "cap", false) }
            if now >= nextPoll {
                let pollBegan = now
                if options.waitForWindow && primary == nil {
                    primary = try p.primaryWindow()
                    try p.check()
                    if primary != nil { lastChange = p.now(); image = nil }
                }
                let tree = try p.tree(limit)
                try p.check()
                if let reason = try personReason() { return result(reason, false, person: true) }
                now = p.now()
                if complete != tree.complete { lastChange = now; image = nil }
                complete = tree.complete; limited = tree.limited; faulted = tree.faulted
                let comparable = tree.complete && previous?.complete == true
                if tree.axChanged || (tree.digest != nil && previous?.digest != nil && tree.digest != previous?.digest) {
                    // Partial hashes can cover different prefixes. They restart
                    // quiet, but only two complete walks prove a digest change.
                    if tree.axChanged || comparable { sawDigestChange = true }
                    lastChange = now; image = nil
                }
                stablePriorEffect = stablePriorEffect && comparable && tree.digest != nil &&
                    !tree.axChanged && !tree.hasSheet && tree.busyElements == 0 && (!browserWindow || tree.pageLoading == 0)
                previous = tree
                let loading = browserWindow ? tree.pageLoading : 0
                if tree.busyElements != busy || loading != pageLoading {
                    lastChange = now; image = nil
                    if comparable { sawDigestChange = true }
                }
                busy = tree.busyElements; peakBusy = max(peakBusy, busy)
                pageLoading = loading
                if (busy > 0 || pageLoading > 0) && options.extendForBusy { extended = true }
                nextPoll = max(pollBegan + pollMs, now + 0.001)
            }
            limit = began + (extended ? max(options.capMs, extensionCapMs) : options.capMs)
            p.drain(); try p.check()
            if let reason = try personReason() { return result(reason, false, person: true) }
            now = p.now()
            if signal.sample() != revision { continue }
            if now >= limit { return result(extended ? "busy-cap" : "cap", false) }
            let windowReady = !options.waitForWindow || primary != nil
            // Native waits retain their existing visual and observer fallback.
            let notificationOnly = !browserWindow && !complete && limited && !faulted && observing
            let canSettle = (complete && !faulted) || notificationOnly
            if canSettle && busy == 0 && pageLoading == 0 && windowReady && now - lastChange >= options.quietMs {
                if complete && sawDigestChange { return result("quiet", true, basis: "digest") }
                if sawNotification { return result("quiet", true, basis: "notification") }
                if stablePriorEffect && now >= began + priorEffectObservationMs {
                    return result("quiet", true, basis: "stable-digest")
                }
                if !stablePriorEffect && (image == nil || now - imageAt >= captureMs) {
                    let captured: String
                    do { captured = try p.capture() }
                    catch let fault as DriverFault where fault.code == "SCREEN_RECORDING_REQUIRED" && notificationOnly {
                        p.drain(); try p.check()
                        if let reason = try personReason() { return result(reason, false, person: true) }
                        now = p.now()
                        if now >= limit { return result(extended ? "busy-cap" : "cap", false) }
                        if signal.sample() != revision { image = nil; continue }
                        return result("quiet", true, basis: "notification-none")
                    }
                    p.drain(); try p.check()
                    if let reason = try personReason() { return result(reason, false, person: true) }
                    now = p.now()
                    if now >= limit { return result(extended ? "busy-cap" : "cap", false) }
                    if signal.sample() != revision { image = nil; continue }
                    if let image = image, image == captured { return result("matching-captures", true, basis: "captures") }
                    if image != nil { lastChange = now }
                    image = captured; imageAt = now
                }
            }
            now = p.now()
            var until = min(nextPoll, limit)
            if canSettle && busy == 0 && pageLoading == 0 && windowReady {
                let quietAt = lastChange + options.quietMs
                if quietAt > now { until = min(until, quietAt) }
                else if stablePriorEffect && began + priorEffectObservationMs > now {
                    until = min(until, began + priorEffectObservationMs)
                } else if image != nil && imageAt + captureMs > now { until = min(until, imageAt + captureMs) }
            }
            try p.wait(min(20, max(0.001, until - now)))
        }
    }
}

let driverSettleLineKeys = [kAXTitleAttribute, kAXValueAttribute, kAXDescriptionAttribute,
    kAXEnabledAttribute, kAXFocusedAttribute, "AXElementBusy"]
let driverReuseLineKeys = Array(driverSettleLineKeys.dropLast()) + [kAXSelectedAttribute, "AXElementBusy"]
let driverReuseExtraKeys = [kAXIdentifierAttribute, kAXHelpAttribute, kAXURLAttribute, kAXDocumentAttribute,
    "AXExpanded", "AXPlaceholderValue", "AXSelectedText", "AXDetails"]
let driverReuseValueRoles: Set<String> = ["AXTextField", "AXTextArea", "AXComboBox", "AXSlider", "AXCheckBox",
    "AXSwitch", "AXRadioButton", "AXSplitter", "AXScrollBar", "AXValueIndicator", "AXStepper", "AXSearchField"]

// The same encoding is fed from the actual rendered walk and the bounded
// digest. Bracketing digests alone cannot detect a silent change and reversion
// while the intervening walk prints a transient value.
func driverReuseHash(_ value: Any?, into hash: inout SHA256) {
    let kind: String
    if value is String { kind = "s" }
    else if let number = value as? NSNumber { kind = CFGetTypeID(number) == CFBooleanGetTypeID() ? "b" : "n" }
    else { kind = value is URL ? "u" : "-" }
    let data = Data(driverClean(value).utf8)
    hash.update(data: Data(kind.utf8)); hash.update(data: Data("\(data.count):".utf8)); hash.update(data: data)
}

func driverReuseNodeHash(role: String, subrole: String, hidden: Bool, attributes: DriverObject, valueSettable: Bool,
                         selectedSettable: Bool, actions: [(label: String, action: String)], fieldLabel: String = "", frame: CGRect?,
                         children: Int, into hash: inout SHA256) {
    driverReuseHash(role, into: &hash); driverReuseHash(subrole, into: &hash)
    driverReuseHash(hidden, into: &hash)
    for key in driverReuseLineKeys + driverReuseExtraKeys + driverFileNameAttributes(role) { driverReuseHash(attributes[key], into: &hash) }
    driverReuseHash(valueSettable, into: &hash); driverReuseHash(selectedSettable, into: &hash)
    if !["AXMenuItem", "AXMenuBarItem"].contains(role) {
        driverReuseHash(actions.count, into: &hash)
        for action in actions { driverReuseHash(action.label, into: &hash); driverReuseHash(action.action, into: &hash) }
    }
    driverReuseHash(frame != nil, into: &hash)
    if let frame = frame { for n in [frame.minX, frame.minY, frame.width, frame.height] { driverReuseHash(n, into: &hash) } }
    driverReuseHash(children, into: &hash); driverReuseHash(fieldLabel, into: &hash)
}

// The digest summarizes values. Navigation uses the first visible web area.
// Secure text and its descendants remain opaque.
// It is bounded independently of the model-facing tree walk.
struct DriverPersonTreeNode {
    let node: DriverNode
    let depth: Int
    let identity: String
    let digest: String
    let focused: Bool
}

struct DriverSettleTree {
    let digest: String?
    let busyElements: Int
    let complete: Bool
    var limited = false
    var faulted = false
    var axChanged = false
    var hasSheet = false
    var hasWebArea = false
    var webDocument: String?
    var webAreaNode: DriverNode?
    var webAreaURLAbsent = false
    // Safari browser views reporting IsPageLoaded=false, counted apart from
    // busyElements. Only an action's page-load wait reads it (gdl1-opus).
    var pageLoading = 0
    var reuseNodes: [DriverNode] = []
    var personNodes: [DriverPersonTreeNode] = []
    var diagnosticNodeCount = 0
    var hasPopover = false
    // Visible content from the unique top-level web area of the bound window.
    var webContentNodes = 0
    var cutOff = false // This walk used up its own time.
    var outOfTime = false // Its only fault is that no time was left for the next question.
    // AXLoaded and AXLoadingProgress of the top web area. nil: no mark, an unreadable one, or more than one such area.
    var pageLoaded: Bool?, loadingProgress: Double?
    // A page is loaded only when its last picture and tracker are. Chromium's progress says more (Blink's ProgressTracker):
    // 0.2, 0.1 for a finished parser, 0.1 for the first paint, and half the share of the bytes asked for with high priority.
    // An unfinished document can't get above 0.8, and gets there only when all its bytes are in and it has painted.
    // Elsewhere false is not measured, so it says nothing.
    func documentThere(chromium: Bool) -> Bool? {
        guard let pageLoaded = pageLoaded else { return nil }
        return pageLoaded ? true : chromium ? loadingProgress.map { $0 > 0.799 } : nil
    }
    func matchesPersonTarget(_ after: DriverSettleTree, request: DriverRequest, map: DriverReadMap, address: Any? = nil) -> Bool {
        let beforeFocus = personNodes.filter { $0.focused }, afterFocus = after.personNodes.filter { $0.focused }
        guard beforeFocus.count == afterFocus.count,
              zip(beforeFocus, afterFocus).allSatisfy({ $0.node.same($1.node) }) else { return false }
        let args = request.params["args"] as? [Any] ?? []
        if request.operation == "drag", address == nil {
            guard args.count == 2, matchesPersonTarget(after, request: request, map: map, address: args[1]) else { return false }
        }
        let value = address ?? args.first
        let target: DriverNode?
        if ["typeText", "pressKey", "modifiers"].contains(request.operation) {
            guard beforeFocus.count == 1 else { return false }
            target = beforeFocus[0].node
        } else if let number = driverInteger(value) { target = map.elements[number]?.node }
        else if let selector = value as? DriverObject {
            let matches = map.elements.values.filter {
                if let id = selector["id"] as? String { return $0.identifier == id }
                if let label = selector["label"] as? String { return $0.label == label }
                return false
            }
            guard matches.count == 1 else { return false }
            target = matches[0].node
        } else {
            // Coordinate calls have no element until the post-wait hit test.
            // Retain the conservative window-region comparison for that route.
            return digest == after.digest
        }
        guard let target = target,
              let index = personNodes.firstIndex(where: { $0.node.same(target) }),
              after.personNodes.count > index else { return false }
        // Identity/numbering through the target remains bound. Values in other
        // fields are excluded, so a person's typing there does not stale a click.
        for i in 0...index {
            guard personNodes[i].node.same(after.personNodes[i].node),
                  personNodes[i].identity == after.personNodes[i].identity else { return false }
        }
        var end = index + 1
        while end < personNodes.count && personNodes[end].depth > personNodes[index].depth { end += 1 }
        var afterEnd = index + 1
        while afterEnd < after.personNodes.count && after.personNodes[afterEnd].depth > after.personNodes[index].depth { afterEnd += 1 }
        guard end == afterEnd else { return false }
        return (index..<end).allSatisfy {
            personNodes[$0].node.same(after.personNodes[$0].node) && personNodes[$0].digest == after.personNodes[$0].digest
        }
    }
    static func read(_ root: DriverNode, request: DriverRequest, includeScroll: Bool,
                     forReuse: Bool = false, menu: DriverNode? = nil, watchForSheets: Bool = false,
                     actionDeadline: Double? = nil, look: Double? = nil, diagnostic: DriverSettleDiagnostics? = nil) throws -> DriverSettleTree {
        let oldDeadline = request.walkDeadline
        let slice = actionDeadline == nil ? 0.04 : 0.12
        request.walkDeadline = min(oldDeadline ?? request.deadline, request.deadline,
            actionDeadline ?? request.deadline, ProcessInfo.processInfo.systemUptime + (look ?? slice))
        defer { request.walkDeadline = oldDeadline }
        var hash = SHA256(), busy = 0, count = 0, complete = true, limited = false, faulted = false, axChanged = false
        var visited = Set<DriverSettleNodeKey>(), hasSheet = false, hasPopover = false
        var hasWebArea = false
        var webDocument: String?
        var webAreaNode: DriverNode?
        var webAreaURLAbsent = false, pageLoaded: Bool?, loadingProgress: Double?, outOfTime = false
        var pageLoading = 0, webContentNodes = 0, visibleTopWebAreas = 0
        var windowFrame: CGRect?
        var reuseNodes = [DriverNode]()
        var personNodes: [DriverPersonTreeNode] = []
        let checksOwnership = forReuse || actionDeadline != nil
        let rootPID = checksOwnership ? root.pid() : nil
        // wt1: a browser action walk only asks whether the page is ready. Firefox and Safari list each table cell
        // under its row and again under a column, and Safari's header group lists the header cells a third time
        // (int5pair round 4: 6 and 15 repeats). The first listing already hashed the cell, so a second one is
        // covered. Counting repeats as incomplete held every table page at the 5 s busy cap (cart 3 of 3 rounds,
        // shipping rates 1 of 1). Retained and reuse digests still reject repeats.
        let actionWalk = actionDeadline != nil && !forReuse
        func feed(_ value: Any?) {
            if forReuse { driverReuseHash(value, into: &hash); return }
            driverSettleFeed(value, into: &hash)
        }
        func hasTime() -> Bool {
            guard ProcessInfo.processInfo.systemUptime < request.walkDeadline! else {
                complete = false; limited = true; diagnostic?.issue("walk-budget"); return false
            }
            return true
        }
        func walk(_ node: DriverNode, depth: Int, hidden: Bool, inheritedWeb: Bool = false,
                  contentFrame: CGRect? = nil, inTable: Bool = false, path: String = "0") throws {
            diagnostic?.location = path
            diagnostic?.region = inheritedWeb ? "web-descendant" : "window"
            diagnostic?.stage = "entry"
            try request.check()
            guard count < 3000, depth <= 64 else {
                complete = false; limited = true; diagnostic?.issue(depth > 64 ? "depth-limit" : "node-limit"); return
            }
            guard hasTime() else { return }
            let key = DriverSettleNodeKey(node: node)
            guard visited.insert(key).inserted else {
                if actionWalk && node.pid() == rootPID { feed("repeat"); return }
                complete = false; diagnostic?.issue("repeated-proxy"); return
            }
            if checksOwnership && (node.pid() != rootPID || (rootPID == nil && node.fake == nil)) {
                complete = false; faulted = true; diagnostic?.issue("owner"); return
            }
            // Fixture only: a node the provider exposes after the digest (gshown1, round 4).
            if node.fake?["digestHidden"] as? Bool == true { return }
            count += 1
            // wt1: a table's column holds no content of its own, only the row cells again. An action walk skips it
            // before any strict read, so a column object's own attribute faults can't hold the page unfinished.
            if actionWalk && inTable,
               (try? node.attributes([kAXRoleAttribute], request: request))?[kAXRoleAttribute] as? String == "AXColumn" {
                feed("AXColumn"); return
            }
            let identityKeys = [kAXRoleAttribute, kAXSubroleAttribute, "AXHidden"]
            diagnostic?.stage = "identity"
            let identityStatus = diagnostic.map { _ in DriverAXStatusSample() }
            let identity = try node.attributes(identityKeys, request: request, strict: checksOwnership, sample: identityStatus)
            let role = identity[kAXRoleAttribute] as? String ?? ""
            if role.isEmpty {
                complete = false; faulted = true; diagnostic?.issue("role", raw: identityStatus?[kAXRoleAttribute]); return
            }
            let subrole = identity[kAXSubroleAttribute] as? String ?? ""
            let nodeHidden = driverBoolean(identity["AXHidden"]) == true
            let hidden = hidden || nodeHidden
            let webContent = inheritedWeb || driverWebDocumentRole(role)
            if !forReuse { feed(role); feed(subrole); feed(hidden) }
            if watchForSheets && !hidden {
                if role == "AXPopover" { hasPopover = true }
                if !hasSheet && (["AXSheet", "AXDialog", "AXAlert"].contains(role) ||
                    ["AXDialog", "AXSystemDialog"].contains(subrole)) { hasSheet = true }
            }
            // Read role first; secure descendants are opaque too.
            if role == "AXSecureTextField" || subrole == "AXSecureTextField" {
                if forReuse { complete = false }; return
            }
            // Document sections use parameterized/range attributes outside the
            // numbered tree. Until those have a bounded proof, always walk.
            if forReuse && (webContent || driverDocumentRoot(role, subrole) || role == "AXCanvas") {
                complete = false; return
            }
            if role == "AXScrollBar" && !includeScroll { return }
            guard hasTime() else { return }
            let personKeys = [kAXTitleAttribute, kAXValueAttribute, kAXDescriptionAttribute,
                kAXEnabledAttribute, kAXFocusedAttribute, kAXSelectedAttribute, kAXIdentifierAttribute, "AXElementBusy"]
            // GLF3: geometry rides in this batch, one AX call fewer per node.
            let webArea = !hidden && driverWebDocumentRole(role)
            if webArea { diagnostic?.region = "web-root" }
            hasWebArea = hasWebArea || webArea
            let keys = forReuse ? driverReuseLineKeys + driverReuseExtraKeys + driverFileNameAttributes(role) + driverFieldLabelAttributes(role) : personKeys + (webArea ? [kAXURLAttribute, "AXLoaded", "AXLoadingProgress"] : [])
            let structureStatus = DriverAXStatusSample()
            diagnostic?.stage = "structure"
            let attributes = try node.attributes(keys +
                [kAXChildrenAttribute, kAXPositionAttribute, kAXSizeAttribute], request: request, strict: forReuse,
                optionalErrors: ["AXFilename", kAXTitleUIElementAttribute], sample: structureStatus)
            guard hasTime() else { return }
            if webArea && webDocument == nil {
                webDocument = driverSettleDocumentIdentity(attributes[kAXURLAttribute])
                if webAreaNode == nil || webDocument != nil {
                    webAreaNode = node
                    webAreaURLAbsent = attributes[kAXURLAttribute] == nil && structureStatus.valueOrAbsence(kAXURLAttribute)
                    pageLoaded = inheritedWeb ? nil : driverBoolean(attributes["AXLoaded"])
                    loadingProgress = (attributes["AXLoadingProgress"] as? NSNumber)?.doubleValue
                }
            }
            if !forReuse, !hidden, let page = driverSafariPageLoading(attributes[kAXIdentifierAttribute]) {
                hasWebArea = true
                if page { pageLoading += 1 }
            }
            // Missing geometry can mean an unsupported attribute, a per-attribute
            // error or a node dying mid-walk. Keep visiting descendants, but never
            // let that ambiguity establish a complete digest or change evidence.
            let frame: CGRect?
            do { frame = try node.frame(request, cached: attributes) }
            catch let fault as DriverFault where fault.code == "STALE_ELEMENT" {
                frame = nil; complete = false; faulted = true
                diagnostic?.stage = "geometry"
                diagnostic?.issue("position", raw: structureStatus[kAXPositionAttribute])
                diagnostic?.issue("size", raw: structureStatus[kAXSizeAttribute])
            }
            let visible = frame.map { $0.width > 0 && $0.height > 0 } == true
            if depth == 0 { windowFrame = frame }
            var childContentFrame = contentFrame
            if driverWebDocumentRole(role) {
                // A nested web area has its own document. Multiple visible
                // top-level areas leave the active tab ambiguous.
                childContentFrame = nil
                if webArea && !inheritedWeb && visible, let frame = frame, let windowFrame = windowFrame {
                    let area = windowFrame.intersection(frame)
                    if !area.isEmpty {
                        visibleTopWebAreas += 1
                        if webAreaNode?.same(node) == true, webDocument != nil,
                           driverSettleDocumentURL(attributes[kAXURLAttribute])?.prefix(while: { $0 != "?" }).lowercased() != "about:blank" {
                            childContentFrame = area
                        }
                    }
                }
            } else if role == "AXScrollBar" {
                childContentFrame = nil
            } else if !hidden && visible, let frame = frame, let area = contentFrame, !area.intersection(frame).isEmpty {
                webContentNodes += 1
            }
            let busyFlag = driverBoolean(attributes["AXElementBusy"])
            if !hidden && (visible || webArea) && (role == "AXProgressIndicator" || busyFlag == true) { busy += 1 }
            let childSample = node.sampledChildren(attributes, status: structureStatus)
            let readinessKeys = webArea ? [kAXIdentifierAttribute, "AXElementBusy", kAXURLAttribute] : [kAXIdentifierAttribute, "AXElementBusy"]
            let busyUnknown = attributes["AXElementBusy"] != nil && busyFlag == nil
            if actionDeadline != nil && (childSample == nil || busyUnknown || !readinessKeys.allSatisfy(structureStatus.valueOrAbsence)) {
                // Failed slots can hide busy or modal rows. A retry may still
                // enumerate children for diagnostics, but cannot prove quiet.
                complete = false; faulted = true
                if let diagnostic = diagnostic {
                    diagnostic.stage = "readiness"
                    if childSample == nil { diagnostic.issue("children-slot", raw: structureStatus[kAXChildrenAttribute]) }
                    for key in readinessKeys where !structureStatus.valueOrAbsence(key) || (key == "AXElementBusy" && busyUnknown) {
                        let slot = key == kAXURLAttribute ? "url-slot" : key == kAXIdentifierAttribute ? "identifier-slot" : "busy-slot"
                        diagnostic.issue(slot, raw: structureStatus[key])
                    }
                }
            }
            var children: [DriverNode], more: Bool
            if forReuse {
                (children, more) = try node.children(request, limit: max(0, 3000 - count), cached: childSample)
                reuseNodes.append(node)
                var valueSettable = false, selectedSettable = false
                if driverReuseValueRoles.contains(role) { valueSettable = try node.settable(kAXValueAttribute, request: request, strict: true) }
                if attributes[kAXSelectedAttribute] != nil && driverBoolean(attributes[kAXSelectedAttribute]) != true {
                    selectedSettable = try node.settable(kAXSelectedAttribute, request: request, strict: true)
                }
                let actions = ["AXMenuItem", "AXMenuBarItem"].contains(role) ? [] : try node.secondaryActions(request, strict: true)
                let fieldLabel = try node.associatedFieldLabel(attributes[kAXTitleUIElementAttribute], root: root, request: request)
                driverReuseNodeHash(role: role, subrole: subrole, hidden: nodeHidden, attributes: attributes, valueSettable: valueSettable,
                    selectedSettable: selectedSettable, actions: actions, fieldLabel: fieldLabel, frame: frame, children: children.count, into: &hash)
            } else {
                for key in driverSettleLineKeys { feed(attributes[key]) }
                feed(frame != nil)
                if let frame = frame { for n in [frame.minX, frame.minY, frame.width, frame.height] { feed(n) } }
                guard hasTime() else { return }
                // Only the separate pre-input comparison consumes per-node
                // person hashes. Action observations keep the same tree digest.
                if actionDeadline == nil {
                    personNodes.append(driverSettlePersonNode(node, depth: depth, role: role, subrole: subrole,
                        hidden: hidden, attributes: attributes, frame: frame))
                }
                diagnostic?.stage = "children"
                (children, more) = try node.children(request, limit: max(0, 3000 - count), cached: childSample)
                feed(children.count)
            }
            if forReuse { guard hasTime() else { return } }
            if more { complete = false; limited = true; diagnostic?.issue("children-limit") }
            if let diagnostic = diagnostic, !more, childSample != nil { diagnostic.children(path, count: children.count) }
            let table = actionWalk && ["AXTable", "AXGrid", "AXOutline"].contains(role)
            for (index, child) in children.enumerated() {
                try walk(child, depth: depth + 1, hidden: hidden, inheritedWeb: webContent, contentFrame: childContentFrame,
                         inTable: table, path: diagnostic == nil ? "" : path + "/" + String(index))
            }
        }
        do {
            try walk(root, depth: 0, hidden: false)
            if forReuse, let menu = menu { feed("menu-root"); try walk(menu, depth: 0, hidden: false) }
        }
        catch let fault as DriverFault where ["AX_UNAVAILABLE", "STALE_ELEMENT"].contains(fault.code) {
            outOfTime = !faulted && DriverSite(rawValue: fault.diagnosticSite) == .treeAxUnavailable
            complete = false; faulted = true; axChanged = fault.code == "STALE_ELEMENT"
            if let diagnostic = diagnostic {
                let reason: String
                switch (DriverSite(rawValue: fault.diagnosticSite), fault.axError, axChanged) {
                case (.treeAxUnavailable?, _, _): reason = "walk-budget-before-ax"
                case (_, AXError.cannotComplete.rawValue?, _): reason = "ax-timeout-or-transport"
                case (_, _, true): reason = "stale-element"
                default: reason = "ax-error"
                }
                diagnostic.issue(reason, raw: fault.axError, site: fault.diagnosticSite, attribute: fault.axAttribute)
            }
        }
        // A final AX call may finish after its slice without another node to
        // trigger timeout(). Such a walk is still incomplete.
        try request.check()
        let cutOff = ProcessInfo.processInfo.systemUptime >= request.walkDeadline!
        if cutOff { complete = false; diagnostic?.issue("slice-expired") }
        return DriverSettleTree(digest: count == 0 ? nil : hash.finalize().map { String(format: "%02x", $0) }.joined(), busyElements: busy, complete: complete, limited: limited, faulted: faulted, axChanged: axChanged, hasSheet: hasSheet, hasWebArea: hasWebArea, webDocument: webDocument, webAreaNode: webAreaNode, webAreaURLAbsent: webAreaURLAbsent, pageLoading: pageLoading, reuseNodes: reuseNodes, personNodes: personNodes, diagnosticNodeCount: diagnostic == nil ? 0 : count,
            hasPopover: hasPopover, webContentNodes: visibleTopWebAreas == 1 ? webContentNodes : 0, cutOff: cutOff,
            outOfTime: outOfTime, pageLoaded: visibleTopWebAreas > 1 ? nil : pageLoaded, loadingProgress: loadingProgress)
    }
}
// nil unless the identifier is Safari's browser view; then whether its page is
// still loading. Recorded shape: "BrowserView?IsPageLoaded=false&WebViewProcessID=47277"
// (gint23-e5c as3-safari-smoke-red) and IsPageLoaded=true (gbr3-safari-checkout.txt).
func driverSafariPageLoading(_ identifier: Any?) -> Bool? {
    guard let id = identifier as? String, id.hasPrefix("BrowserView?") else { return nil }
    let fields = id.dropFirst("BrowserView?".count).split(separator: "&")
    if fields.contains("IsPageLoaded=false") { return true }
    if fields.contains("IsPageLoaded=true") { return false }
    return nil
}

func driverSafariBundle(_ bundle: Any?) -> Bool {
    guard let bundle = bundle as? String else { return false }
    return ["com.apple.safari", "com.apple.safaritechnologypreview"].contains(bundle.lowercased())
}

// Fragments name locations within a document. Keep the rest of AXURL intact.
func driverSettleDocumentURL(_ value: Any?) -> Substring? {
    guard let url = (value as? URL)?.absoluteString ?? (value as? String),
          !url.isEmpty && url.utf8.count <= 16_384 else { return nil }
    let document = url.prefix { $0 != "#" }
    return document.isEmpty ? nil : document
}

func driverSettleDocumentIdentity(_ value: Any?) -> String? {
    guard let document = driverSettleDocumentURL(value) else { return nil }
    return SHA256.hash(data: Data(document.utf8)).map { String(format: "%02x", $0) }.joined()
}

func driverSettleFeed(_ value: Any?, into hash: inout SHA256) {
    let data = Data(driverClean(value).utf8)
    hash.update(data: Data("\(data.count):".utf8)); hash.update(data: data)
}

// These hashes retain no text. Only the addressed subtree's value
// participates in post-wait admission; focus is checked separately.
func driverSettlePersonNode(_ node: DriverNode, depth: Int, role: String, subrole: String, hidden: Bool,
                            attributes: DriverObject, frame: CGRect?) -> DriverPersonTreeNode {
    func fingerprint(_ keys: [String]) -> String {
        var parts = [role, subrole, String(hidden)]
        for key in keys { let value = driverClean(attributes[key]); parts.append("\(value.utf8.count):" + value) }
        parts.append(frame.map { "\($0.minX):\($0.minY):\($0.width):\($0.height)" } ?? "no-frame")
        return SHA256.hash(data: Data(parts.joined(separator: "|").utf8)).map { String(format: "%02x", $0) }.joined()
    }
    var identityKeys = [kAXTitleAttribute, kAXDescriptionAttribute, kAXEnabledAttribute, kAXFocusedAttribute, kAXSelectedAttribute, kAXIdentifierAttribute]
    if !["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"].contains(role) { identityKeys.append(kAXValueAttribute) }
    return DriverPersonTreeNode(node: node, depth: depth, identity: fingerprint(identityKeys),
        digest: fingerprint(identityKeys + [kAXValueAttribute]), focused: driverBoolean(attributes[kAXFocusedAttribute]) == true)
}

// GLF3: the before-action settle digest, built from the rendered walk's own
// reads instead of a second walk. It feeds what DriverSettleTree.read with
// includeScroll false feeds, node for node in the same pre-order, and skips
// the same subtrees (secure fields and scroll bars). It has no time cap, so
// it is complete where the separate 40 ms walk could stop early. A walk that
// pruned, cut or skipped any window node makes it invalid, and readTree takes
// the separate walk instead.
struct DriverSettleBuilder {
    static let nodeLimit = 3000, depthLimit = 64
    private var hash = SHA256(), busy = 0, count = 0, faulted = false
    private(set) var valid = true
    private var personNodes = [DriverPersonTreeNode]()
    private var hasWebArea = false
    private var webDocument: String?
    private var webAreaNode: DriverNode?
    private var pageLoading = 0
    private var opaqueDepth: Int?
    private var hiddenByDepth = [Bool]()
    // gwalk1b: the nodes this digest hashed, as the separate walk's visited set would hold them.
    private var hashed = Set<DriverSettleNodeKey>()

    mutating func invalidate() { valid = false }
    func fed(_ key: DriverSettleNodeKey) -> Bool { hashed.contains(key) }

    // structure holds role, subrole, AXHidden and geometry. attributes holds
    // the printed labels and values; it is never read for an opaque row.
    mutating func visit(_ node: DriverNode, depth: Int, structure: DriverObject, attributes: DriverObject,
                        childCount: Int, request: DriverRequest) {
        guard valid else { return }
        if let opaque = opaqueDepth {
            if depth > opaque { return }
            opaqueDepth = nil
        }
        guard depth <= Self.depthLimit, count < Self.nodeLimit, depth <= hiddenByDepth.count else { valid = false; return }
        count += 1
        hashed.insert(DriverSettleNodeKey(node: node))
        let role = structure[kAXRoleAttribute] as? String ?? ""
        let subrole = structure[kAXSubroleAttribute] as? String ?? ""
        let hidden = (depth > 0 && hiddenByDepth[depth - 1]) || driverBoolean(structure["AXHidden"]) == true
        hiddenByDepth.removeSubrange(depth...); hiddenByDepth.append(hidden)
        driverSettleFeed(role, into: &hash); driverSettleFeed(subrole, into: &hash); driverSettleFeed(hidden, into: &hash)
        if role == "AXSecureTextField" || subrole == "AXSecureTextField" || role == "AXScrollBar" { opaqueDepth = depth; return }
        let webArea = !hidden && driverWebDocumentRole(role)
        if webArea, webDocument == nil {
            hasWebArea = true
            webDocument = driverSettleDocumentIdentity(attributes[kAXURLAttribute])
            if webAreaNode == nil || webDocument != nil { webAreaNode = node }
        }
        if !hidden, let page = driverSafariPageLoading(attributes[kAXIdentifierAttribute] ?? structure[kAXIdentifierAttribute]) {
            hasWebArea = true
            if page { pageLoading += 1 }
        }
        let frame: CGRect?
        do { frame = try node.frame(request, cached: structure) } catch { frame = nil; faulted = true }
        let visible = frame.map { $0.width > 0 && $0.height > 0 } == true
        if !hidden && (visible || webArea) &&
            (role == "AXProgressIndicator" || driverBoolean(attributes["AXElementBusy"]) == true) { busy += 1 }
        for key in driverSettleLineKeys { driverSettleFeed(attributes[key], into: &hash) }
        driverSettleFeed(frame != nil, into: &hash)
        if let frame = frame { for n in [frame.minX, frame.minY, frame.width, frame.height] { driverSettleFeed(n, into: &hash) } }
        personNodes.append(driverSettlePersonNode(node, depth: depth, role: role, subrole: subrole,
            hidden: hidden, attributes: attributes, frame: frame))
        driverSettleFeed(childCount, into: &hash)
    }

    func finish() -> DriverSettleTree? {
        guard valid else { return nil }
        let digest = count == 0 ? nil : hash.finalize().map { String(format: "%02x", $0) }.joined()
        return DriverSettleTree(digest: digest, busyElements: busy, complete: !faulted, limited: false, faulted: faulted, axChanged: false, hasWebArea: hasWebArea, webDocument: webDocument, webAreaNode: webAreaNode, pageLoading: pageLoading, personNodes: personNodes)
    }
}

struct DriverReadObservationResult {
    let observer: DriverReadObservation?
    var timedOut = false
}

// A late registration owns its cleanup, but cannot publish a reusable proof.
private final class DriverReadRegistration {
    let ready = DispatchSemaphore(value: 0)
    private let lock = NSLock()
    private var expired = false
    private var observer: DriverReadObservation?
    func finish(_ value: DriverReadObservation?, deadline: Double) {
        lock.lock()
        if !expired && ProcessInfo.processInfo.systemUptime < deadline { observer = value }
        lock.unlock()
        ready.signal()
    }
    func take(deadline: Double) -> DriverReadObservationResult {
        _ = ready.wait(timeout: .now() + max(0, deadline - ProcessInfo.processInfo.systemUptime))
        lock.lock(); defer { lock.unlock() }
        expired = true
        let timedOut = ProcessInfo.processInfo.systemUptime >= deadline
        let value = timedOut ? nil : observer
        observer = nil
        return DriverReadObservationResult(observer: value, timedOut: timedOut)
    }
}

// AX registration and removal never run on the main thread. The main loop
// owns only source removal, retaining the callback owner until it is detached.
final class DriverReadObservation {
    private static let queue = DispatchQueue(label: "sleight.read-observer")
    let sample: () -> Int
    let geometryCoverage: Bool
    private let stop: () -> Void
    init(sample: @escaping () -> Int, stop: @escaping () -> Void = {}, geometryCoverage: Bool = false) {
        self.sample = sample; self.stop = stop; self.geometryCoverage = geometryCoverage
    }
    deinit { stop() }
    static func register(deadline: Double,
                         enqueue: (@escaping () -> Void) -> Void = { queue.async(execute: $0) },
                         create: @escaping () -> DriverReadObservation?) -> DriverReadObservationResult {
        let pending = DriverReadRegistration()
        enqueue {
            guard ProcessInfo.processInfo.systemUptime < deadline else { pending.finish(nil, deadline: deadline); return }
            pending.finish(create(), deadline: deadline)
        }
        return pending.take(deadline: deadline)
    }
    static func start(_ bound: DriverBoundWindow, deadline: Double) -> DriverReadObservationResult {
        guard bound.root.ax != nil else { return DriverReadObservationResult(observer: nil) }
        return register(deadline: deadline) {
            let signal = DriverSettleSignal()
            let observer = DriverSettleObserver(receive: { _ in signal.receive() }, includeScroll: true)
            do {
                try observer.start(bound, deadline: deadline, attach: false)
                // App-only registration is not a verified window observer.
                guard observer.registrations.contains(where: { CFEqual($0.0, bound.root.ax!) }) else {
                    observer.stop(); return nil
                }
                observer.attach(CFRunLoopGetMain())
                return DriverReadObservation(sample: { signal.sample() }, stop: {
                    DispatchQueue.main.async {
                        observer.detach()
                        queue.async { observer.stop() }
                    }
                }, geometryCoverage: observer.geometryCoverage)
            } catch { observer.stop(); return nil }
        }
    }

    // The app registration includes descendants. Only the signal crosses to
    // the main loop, never the request, the window map or a value from AX.
    static func live(_ bound: DriverBoundWindow, deadline: Double, signal: DriverLiveSignal) -> DriverReadObservation? {
        guard bound.root.ax != nil else { return nil }
        return register(deadline: deadline) {
            let observer = DriverSettleObserver(receive: { _ in signal.receive() }, includeScroll: true)
            do {
                try observer.start(bound, deadline: deadline, attach: false, appOnly: true)
                observer.attach(CFRunLoopGetMain())
                return DriverReadObservation(sample: { signal.sample().revision }, stop: {
                    DispatchQueue.main.async {
                        observer.detach()
                        queue.async { observer.stop() }
                    }
                })
            } catch { observer.stop(); return nil }
        }.observer
    }
}

struct DriverReadReuse {
    let observer: DriverReadObservation
    let revision: Int
    let digest: String
    let bounds: CGRect
    let rootFrame: CGRect
    let rootRole: String
    let result: DriverObject
    func matches(_ tree: DriverSettleTree?, before: Int, after: Int) -> Bool {
        before == revision && after == revision && tree?.complete == true && tree?.faulted == false && tree?.digest == digest
    }
}

// CFHash and CFEqual agree for AXUIElement proxies. Hash collisions still use
// full node equality, so neither a collision nor a repeated proxy hides a cycle.
struct DriverSettleNodeKey: Hashable {
    let node: DriverNode
    static func == (a: Self, b: Self) -> Bool { a.node.same(b.node) }
    func hash(into hasher: inout Hasher) {
        if let ax = node.ax { hasher.combine(CFHash(ax)) }
        else { hasher.combine(node.path); hasher.combine(node.fake?["key"] as? String) }
    }
}

// AXObserver's source is owned by the current request's run loop. wait() below
// pumps that loop, including on the serial runtime queue, and defer removes it.
private final class DriverSettleObserver {
    var observer: AXObserver?
    var registrations: [(AXUIElement, CFString)] = []
    private var runLoop: CFRunLoop?
    private(set) var geometryCoverage = false
    var receive: (DriverSettleNotification) -> Void
    let includeScroll: Bool
    init(receive: @escaping (DriverSettleNotification) -> Void, includeScroll: Bool) { self.receive = receive; self.includeScroll = includeScroll }
    func start(_ bound: DriverBoundWindow, deadline: Double? = nil, attach: Bool = true, appOnly: Bool = false) throws {
        guard let root = bound.root.ax, let pid = bound.root.pid() else { throw DriverFault("AX_UNAVAILABLE", "AX_UNAVAILABLE step=settle-root", site: .settleAxUnavailable) }
        var value: AXObserver?
        let status = AXObserverCreate(pid, { _, element, notification, context in
            guard let context = context else { return }
            let owner = Unmanaged<DriverSettleObserver>.fromOpaque(context).takeUnretainedValue()
            // Persistent read observers count every event. Their callbacks do
            // no AX reads, including while a retained map awaits eviction.
            if owner.includeScroll { owner.receive(.change); return }
            let name = notification as String
            var role: CFTypeRef?
            AXUIElementSetMessagingTimeout(element, 0.01)
            if name == "AXValueChanged" { AXUIElementCopyAttributeValue(element, kAXRoleAttribute as CFString, &role) }
            let scroll = name == "AXScrollPositionChanged" || (role as? String) == "AXScrollBar"
            owner.receive(scroll ? .scroll : .change)
        }, &value)
        guard status == .success, let value = value else { var fault = DriverFault("AX_UNAVAILABLE", "AX_UNAVAILABLE step=settle-observer-create", site: .settleAxUnavailable2); fault.axError = status.rawValue; throw fault }
        observer = value
        let app = AXUIElementCreateApplication(pid)
        var names = ["AXValueChanged", "AXChildrenChanged", "AXFocusedUIElementChanged", "AXFocusedWindowChanged",
            "AXWindowCreated", "AXUIElementDestroyed", "AXSheetCreated", "AXMenuOpened", "AXMenuClosed",
            "AXLayoutChanged", "AXMoved", "AXResized", "AXElementBusyChanged", "AXTitleChanged"]
        if includeScroll { names.append("AXScrollPositionChanged") }
        if appOnly { names += ["AXSelectedChildrenChanged", "AXSelectedRowsChanged", "AXSelectedTextChanged",
                               "AXRowCountChanged", "AXLoadComplete", "AXLiveRegionChanged"] }
        for element in appOnly ? [app] : [app, root] {
            for name in names {
                if let deadline = deadline {
                    let remaining = deadline - ProcessInfo.processInfo.systemUptime
                    guard remaining > 0 else { throw DriverFault("AX_UNAVAILABLE", "AX_UNAVAILABLE step=settle-observer-deadline", site: .settleAxUnavailable3) }
                    let timeoutStatus = AXUIElementSetMessagingTimeout(element, Float(min(0.01, remaining)))
                    guard timeoutStatus == .success else {
                        var fault = DriverFault("AX_UNAVAILABLE", "AX_UNAVAILABLE step=settle-observer-timeout", site: .settleAxUnavailable4); fault.axError = timeoutStatus.rawValue; throw fault
                    }
                }
                let cf = name as CFString
                let registration = AXObserverAddNotification(value, element, cf, Unmanaged.passUnretained(self).toOpaque())
                if registration == .success {
                    registrations.append((element, cf))
                }
            }
        }
        geometryCoverage = registrations.count == names.count * 2
        guard !registrations.isEmpty else { observer = nil; throw DriverFault("AX_UNAVAILABLE", "AX_UNAVAILABLE step=settle-observer-register", site: .settleAxUnavailable5) }
        if let deadline = deadline, ProcessInfo.processInfo.systemUptime >= deadline { throw DriverFault("AX_UNAVAILABLE", "AX_UNAVAILABLE step=settle-observer-deadline", site: .settleAxUnavailable6) }
        if attach { self.attach(CFRunLoopGetCurrent()) }
    }
    func attach(_ runLoop: CFRunLoop) {
        guard let observer = observer else { return }
        self.runLoop = runLoop
        CFRunLoopAddSource(runLoop, AXObserverGetRunLoopSource(observer), .defaultMode)
    }
    func detach() {
        if let runLoop = runLoop, let observer = observer {
            CFRunLoopRemoveSource(runLoop, AXObserverGetRunLoopSource(observer), .defaultMode)
        }
        runLoop = nil
    }
    deinit { stop() }
    func stop() {
        guard let observer = observer else { return }
        detach()
        for (element, name) in registrations { AXObserverRemoveNotification(observer, element, name) }
        registrations.removeAll(); self.observer = nil
    }
}

extension DriverRuntime {
    func registerSettleAndPerson() {
        // The runtime dispatches requests serially. Keep registrations for the
        // last binding and attach their source to the executing request's loop.
        var last: (root: DriverNode, start: String, scroll: Bool, observer: DriverSettleObserver)?
        register(method: "personState") { request, core in
            try request.keys(["windowId", "processStart"], optional: ["navigationProbeMs", "readId"])
            let bound = try core.boundWindow(request.params, request: request)
            return try core.person.state(window: bound.window)
        }
        register(method: "settle") { request, core in
            try request.keys(["windowId", "processStart"], optional: ["quietMs", "capMs", "afterReadId", "extendForBusy", "busyCapMs", "includeScroll", "waitForWindow", "priorEffect", "actionObservation"])
            let options = try DriverSettleOptions(request.params)
            try core.session.checkBeforeDesktop(allowLocked: request.allowLocked)
            let bound = try core.boundWindow(request.params, request: request)
            var previousWindows = Set<String>()
            var baseline: DriverSettleTree?
            if let after = request.params["afterReadId"] {
                guard let id = driverInteger(after), id > 0, let key = request.params["windowId"] as? String,
                      let map = core.maps[key], map.id == id, map.processStart == request.params["processStart"] as? String,
                      map.root.same(bound.root) else { throw DriverFault("STALE_READ", site: .settleStaleRead) }
                previousWindows = map.windowIDs
                if !options.includeScroll { baseline = map.settleTree }
            }
            if options.waitForWindow && previousWindows.isEmpty { throw DriverFault("INVALID_PARAMS", site: .settleInvalidParams4) }
            let watch: DriverPersonWatch
            do { watch = try core.personWatch(request, window: bound.window) }
            catch { try request.check(); throw error }
            let capture = DriverWindowCaptureBackend()
            func bind() throws -> DriverBoundWindow {
                let current = try core.boundWindow(request.params, request: request)
                guard current.root.same(bound.root), let a = driverRect(current.window["bounds"]),
                      let b = driverRect(bound.window["bounds"]), driverSameBounds(a, b) else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=bounds", site: .settleIdentityChanged) }
                return current
            }
            let bundle = (bound.window["bundleId"] as? String)?.lowercased() ?? ""
            let browserWindow = driverSafariBundle(bundle) ||
                ["org.mozilla.firefox", "org.mozilla.firefoxdeveloperedition", "org.mozilla.nightly"].contains(bundle)
            let diagnostic = DriverSettleDiagnostics.enabled && options.actionObservation ? DriverSettleDiagnostics(call: request.id) : nil
            // A look at a loading page gets 120 ms, in a Chromium window as in Safari and Firefox. One that used up its time
            // doubles it for the next, up to 600 ms and never past the wait's cap. Chromium keeps 40 ms until a load is seen.
            let chromium = core.chromiumProcesses["\(driverInteger(bound.window["pid"]) ?? 0) \(bound.window["processStart"] as? String ?? "")"] == true
            var look = 0.12
            // Only a paired default read can consume this walk. Specialized
            // requests and navigation/load holds keep the ordinary sampler.
            let started = ProcessInfo.processInfo.systemUptime * 1000
            var sampled: DriverSettleTree?
            if options.actionObservation, !options.waitForWindow, !options.includeScroll,
               let params = request.liveReadParams,
               DriverLiveState.standardRead(params, menus: core.requestedMenuTitles),
               let live = core.observeLive(bound, request: request) {
                let binding: DriverObject = ["windowId": params["windowId"]!, "processStart": params["processStart"]!]
                if var value = try live.settle(options, before: baseline, request: request, start: started / 1000, check: {
                    try request.check()
                    try core.session.checkBeforeDesktop(allowLocked: request.allowLocked)
                    return try watch.check()
                }, walk: { deadline in
                    request.invalidateWindowBinding()
                    if !request.sites, let view = live.consume(revision: live.signal.sample().revision, next: core.nextRead + 1,
                                                               person: core.person.inputSequence()) {
                        sampled = view.map.settleTree
                        return view
                    }
                    var view: DriverLiveView?
                    let current = try bind()
                    guard ProcessInfo.processInfo.systemUptime < deadline else { return nil }
                    sampled = nil
                    _ = try core.readTree(binding, request: request, known: current, stage: { view = $0 },
                                          settling: (deadline, { sampled = $0 }))
                    if let view { sampled = view.map.settleTree }
                    return view
                }) {
                    value["window"] = try bind().window
                    return value
                }
            }
            var result = try DriverSettle.run(options, baseline: baseline, inputAdmitted: request.inputAdmitted,
                browserWindow: browserWindow, chromium: chromium, diagnostic: diagnostic, started: started, initialTree: sampled, providers: DriverSettleProviders(
                now: { ProcessInfo.processInfo.systemUptime * 1000 },
                wait: { ms in
                    let until = ProcessInfo.processInfo.systemUptime + ms / 1000
                    CFRunLoopRunInMode(.defaultMode, ms / 1000, false)
                    // An unavailable observer leaves the run loop with no
                    // source. CF then returns immediately; retain the poll delay.
                    let remaining = until - ProcessInfo.processInfo.systemUptime
                    if remaining > 0 { Thread.sleep(forTimeInterval: remaining) }
                },
                check: { try request.check(); try core.session.checkBeforeDesktop(allowLocked: request.allowLocked) },
                person: { try watch.check() }, observe: { receive in
                    if core.inventory.fixture != nil { throw DriverFault("AX_UNAVAILABLE", "AX_UNAVAILABLE step=settle-fixture-observer", site: .settleAxUnavailable7) }
                    guard let start = bound.window["processStart"] as? String else { throw DriverFault("IDENTITY_UNVERIFIED", site: .settleIdentityUnverified) }
                    if let last = last, last.start == start, last.scroll == options.includeScroll, last.root.same(bound.root) {
                        let observer = last.observer
                        observer.receive = receive
                        observer.attach(CFRunLoopGetCurrent())
                        return { observer.detach(); observer.receive = { _ in } }
                    }
                    last?.observer.stop()
                    last = nil
                    let observer = DriverSettleObserver(receive: receive, includeScroll: options.includeScroll)
                    do { try observer.start(bound, deadline: min(request.deadline, ProcessInfo.processInfo.systemUptime + 0.04)) }
                    catch { observer.stop(); throw error }
                    last = (bound.root, start, options.includeScroll, observer)
                    return { observer.detach(); observer.receive = { _ in } }
                }, tree: { deadline in
                    let paced = options.actionObservation && (browserWindow || chromium && deadline > started + options.capMs)
                    let root = try bind().root
                    let left = max(0, deadline / 1000 - ProcessInfo.processInfo.systemUptime)
                    let tree = try DriverSettleTree.read(root, request: request, includeScroll: options.includeScroll,
                                             watchForSheets: options.priorEffect || options.actionObservation,
                                             actionDeadline: options.actionObservation && browserWindow ? deadline / 1000 : nil,
                                             look: options.actionObservation ? min(paced ? look : 0.04, left) : nil, diagnostic: diagnostic)
                    if paced && tree.cutOff { look = min(0.6, look * 2) }
                    return tree
                },
                capture: {
                    guard core.inventory.fixture == nil else { throw DriverFault("SCREEN_RECORDING_REQUIRED", site: .settleScreenRecordingRequired) }
                    let before = try DriverCaptureTarget(bind().window)
                    let image = try capture.capture(before, request: request)
                    guard before.matches(image.target), before.matches(try DriverCaptureTarget(bind().window)),
                          let data = image.image.dataProvider?.data else { throw DriverFault("CAPTURE_UNAVAILABLE", site: .settleCaptureUnavailable) }
                    var hash = SHA256(); hash.update(data: Data("\(image.image.width):\(image.image.height):\(image.image.bytesPerRow):".utf8))
                    hash.update(data: data as Data)
                    return hash.finalize().map { String(format: "%02x", $0) }.joined()
                }, primaryWindow: {
                    let windows = core.inventory.state()["windows"] as? [DriverObject] ?? []
                    return try DriverSettle.primaryWindow(windows, previous: previousWindows, bound: bound.window) { window in
                        let candidate = try core.boundWindow(window, request: request, known: window)
                        return try candidate.root.attributes([kAXRoleAttribute, kAXSubroleAttribute, kAXMainAttribute], request: request)
                    }
                }, drain: { CFRunLoopRunInMode(.defaultMode, 0, false) }))
            result["window"] = try bind().window
            return result
        }
    }
}
