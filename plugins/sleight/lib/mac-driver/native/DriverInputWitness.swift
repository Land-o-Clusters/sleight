import AppKit
import CoreGraphics
import Carbon

// The callback reads metadata only, never key codes, characters or event coordinates.
struct DriverWitnessEvent {
    let sequence: UInt64
    let type: UInt32
    let at: Double
    var sourcePID: Int64 = -1
    var nonce: Int64? = nil
    var frontmostPID: Int? = nil
    var pointerPID: Int? = nil
    var scoped = false
    static func personType(_ type: UInt32) -> Bool {
        [UInt32(10), 11, 12, 14, 1, 2, 3, 4, 25, 26, 6, 7, 27, 22, 23, 24, 18, 19, 20, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38].contains(type)
    }
    static func keyboardType(_ type: UInt32) -> Bool { [UInt32(10), 11, 12, 14].contains(type) }
    func involves(_ pid: Int, before: DriverPersonSample, after: DriverPersonSample, global: Bool = false,
                  anyKeyboard: Bool = false) -> Bool {
        guard Self.personType(type) else { return false }
        let keyboard = Self.keyboardType(type)
        if keyboard && anyKeyboard { return true }
        if scoped { return keyboard ? frontmostPID == nil || frontmostPID == pid : pointerPID == nil || pointerPID == pid }
        // An injected provider without event-time scope must be conservative.
        if global { return true }
        if keyboard { return before.frontmostPID == nil || before.frontmostPID == pid || after.frontmostPID == pid }
        return before.pointerPID == nil || before.pointerPID == pid || after.pointerPID == pid
    }
}
// Durations only. A timed-out waiter cannot know when a pending pump
// eventually ran. Never wait for it a second time to fill in missing data.
struct DriverProofTiming {
    var queueMs = -1.0, pumpMs = -1.0, callerWakeMs = -1.0, totalMs = -1.0
    var drained: Bool?
}
struct DriverWitnessProof {
    let up: Bool
    let startedAt: Double
    let reason: String
    let at: Double
    let sequence: UInt64
    let oldest: UInt64
    let events: [DriverWitnessEvent]
    let maxLag: Double
    var lossGeneration: UInt64 = 0
    var timing = DriverProofTiming()
    var lastDrainLoss: DriverProofTiming?
    func fresh(_ now: Double) -> Bool { up && now >= at && now - at < 0.100 }
    var gateCheckpoint: DriverGatePersonHistory.TapCheckpoint? {
        .init(sequence: sequence, lossGeneration: lossGeneration, up: up)
    }
}

struct DriverWitnessProviders {
    var preflight: () -> Bool
    var install: (@escaping (UInt32, Double) -> Void) -> Bool
    var enabled: () -> Bool
    var secure: () -> Bool
    var drain: () -> Bool = { false }
    var now: () -> Double = { ProcessInfo.processInfo.systemUptime }
    var close: () -> Void = {}
    var installMetadata: ((@escaping (UInt32, Double, Int64, Int64?, Int?, Int?) -> Void) -> Bool)? = nil
    var rebuild: ((@escaping (UInt32, Double, Int64, Int64?, Int?, Int?) -> Void) -> Bool)? = nil
    var measuredDrain: ((inout DriverProofTiming) -> Bool)? = nil
}

