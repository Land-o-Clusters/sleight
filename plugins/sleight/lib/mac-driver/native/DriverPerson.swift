import AppKit
import CoreGraphics
import IOKit.hid
import IOKit.hidsystem
// The HID system state is the person signal (GPX2, owner 2026-11-21). Onsets
// only: key down and flags changed, button downs, held-button drags, scroll,
// tablet and trackpad gestures. Motion and Glide's own-post signature
// are excluded. No key code, character or position is read.
enum DriverHIDOnsets {
    static let keyTypes: [UInt32] = [10, 12]
    static let pointerTypes: [UInt32] = [1, 3, 25, 6, 7, 27, 22, 23, 24, 18, 19, 20, 29, 30, 31]
    static let all = keyTypes + pointerTypes
    static let downTypes: [UInt32] = [1, 3, 25]
    static let dragTypes: [UInt32] = [6, 7, 27]
    static func counters(types: [UInt32] = all) -> [UInt32: UInt64] {
        var out: [UInt32: UInt64] = [:]
        for type in types { if let event = CGEventType(rawValue: type) {
            out[type] = UInt64(CGEventSource.counterForEventType(.hidSystemState, eventType: event)) } }
        return out
    }
    static func ages() -> [UInt32: Double] {
        var out: [UInt32: Double] = [:]
        for type in all { if let event = CGEventType(rawValue: type) {
            out[type] = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: event) } }
        return out
    }
}

// The request thread never reads NSWorkspace's cached state itself. The main
// run loop must service a fresh read within 50 ms, otherwise scope is unknown:
// the sample is nil, and the watch treats held or recent input as the target's,
// so it pauses and continues (protection 2) rather than refusing (strip2 F6).
private final class DriverFrontmostRead {
    let ready = DispatchSemaphore(value: 0)
    private let lock = NSLock()
    private var expired = false
    private var pid: Int?
    func finish(_ read: () -> Int?) {
        lock.lock(); let shouldRead = !expired; lock.unlock()
        guard shouldRead else { return }
        let value = read()
        lock.lock(); defer { lock.unlock() }
        guard !expired else { return }
        pid = value; ready.signal()
    }
    func take(_ completed: Bool) throws -> Int? {
        lock.lock(); defer { lock.unlock() }
        expired = true
        guard completed else { return nil }
        guard let pid = pid, pid > 0 else {
            throw DriverFault("DRIVER_INTERNAL", "Frontmost app sample is unavailable.", unhealthy: true, site: .personFrontmost)
        }
        return pid
    }
}
// Target metadata, onset counters and held-state samples. Scope is looked up
// only when a counter moved, something is held or strict mode is due.
struct DriverPersonSample {
    let at: Double
    let quietAge: Double
    var frontmostPID: Int?
    var pointerPID: Int?
    var held: Bool = false
    var keyboardHeld: Bool? = nil
    var pointerHeld: Bool? = nil
    var endFrontmostPID: Int? = nil
    var endPointerPID: Int? = nil
    var resampledTargetPID: Int? = nil
    var witness: DriverWitnessProof? = nil
    var counters: [UInt32: UInt64]? = nil
    var ages: [UInt32: Double]? = nil
    var assistive: DriverAssistiveState? = nil
    var scopeResolved = false
    var fallbackAge: Double? = nil
    // Where the pointer was at this read, so the owner can be looked up later.
    var pointerLocation: CGPoint? = nil
    var valid: Bool { at.isFinite && at >= 0 && !quietAge.isNaN && quietAge >= 0 }
    func involves(_ pid: Int) -> Bool { frontmostPID == pid || endFrontmostPID == pid }
    // An unknown scope counts. A key or button that went down in the target
    // (keyInTarget, buttonInTarget) stays the target's until it is released,
    // wherever focus or the pointer goes.
    func heldIn(_ pid: Int, ownButton: Bool = false, keyInTarget: Bool = false, buttonInTarget: Bool = false) -> Bool {
        if let keyboard = keyboardHeld, let pointer = pointerHeld {
            return keyboard && (keyInTarget || frontmostPID == nil || frontmostPID == pid) ||
                pointer && !ownButton && (buttonInTarget || pointerPID == nil || pointerPID == pid)
        }
        return held && !ownButton && (frontmostPID == pid || pointerPID == pid || frontmostPID == nil && pointerPID == nil)
    }
}
// A focus change followed by an immediate return is still a qualification
// failure. Notifications retain only activation times by PID. An activation
// Glide did not cause is a person only in strict
// mode; otherwise it only widens key scope.
private final class DriverActivationHistory {
    static let shared = DriverActivationHistory()
    private let lock = NSLock()
    private var activations: [Int: Double] = [:]
    private var discardedThrough = -Double.infinity
    private var observer: NSObjectProtocol?
    private init() {
        observer = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification,
            object: nil, queue: nil) { [weak self] notice in
                guard let self = self else { return }
                if let app = notice.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication {
                    let at = ProcessInfo.processInfo.systemUptime, pid = Int(app.processIdentifier)
                    self.lock.lock(); self.activations[pid] = at
                    if self.activations.count > 64 {
                        self.discardedThrough = at
                        self.activations = [pid: at]
                    }
                    self.lock.unlock()
                    // Even our own activation can precede a person's keystroke.
                    // Suppress only the inference that the activation was a touch.
                    if !DriverOwnPosts.shared.causedActivation(app.processIdentifier), DriverAssistive.shared.state().active {
                        DriverPersonTouches.shared.touch(pid, at: at, strict: true)
                    }
                }
            }
    }
    func activated(_ pid: Int, since: Double) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return discardedThrough >= since || (activations[pid] ?? -Double.infinity) >= since
    }
    deinit { if let observer = observer { NSWorkspace.shared.notificationCenter.removeObserver(observer) } }
}
// Reads between calls compare counters with the last sweep. Scope is the
// app frontmost or under the pointer at the sweep; an unknown scope counts.
final class DriverHIDSweep {
    static let shared = DriverHIDSweep()
    private let lock = NSLock()
    private var baseline: [UInt32: UInt64]?
    private var lastSweep: Double?
    private var allowance = DriverHIDAllowance()
    func sweep(_ counters: [UInt32: UInt64], at: Double, fallbackAge: Double? = nil, ages: () -> [UInt32: Double]?,
               scope: () -> (front: Int?, pointer: Int?)) {
        lock.lock()
        // Date the touch at the device event. An old event must not refresh on every poll.
        if let previous = lastSweep, let age = fallbackAge, at - age > previous {
            DriverPersonTouches.shared.touch(nil, at: at - age, hardware: true)
        }
        lastSweep = at
        guard let base = baseline else { baseline = counters; lock.unlock(); return }
        baseline = counters
        if DriverHIDOnsets.all.contains(where: { (counters[$0] ?? 0) < (base[$0] ?? 0) }) {
            lock.unlock(); DriverPersonTouches.shared.touch(nil, at: at); return
        }
        var moved: [UInt32] = []
        for type in DriverHIDOnsets.all {
            if allowance.excess(type, delta: (counters[type] ?? 0) - (base[type] ?? 0), at: at) > 0 { moved.append(type) }
        }
        lock.unlock()
        guard !moved.isEmpty else { return }
        let lookup = scope(), dated = ages()
        for type in moved {
            let when = dated?[type].map { at - max(0, $0) } ?? at
            DriverPersonTouches.shared.touch(DriverHIDOnsets.keyTypes.contains(type) ? lookup.front : lookup.pointer, at: when, hardware: true)
        }
    }
}
// Evidence closes this epoch. Only quiet plus the caller's re-proof reopens it.
final class DriverPersonWatch {
    // A post can hold the release registry's lock. It must never wait for the
    // sampling lock, whose tap drain can synchronously request that release.
    private let postLock = NSLock()
    private var postClosed = false
    private var postBaseline: [UInt32: UInt64]?
    private var postAllowance = DriverHIDAllowance()
    private var postWitness: DriverWitnessLatch?
    private let lock = NSRecursiveLock()
    private var timer: DispatchSourceTimer?
    private var latch: DriverWitnessLatch?
    private var observer: UUID?
    private var previous: DriverPersonSample
    private let providers: DriverPersonProviders
    private let pid: Int
    private let route: DriverWitnessRoute?
    private let requestHistory: DriverGatePersonHistory?
    private var requestCounters: [UInt32: UInt64]?
    private var escapeLatched = false
    let proofTrace = DriverPersonProofTrace()
    private var requestAllowance = DriverHIDAllowance()
    private var stopped: String?
    private var lastRelevant: Double = -Double.infinity
    private var unknown = false
    private var strict = false
    private var strictCause: String?
    private var heldNow = false
    private var buttonDownInTarget = false
    private var keyDownInTarget = false
    private var seenFront: Int?
    private var seenFrontAt = -Double.infinity
    private var allowance = DriverHIDAllowance()
    private var global = false
    private var waiting = false
    private var traced = false
    private var silent = false
    private(set) var epoch: UInt64 = 0
    init(sample: DriverPersonSample, pid: Int, providers: DriverPersonProviders, fresh: Bool, route: DriverWitnessRoute? = nil,
         requestHistory: DriverGatePersonHistory? = nil, onset: DriverPersonSample? = nil) {
        self.pid = pid; self.providers = providers; self.route = route
        self.requestHistory = requestHistory
        previous = sample
        configureBaseline(sample, fresh: fresh)
        // Keep the fresh held state, recent ages and post latch. Compare the
        // first check against the earlier edge counters and starting app too.
        if var onset {
            onset.witness = sample.witness
            previous = onset
            seenFront = onset.frontmostPID
            seenFrontAt = onset.at
        }
    }
    deinit { finish() }
    func watchesGateProcess(_ expectedPID: Int) -> Bool { pid == expectedPID }
    func silence() { lock.lock(); silent = true; lock.unlock() }
    func trace(_ evidence: DriverPersonEvidence, _ sample: DriverPersonSample) {
        lock.lock(); defer { lock.unlock() }
        guard !traced, !silent else { return }
        traced = true
        driverInputDiagnostic(evidence.json(pid: pid, sample: sample))
    }
    func traceEffect(_ effect: Int) {
        var evidence = DriverPersonEvidence(); evidence.strict = strictReason; evidence.effect = effect
        trace(evidence, previousSample)
    }
    private var previousSample: DriverPersonSample { lock.lock(); defer { lock.unlock() }; return previous }
    var inputUnknown: Bool { lock.lock(); defer { lock.unlock() }; return unknown }
    var strictMode: Bool { lock.lock(); defer { lock.unlock() }; return strict }
    var strictReason: String? { lock.lock(); defer { lock.unlock() }; return strictCause }
    var latchStopped: Bool { lock.lock(); defer { lock.unlock() }; return latch?.stopped != nil }






