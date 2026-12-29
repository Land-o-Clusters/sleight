import Foundation

struct DriverGateBeliefProof {
    fileprivate let owner: ObjectIdentifier
    fileprivate let generation: UInt64
    fileprivate let expires: DispatchTime

    var remaining: Double {
        let now = DispatchTime.now().uptimeNanoseconds
        let end = expires.uptimeNanoseconds
        return end > now ? Double(end - now) / 1_000_000_000 : 0
    }
}

// The authenticated reader can release input while the action queue is blocked
// in an AX read or settle. Every post and its prepared release share this lock.
// The release closures retain the original binding and recheck it before posting.
final class DriverInputRelease {
    private let lock = NSRecursiveLock()
    private var holds: [String: () throws -> Void] = [:]
    private var gateHolds = DriverGateHoldBank()
    private var beliefGeneration: UInt64 = 0
    private var beliefExpiry: DispatchTime?
    private var released = Set<String>()
    private var latched = false
    private var yielding = false
    private var unit = false
    private var unitPosted = false
    private var legacyDispatchDepth = 0
    private var interruptedUnit = false
    private var yieldTimer: DispatchWorkItem?
    private var releaseFailed = false
    private var witnessPostCheck: (() throws -> Void)?
    private var ticketCheck: (send: (DriverPostKind) throws -> Void, validate: (DriverPostKind) throws -> Void)?
    private let requireTicket: Bool
    init(requireTicket: Bool = false) { self.requireTicket = requireTicket }
    func setWitnessPostCheck(_ check: @escaping () throws -> Void) { lock.lock(); witnessPostCheck = check; lock.unlock() }
    var personInterruptedUnit: Bool { lock.lock(); defer { lock.unlock() }; return interruptedUnit }
    var unitActive: Bool { lock.lock(); defer { lock.unlock() }; return unit }
    // Drop owned input under the dispatch mutex. Waiting for quiet must happen
    // after unlocking so Stop can cancel even while the person is active.
    private static func personInterruption() -> DriverFault {
        DriverFault("PERSON_TOOK_OVER", site: .stopPersonTookOver)
    }
    func preparePersonWait() {
        lock.withLock {
            yielding = true
            yieldTimer?.cancel()
            yieldTimer = nil
            releaseForPerson()
        }
    }
    func checkBeliefHeld() throws {
        lock.lock(); defer { lock.unlock() }
        guard holds["belief"] != nil else {
            throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=active-interval", site: .stopKeyFocusUnavailable)
        }
    }
    static func gateBeliefFault() -> DriverFault {
        DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=active-interval", site: .stopGateBeliefExpired)
    }
    func captureGateBelief(before deadline: Double) throws -> DriverGateBeliefProof {
        let wait = deadline - ProcessInfo.processInfo.systemUptime
        guard wait > 0, lock.lock(before: Date(timeIntervalSinceNow: wait)) else { throw Self.gateBeliefFault() }
        defer { lock.unlock() }
        guard !latched, holds["belief"] != nil, let beliefExpiry, DispatchTime.now() < beliefExpiry else {
            throw Self.gateBeliefFault()
        }
        return DriverGateBeliefProof(owner: ObjectIdentifier(self), generation: beliefGeneration, expires: beliefExpiry)
    }
    func checkGateBelief(_ interval: DriverGateBeliefProof) throws {
        try lock.withLock {
            guard interval.owner == ObjectIdentifier(self), interval.generation == beliefGeneration,
                  holds["belief"] != nil, interval.expires == beliefExpiry, DispatchTime.now() < interval.expires
            else { throw Self.gateBeliefFault() }
        }
    }
    func checkPersonInterrupt() throws {
        lock.lock(); defer { lock.unlock() }
        if interruptedUnit { throw Self.personInterruption() }
    }
    func beginUnit() throws {
        lock.lock(); defer { lock.unlock() }
        if latched { throw DriverFault("USER_STOPPED", site: .stopUserStopped) }
        if interruptedUnit { throw Self.personInterruption() }
        if !unit { try witnessPostCheck?() }
        if latched { throw DriverFault("USER_STOPPED", site: .stopUserStopped2) }
        if yielding { throw Self.personInterruption() }
        if !unit { unitPosted = false }
        unit = true
    }
    func endUnit() { lock.lock(); unit = false; yieldTimer?.cancel(); yieldTimer = nil; lock.unlock() }
    private func releaseForPerson() {
        if unit { interruptedUnit = true; unit = false }
        gateHolds.releaseAll()
        for lane in holds.keys.sorted(by: { ($0 == "belief" ? 1 : 0) < ($1 == "belief" ? 1 : 0) }) {
            let release = holds[lane]!
            released.insert(lane)
            do { try release() } catch { releaseFailed = true }
        }
        holds.removeAll()
    }
    func yieldForPerson() {
        lock.lock(); defer { lock.unlock() }
        let first = !yielding
        yielding = true
        if unit {
            // The ordinary path finishes a short unit. A slow guard cannot
            // keep held input down beyond the unchanged 500 ms person bound.
            if first {
                let timer = DispatchWorkItem { [weak self] in
                    guard let self = self else { return }
                    self.lock.lock(); defer { self.lock.unlock() }
                    if self.yielding { self.releaseForPerson() }
                }
                yieldTimer = timer
                DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + 0.100, execute: timer)
            }
            return
        }
        releaseForPerson()
    }

    func resumePerson() throws {
        lock.lock(); defer { lock.unlock() }
        guard !latched else { throw DriverFault("USER_STOPPED", site: .stopUserStopped3) }
        guard holds.isEmpty, !releaseFailed, gateHolds.confirmed else { throw DriverFault("ACTION_UNCONFIRMED", unhealthy: true, site: .stopActionUnconfirmed) }
        yielding = false
        interruptedUnit = false
    }
    func runLegacyDispatch(_ lane: String, release: (() throws -> Void)?, finishing: Bool = false,
                           beforeSend: (() throws -> Void)? = nil, _ send: () throws -> Void) throws {
        lock.lock(); defer { lock.unlock() }
        legacyDispatchDepth += 1
        defer { legacyDispatchDepth -= 1 }
        guard try legacyDispatchAllowed(lane, finishing: finishing) else { return }
        try checkAdmission(lane, holdsNewInput: release != nil, finishing: finishing, beforeSend: beforeSend)
        released.remove(lane)
        if let release = release {
            if lane == "belief" {
                gateHolds.releaseBeliefButtons(generation: beliefGeneration)
                guard !gateHolds.releaseFailed else { throw Self.gateBeliefFault() }
                beliefGeneration &+= 1
                beliefExpiry = nil
            }
            holds[lane] = release
        }
        if unit { unitPosted = true }
        try send()
        if finishing { holds.removeValue(forKey: lane); released.insert(lane) }
    }

    // D83 keeps the legacy refusal predicates until review of the route. The
    // fresh gate decides the effect and records its Hold and unit progress.
    func preflightGatedEffect(_ lane: String, beforeSend: (() throws -> Void)? = nil) throws {
        let check = try lock.withLock {
            _ = try legacyDispatchAllowed(lane, finishing: false)
            return try admissionCheck(lane, holdsNewInput: false, finishing: false)
        }
        try check?.validate(Self.kind(lane))
        try beforeSend?()
    }

    func trackGatedPointerRelease(owner: ObjectIdentifier, release: @escaping () throws -> Void) throws {
        let gated = try lock.withLock { () throws -> Bool in
            guard try legacyDispatchAllowed("pointer", finishing: false) else {
                throw DriverInputTicket.missing("pointer-release-hold")
            }
            guard gateHolds.hasButton(owner: owner) else { return false }
            // Dispatch has already installed the CG Hold. This callback keeps
            // the route's finishing and unwind bookkeeping on the same lane.
            released.remove("pointer")
            holds["pointer"] = release
            return true
        }
        // clean1a: a sink that posts outside the gate installs no CG Hold. strip1a removed the legacy registration it
        // used, so every such down failed here; register its release as before, so Stop still lifts the button.
        if !gated { try runLegacyDispatch("pointer", release: release) {} }
    }

    // Scoped keyboard downs go through DriverGate.post. Register the cleanup
    // callback under the release lock without spending a legacy input check.
    func prepareGatedKeyboardDown(release: @escaping () throws -> Void) throws {
        try preflightGatedEffect("keyboard")
        try lock.withLock {
            _ = try legacyDispatchAllowed("keyboard", finishing: false)
            released.remove("keyboard")
            holds["keyboard"] = release
        }
    }

    // The native keyboard edge can only spend its planned down's Hold here.
    func runGatedKeyboardRelease(finishing: Bool, _ release: () throws -> Void) throws {
        if !finishing { try preflightGatedEffect("keyboard") }
        try lock.withLock {
            legacyDispatchDepth += 1
            defer { legacyDispatchDepth -= 1 }
            guard try legacyDispatchAllowed("keyboard", finishing: finishing) else { return }
            guard holds["keyboard"] != nil else { throw DriverInputTicket.missing("key-release-hold") }
            try release()
            if finishing { holds.removeValue(forKey: "keyboard"); released.insert("keyboard") }
        }
    }

    private func legacyDispatchAllowed(_ lane: String, finishing: Bool) throws -> Bool {
        if latched { throw DriverFault("USER_STOPPED", site: .stopUserStopped4) }
        if interruptedUnit {
            if finishing && released.contains(lane) { return false }
            throw Self.personInterruption()
        }
        // Admission and coordinate validation can stall after beginUnit. Check
        // age again at its first event, while allowing the remaining releases.
        if !unit || !unitPosted { try witnessPostCheck?() } // Mutex and clock only.
        if yielding && !unit && !finishing { throw DriverFault("PERSON_TOOK_OVER", site: .stopPersonTookOver2) }
        if latched { throw DriverFault("USER_STOPPED", site: .stopUserStopped5) }
        return true
    }

    func checkGateDispatchContext(before deadline: Double) throws {
        let wait = deadline - ProcessInfo.processInfo.systemUptime
        guard wait > 0, lock.lock(before: Date(timeIntervalSinceNow: wait)) else {
            throw DriverFault("DEADLINE_EXCEEDED", site: .stopGateDispatchExpired)
        }
        defer { lock.unlock() }
        guard legacyDispatchDepth == 0 else { throw DriverInputTicket.missing("gate-in-legacy-dispatch") }
    }
    // A3 finding 1. The AX reads and event preparation have already finished.
    // Stop and the nonblocking dispatch share the mutex through Hold recording.
    func dispatchGatedCG(_ step: DriverGateCGStep, before deadline: Double, stop: DriverUserStop, expectedStopRevision: UInt64? = nil,
                         claimEffect: () -> Bool, dispatch: () -> Void) -> DriverGateCGResult {
        let wait = deadline - ProcessInfo.processInfo.systemUptime
        guard wait > 0, lock.lock(before: Date(timeIntervalSinceNow: wait)) else { return .expired }
        defer { lock.unlock() }
        guard !latched else { return .stopped }
        guard !releaseFailed, !gateHolds.releaseFailed else { return .unresolved }
        guard !yielding, !interruptedUnit else { return .person }
        if !unit || !unitPosted {
            do { try witnessPostCheck?() }
            catch { return .person }
        }
        switch step {
        case let .down(down):
            guard gateHolds.canDispatch(down) else { return .unresolved }
        case let .move(hold, transport, _):
            guard gateHolds.canMove(hold, transport: transport) else { return .unresolved }
        case .transient, .nonCG, .appKitReservation:
            break
        }
        return stop.withGateOpenStopState { stopped, revision in
            guard !stopped, expectedStopRevision == nil || expectedStopRevision == revision else { return .stopped }
            guard ProcessInfo.processInfo.systemUptime < deadline else { return .expired }
            guard claimEffect() else { return .person }
            if case .appKitReservation = step { return .dispatched(nil) }
            dispatch()
            if unit { unitPosted = true }
            return recordGatedDispatch(step)
        }
    }
    private func recordGatedDispatch(_ step: DriverGateCGStep) -> DriverGateCGResult {
        switch step {
        case let .down(down):
            return .dispatched(gateHolds.didDispatch(down))
        case let .move(hold, _, point):
            gateHolds.didMove(hold, to: point)
            return .dispatched(nil)
        case .transient, .nonCG, .appKitReservation:
            return .dispatched(nil)
        }
    }
    func releaseGateHold(_ hold: DriverGateHoldBank.Token, stop: DriverUserStop? = nil,
                         beforeRelease: (() -> Void)? = nil) -> DriverGateHoldBank.Release {
        lock.withLock {
            if let stop {
                return stop.withGateStopState { stopped in
                    gateHolds.release(hold, emergency: stopped || latched || interruptedUnit, beforeRelease: beforeRelease)
                }
            }
            return gateHolds.release(hold, beforeRelease: beforeRelease)
        }
    }
    func releaseGateKeyEdge(_ hold: DriverGateHoldBank.Token, owner: ObjectIdentifier,
                            stop: DriverUserStop, finishing: Bool) throws -> DriverGateHoldBank.Release {
        try lock.withLock {
            try stop.withGateStopState { stopped in
                guard gateHolds.matchesKeyOwnerIfHeld(hold, owner: owner) else { throw DriverInputTicket.missing("key-release-hold") }
                let interrupted = interruptedUnit
                // This is an owned CG up. Even a Stop or person refusal owes
                // the balancing event. A preceding Stop may have spent it.
                let result = gateHolds.release(hold, emergency: stopped || latched || interrupted)
                guard result != .unconfirmed, !releaseFailed, !gateHolds.releaseFailed else {
                    throw DriverFault("ACTION_UNCONFIRMED", unhealthy: true, site: .stopGateKeyReleaseUnconfirmed)
                }
                if latched || stopped { throw DriverFault("USER_STOPPED", site: .stopGateKeyReleaseStopped) }
                if interrupted && !finishing { throw Self.personInterruption() }
                guard result == .posted || interrupted && finishing else { throw DriverInputTicket.missing("key-release-hold") }
                return result
            }
        }
    }
    func forgetGateActivation(_ hold: DriverGateHoldBank.Token) -> Bool {
        lock.withLock { gateHolds.forgetActivation(hold) }
    }
    func gateModifierFlags(for process: DriverGateHoldBank.Process, ownedBy owner: ObjectIdentifier? = nil) -> UInt64 {
        lock.withLock { gateHolds.modifierFlags(for: .process(process), ownedBy: owner) }
    }
    func finishGateHolds(owner: ObjectIdentifier, includingPersistent: Bool) -> DriverGateHoldBank.Release {
        guard lock.lock(before: Date(timeIntervalSinceNow: 0.020)) else { return .unconfirmed }
        defer { lock.unlock() }
        return gateHolds.finish(owner: owner, includingPersistent: includingPersistent)
    }
    func armBeliefDeadline() -> DispatchWorkItem {
        armBeliefDeadline(at: .now() + 0.4)
    }
    func armBeliefDeadline(at deadline: DispatchTime, releasePointer: Bool = false) -> DispatchWorkItem {
        lock.lock(); defer { lock.unlock() }
        let generation = beliefGeneration
        beliefExpiry = deadline
        let timer = DispatchWorkItem { [weak self] in
            guard let self = self else { return }
            self.lock.lock(); defer { self.lock.unlock() }
            guard self.beliefGeneration == generation, self.beliefExpiry == deadline,
                  let release = self.holds["belief"] else { return }
            if releasePointer, let pointer = self.holds["pointer"] { try? self.unwind("pointer", pointer) }
            try? self.unwind("belief", release)
        }
        DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: deadline, execute: timer)
        return timer
    }
    func retain(_ lane: String, release: @escaping () throws -> Void) throws {
        lock.lock(); defer { lock.unlock() }
        if latched { throw DriverFault("USER_STOPPED", site: .stopUserStopped6) }
        holds[lane] = release
    }
    func clear(_ lane: String) {
        lock.lock(); defer { lock.unlock() }
        if lane == "belief" { gateHolds.releaseBeliefButtons(generation: beliefGeneration) }
        holds.removeValue(forKey: lane)
    }
    // The watchdog cannot wait for the serial keyboard or a stalled legacy
    // cleanup. Use the same registry and prepared ups as a control Stop.
    func releaseBeforeExit() -> Bool {
        let deadline = DispatchTime.now() + 0.2
        guard lock.lock(before: Date(timeIntervalSinceNow: 0.1)) else { return false }
        latched = true
        // Spend every prepared physical up now, before scheduling any
        // potentially blocking legacy cleanup or allowing the writer to exit.
        let released = gateHolds.releaseAll() && !releaseFailed
        let needsCleanup = !holds.isEmpty
        lock.unlock()
        if !needsCleanup { return released }
        let release = DispatchWorkItem { _ = self.stop() }
        DispatchQueue.global(qos: .userInteractive).async(execute: release)
        guard release.wait(timeout: deadline) == .success, lock.try() else { return false }
        defer { lock.unlock() }
        return confirmed
    }
    func stop(ifStillStopped stop: DriverUserStop? = nil) -> Bool {
        lock.lock(); defer { lock.unlock() }
        if let stop, !stop.stopped { return false }
        latched = true
        let gateReleased = gateHolds.releaseAll()
        for lane in holds.keys.sorted(by: { ($0 == "belief" ? 1 : 0) < ($1 == "belief" ? 1 : 0) }) {
            let release = holds[lane]!
            released.insert(lane)
            do { try release() } catch { releaseFailed = true }
        }
        holds.removeAll()
        return !releaseFailed && gateReleased
    }
    func unwind(_ lane: String, _ release: () throws -> Void) throws {
        lock.lock(); defer { lock.unlock() }
        guard !released.contains(lane) else {
            if releaseFailed { throw DriverFault("DRIVER_INTERNAL", unhealthy: true, site: .stopDriverInternal) }; return
        }
        if lane == "belief" { gateHolds.releaseBeliefButtons(generation: beliefGeneration) }
        released.insert(lane); holds.removeValue(forKey: lane)
        do { try release() } catch { releaseFailed = true; throw error }
    }
    func prompt() {
        lock.lock(); defer { lock.unlock() }
        witnessPostCheck = nil
        if holds.isEmpty && !releaseFailed && gateHolds.confirmed { latched = false; yielding = false; unit = false; interruptedUnit = false; yieldTimer?.cancel(); yieldTimer = nil; released = [] }
    }
}