final class DriverInputWitness {
    private let lock = NSLock()
    private let providers: DriverWitnessProviders
    private var reason: String?
    private var sequence: UInt64 = 0
    private var events: [DriverWitnessEvent] = []
    private var lastTime: Double
    private let startedAt: Double
    private var maxLag = 0.0
    private var lossGeneration: UInt64 = 0
    private var lastDrainLoss: DriverProofTiming?
    private var dragOwners: [UInt32: Int] = [:]
    private var observers: [UUID: (DriverWitnessEvent?, String?) -> Void] = [:]
    init(providers: DriverWitnessProviders) {
        self.providers = providers; lastTime = providers.now(); startedAt = lastTime
        // Do not even call the install closure on a missing grant.
        if !providers.preflight() { reason = "listen-unavailable"; return }
        if let install = providers.installMetadata {
            if !install({ [weak self] type, at, pid, nonce, front, pointer in
                self?.receive(type, at: at, sourcePID: pid, nonce: nonce, frontmostPID: front, pointerPID: pointer, scoped: true)
            }) { invalidate("tap-unavailable") }
        } else if !providers.install({ [weak self] type, at in self?.receive(type, at: at) }) { invalidate("tap-unavailable") }
    }
    deinit { providers.close() }
    private var rebuiltThisEpisode = false
    func observe(_ action: @escaping (DriverWitnessEvent?, String?) -> Void) -> UUID {
        let id = UUID(); lock.lock(); observers[id] = action; lock.unlock(); return id
    }
    func removeObserver(_ id: UUID) { lock.lock(); observers.removeValue(forKey: id); lock.unlock() }
    func textInputCheckpoint() -> UInt64? {
        lock.lock(); defer { lock.unlock() }
        return reason == nil ? sequence : nil
    }
    func gateCheckpoint() -> DriverGatePersonHistory.TapCheckpoint? {
        lock.withLock { .init(sequence: sequence, lossGeneration: lossGeneration, up: reason == nil) }
    }
    func textInputSince(_ checkpoint: UInt64, drain: Bool) -> Bool? {
        if drain {
            let proof = proof()
            // Retain observed input even if the tap subsequently went down.
            return proof.sequence != checkpoint ? true : proof.up ? false : nil
        }
        lock.lock(); defer { lock.unlock() }
        return sequence != checkpoint ? true : reason == nil ? false : nil
    }
    func textInputAffects(_ pid: Int, after checkpoint: UInt64) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return events.reversed().prefix { $0.sequence > checkpoint }.contains { event in
            let keyboard = [UInt32(10), 11, 12, 14].contains(event.type)
            let scope = keyboard ? event.frontmostPID : event.pointerPID
            return !event.scoped || event.sourcePID != 0 || (scope ?? 0) <= 0 || scope == pid
        }
    }
    private func recordLossLocked(_ why: String) {
        guard reason == nil else { return }
        reason = why; lossGeneration &+= 1
        lastDrainLoss = nil
    }
    func invalidate(_ why: String) { _ = invalidate(why, drain: nil) }
    private func invalidate(_ why: String, drain: DriverProofTiming?) -> UInt64? {
        lock.lock(); guard reason == nil else { lock.unlock(); return nil }
        recordLossLocked(why)
        lastDrainLoss = drain
        let generation = lossGeneration, callbacks = Array(observers.values)
        lock.unlock()
        for callback in callbacks { callback(nil, why) }
        return generation
    }
    func receive(_ type: UInt32, at timestamp: Double, sourcePID: Int64 = -1, nonce: Int64? = nil,
                 frontmostPID: Int? = nil, pointerPID: Int? = nil, scoped: Bool = false) {
        let now = providers.now()
        lock.lock()
        if type == CGEventType.tapDisabledByTimeout.rawValue || type == CGEventType.tapDisabledByUserInput.rawValue {
            recordLossLocked("tap-disabled")
            let callbacks = Array(observers.values), why = reason
            lock.unlock()
            for callback in callbacks { callback(nil, why) }
            return
        }
        // Activation carriers and unassigned event types cannot be touches.
        let owned = DriverOwnPosts.shared.consume(type: type, sourcePID: sourcePID, nonce: nonce, at: timestamp)
        guard !owned, DriverWitnessEvent.personType(type) else { lock.unlock(); return }
        var pointer = pointerPID
        let button: UInt32? = [UInt32(1), 2, 6].contains(type) ? 0 : [UInt32(3), 4, 7].contains(type) ? 1 : [UInt32(25), 26, 27].contains(type) ? 2 : nil
        if let button = button {
            if [UInt32(1), 3, 25].contains(type) { dragOwners[button] = pointerPID ?? 0 }
            if [UInt32(6), 7, 27, 2, 4, 26].contains(type), let owner = dragOwners[button] { pointer = owner == 0 ? nil : owner }
            if [UInt32(2), 4, 26].contains(type) { dragOwners.removeValue(forKey: button) }
        }
        sequence &+= 1
        events.append(DriverWitnessEvent(sequence: sequence, type: type, at: timestamp, sourcePID: sourcePID,
            nonce: nonce, frontmostPID: frontmostPID, pointerPID: pointer, scoped: scoped))
        DriverPersonTouches.shared.touch([UInt32(10), 11, 12, 14].contains(type) ? frontmostPID : pointer, at: timestamp)
        if events.count > 4096 { events.removeFirst() }
        if sequence == 0 { recordLossLocked("sequence-wrap") }
        let lag = now - timestamp
        maxLag = max(maxLag, lag)
        if !timestamp.isFinite || timestamp < 0 || now < lastTime || lag < 0 { recordLossLocked("clock-invalid") }
        if lag > 0.250 { recordLossLocked("event-lag") }
        lastTime = now
        let event = events.last!, callbacks = Array(observers.values), why = reason
        lock.unlock()
        for callback in callbacks { callback(event, why) }
    }
    func checkAvailability() {
        if !providers.preflight() { invalidate("listen-unavailable") }
        if providers.secure() { invalidate("secure-input") }
        if !providers.enabled() { invalidate("tap-disabled") }
    }
    func proof() -> DriverWitnessProof {
        let began = providers.now()
        checkAvailability()
        lock.lock(); let down = reason != nil; lock.unlock()
        var timing = DriverProofTiming()
        var failedGeneration: UInt64?
        if !down {
            let drained = providers.measuredDrain?(&timing) ?? providers.drain()
            timing.drained = drained
            if !drained { failedGeneration = invalidate("drain-timeout", drain: timing) }
        }
        let now = providers.now()
        lock.lock(); defer { lock.unlock() }
        if now < began || now < lastTime { recordLossLocked("clock-invalid") }
        let wasUp = reason == nil
        if now - began > 0.050 { recordLossLocked("drain-timeout") }
        lastTime = now
        timing.totalMs = (now - began) * 1000
        // Only the proof that won the first-loss race may supply its timings.
        if failedGeneration == lossGeneration || wasUp && reason == "drain-timeout" {
            lastDrainLoss = timing
        }
        return DriverWitnessProof(up: reason == nil, startedAt: startedAt, reason: reason ?? "listening", at: now, sequence: sequence,
            oldest: events.first?.sequence ?? sequence, events: events, maxLag: maxLag, lossGeneration: lossGeneration,
            timing: timing, lastDrainLoss: lastDrainLoss)
    }
}