    // The counters say that someone typed, not where. Look that up before a caller lets go of a held key, button or
    // active interval. Never call this under the release lock: the lookup takes the sampling lock.
    func checkPostLatch() throws {
        do { try checkLockedLatch() }
        catch let fault as DriverFault where pid > 0 && fault.code == "PERSON_TOOK_OVER" {
            do { try admitWitness() }
            catch let later as DriverFault where later.code == fault.code { throw fault }
            try checkLockedLatch()
        }
    }
    // Under postLock only: the counters, no sampling lock, AX or main-thread
    // hop. An advance stops this post; the unit boundary resolves its scope.
    func checkLockedLatch() throws {
        try sampleEscape()
        try checkLatch(activeOnly: false)
        postLock.lock()
        var advanced = false
        var postDelta = -1
        let closed = postClosed, witness = postWitness
        if !closed {
            switch DriverPostCounters.of(base: postBaseline, reader: providers.hidCounters) {
            case .notUsed: break
            case .unreadable: advanced = true
            case let .read(base, current):
                let at = providers.now()
                for type in DriverHIDOnsets.all {
                    let now = current[type] ?? 0, before = base[type] ?? 0
                    if now < before || postAllowance.peek(type, delta: now - before, at: at, posts: providers.hidPosts) > 0 { advanced = true }
                }
                if advanced { postDelta = DriverPersonProofTrace.hidDelta(base, current) }
            }
        }
        postLock.unlock()
        if let age = providers.fallbackAge?(), age < 0.5 { advanced = true }
        if closed || advanced {
            if advanced && requestHistory != nil { proofTrace.postRefusal(delta: postDelta) }
            var fault = DriverFault("PERSON_TOOK_OVER", site: .personPersonTookOver)
            fault.disposition = ["reason": "person-active", "personTookOver": true]
            throw fault
        }
        try witness?.admit()
    }
    private func closePostLatch(_ closed: Bool) { postLock.lock(); postClosed = closed; postLock.unlock() }
    func checkWorkspaceLatch() throws { try checkPostLatch() }
    // Escape is global for this action. No event contents enter the tap.
    var escapeStopped: Bool { postLock.withLock { escapeLatched } }
    func sampleEscape() throws {
        guard requestHistory != nil, providers.escapeHeld() else { return }
        providers.stopForEscape?()
        postLock.withLock { escapeLatched = true }
        try checkLatch()
    }
    func checkLatch(activeOnly: Bool = true) throws {
        if escapeStopped { throw Self.physicalEscape() }
        guard let verdict = requestHistory?.verdict,
              verdict == .takenOver || !activeOnly && verdict == .pointerPause else { return }
        throw Self.historyRefusal()
    }
    static func physicalEscape() -> DriverFault { DriverFault("USER_STOPPED", site: .personPhysicalEscape) }
    static func historyRefusal(unhealthy: Bool = false) -> DriverFault {
        var fault = DriverFault("PERSON_TOOK_OVER", unhealthy: unhealthy, site: .personGateHistoryStopped)
        fault.disposition = ["reason": "person-active", "personTookOver": true, "retry": "read-first"]
        return fault
    }
    func admitWitness() throws {
        lock.lock(); defer { lock.unlock() }
        guard !waiting else { return }
        if try check() != nil { throw DriverFault("PERSON_TOOK_OVER", site: .personPersonTookOver2) }
    }
    func admitPIDRoute() throws { try route?.admit() }
    private func observeRequestHardware(_ current: inout DriverPersonSample) {
        guard let history = requestHistory else { return }
        if DriverPersonTouches.shared.strictSince(history.first.touchEpoch, pid: pid) {
            history.observe(.uncertain, at: current.at)
        }
        guard let read = providers.requestHIDCounters else { return }
        let counters = read(), at = providers.now()
        // The system sample defers the frontmost lookup. Resolve it on a
        // keyboard edge (including up) before treating nil as unknown scope.
        let prior = requestCounters ?? history.first.counters
        if current.keyboardHeld == true || DriverGatePersonHistory.keyboardTypes.contains(where: { counters?[$0] != prior?[$0] }) {
            providers.resolveScope(&current)
        }
        let isFirst = requestCounters == nil
        // The first counter interval predates the scoped watch. Its starting
        // app and intervening activations must both exclude the target.
        let start = history.first
        let since = isFirst ? min(start.at, seenFrontAt) : seenFrontAt
        // An up edge still belongs to the app where the key went down, even
        // if focus has since moved. Quiet starts at release, as for drags.
        let inScope = pid == 0 || keyDownInTarget || providers.keyScope(current, pid: pid, since: since) || seenFront == pid || seenFront == nil ||
            isFirst && (start.frontmostPID == nil || start.frontmostPID == pid)
        history.compareKeyboard(counters: counters, at: at, inScope: inScope)
        let before = prior
        requestCounters = counters
        guard let counters, let before else { return }
        let pointerTypes = (DriverHIDOnsets.all + [2, 4, 26]).filter { !DriverHIDOnsets.keyTypes.contains($0) }
        let previouslyHeld = isFirst ? history.first.pointerHeld : previous.pointerHeld
        var changed = previouslyHeld != current.pointerHeld && !providers.hidPosts.buttonInFlight
        for type in pointerTypes {
            guard let old = before[type], let present = counters[type], present >= old else {
                history.observe(.uncertain, at: at); return
            }
            if requestAllowance.excess(type, delta: present - old, at: at, posts: providers.hidPosts) > 0 { changed = true }
        }
        if inScope && current.keyboardHeld == true && (isFirst ? history.first.keyboardHeld : previous.keyboardHeld) != true {
            history.observe(.keyboard, at: at)
        }
        guard changed else { return }
        let earlierOwner = isFirst
            ? history.first.pointerPID ?? history.first.pointerLocation.flatMap { providers.pointerOwnerAt?($0) }
            : providers.pointerAtRead(previous)
        providers.resolveScope(&current)
        if earlierOwner == nil || earlierOwner == pid || providers.pointerScope(current, pid: pid) || buttonDownInTarget {
            history.observe(.pointer, at: at)
        }
    }
    func check(quietSeconds: Double = 0.5, beginInput: Bool = false) throws -> String? {
        lock.lock(); defer { lock.unlock() }
        try sampleEscape()
        var current = try providers.targetSample(pid, previous: previous)
        guard current.valid, current.at >= previous.at else { throw DriverFault("DRIVER_INTERNAL", unhealthy: true, site: .personDriverInternal) }
        observeRequestHardware(&current)
        var evidence = DriverPersonEvidence()
        // With frozen HID and no tap the app is unknown. The existing
        // resumable pause applies until the device has been quiet.
        if let age = current.fallbackAge, age < quietSeconds {
            lastRelevant = max(lastRelevant, current.at - age)
            requestHistory?.observe(.pointer, at: current.at - age)
        }
        let unreadable = current.counters == nil && (previous.counters != nil || providers.hidCounters != nil)
        if unreadable { current.counters = previous.counters }
        // (a) onset counters against the previous sample, minus own HID posts.
        var moved: [(type: UInt32, at: Double)] = []
        if let now = current.counters, let before = previous.counters {
            if DriverHIDOnsets.all.contains(where: { (now[$0] ?? 0) < (before[$0] ?? 0) }) {
                // The Window Server restarted: one pause and a new baseline.
                evidence.reset = true
            } else {
                for type in DriverHIDOnsets.all {
                    let delta = (now[type] ?? 0) - (before[type] ?? 0)
                    guard allowance.excess(type, delta: delta, at: current.at, posts: providers.hidPosts) > 0 else { continue }
                    let dated = current.ages?[type].map { current.at - max(0, $0) } ?? current.at
                    moved.append((type, min(current.at, max(previous.at, dated))))
                }
            }
        }
        // A first good read after a nil baseline is one unknown pause too: the
        // onsets before it cannot be seen, so the pause lasts 0.5 s of good reads.
        let rebased = current.counters != nil && previous.counters == nil && providers.hidCounters != nil
        evidence.reset = evidence.reset || unreadable || rebased
        let assist = current.assistive ?? .off
        if !moved.isEmpty || current.held || assist.active || evidence.reset { providers.resolveScope(&current) }
        // Where the interval began: the frontmost app last seen (or the target
        // activated since), and the app under the pointer at the previous read.
        // An onset or a new hold between two reads may come before a change of
        // app, so it is the target's when the target was there at either end.
        var start = previous; start.frontmostPID = seenFront
        let startKey = providers.keyScope(start, pid: pid, since: seenFrontAt)
        var startPointerValue: Bool?
        func startPointer() -> Bool {
            if let value = startPointerValue { return value }
            start.pointerPID = providers.pointerAtRead(previous)
            let value = providers.pointerScope(start, pid: pid); startPointerValue = value; return value
        }
        // A button held with the pointer over the target marks any drag that
        // leaves it, and so does one that went down since the previous read
        // with the pointer over the target then.
        if current.pointerHeld == true && !providers.hidPosts.buttonInFlight &&
            (providers.pointerScope(current, pid: pid) || previous.pointerHeld != true && startPointer()) { buttonDownInTarget = true }
        for (type, at) in moved {
            let inScope = DriverHIDOnsets.keyTypes.contains(type) ? providers.keyScope(current, pid: pid, since: previous.at) || startKey :
                providers.pointerScope(current, pid: pid) || startPointer() || DriverHIDOnsets.dragTypes.contains(type) && buttonDownInTarget
            if inScope && DriverHIDOnsets.downTypes.contains(type) { buttonDownInTarget = true }
            if inScope {
                evidence.types.append(type); evidence.at = max(evidence.at, at)
                requestHistory?.observe(DriverHIDOnsets.keyTypes.contains(type) ? .keyboard : .pointer, at: at)
            }
        }
        // A key held with the target frontmost, or one that went down since
        // the previous read (or beside an onset of the target's) while it was.
        let keyOnset = evidence.types.contains { DriverHIDOnsets.keyTypes.contains($0) }
        if current.keyboardHeld == true && (current.frontmostPID == nil || current.frontmostPID == pid ||
            keyOnset || previous.keyboardHeld != true && startKey) { keyDownInTarget = true }
        if providers.frontKnown(current) {
            // A foreground lookup can finish after a key pair and app switch.
            // Keep the old interval until the next comparison accounts for
            // that edge. Either endpoint can still establish target scope.
            var crossedKey = false
            if requestHistory != nil, providers.frontmost != nil, let read = providers.requestHIDCounters {
                let after = read()
                crossedKey = DriverGatePersonHistory.keyboardTypes.contains { requestCounters?[$0] != after?[$0] }
            }
            if !crossedKey {
                seenFront = current.frontmostPID; seenFrontAt = current.at
            } else if current.frontmostPID == pid || current.frontmostPID == nil {
                seenFront = current.frontmostPID
            }
        }
        // (b) held keys, modifiers and buttons, in scope or down in the target.
        heldNow = current.heldIn(pid, ownButton: providers.hidPosts.buttonInFlight, keyInTarget: keyDownInTarget, buttonInTarget: buttonDownInTarget)
        if heldNow { evidence.held = true; evidence.at = current.at }
        if current.pointerHeld == false || current.pointerHeld == nil && !current.held { buttonDownInTarget = false }
        if current.keyboardHeld == false || current.keyboardHeld == nil && !current.held { keyDownInTarget = false }
        // (c) the session tap, only while it is up. A down tap is no evidence.
        if let proof = current.witness, proof.fresh(providers.now()) {
            for event in proof.events where event.sequence > (previous.witness?.sequence ?? 0) &&
                event.involves(pid, before: previous, after: current, global: global) {
                evidence.tap = true; evidence.at = max(evidence.at, event.at)
            }
        }
        if let history = requestHistory {
            let now = providers.now()
            let priorSequence = history.tapSequence
            var involvedTap = false
            if let proof = current.witness, proof.fresh(now) {
                let cursor = priorSequence ?? proof.sequence
                let count = Int(min(proof.sequence >= cursor ? proof.sequence - cursor : 0, UInt64(proof.events.count)))
                let events = proof.events.suffix(count).map { event -> DriverGatePersonHistory.TapEvent in
                    let involved = event.involves(pid, before: previous, after: current, global: global)
                    let kind: DriverGatePersonHistory.Evidence? = involved
                        ? (DriverWitnessEvent.keyboardType(event.type) ? .keyboard : .pointer) : nil
                    return .init(sequence: event.sequence, kind: kind, at: event.at)
                }
                history.reconcileTap(proof.gateCheckpoint, events: events, at: now)
                involvedTap = events.contains { $0.kind != nil }
            } else if let proof = current.witness, !proof.up {
                history.reconcileTap(proof.gateCheckpoint, events: [], at: now)
            } else if current.witness != nil {
                history.observe(.uncertain, at: now)
            } else {
                history.reconcileTap(nil, events: [], at: now)
            }
            #if !SLEIGHT_DRIVER_GATE_MINIMAL
            proofTrace.sample(history, proof: current.witness, cursor: priorSequence, now: now,
                counters: providers.requestHIDCounters == nil ? current.counters : requestCounters,
                person: evidence.person || involvedTap)
            #endif
        }
        // (d) strict mode: assistive input with the target frontmost.
        strict = assist.active && (current.frontmostPID == nil || current.frontmostPID == pid)
        strictCause = strict ? assist.cause : nil
        evidence.strict = strictCause
        if evidence.reset {
            requestHistory?.observe(.uncertain, at: current.at)
            unknown = true; stopped = "input-source-unknown"; lastRelevant = max(lastRelevant, current.at)
        }
        if evidence.person {
            lastRelevant = max(lastRelevant, evidence.at); stopped = stopped ?? "person-active"
            if !evidence.tap || !evidence.types.isEmpty || evidence.held { DriverPersonTouches.shared.touch(pid, at: evidence.at, hardware: true) }
        }
        if evidence.person || evidence.reset { trace(evidence, current) }
        if let direct = latch?.stopped, stopped == nil { stopped = direct }
        if requestHistory?.verdict == .takenOver, stopped == nil { stopped = "person-active" }
        if let pointer = requestHistory?.pendingPointerAt { lastRelevant = max(lastRelevant, pointer) }
        previous = current; latch?.update(current)
        if current.at - lastRelevant < quietSeconds { stopped = stopped ?? "person-active" }
        if current.at - lastRelevant >= 0.5 && !heldNow { route?.quiet() }
        postLock.lock()
        if stopped != nil { postClosed = true }
        postBaseline = current.counters; postAllowance = allowance
        postLock.unlock()
        return stopped
    }
}
final class DriverPerson {
    private let routes = DriverWitnessRoutes()
    private var providers: DriverPersonProviders
    private let escapeLock = NSLock()
    private var lastEscape = -Double.infinity
    // The existing listener also sees Escape between requests, when there
    // is no input ticket. Idle presses never latch Stop for a future call.
    func checkOpenRead(pid: Int, since: Double, first: Bool) throws -> Bool {
        _ = inputSequence()
        if providers.escapeHeld() || escapeLock.withLock({ lastEscape >= since }) {
            throw DriverPersonWatch.physicalEscape()
        }
        if DriverPersonTouches.shared.last(pid) >= since {
            if first { return true }
            var fault = DriverPersonWatch.historyRefusal()
            fault.disposition["delivery"] = "not-sent"
            throw fault
        }
        return false
    }
    func bindEscape(_ stop: DriverUserStop, releases: DriverInputRelease) {
        // Sampled Escape can run under the release lock. Only revoke tickets
        // here. The serial writer owns retained-key cleanup.
        providers.stopForEscape = { _ = stop.escape() }
        providers.installEscape? { [weak self, weak releases] in
            if let self { self.escapeLock.withLock { self.lastEscape = self.providers.now() } }
            if stop.escape() { _ = releases?.stop(ifStillStopped: stop) }
        }
    }
    private struct Token {
        let binding: String
        let sample: DriverPersonSample
        let reason: String?
    }
    private var tokens: [String: Token] = [:]
    private var order: [String] = []
    private var latest: [String: DriverPersonSample] = [:]
    private struct Start {
        let tap: DriverGatePersonHistory.TapCheckpoint?
        let sample: DriverPersonSample
    }
    private let startLock = NSLock()
    private var starts: [Int: Start] = [:]
    // Acknowledge only after the starting owners and counters are retained.
    func markStart(_ id: Int) -> Bool {
        let tap = providers.witness?.gateCheckpoint()
        let sample: DriverPersonSample
        if let mark = providers.markOnset { sample = mark() }
        else {
            guard var value = try? providers.sample() else { return false }
            providers.resolveScope(&value)
            sample = DriverPersonSample(at: value.at, quietAge: 0, frontmostPID: value.frontmostPID,
                pointerPID: value.pointerPID, counters: providers.hidCounters?() ?? value.counters, scopeResolved: true)
        }
        guard sample.valid else { return false }
        startLock.withLock {
            starts[id] = Start(tap: tap, sample: sample)
            // A declined card has no action. Bound abandoned starts and
            // consume each admitted start once, including copied requests.
            if starts.count > 64, let oldest = starts.keys.min() { starts.removeValue(forKey: oldest) }
        }
        return true
    }
    init(providers: DriverPersonProviders = .system) { self.providers = providers }
    func heldModifiers() -> Bool { providers.heldModifiers() & 0x9e0000 != 0 }
    func now() -> Double { providers.now() }
    private func binding(_ window: DriverObject) throws -> (String, Int) {
        guard let id = window["windowId"] as? String, let number = UInt32(id), number > 0, String(number) == id,
              let pid = driverInteger(window["pid"]), pid > 0, pid <= Int32.max,
              let start = window["processStart"] as? String, !start.isEmpty else { throw DriverFault("IDENTITY_UNVERIFIED", site: .personIdentityUnverified) }
        DriverPersonTouches.shared.target(pid, at: providers.now())
        return ("\(pid):\(start):\(id)", pid)
    }
    var witnessListening: Bool { providers.witness?.proof().up == true }
    var hasWitness: Bool { providers.witness != nil }