// Only DriverRuntime's authenticated reader changes this state. The serial
// input queue checks it through every copy of the current request.
final class DriverStopTicket {
    private let lock = NSLock()
    private var cancelled = false
    func stop() { lock.lock(); cancelled = true; lock.unlock() }
    func check() throws {
        lock.lock(); let stopped = cancelled; lock.unlock()
        if stopped { throw DriverFault("USER_STOPPED", site: .stopUserStopped7) }
    }
}
final class DriverUserStop {
    private let lock = NSLock()
    private var active: Int?
    private var queued: [Int: DriverStopTicket] = [:]
    private var escaped = Set<Int>()
    func stoppedByEscape(_ call: Int) -> Bool { lock.withLock { escaped.contains(call) } }
    private var latched = false
    private var stopRevision: UInt64 = 0
    var stopped: Bool { lock.lock(); defer { lock.unlock() }; return latched }
    var gateOpenStopRevision: UInt64? { lock.withLock { latched ? nil : stopRevision } }
    // Only finite memory work or a prepared nonblocking CG dispatch runs here.
    func withGateStopState<T>(_ check: (Bool) throws -> T) rethrows -> T { try lock.withLock { try check(latched) } }
    func withGateOpenStopState<T>(_ check: (Bool, UInt64) -> T) -> T { lock.withLock { check(latched, stopRevision) } }
    #if SLEIGHT_DRIVER_FIXTURES
    func dispatchLockedForFixture() -> Bool {
        guard lock.try() else { return true }
        lock.unlock()
        return false
    }
    #endif
    func enqueue(_ call: Int) -> DriverStopTicket {
        lock.lock(); defer { lock.unlock() }
        let ticket = DriverStopTicket()
        if latched { ticket.stop() }
        queued[call] = ticket; return ticket
    }
    func begin(_ call: Int) { lock.lock(); active = call; lock.unlock() }
    func end(_ call: Int) {
        lock.lock(); defer { lock.unlock() }
        if active == call { active = nil }
        queued.removeValue(forKey: call)
        escaped.remove(call)
    }
    @discardableResult func cancel(_ call: Int) -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard queued[call] != nil else { return false }
        stopLocked()
        return true
    }
    private func stopLocked() {
        latched = true
        stopRevision &+= 1
        for ticket in queued.values { ticket.stop() }
    }
    // Use the same ordering point as a control Stop and the final CG claim.
    // Idle Escape belongs to the foreground app.
    @discardableResult func escape() -> Bool {
        lock.withLock {
            guard !queued.isEmpty, !latched else { return false }
            // Attribute only requests revoked by this edge, never a later
            // cancellation requested by a failed control host.
            escaped = Set(queued.keys)
            stopLocked()
            return true
        }
    }
    @discardableResult func receive(_ object: DriverObject, nonce: String) throws -> Bool {
        guard object["protocol"] as? String == driverProtocol, object["platform"] as? String == "darwin",
              object["nonce"] as? String == nonce, let control = object["control"] as? String else { throw DriverFault("DRIVER_PROTOCOL", site: .stopDriverProtocol) }
        switch control {
        case "release":
            guard Set(object.keys) == ["protocol", "platform", "nonce", "control"] else { throw DriverFault("DRIVER_PROTOCOL", site: .stopDriverProtocol2) }
            lock.withLock { stopLocked() }
            return true
        case "stop":
            guard Set(object.keys) == ["protocol", "platform", "nonce", "control", "call"],
                  let call = driverInteger(object["call"]), call > 0 else { throw DriverFault("DRIVER_PROTOCOL", site: .stopDriverProtocol3) }
            return cancel(call)
        case "prompt":
            guard Set(object.keys) == ["protocol", "platform", "nonce", "control"] else { throw DriverFault("DRIVER_PROTOCOL", site: .stopDriverProtocol4) }
            lock.lock()
            if active == nil && queued.isEmpty { latched = false }
            lock.unlock()
            return false
        default: throw DriverFault("DRIVER_PROTOCOL", site: .stopDriverProtocol5)
        }
    }
}