// One dedicated run loop owns both listen-only session taps. The masks form
// kCGEventMaskForAllEvents, including tablet, media and future event types.
// A disabled tap is never re-enabled in the same witness lifetime.
// The pump installs only listen taps. Its loss is advisory at admission, where
// the independent HID sampler provides the person signal.
//
// Keep the source positions of the tap and latch refusals stable for diagnostics.
// DriverWitnessTapHolder owns replacements. It closes the old loop after the
// holder switches to the next thread, and forwards losses to the same witness.
// The no-desktop fixture uses inert providers rather than creating a tap thread.

private final class DriverWitnessTapThread {
    private let lock = NSLock()
    private var loop: CFRunLoop?
    private var taps: [CFMachPort] = []
    private var dragOwners: [UInt32: Int] = [:]
    private var observers: [(NotificationCenter, NSObjectProtocol)] = []
    private var callback: ((UInt32, Double, Int64, Int64?, Int?, Int?) -> Void)?
    private var stopped = false
    var loss: ((String) -> Void)?
    var enabled: Bool {
        lock.lock(); defer { lock.unlock() }
        return !stopped && taps.count == 2 && taps.allSatisfy { CGEvent.tapIsEnabled(tap: $0) }
    }
    func install(_ receive: @escaping (UInt32, Double, Int64, Int64?, Int?, Int?) -> Void) -> Bool {
        // Recheck directly before the only tapCreate site as well as at entry.
        guard CGPreflightListenEventAccess() else { return false }
        callback = receive
        let ready = DispatchSemaphore(value: 0)
        Thread.detachNewThread { [self] in
            let ownLoop = CFRunLoopGetCurrent()!
            let keyMask = [UInt32(10), 11, 12, 14].reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << $1) }
            var ports: [CFMachPort] = [], sources: [CFRunLoopSource] = []
            for mask in [~keyMask, keyMask] {
                guard CGPreflightListenEventAccess(),
                      let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap,
                        options: .listenOnly, eventsOfInterest: mask, callback: { _, type, event, info in
                            guard let info = info else { return Unmanaged.passUnretained(event) }
                            let owner = Unmanaged<DriverWitnessTapThread>.fromOpaque(info).takeUnretainedValue()
                            // No scope lookup for motion, carriers or unknown types.
                            if !DriverWitnessEvent.personType(type.rawValue) && type != .tapDisabledByTimeout && type != .tapDisabledByUserInput {
                                return Unmanaged.passUnretained(event)
                            }
                            let front = try? DriverPersonProviders.frontmostPID()
                            let pointer = DriverPersonProviders.pointerOwner()
                            owner.callback?(type.rawValue, Double(event.timestamp) / 1_000_000_000,
                                event.getIntegerValueField(.eventSourceUnixProcessID), event.getIntegerValueField(.eventSourceUserData), front, pointer)
                            return Unmanaged.passUnretained(event)
                        }, userInfo: Unmanaged.passUnretained(self).toOpaque()),
                      let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0) else { break }
                ports.append(tap); sources.append(source)
                CFRunLoopAddSource(ownLoop, source, .defaultMode)
            }
            lock.lock()
            let run = !stopped && ports.count == 2
            if run { loop = ownLoop; taps = ports }
            lock.unlock(); ready.signal()
            if run { CFRunLoopRun() }
            for port in ports { CFMachPortInvalidate(port) }
            for source in sources { CFRunLoopRemoveSource(ownLoop, source, .defaultMode) }
            lock.lock(); taps = []; loop = nil; lock.unlock()
        }
        guard ready.wait(timeout: .now() + 0.050) == .success, enabled else { close(); return false }
        let workspace = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.willSleepNotification, NSWorkspace.didWakeNotification,
                     NSWorkspace.sessionDidResignActiveNotification, NSWorkspace.sessionDidBecomeActiveNotification] {
            observers.append((workspace, workspace.addObserver(forName: name, object: nil, queue: nil) { [weak self] _ in self?.loss?("session-transition") }))
        }
        return true
    }
    func drain(_ timing: inout DriverProofTiming) -> Bool {
        lock.lock(); let current = loop; lock.unlock()
        guard let current = current else { return false }
        let ready = DispatchSemaphore(value: 0), result = DriverWitnessDrain()
        let queued = ProcessInfo.processInfo.systemUptime
        CFRunLoopPerformBlock(current, CFRunLoopMode.defaultMode.rawValue) {
            let began = ProcessInfo.processInfo.systemUptime
            result.start(began)
            while ProcessInfo.processInfo.systemUptime - began <= 0.050 {
                // returnAfterSourceHandled drains one ready source at a time.
                let status = CFRunLoopRunInMode(.defaultMode, 0, true)
                if status != .handledSource { result.finish(true); ready.signal(); return }
            }
            result.finish(false)
            ready.signal()
        }
        CFRunLoopWakeUp(current)
        let signaled = ready.wait(timeout: .now() + 0.050) == .success
        return result.read(queued: queued, woke: ProcessInfo.processInfo.systemUptime, signaled: signaled, timing: &timing)
    }
    func close() {
        lock.lock(); stopped = true; let current = loop; lock.unlock()
        for (center, observer) in observers { center.removeObserver(observer) }; observers = []
        if let current = current { CFRunLoopStop(current); CFRunLoopWakeUp(current) }
    }
}
private final class DriverWitnessDrain {
    private let lock = NSLock()
    private var value = false
    private var began: Double?, ended: Double?
    func start(_ at: Double) { lock.withLock { began = at } }
    func finish(_ complete: Bool, at: Double = ProcessInfo.processInfo.systemUptime) {
        lock.withLock { value = complete; ended = at }
    }
    func read(queued: Double, woke: Double, signaled: Bool, timing: inout DriverProofTiming) -> Bool {
        if signaled { lock.lock() } else if !lock.try() { return false }
        defer { lock.unlock() }
        if let began, began <= woke {
            timing.queueMs = (began - queued) * 1000
            if let ended, ended <= woke {
                timing.pumpMs = (ended - began) * 1000
                if signaled { timing.callerWakeMs = (woke - ended) * 1000 }
            }
        }
        return signaled && value
    }
}