    func startRequestHistory(parentToken: String? = nil) -> DriverGatePersonHistory {
        // Discover an already disabled port before choosing the action cursor.
        // Loss after this checkpoint still invalidates an unproved interval.
        providers.witness?.checkAvailability()
        let tap = providers.witness?.gateCheckpoint()
        let touchEpoch = DriverPersonTouches.shared.epoch
        let began = providers.now()
        let sample = try? providers.sample()
        let counters: [UInt32: UInt64]?
        if let read = providers.requestHIDCounters { counters = read() } else { counters = sample?.counters }
        var front = sample?.frontmostPID
        if let read = providers.requestHIDCounters, let lookup = providers.frontmost {
            // A main-thread lookup can take 50 ms. Never move the counter
            // baseline past input in that gap or assign it to the later app.
            front = lookup()
            let after = read()
            if DriverGatePersonHistory.keyboardTypes.contains(where: { counters?[$0] != after?[$0] }) { front = nil }
        }
        let history = DriverGatePersonHistory(.init(at: min(began, sample?.at ?? began),
            counters: counters,
            keyboardHeld: sample?.keyboardHeld, pointerHeld: sample?.pointerHeld,
            touchEpoch: touchEpoch, strict: (sample?.assistive ?? providers.assistive()).active,
            tap: tap, parentToken: parentToken, pointerLocation: sample?.pointerLocation, pointerPID: sample?.pointerPID,
            frontmostPID: front))
        if sample?.valid != true { history.observe(.uncertain, at: providers.now()) }
        return history
    }