extension DriverInputRelease {
    func arm(_ check: @escaping (DriverPostKind) throws -> Void, validating: @escaping (DriverPostKind) throws -> Void) {
        lock.withLock { ticketCheck = (check, validating) }
    }
    func disarm() { lock.lock(); ticketCheck = nil; lock.unlock() }
    static func kind(_ lane: String) -> DriverPostKind {
        switch lane {
        case "pointer": return .pointer
        case "belief": return .activation
        case "named-focus": return .ax
        case "strict-text": return .text
        default: return .key
        }
    }
    var revoked: Bool { lock.lock(); defer { lock.unlock() }; return latched }
    var failed: Bool { lock.lock(); defer { lock.unlock() }; return releaseFailed || gateHolds.releaseFailed }
    var confirmed: Bool { lock.lock(); defer { lock.unlock() }; return holds.isEmpty && !releaseFailed && gateHolds.confirmed }
    var isYielding: Bool { lock.lock(); defer { lock.unlock() }; return yielding }

    private func checkAdmission(_ lane: String, holdsNewInput: Bool, finishing: Bool, beforeSend: (() throws -> Void)?) throws {
        try admissionCheck(lane, holdsNewInput: holdsNewInput, finishing: finishing)?.send(Self.kind(lane))
        try beforeSend?()
    }