// Count consecutive echoed posts, not touches over an entire request.
final class DriverWitnessRoutes {
    private let lock = NSLock()
    private var counts: [String: Int] = [:]
    func allows(_ key: String) -> Bool { lock.lock(); defer { lock.unlock() }; return (counts[key] ?? 0) < 3 }
    func posted(_ key: String, echoed: Bool) {
        lock.lock(); defer { lock.unlock() }
        counts[key] = echoed ? (counts[key] ?? 0) + 1 : 0
        if counts.count > 256 { counts = [key: counts[key]!] }
    }
    func deny(_ key: String) { lock.lock(); counts[key] = 3; lock.unlock() }
}
final class DriverWitnessRoute {
    private let lock = NSLock()
    private let routes: DriverWitnessRoutes
    private let key: String
    private var postedAt: Double?
    private var echoed = false
    init(_ routes: DriverWitnessRoutes, key: String) { self.routes = routes; self.key = key }
    func admit() throws {
        lock.lock(); let pendingEcho = postedAt != nil && echoed; lock.unlock()
        // Admission precedes the next stamp. Count a known echo now, so the
        // fourth post cannot slip through before posted() finalizes the third.
        if pendingEcho { finish() }
        guard routes.allows(key) else {
            var fault = DriverFault("ACTION_UNSUPPORTED", site: .inputWitnessActionUnsupported)
            fault.disposition = ["delivery": "not-sent", "retry": "read-first"]; throw fault
        }
    }
    func posted(at: Double) {
        finish()
        lock.lock(); postedAt = at; lock.unlock()
    }
    func echo(at: Double) {
        lock.lock(); defer { lock.unlock() }
        if let postedAt = postedAt, at >= postedAt, at - postedAt <= 0.050 { echoed = true }
    }
    func finish() {
        lock.lock(); let attempted = postedAt != nil, echoed = echoed
        postedAt = nil; self.echoed = false; lock.unlock()
        if attempted { routes.posted(key, echoed: echoed) }
    }
    func quiet() { finish(); routes.posted(key, echoed: false) }
    func revoke() { echo(at: ProcessInfo.processInfo.systemUptime) }
}