    func beginGateScope(pid: Int?, history: DriverGatePersonHistory) throws -> DriverPersonWatch {
        // A window token must be rebound by begin(window:token:). A scoped
        // request cannot move a window's person baseline to another surface.
        guard history.first.parentToken == nil else { throw DriverPersonWatch.historyRefusal() }
        providers.witness?.rebuildIfDown()
        // Before a launch there is no target PID to scope pointer evidence to.
        // D25 still covers keyboard events in any app through the request history.
        let sample = try pid.map { try providers.targetSample($0) } ?? providers.sample()
        guard sample.valid else { throw DriverPersonWatch.historyRefusal(unhealthy: true) }
        return DriverPersonWatch(sample: sample, pid: pid ?? 0, providers: providers, fresh: true,
                                 requestHistory: history)
    }

    func begin(window: DriverObject, token: String? = nil, requestHistory: DriverGatePersonHistory? = nil,
               start: Int? = nil) throws -> DriverPersonWatch {
        let (key, pid) = try binding(window)
        // The tap is advisory. A down tap is rebuilt once, inside its 50 ms bound.
        providers.witness?.rebuildIfDown()
        let route = providers.witness == nil ? nil : DriverWitnessRoute(routes, key: "\(pid):\(window["processStart"] as! String)")
        func includeTap(_ checkpoint: DriverGatePersonHistory.TapCheckpoint?, _ sample: DriverPersonSample) {
            if let history = requestHistory, let parent = checkpoint {
                var retained: [DriverGatePersonHistory.TapEvent] = []
                if let first = history.first.tap, first.lossGeneration != parent.lossGeneration,
                   let witness = providers.witness {
                    retained = witness.retainedGateEvents(after: parent.sequence, through: first.sequence).compactMap { event in
                        guard event.involves(pid, before: sample, after: sample, global: false) else { return nil }
                        return .init(sequence: event.sequence, kind: DriverWitnessEvent.keyboardType(event.type) ? .keyboard : .pointer, at: event.at)
                    }
                }
                history.includeParentTap(parent, retained: retained)
            }
        }
        if let token, let baseline = tokens[token], baseline.binding == key {
            includeTap(baseline.sample.witness?.gateCheckpoint, baseline.sample)
            return DriverPersonWatch(sample: baseline.sample, pid: pid, providers: providers, fresh: false,
                route: route, requestHistory: requestHistory)
        }
        var onset: DriverPersonSample?
        if let start {
            guard let mark = startLock.withLock({ starts.removeValue(forKey: start) }) else {
                throw DriverPersonWatch.historyRefusal()
            }
            includeTap(mark.tap, mark.sample)
            onset = mark.sample
        }
        let sample = try providers.targetSample(pid)
        guard sample.valid else { throw DriverFault("DRIVER_INTERNAL", "Person state is unavailable.", unhealthy: true, site: .personPerson3) }
        return DriverPersonWatch(sample: sample, pid: pid, providers: providers, fresh: true,
            route: route, requestHistory: requestHistory, onset: onset)
    }
    func state(window: DriverObject) throws -> DriverObject {
        let (key, pid) = try binding(window)
        var sample = try providers.targetSample(pid, previous: latest[key])
        guard sample.valid else { throw DriverFault("DRIVER_INTERNAL", "Person state is unavailable.", unhealthy: true, site: .personPerson4) }
        return try issuedState(window: window, key: key, pid: pid, sample: &sample)
    }
}
extension DriverPerson {
    // This epoch advances only on scoped person evidence: onset counters, held
    // state, an up tap's unowned events and strict-mode effects.
    func inputSequence() -> UInt64 { providers.inputSequence() }
    func textInputTapCheckpoint() -> UInt64? { providers.witness?.textInputCheckpoint() }
    func textInputEpoch() -> (person: UInt64, tap: UInt64?) {
        (inputSequence(), textInputTapCheckpoint())
    }
    func openKeyboard() -> DriverGateOpenKeyboard? {
        guard let observed = providers.requestHIDCounters?() else { return nil }
        let counts = observed.filter { DriverGatePersonHistory.keyboardTypes.contains($0.key) }
        guard counts.count == DriverGatePersonHistory.keyboardTypes.count else { return nil }
        return DriverGateOpenKeyboard(counts: counts, tap: providers.witness?.gateCheckpoint())
    }
    func openPointer() -> [UInt32: UInt64]? {
        guard let observed = providers.requestHIDCounters?() else { return nil }
        let types = DriverHIDOnsets.pointerTypes + [2, 4, 26]
        let counts = observed.filter { types.contains($0.key) }
        return counts.count == types.count ? counts : nil
    }
    var witnessHealth: DriverObject {
        let assist = providers.assistive().json
        guard let proof = providers.witness?.proof() else { return ["state": "fixture", "inputSource": "hid state", "assistive": assist] }
        return ["state": proof.up ? "listening" : "input source unknown", "reason": proof.reason,
            "sequence": proof.sequence, "maxLagMs": proof.maxLag * 1000, "inputSource": "hid state", "assistive": assist]
    }
}