    private func admissionCheck(_ lane: String, holdsNewInput: Bool, finishing: Bool) throws
        -> (send: (DriverPostKind) throws -> Void, validate: (DriverPostKind) throws -> Void)? {
        // A finishing post with no new hold on a lane that holds input is the
        // release that ends the unit. Every other post needs the admitted ticket.
        if requireTicket || ticketCheck != nil, !(finishing && !holdsNewInput && holds[lane] != nil) {
            guard let check = ticketCheck else { throw DriverInputTicket.missing("registry") }
            return check
        }
        return nil
    }
}

// The input release mutex orders this bank with CG dispatch, person yield
// and Stop. A release uses the token for a particular attempted down.
struct DriverGateHoldBank {
    struct Token: Hashable {
        fileprivate let helper: UUID
        fileprivate let sequence: UInt64
    }

    struct Process: Hashable {
        let pid: Int32
        let start: String
    }

    enum Transport: Hashable {
        case process(Process)
        case systemTap(owner: Process)
    }

    enum Control: Hashable {
        case key(UInt16)
        case modifier(key: UInt16, mask: UInt64)
        case button(Int)
        case activation

        func samePhysicalControl(_ other: Self) -> Bool {
            switch (self, other) {
            case let (.key(a), .key(b)), let (.modifier(a, _), .modifier(b, _)),
                 let (.key(a), .modifier(b, _)), let (.modifier(a, _), .key(b)):
                return a == b
            case let (.button(a), .button(b)):
                return a == b
            case (.activation, .activation):
                return true
            default:
                return false
            }
        }
    }