final class DriverWitnessLatch {
    private let lock = NSLock()
    private var sample: DriverPersonSample
    private let pid: Int
    private let global: Bool
    private let anyKeyboard: Bool
    private let now: () -> Double
    private let release: () -> Void
    private var reason: String?
    init(sample: DriverPersonSample, pid: Int, global: Bool, anyKeyboard: Bool = false,
         now: @escaping () -> Double, release: @escaping () -> Void) {
        self.sample = sample; self.pid = pid; self.global = global; self.anyKeyboard = anyKeyboard; self.now = now; self.release = release
    }
    func relevant(_ event: DriverWitnessEvent) -> Bool {
        lock.lock(); defer { lock.unlock() }; return event.involves(pid, before: sample, after: sample, global: global, anyKeyboard: anyKeyboard)
    }
    func update(_ value: DriverPersonSample) { lock.lock(); sample = value; lock.unlock() }
    func receive(_ event: DriverWitnessEvent?, loss: String?) {
        lock.lock()
        guard let event = event, DriverWitnessEvent.personType(event.type) else { lock.unlock(); return }
        let stale = now() < sample.at || now() - sample.at >= 0.100
        let relevant = event.involves(pid, before: sample, after: sample, global: global, anyKeyboard: anyKeyboard)
        if relevant || stale && !event.scoped {
            if reason == nil { reason = "person-took-over" }
            lock.unlock(); release(); return
        }
        lock.unlock()
    }
    func reopen(_ sample: DriverPersonSample) { lock.lock(); self.sample = sample; reason = nil; lock.unlock() }
    func admit() throws {
        lock.lock(); defer { lock.unlock() }
        if let reason = reason {
            var fault = DriverFault("PERSON_TOOK_OVER", site: .inputWitnessPersonTookOver)
            fault.disposition = ["reason": reason, "personTookOver": reason != "input-source-unknown", "settled": false]
            throw fault
        }
    }
    var stopped: String? { lock.lock(); defer { lock.unlock() }; return reason }
}