extension DriverCore {
    func personWatch(_ request: DriverRequest, window: DriverObject) throws -> DriverPersonWatch {
        if request.personWatch == nil {
            guard request.personToken == nil || request.personToken is String else { throw DriverFault("INVALID_PARAMS", site: .personInvalidParams) }
            // checkActionProcess covers PID and start. Corroborate the bundle
            // from that process without querying the window again.
            if request.isAction, request.personToken == nil, let pid = driverInteger(window["pid"]),
               let process = pid_t(exactly: pid), window["bundleId"] is String {
                try requireSameBundle(["bundleId": inventory.processBundle(process) as Any], window)
            }
            request.personWatch = try person.begin(window: window, token: request.personToken as? String,
                requestHistory: request.gatePersonHistory, start: request.personStart)
        }
        return request.personWatch!
    }
    func checkPersonBeforeInput(_ request: DriverRequest, window: (() throws -> DriverObject)? = nil,
                                checkedBound: DriverBoundWindow? = nil) throws {
        if request.inputRelease?.unitActive == true && request.inputRelease?.isYielding != true { try request.check(); return }
        request.personUnitRetry = { [weak self, weak request] in
            guard let self = self, let request = request else { throw DriverFault("USER_STOPPED", site: .personUserStopped) }
            if request.inputRelease?.isYielding == true { request.personWatch?.touch() }
            try self.checkPersonBeforeInput(request, window: window)
        }
        request.personUnitCheck = { [weak self, weak request] in
            guard let self = self, let request = request else { throw DriverFault("USER_STOPPED", site: .personUserStopped2) }
            // AX effects and held state are sampled outside the release lock.
            // The final latch then checks that this boundary sample is fresh.
            try self.checkPerson(request, waitBeforeAdmission: true, inputWindow: window)
        }
        request.personInputChecked = true
        // A binding supplied by the caller covers this check only. Unit
        // admission and any person retry must acquire their own binding.
        try checkPerson(request, waitBeforeAdmission: true, inputWindow: window, checkedBound: checkedBound)
        request.personWatch?.monitor(global: false) { request.inputRelease?.yieldForPerson() }
        if let watch = request.personWatch { request.inputRelease?.setWitnessPostCheck { [weak watch] in try watch?.checkLockedLatch() } }
    }
    func checkPerson(_ request: DriverRequest, waitBeforeAdmission: Bool = false,
                     inputWindow: (() throws -> DriverObject)? = nil, checkedBound: DriverBoundWindow? = nil) throws {
        return try DriverGuardPhases.measure("person") {
        try request.check()
        let phase = DriverGuardPhases.current?.isClickWitness == true ? "session" : "securePreflight"
        _ = try DriverGuardPhases.measure(phase) { try session.checkBeforeDesktop(allowLocked: request.allowLocked) }
        guard !request.personResuming, request.inputRelease?.unitActive != true || request.inputRelease?.isYielding == true else { return }
        let bound = try checkedBound ?? boundWindow(request.params, request: request)
        let window = try inputWindow?() ?? bound.window
        let watch = try personWatch(request, window: window)
        guard try watch.check(quietSeconds: 0.5, beginInput: true) != nil || request.gatePersonHistory?.verdict == .pointerPause || request.inputRelease?.isYielding == true else { return }
        try watch.checkLatch()
        request.inputRelease?.preparePersonWait()
        request.focusBeliefActive = false
        try request.beginClipboardPause()
        request.personResuming = true
        defer { request.personResuming = false }
        request.actionEvent?.prepare(window: window)
        var accounted = person.now()
        defer { request.waitedForPersonMs += max(0, (person.now() - accounted) * 1000) }
        request.personPauseCount += 1
        _ = try watch.waitForQuiet(remaining: { request.personWaitRemaining }, checkpoint: {
                try request.check()
                try self.session.checkBeforeDesktop(allowLocked: request.allowLocked)
                try self.checkActionProcess(bound, request: request)
            }, waiting: { cap in
                request.personWaitCapMs = Int(cap); request.beginPersonWait(); request.actionEvent?.waitingForPerson()
            }, scroll: { "" }, application: window["app"] as? String ?? "the app")
        let quiet = watch.proveGateQuiet()
        if request.gatePersonHistory?.verdict == .pointerPause, quiet == nil {
            try watch.checkLatch(activeOnly: false)
        }
        try checkActionProcess(bound, request: request)
        try request.rebaseClipboardAfterPause()
        try request.check()
        let interrupted = try watch.check() != nil
        var resumedHistory = true
        if !interrupted, let quiet, let history = request.gatePersonHistory {
            resumedHistory = history.resume(quiet)
        }
        if interrupted || !resumedHistory {
            try watch.checkLatch()
            request.waitedForPersonMs += max(0, (person.now() - accounted) * 1000)
            accounted = person.now()
            request.personResuming = false
            try checkPerson(request, waitBeforeAdmission: true, inputWindow: inputWindow)
            accounted = person.now()
            return
        }
        try request.inputRelease?.resumePerson()
        // The person may have gone to another window of the app. The rest of this input is still for the one it began in.
        request.personResuming = false
        try request.aimAgain?()
        }
    }
}
// What the post check compares. The switch over it is exhaustive, so a missing
// reader, a missing baseline or a read that returns nothing cannot pass a post
// by default: each is unreadable, which stops the post. Only a watch with
// neither a reader nor a baseline (a fixture without the HID state) has nothing
// to compare.
enum DriverPostCounters {
    case notUsed
    case unreadable
    case read(base: [UInt32: UInt64], current: [UInt32: UInt64])
    static func of(base: [UInt32: UInt64]?, reader: (() -> [UInt32: UInt64]?)?) -> DriverPostCounters {
        if base == nil && reader == nil { return .notUsed }
        guard let base = base, let current = reader?() else { return .unreadable }
        return .read(base: base, current: current)
    }
}
// What a person stop or pause rests on. Types, held, tap, strict cause and
// scope only; never a key code, character or position.
struct DriverPersonEvidence {
    var types: [UInt32] = []
    var held = false
    var tap = false
    var strict: String? = nil
    var reset = false
    var at = -Double.infinity
    var effect = 0
    var person: Bool { !types.isEmpty || held || tap }
    // strict: 0 off, 1 VoiceOver, 2 Switch Control, 3 speech, 4 to 6 the same
    // flag unreadable. effect: 0 none, 1 target change, 2 scroll. Scope: 0
    // target, 1 another app, 2 unknown.
    static func strictCode(_ cause: String?) -> Int {
        ["voiceover": 1, "switch-control": 2, "speech": 3, "voiceover-unknown": 4,
         "switch-control-unknown": 5, "speech-unknown": 6][cause ?? ""] ?? 0
    }
    func json(pid: Int, sample: DriverPersonSample) -> DriverObject {
        let scope = { (value: Int?) in value.map { $0 == pid ? 0 : 1 } ?? 2 }
        return ["event": "person-evidence", "version": 1, "types": types, "held": held ? 1 : 0, "tap": tap ? 1 : 0,
            "reset": reset ? 1 : 0, "strict": Self.strictCode(strict), "effect": effect,
            "front": scope(sample.frontmostPID), "pointer": scope(sample.pointerPID)]
    }
}
// Subscribe only to the Escape element on keyboards, never keyboard reports.
// No permission request, event suppression, typed content or event storage.
private final class DriverEscapeSource {
    private final class Callback {
        let stop: () -> Void
        init(_ stop: @escaping () -> Void) { self.stop = stop }
    }
    private var manager: IOHIDManager?
    func install(_ stop: @escaping () -> Void) {
        guard manager == nil, CGPreflightListenEventAccess(),
              IOHIDCheckAccess(kIOHIDRequestTypeListenEvent) == kIOHIDAccessTypeGranted else { return }
        let hid = IOHIDManagerCreate(kCFAllocatorDefault, 0)
        IOHIDManagerSetDeviceMatching(hid, ["DeviceUsagePage": 1, "DeviceUsage": 6] as CFDictionary)
        IOHIDManagerSetInputValueMatching(hid, ["UsagePage": 7, "Usage": 41] as CFDictionary)
        let callback = Callback(stop)
        IOHIDManagerRegisterInputValueCallback(hid, { context, status, _, value in
            guard status == kIOReturnSuccess, let context else { return }
            let element = IOHIDValueGetElement(value)
            guard IOHIDElementGetUsagePage(element) == 7, IOHIDElementGetUsage(element) == 41,
                  IOHIDValueGetIntegerValue(value) != 0 else { return }
            Unmanaged<Callback>.fromOpaque(context).takeUnretainedValue().stop()
        }, Unmanaged.passUnretained(callback).toOpaque())
        guard IOHIDManagerOpen(hid, 0) == kIOReturnSuccess else { IOHIDManagerClose(hid, 0); return }
        IOHIDManagerSetDispatchQueue(hid, DispatchQueue(label: "sleight.driver.escape", qos: .userInteractive))
        IOHIDManagerSetCancelHandler(hid) { withExtendedLifetime(callback) {} }
        IOHIDManagerActivate(hid)
        manager = hid
    }
    deinit {
        if let manager { IOHIDManagerCancel(manager); IOHIDManagerClose(manager, 0) }
    }
}
// A listen-only tap cannot reconstruct individual holds without key codes.
// Cache only an empty scan, scoped to one uninterrupted tap sequence. Even
// a missed callback must pass the independent HID down/flags counters.
private final class DriverHeldCache {
    let witness: DriverInputWitness?
    init(witness: DriverInputWitness?) { self.witness = witness }
    private let lock = NSLock()
    private var empty: (DriverGatePersonHistory.TapCheckpoint, [UInt32: UInt64])?
    static let edges = DriverHIDOnsets.keyTypes + DriverHIDOnsets.downTypes

    func matches(_ tap: DriverGatePersonHistory.TapCheckpoint?, _ counts: [UInt32: UInt64]) -> Bool {
        guard let tap, tap.up else { return false }
        return lock.withLock { empty?.0 == tap && empty?.1 == counts }
    }

    func scanned(_ tap: DriverGatePersonHistory.TapCheckpoint?, _ before: [UInt32: UInt64],
                 _ after: [UInt32: UInt64], clear: Bool) {
        lock.withLock {
            if clear, let tap, tap.up, Self.edges.allSatisfy({ before[$0] != nil && before[$0] == after[$0] }) {
                empty = (tap, before)
            } else { empty = nil }
        }
    }
}