    enum Release: Equatable {
        case posted, absent, unconfirmed
    }

    struct Down {
        let transport: Transport
        let control: Control
        let origin: CGPoint?
        var owner: ObjectIdentifier? = nil
        var persistent = false
        var belief: DriverGateBeliefProof? = nil
        // Opt in only when false means that the prepared up was never sent.
        var retryUndispatchedUp = false
        // A flagsChanged modifier also owes an explicit key-up in emergency cleanup.
        var emergencyUp: ((_ ownedFlags: UInt64) -> Bool)? = nil
        // The exact balancing event is prepared with the down. Its point and
        // owned modifier flags are the only arguments computed at release.
        let up: (_ point: CGPoint?, _ ownedFlags: UInt64) -> Bool
    }

    private struct Held {
        let down: Down
        var lastPoint: CGPoint?
    }

    private let helper = UUID()
    private var sequence: UInt64 = 0
    private var held: [Token: Held] = [:]
    private(set) var releaseFailed = false

    var isEmpty: Bool { held.isEmpty }
    var confirmed: Bool { held.isEmpty && !releaseFailed }

    func canDispatch(_ down: Down) -> Bool {
        !releaseFailed && sequence < UInt64.max && !held.values.contains {
            $0.down.transport == down.transport && $0.down.control.samePhysicalControl(down.control)
        }
    }