extension DriverInputWitness {
    func retainedGateEvents(after prior: UInt64, through last: UInt64) -> [DriverWitnessEvent] {
        lock.withLock { events.filter { $0.sequence > prior && $0.sequence <= last } }
    }

    // The tap is advisory. A down tap is rebuilt once at the next request
    // start, inside the install's 50 ms bound; no state of it stops a post.
    func rebuildIfDown() {
        lock.lock()
        guard reason != nil, !rebuiltThisEpisode, let rebuild = providers.rebuild else { lock.unlock(); return }
        rebuiltThisEpisode = true
        lock.unlock()
        guard providers.preflight() else { return }
        let installed = rebuild({ [weak self] type, at, pid, nonce, front, pointer in
            self?.receive(type, at: at, sourcePID: pid, nonce: nonce, frontmostPID: front, pointerPID: pointer, scoped: true)
        })
        guard installed else { return }
        let now = providers.now()
        lock.lock(); reason = nil; rebuiltThisEpisode = false; lastTime = now; maxLag = 0; dragOwners = [:]; lock.unlock()
    }
    static func listening() -> DriverInputWitness {
        let holder = DriverWitnessTapHolder()
        let witness = DriverInputWitness(providers: DriverWitnessProviders(
            preflight: { CGPreflightListenEventAccess() }, install: { _ in false },
            enabled: { holder.current.enabled }, secure: { IsSecureEventInputEnabled() },
            close: { holder.current.close() }, installMetadata: { holder.current.install($0) },
            rebuild: { receive in holder.replace().install(receive) }, measuredDrain: { holder.current.drain(&$0) }))
        holder.loss = { [weak witness] reason in witness?.invalidate(reason) }
        return witness
    }
}

// The current tap thread. A rebuild closes the old one before installing anew.
private final class DriverWitnessTapHolder {
    private let lock = NSLock()
    private var thread = DriverWitnessTapThread()
    var loss: ((String) -> Void)? {
        didSet { lock.lock(); thread.loss = loss; lock.unlock() }
    }
    var current: DriverWitnessTapThread { lock.lock(); defer { lock.unlock() }; return thread }
    func replace() -> DriverWitnessTapThread {
        lock.lock(); let old = thread; let next = DriverWitnessTapThread(); next.loss = loss; thread = next; lock.unlock()
        old.close()
        return next
    }
}

extension DriverInputWitness {
    func textStopSource(_ pid: Int, after checkpoint: UInt64, drain: Bool) -> DriverTextInputSource {
        if drain { _ = proof() }
        lock.lock(); defer { lock.unlock() }
        var uncertain = reason != nil || checkpoint > sequence || (events.first.map { $0.sequence > checkpoint && $0.sequence - checkpoint > 1 } ?? false)
        for event in events.reversed().prefix(while: { $0.sequence > checkpoint }) {
            let keyboard = [UInt32(10), 11, 12, 14].contains(event.type)
            let scope = keyboard ? event.frontmostPID : event.pointerPID
            if event.sourcePID == 0, event.scoped {
                if scope == nil || scope == pid { return .tap }
            } else {
                uncertain = true
            }
        }
        return uncertain ? .unknown : .quiet
    }
}