struct DriverPersonProviders {
    var sample: () throws -> DriverPersonSample
    var markOnset: (() -> DriverPersonSample)? = nil
    var now: () -> Double = { ProcessInfo.processInfo.systemUptime }
    var wait: (Double) -> Void = { Thread.sleep(forTimeInterval: $0) }
    var heldModifiers: () -> UInt64 = { 0 }
    var escapeHeld: () -> Bool = { false }
    var installEscape: ((@escaping () -> Void) -> Void)? = nil
    var stopForEscape: (() -> Void)? = nil
    var inputSequence: () -> UInt64 = { 0 }
    var witness: DriverInputWitness? = nil
    // Fixtures inject the HID state, scope and assistive state here. A nil
    // counter provider keeps a sample's own counters (none for older fixtures).
    var hidCounters: (() -> [UInt32: UInt64]?)? = nil
    var requestHIDCounters: (() -> [UInt32: UInt64]?)? = nil
    var hidAges: (() -> [UInt32: Double]?)? = nil
    var fallbackAge: (() -> Double?)? = nil
    // nil keeps the sample's own scope. A lookup that returns nil is unknown scope.
    var frontmost: (() -> Int?)? = nil
    var pointerOwner: (() -> Int?)? = nil
    // The app under a given point now. nil (or a nil answer) is unknown.
    var pointerOwnerAt: ((CGPoint) -> Int?)? = nil
    var assistive: () -> DriverAssistiveState = { .off }
    var activatedSince: (Int, Double) -> Bool = { _, _ in false }
    var hidPosts: DriverHIDPosts = .shared
    // Caps Lock is a toggle. Physical modifiers are checked separately too.
    static func heldKeys(_ down: (CGKeyCode) -> Bool) -> Bool {
        (0..<128).contains { $0 != 57 && down(CGKeyCode($0)) }
    }
    func targetSample(_ pid: Int, previous: DriverPersonSample? = nil) throws -> DriverPersonSample {
        var current = try sample()
        // A cache hit already drained this tap for this sample.
        if current.witness == nil { current.witness = witness?.proof() }
        current.fallbackAge = fallbackAge?()
        if current.counters == nil, let read = hidCounters { current.counters = read() }
        if current.ages == nil, let read = hidAges { current.ages = read() }
        if current.assistive == nil { current.assistive = assistive() }
        return current
    }
    func resolveScope(_ sample: inout DriverPersonSample) {
        guard !sample.scopeResolved else { return }
        if let front = frontmost { sample.frontmostPID = front() }
        if let owner = pointerOwner { sample.pointerPID = owner() }
        sample.scopeResolved = true
    }
    func keyScope(_ sample: DriverPersonSample, pid: Int, since: Double) -> Bool {
        sample.frontmostPID == nil || sample.frontmostPID == pid || activatedSince(pid, since)
    }
    func pointerScope(_ sample: DriverPersonSample, pid: Int) -> Bool {
        sample.pointerPID == nil || sample.pointerPID == pid
    }
    // A sample carries its scope when it was looked up or when no lookup exists
    // (a fixture's own scope).
    func frontKnown(_ sample: DriverPersonSample) -> Bool { sample.scopeResolved || frontmost == nil }
    // The app under the pointer at a sample's read: its own scope when known,
    // else the owner of its recorded location now. nil is unknown.
    func pointerAtRead(_ sample: DriverPersonSample) -> Int? {
        if sample.scopeResolved || pointerOwner == nil { return sample.pointerPID }
        guard let point = sample.pointerLocation, let owner = pointerOwnerAt else { return nil }
        return owner(point)
    }
    // An ages reader that returned nothing: the first look cannot date input.
    func agesUnreadable(_ sample: DriverPersonSample) -> Bool { sample.ages == nil && hidAges != nil }
    // The last in-scope onset by per-type age, excluding Glide's own HID posts.
    func lastScopedAge(_ sample: inout DriverPersonSample, pid: Int, under: Double = .infinity) -> Double {
        let fallback = sample.fallbackAge.map { sample.at - $0 } ?? -Double.infinity
        guard let ages = sample.ages else { return fallback }
        let recent = DriverHIDOnsets.all.filter { type in
            guard let age = ages[type], age.isFinite, age >= 0, age < under else { return false }
            return !hidPosts.explains(type, eventAt: sample.at - age)
        }
        guard !recent.isEmpty else { return fallback }
        resolveScope(&sample)
        var last = fallback
        for type in recent {
            let inScope = DriverHIDOnsets.keyTypes.contains(type) ? keyScope(sample, pid: pid, since: sample.at - ages[type]!) :
                pointerScope(sample, pid: pid)
            if inScope { last = max(last, sample.at - ages[type]!) }
        }
        return last
    }
    static func pointerPID(rows: [DriverObject], point: CGPoint) -> Int? {
        // Keep the front-to-back match without allocating or scanning all the
        // layer-zero rows before checking the first possible pointer owner.
        rows.first { row in
            guard driverInteger(row[kCGWindowLayer as String]) == 0,
                  let rect = row[kCGWindowBounds as String] as? DriverObject,
                  let bounds = CGRect(dictionaryRepresentation: rect as CFDictionary) else { return false }
            return bounds.contains(point)
        }.flatMap { driverInteger($0[kCGWindowOwnerPID as String]) }
    }
    static func frontmostPID(isMainThread: Bool = Thread.isMainThread,
                             enqueue: (@escaping () -> Void) -> Void = { DispatchQueue.main.async(execute: $0) },
                             read: @escaping () -> Int? = { NSWorkspace.shared.frontmostApplication.map { Int($0.processIdentifier) } }) throws -> Int? {
        let value = DriverFrontmostRead()
        if isMainThread { value.finish(read); return try value.take(true) }
        enqueue { value.finish(read) }
        return try value.take(value.ready.wait(timeout: .now() + 0.05) == .success)
    }
    static func pointerOwner(at given: CGPoint? = nil) -> Int? {
        guard let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [DriverObject],
              let point = given ?? CGEvent(source: nil)?.location else { return nil }
        return pointerPID(rows: rows, point: point)
    }
    static var system: DriverPersonProviders {
        let cache = DriverHeldCache(witness: DriverInputWitness.listening())
        let fallback = DriverInputAge(witness: cache.witness)
        var providers = DriverPersonProviders(sample: {
            _ = DriverActivationHistory.shared
            let tap = cache.witness?.gateCheckpoint()
            let edges = tap?.up == true ? DriverHIDOnsets.counters(types: DriverHeldCache.edges) : [:]
            let modifiers = CGEventSource.flagsState(.hidSystemState).rawValue & 0x9e0000 != 0
            func capture(keyboard: Bool, buttons: Bool) -> DriverPersonSample {
                let at = ProcessInfo.processInfo.systemUptime
                let counters = DriverHIDOnsets.counters(), ages = DriverHIDOnsets.ages()
                // The watch applies target scope to this global quiet age.
                let quiet = DriverHIDOnsets.all.compactMap { ages[$0] }.filter { $0.isFinite && $0 >= 0 }.min() ?? 3600
                var sample = DriverPersonSample(at: at, quietAge: quiet, frontmostPID: nil, pointerPID: nil,
                    held: keyboard || buttons, keyboardHeld: keyboard, pointerHeld: buttons, counters: counters, ages: ages)
                sample.pointerLocation = CGEvent(source: nil)?.location
                return sample
            }
            // Drain after sampling, as in targetSample. Never hold the cache
            // lock across the drain. An event or loss invalidates the hit.
            if !modifiers, cache.matches(tap, edges), let witness = cache.witness {
                var quiet = capture(keyboard: false, buttons: false)
                let proof = witness.proof()
                if proof.gateCheckpoint == tap, edges == DriverHIDOnsets.counters(types: DriverHeldCache.edges),
                   witness.gateCheckpoint() == tap, proof.fresh(ProcessInfo.processInfo.systemUptime) {
                    quiet.witness = proof
                    return quiet
                }
            }
            let keyboard = modifiers || heldKeys { CGEventSource.keyState(.hidSystemState, key: $0) }
            let buttons = (0..<32).contains { CGEventSource.buttonState(.hidSystemState, button: CGMouseButton(rawValue: UInt32($0))!) }
            let sample = capture(keyboard: keyboard, buttons: buttons)
            cache.scanned(tap, edges, sample.counters ?? [:], clear: !sample.held && cache.witness?.gateCheckpoint() == tap)
            return sample
        }, heldModifiers: { CGEventSource.flagsState(.hidSystemState).rawValue }, inputSequence: {
            DriverHIDSweep.shared.sweep(DriverHIDOnsets.counters(), at: ProcessInfo.processInfo.systemUptime,
                fallbackAge: fallback.age(), ages: { DriverHIDOnsets.ages() }, scope: { ((try? frontmostPID()), pointerOwner()) })
            return DriverPersonTouches.shared.epoch
        }, witness: cache.witness)
        providers.markOnset = {
            let at = ProcessInfo.processInfo.systemUptime
            let counters = DriverHIDOnsets.counters()
            let point = CGEvent(source: nil)?.location
            let pointer = point == nil ? nil : pointerOwner(at: point)
            let front = try? frontmostPID()
            let after = DriverHIDOnsets.counters()
            // Scope crossed by an edge is unknown. Never re-resolve the
            // point after policy, when a different app might cover it.
            let stableKey = DriverHIDOnsets.keyTypes.allSatisfy { counters[$0] == after[$0] }
            let stablePointer = DriverHIDOnsets.pointerTypes.allSatisfy { counters[$0] == after[$0] }
            return DriverPersonSample(at: at, quietAge: 0, frontmostPID: stableKey ? front : nil,
                pointerPID: stablePointer ? pointer : nil, counters: counters, scopeResolved: true)
        }
        // The post check reads the counters itself, under its own lock only.
        providers.hidCounters = { DriverHIDOnsets.counters() }
        providers.escapeHeld = { CGEventSource.keyState(.hidSystemState, key: 53) }
        providers.installEscape = DriverEscapeSource().install
        providers.requestHIDCounters = { DriverHIDOnsets.counters(types: DriverHIDOnsets.all + [11, 2, 4, 26]) }
        providers.hidAges = { DriverHIDOnsets.ages() }
        providers.fallbackAge = fallback.age
        providers.frontmost = { try? frontmostPID() }
        providers.pointerOwner = { pointerOwner() }
        providers.pointerOwnerAt = { pointerOwner(at: $0) }
        // Start observing the assistive flags now, on the constructing thread.
        _ = DriverAssistive.shared
        providers.assistive = { DriverAssistive.shared.state() }
        providers.activatedSince = { DriverActivationHistory.shared.activated($0, since: $1) }
        return providers
    }
    // A fixture may never fall through to a live sampler.
    static var fixture: DriverPersonProviders {
        DriverPersonProviders(sample: { DriverPersonSample(at: ProcessInfo.processInfo.systemUptime,
            quietAge: 10, frontmostPID: Int(getpid()), pointerPID: nil) })
    }
}
extension DriverPersonWatch {
    private func configureBaseline(_ original: DriverPersonSample, fresh: Bool) {
        var sample = original
        let assist = sample.assistive ?? .off
        // A fresh first sample is this instant, so its scope is looked up now:
        // the first check judges onsets against where the interval began.
        if fresh || sample.held || assist.active { providers.resolveScope(&sample) }
        strict = assist.active && (sample.frontmostPID == nil || sample.frontmostPID == pid)
        strictCause = strict ? assist.cause : nil
        // The call's first sample: per-type ages in scope, and an up tap's
        // events. Touches add only strict-mode evidence (an activation or a
        // change), which has no hardware record.
        lastRelevant = providers.lastScopedAge(&sample, pid: pid, under: 0.5)
        if let proof = sample.witness, proof.up {
            lastRelevant = max(lastRelevant, proof.events.filter { $0.involves(pid, before: sample, after: sample) }.map { $0.at }.max() ?? -Double.infinity)
        }
        if strict { lastRelevant = max(lastRelevant, DriverPersonTouches.shared.last(pid)) }
        if sample.heldIn(pid, ownButton: providers.hidPosts.buttonInFlight) { lastRelevant = sample.at; heldNow = true }
        // A drag that began before this call: its button is held over the target.
        if sample.pointerHeld == true && !providers.hidPosts.buttonInFlight && providers.pointerScope(sample, pid: pid) { buttonDownInTarget = true }
        // A key held with the target frontmost stays the target's after Cmd-Tab.
        if sample.keyboardHeld == true && (sample.frontmostPID == nil || sample.frontmostPID == pid) { keyDownInTarget = true }
        previous = sample
        if providers.frontKnown(sample) { seenFront = sample.frontmostPID; seenFrontAt = sample.at }
        if fresh && sample.at - lastRelevant < 0.5 { stopped = "person-active"; postClosed = true }
        // Counters or ages that a reader could not read count as unknown input
        // for 0.5 s from now. A first good counter read restarts the 0.5 s.
        if sample.counters == nil && providers.hidCounters != nil || providers.agesUnreadable(sample) {
            unknown = true; stopped = "input-source-unknown"; postClosed = true
            lastRelevant = max(lastRelevant, providers.now())
        }
        postBaseline = sample.counters
    }
    func setGlobalWitness() { lock.lock(); global = true; lock.unlock() }
    func proveGateQuiet() -> DriverGatePersonHistory.QuietSample? {
        lock.withLock { requestHistory?.proveQuiet(at: providers.now(), held: heldNow) }
    }
    func monitor(global: Bool = false, revoke: @escaping () -> Void) {
        lock.lock(); defer { lock.unlock() }
        guard timer == nil else { return }
        self.global = global
        if let route = route { DriverOwnPosts.shared.observe(Int32(pid)) { [weak route] at in route?.posted(at: at) } }
        let latch = DriverWitnessLatch(sample: previous, pid: pid, global: global,
            now: providers.now, release: revoke)
        self.latch = latch
        postLock.lock(); postWitness = latch; postLock.unlock()
        observer = providers.witness?.observe { [weak self] event, loss in
            if let self, let history = self.requestHistory {
                if loss != nil && history.requiresTap {
                    history.observe(.uncertain, at: self.providers.now())
                    revoke()
                    self.proofTrace.callback(loss: true, sequence: event?.sequence)
                }
                if let event, latch.relevant(event) {
                    history.observeTap(DriverWitnessEvent.keyboardType(event.type) ? .keyboard : .pointer,
                        sequence: event.sequence, at: event.at)
                    self.proofTrace.callback(loss: false, sequence: event.sequence)
                }
            }
            latch.receive(event, loss: loss)
            if let event = event, latch.relevant(event) { self?.route?.echo(at: event.at) }
        }
        let tick = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .userInitiated))
        // HID counters and held state are polled every 10 ms during an action.
        tick.schedule(deadline: .now(), repeating: .milliseconds(10), leeway: .milliseconds(1))
        tick.setEventHandler { [weak self] in
            guard let self = self else { return }
            do { if try self.check() != nil { revoke() } }
            catch let fault as DriverFault where fault.code == "USER_STOPPED" { revoke() }
            catch { self.touch(unknown: true); revoke() }
        }
        timer = tick; tick.resume()
    }
    func finish() {
        lock.lock(); timer?.cancel(); timer = nil
        if let observer = observer { providers.witness?.removeObserver(observer) }; observer = nil
        latch = nil
        postLock.lock(); postWitness = nil; postLock.unlock()
        route?.finish(); DriverOwnPosts.shared.observe(Int32(pid), nil); lock.unlock()
    }
    func touch(unknown: Bool = false, strictEffect: Bool = false) {
        lock.lock(); defer { lock.unlock() }
        self.unknown = self.unknown || unknown
        stopped = unknown ? "input-source-unknown" : "person-active"
        closePostLatch(true)
        lastRelevant = max(lastRelevant, providers.now())
        if unknown || strictEffect { requestHistory?.observe(.uncertain, at: lastRelevant) }
    }
    func waitForQuiet(remaining: () -> Double, checkpoint: () throws -> Void,
                      waiting indicator: (Double) -> Void, scroll: () throws -> String = { "" }, application: String = "the app") throws -> Double {
        let began = providers.now(), cap = max(0, remaining() - 0.05)
        lock.lock(); waiting = true; let strictAtStart = strict; lock.unlock()
        defer { lock.lock(); waiting = false; lock.unlock() }
        // A scroll position change is a person only in strict mode, and only
        // there does it lengthen a pause.
        var scrollValue = strictAtStart ? try scroll() : "", scrollAt = strictAtStart ? began : -Double.infinity, shown = false
        while true {
            // Check Stop and session Pause before any wait, at most 20 ms apart.
            try checkpoint()
            let at = providers.now()
            // Protection 2 (D157): a person still busy when the call's budget runs out is a plain pause the next call
            // continues from, as before strip1a, not an unhealthy deadline that restarts the helper. The pause leaves
            // half a second for its reply and cleanup.
            guard at - began < max(0, cap - 0.45) else {
                var status = DriverPersonPause("Still paused, the person is using \(application). This action was not sent. Call again to continue.")
                status.disposition = ["delivery": "not-sent", "retry": "read-first", "personPaused": true]
                throw status
            }
            guard remaining() > 0.05 else {
                throw DriverFault("DEADLINE_EXCEEDED", site: .personWaitDeadline)
            }
            if !shown && at - began >= 0.250 { indicator(cap * 1000); shown = true }
            _ = try check()
            if strictMode {
                let value = try scroll()
                if value != scrollValue {
                    if scrollAt.isFinite { touch(strictEffect: true); traceEffect(2) }
                    scrollValue = value; scrollAt = at
                }
            }
            lock.lock()
            let unheld = !heldNow
            let quiet = at - lastRelevant >= 0.5 && unheld && (!scrollAt.isFinite || at - scrollAt >= 0.5)
            if quiet {
                stopped = nil; traced = false; epoch &+= 1; latch?.reopen(previous); closePostLatch(false); lock.unlock()
                return max(0, providers.now() - began) * 1000
            }
            lock.unlock()
            providers.wait(min(0.020, max(0, cap - (providers.now() - began))))
        }
    }
}
extension DriverPerson {
    // Evidence since the read. A missing epoch counts as evidence (fail
    // closed). A tap that is down or was never up adds nothing.
    func textInputSince(_ epoch: (person: UInt64, tap: UInt64?)?, pid: Int? = nil, drain: Bool) -> Bool? {
        // No epoch (a pruned or missing keyboard baseline) is unknown, which counts.
        guard let epoch = epoch else { return true }
        if inputSequence() != epoch.person { return true }
        guard let tap = epoch.tap, let witness = providers.witness else { return false }
        // Tap events count only in scope: a key in another app is not evidence.
        if let pid = pid, pid > 0 {
            if drain { _ = witness.proof() }
            return witness.textInputAffects(pid, after: tap)
        }
        return witness.textInputSince(tap, drain: drain) == true
    }
    func textInputAffects(_ pid: Int, after checkpoint: UInt64?) -> Bool {
        guard let checkpoint = checkpoint else { return false }
        return providers.witness?.textInputAffects(pid, after: checkpoint) == true
    }
    func browserWindowEpoch() -> UInt64? { inputSequence() }
    func frontmostPID() -> Int? {
        if let frontmost = providers.frontmost { return frontmost() }
        return (try? providers.sample())?.frontmostPID
    }