    // The caller has already attempted the down while holding the dispatch
    // mutex. Stop cannot observe a half-installed Hold.
    mutating func didDispatch(_ down: Down) -> Token {
        precondition(canDispatch(down))
        sequence += 1
        let token = Token(helper: helper, sequence: sequence)
        held[token] = Held(down: down, lastPoint: down.origin)
        return token
    }

    func canMove(_ token: Token, transport: Transport) -> Bool {
        guard let item = held[token], case .button = item.down.control else { return false }
        return item.down.transport == transport
    }

    func hasButton(owner: ObjectIdentifier) -> Bool {
        held.values.contains { item in
            guard case .button = item.down.control else { return false }
            return item.down.owner == owner
        }
    }

    func matchesKeyOwnerIfHeld(_ token: Token, owner: ObjectIdentifier) -> Bool {
        guard let item = held[token] else { return true }
        guard item.down.owner == owner else { return false }
        switch item.down.control {
        case .key, .modifier: return true
        default: return false
        }
    }

    mutating func didMove(_ token: Token, to point: CGPoint) {
        guard case .button = held[token]?.down.control else { return }
        held[token]?.lastPoint = point
    }

    func modifierFlags(for transport: Transport, ownedBy owner: ObjectIdentifier? = nil) -> UInt64 {
        held.values.reduce(UInt64.zero) { flags, other in
            guard other.down.transport == transport, owner == nil || other.down.owner == owner,
                  case let .modifier(_, mask) = other.down.control else { return flags }
            return flags | mask
        }
    }