    func inputContext(_ pid: Int) -> (frontmost: Int?, strictReason: String?) {
        let assist = providers.assistive(), frontmost = frontmostPID()
        return (frontmost, frontmost == nil || frontmost == pid ? assist.cause : nil)
    }

    // Strict mode for pid now: an assistive technology or named speech input is
    // active and the target is frontmost (an unknown frontmost counts).
    func strictMode(_ pid: Int) -> (on: Bool, cause: String?) {
        let assist = providers.assistive()
        guard assist.active else { return (false, nil) }
        var sample = DriverPersonSample(at: providers.now(), quietAge: 0, frontmostPID: nil, pointerPID: nil)
        if providers.frontmost == nil { sample.frontmostPID = (try? providers.sample())?.frontmostPID }
        providers.resolveScope(&sample)
        let on = sample.frontmostPID == nil || sample.frontmostPID == pid
        return (on, on ? assist.cause : nil)
    }
    // The same evidence as the watch's first sample: in-scope ages, an up tap's
    // events, and touches only in strict mode.
    private func quiet(_ sample: inout DriverPersonSample, pid: Int) -> Double {
        let assist = sample.assistive ?? .off
        if sample.held || assist.active { providers.resolveScope(&sample) }
        // Ages a reader could not read cannot show quiet.
        if sample.heldIn(pid, ownButton: providers.hidPosts.buttonInFlight) || providers.agesUnreadable(sample) { return 0 }
        var last = providers.lastScopedAge(&sample, pid: pid)
        if assist.active && (sample.frontmostPID == nil || sample.frontmostPID == pid) {
            last = max(last, DriverPersonTouches.shared.last(pid))
        }
        if let proof = sample.witness, proof.fresh(providers.now()) {
            last = max(last, proof.events.filter { $0.involves(pid, before: sample, after: sample) }.map { $0.at }.max() ?? -Double.infinity)
        }
        // Finite without a tap: with no scoped onset on record, report the cap.
        return last.isFinite ? min(3600, max(0, sample.at - last)) : 3600
    }
    func quietAge(window: DriverObject) throws -> Double {
        let (_, pid) = try binding(window)
        var sample = try providers.targetSample(pid)
        return quiet(&sample, pid: pid)
    }
    func escapeQuietAge(window: DriverObject) throws -> Double? {
        let (_, pid) = try binding(window)
        var sample = try providers.targetSample(pid)
        providers.resolveScope(&sample)
        let quietSeconds = quiet(&sample, pid: pid)
        return escapeQuiet(sample, quietSeconds: quietSeconds)
    }
    // Automatic Escape needs continuous coverage since the result. HID ages
    // alone can admit ordinary actions but cannot prove that interval.
    private func escapeQuiet(_ sample: DriverPersonSample, quietSeconds: Double) -> Double? {
        guard let proof = sample.witness, proof.fresh(providers.now()) else { return nil }
        return min(quietSeconds, max(0, sample.at - proof.startedAt))
    }
    private func issuedState(window: DriverObject, key: String, pid: Int, sample: inout DriverPersonSample) throws -> DriverObject {
        // The token's sample keeps its scope: the action's first check judges
        // onsets since this read against where they began.
        providers.resolveScope(&sample)
        let previous = latest[key]
        var fixed = providers
        var captured = sample
        captured.witness = nil // The reporting watch still takes its own proof.
        fixed.sample = { captured }; fixed.hidCounters = nil; fixed.hidAges = nil
        // A personState poll reports; the action's own watch traces its evidence.
        let watch = DriverPersonWatch(sample: previous ?? sample, pid: pid, providers: fixed, fresh: previous == nil)
        watch.silence()
        let detected = try watch.check()
        let quietSeconds = quiet(&sample, pid: pid)
        let targetActive = quietSeconds < 0.5
        let unknown = watch.inputUnknown || providers.agesUnreadable(sample)
        let reason = detected ?? (targetActive ? "person-active" : nil)
        let token = UUID().uuidString
        tokens[token] = Token(binding: key, sample: sample, reason: reason); order.append(token); latest[key] = sample
        if order.count > 64 { tokens.removeValue(forKey: order.removeFirst()) }
        if latest.count > 64 { latest = [key: sample] }
        return ["window": window, "personTookOver": reason != nil && !unknown, "reason": unknown ? "input-source-unknown" : reason ?? "quiet", "token": token,
            "targetActive": targetActive || unknown, "quietSeconds": quietSeconds, "touchEpoch": inputSequence(),
            "escapeQuietSeconds": escapeQuiet(sample, quietSeconds: quietSeconds).map { $0 as Any } ?? NSNull(),
            "inputSource": unknown ? "input source unknown" : "hid state", "strictMode": watch.strictMode]
    }
}
extension DriverCore {
}

// These codes report the hardware witness. A strict-mode effect may stop the
// turn as person input without a tap or HID witness.
enum DriverTextInputSource: Int {
    case quiet = 0, tap = 1, hid = 2, unknown = 3
    var witnessed: Bool { self == .tap || self == .hid }
}
extension DriverPerson {
    func textStopSource(_ epoch: (person: UInt64, tap: UInt64?)?, pid: Int, drain: Bool) -> DriverTextInputSource {
        guard let epoch = epoch, pid > 0 else { return .unknown }
        let sequence = inputSequence()
        if sequence != epoch.person, DriverPersonTouches.shared.hardwareSince(epoch.person, pid: pid) { return .hid }
        if let witness = providers.witness {
            guard let checkpoint = epoch.tap else { return .unknown }
            let source = witness.textStopSource(pid, after: checkpoint, drain: drain)
            if source != .quiet { return source }
        }
        return sequence == epoch.person ? .quiet : .unknown
    }

    // A recorded unowned tap event is evidence even when its source or target scope is unknown.
    func textTapObserved(since checkpoint: UInt64?) -> Bool {
        checkpoint.flatMap { providers.witness?.textInputSince($0, drain: false) } == true
    }
}

extension DriverPerson {
    // D32 and D40 sample against the key's original admission token so a
    // new baseline after the effect cannot hide an intervening person event.
    func withQuietKeyWitness(window: DriverObject, witness: DriverObject, request: DriverRequest,
                             observe: () throws -> DriverObject) throws -> DriverObject {
        guard Set(witness.keys) == ["token", "touchEpoch"],
              let token = witness["token"] as? String, !token.isEmpty, token.utf8.count <= 128,
              let epoch = driverInteger(witness["touchEpoch"]).flatMap(UInt64.init(exactly:)) else {
            throw request.invalidParams("params")
        }
        let (key, pid) = try binding(window)
        guard let baseline = tokens[token], baseline.binding == key, baseline.reason == nil, baseline.sample.valid, baseline.sample.assistive?.active != true,
              (0...2.5).contains(providers.now() - baseline.sample.at) else { throw DriverFault("PERSON_TOOK_OVER", site: .personPersonTookOver4) }
        let watch = DriverPersonWatch(sample: baseline.sample, pid: pid, providers: providers, fresh: false)
        defer { watch.finish() }
        func check() throws {
            try request.check()
            if let tap = providers.witness {
                guard let prior = baseline.sample.witness, prior.up,
                      tap.textInputSince(prior.sequence, drain: true) == false else { throw DriverFault("PERSON_TOOK_OVER", site: .personPersonTookOver5) }
            }
            guard try watch.check() == nil, !watch.inputUnknown, !watch.strictMode,
                  inputSequence() == epoch else { throw DriverFault("PERSON_TOOK_OVER", site: .personPersonTookOver6) }
        }
        try check()
        let result = try observe()
        try check()
        return result
    }

}

// Private, bounded summary of a request's decisive proof (latest for quiet
// requests). No event objects, counter keys, sample values or window identity
// survive sampling. Never acquire the watch lock from the writer or callback.
final class DriverPersonProofTrace {
    // The launcher passes this private bit only when the parent has SLEIGHT_TRACE.
    static let enabled = ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_REPEAT_TRACE"] == "1"
    enum Cause: Int { case quiet, drainTimeout, elapsedOnly, staleProof, realEvent, sequenceGap }
    enum Stage: Int { case admission, beforeEffect, afterEffect, publication, callback }
    private struct Sample {
        var timing = DriverProofTiming()
        var cause = Cause.quiet
        var stage = Stage.admission
        var generationChanged = -1, eventDelta = -1, hidDelta = -1
    }
    private let lock = NSLock()
    private var latest = Sample()
    private var terminal = false
    private var publishing = false
    func beginPublication() { lock.withLock { publishing = true } }
    private var callbackSequence: UInt64?
    private var callbackLoss = false

    func callback(loss: Bool, sequence: UInt64?) {
        lock.withLock {
            guard !terminal else { return }
            callbackLoss = callbackLoss || loss
            if let sequence { callbackSequence = max(sequence, callbackSequence ?? 0) }
        }
    }

    private static func delta(_ end: UInt64, _ start: UInt64) -> Int {
        end >= start ? Int(min(end - start, 9_007_199_254_740_991)) : -1
    }
    static func hidDelta(_ first: [UInt32: UInt64]?, _ current: [UInt32: UInt64]?) -> Int {
        guard let first, let current, !first.isEmpty else { return -1 }
        var count = 0
        for (type, start) in first {
            guard let end = current[type], end >= start else { return -1 }
            count = min(count + delta(end, start), 9_007_199_254_740_991)
        }
        return count
    }

    func postRefusal(delta: Int) {
        lock.withLock {
            guard !terminal else { return }
            latest.cause = delta > 0 ? .realEvent : .staleProof
            latest.hidDelta = delta >= 0 && latest.hidDelta >= 0 ? min(latest.hidDelta + delta, 9_007_199_254_740_991) : delta
            latest.stage = .beforeEffect
        }
    }

    func sample(_ history: DriverGatePersonHistory, proof: DriverWitnessProof?, cursor: UInt64?, now: Double,
                counters: [UInt32: UInt64]?, person: Bool) {
        let verdict = history.verdict
        var row = Sample()
        row.stage = history.effectWasStarted ? .afterEffect : .beforeEffect
        row.hidDelta = Self.hidDelta(history.first.counters, counters)
        if let proof {
            row.timing = proof.timing
            if let first = history.first.tap {
                row.generationChanged = first.lossGeneration == proof.lossGeneration ? 0 : 1
                row.eventDelta = Self.delta(proof.sequence, first.sequence)
            }
            if row.generationChanged == 1, let loss = proof.lastDrainLoss {
                row.timing = loss
                row.cause = loss.drained == true ? .elapsedOnly : .drainTimeout
            } else if row.generationChanged == 1 || proof.up && !proof.fresh(now) {
                row.cause = .staleProof
            } else if let cursor, proof.sequence < cursor || proof.oldest > cursor && proof.oldest - cursor > 1 {
                row.cause = .sequenceGap
            }
        }
        if row.cause == .quiet {
            if person || verdict == .pointerPause || verdict == .takenOver && row.hidDelta > 0 {
                row.cause = .realEvent
            } else if verdict == .takenOver { row.cause = .staleProof }
        }
        lock.withLock {
            guard !terminal else { return }
            if publishing { row.stage = .publication }
            latest = row
            terminal = verdict == .takenOver
            if let sequence = callbackSequence, let proof, sequence <= proof.sequence { callbackSequence = nil }
        }
    }

    func record(call: Int, history: DriverGatePersonHistory, refused: Bool, delivery: String?) -> DriverObject {
        var row = lock.withLock { () -> Sample in
            var row = latest
            if !terminal && (callbackLoss || callbackSequence != nil) {
                row.stage = .callback
                row.cause = callbackLoss ? .staleProof : .realEvent
                if callbackLoss { row.generationChanged = 1 }
                if let sequence = callbackSequence, let first = history.first.tap {
                    row.eventDelta = Self.delta(sequence, first.sequence)
                }
            }
            return row
        }
        if refused && row.cause == .quiet { row.cause = .staleProof }
        func ms(_ value: Double) -> Double { value.isFinite && value >= 0 ? min(value, 600000) : -1 }
        let deliveries = ["", "not-sent", "unknown", "sent-unverified", "sent-verified"]
        return ["event": "person-proof", "version": 1, "call": call, "refused": refused ? 1 : 0,
                "cause": row.cause.rawValue, "stage": row.stage.rawValue,
                "delivery": deliveries.firstIndex(of: delivery ?? "") ?? 0,
                "upBaseline": history.first.tap.map { $0.up ? 1 : 0 } ?? -1,
                "generationChanged": row.generationChanged, "eventDelta": row.eventDelta, "hidDelta": row.hidDelta,
                "queueMs": ms(row.timing.queueMs), "pumpMs": ms(row.timing.pumpMs),
                "callerWakeMs": ms(row.timing.callerWakeMs), "totalMs": ms(row.timing.totalMs)]
    }
}