    mutating func release(_ token: Token, emergency: Bool = false, beforeRelease: (() -> Void)? = nil) -> Release {
        guard let item = held.removeValue(forKey: token) else { return .absent }
        beforeRelease?()
        let flags = modifierFlags(for: item.down.transport)
        guard item.down.up(item.lastPoint, flags) ||
              item.down.retryUndispatchedUp && item.down.up(item.lastPoint, flags) else {
            releaseFailed = true
            return .unconfirmed
        }
        if emergency, let emergencyUp = item.down.emergencyUp, !emergencyUp(flags) {
            releaseFailed = true
            return .unconfirmed
        }
        return .posted
    }

    // The belief interval can discover that the person really activated the
    // app. Its matching Hold is spent without sending a deactivation.
    mutating func forgetActivation(_ token: Token) -> Bool {
        guard held[token]?.down.control == .activation else { return false }
        held.removeValue(forKey: token)
        return true
    }

    mutating func finish(owner: ObjectIdentifier, includingPersistent: Bool) -> Release {
        let outstanding = held.filter { _, item in
            item.down.owner == owner && item.down.control != .activation && (includingPersistent || !item.down.persistent)
        }.keys.sorted { $0.sequence > $1.sequence }
        for token in outstanding { _ = release(token, emergency: true) }
        if releaseFailed || held.values.contains(where: { $0.down.owner == owner && $0.down.control == .activation }) {
            return .unconfirmed
        }
        return outstanding.isEmpty ? .absent : .posted
    }

    mutating func releaseBeliefButtons(generation: UInt64) {
        let buttons = held.filter { _, item in
            guard case .button = item.down.control else { return false }
            return item.down.belief?.generation == generation
        }.keys.sorted { $0.sequence > $1.sequence }
        for token in buttons { _ = release(token) }
    }

    @discardableResult mutating func releaseAll() -> Bool {
        // Stop and yield run the belief interval's own cleanup first. A
        // pending decision keeps confirmation false until that owner settles it.
        let input = held.filter { $0.value.down.control != .activation }.keys.sorted { $0.sequence > $1.sequence }
        for token in input { _ = release(token, emergency: true) }
        return confirmed
    }
}

enum DriverGateCGStep {
    case down(DriverGateHoldBank.Down)
    case move(DriverGateHoldBank.Token, DriverGateHoldBank.Transport, CGPoint)
    case transient(DriverGateHoldBank.Transport)
    case nonCG
    case appKitReservation
}

enum DriverGateCGResult {
    case dispatched(DriverGateHoldBank.Token?)
    case stopped, person, expired, unresolved
}
