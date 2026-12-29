import AppKit
import ApplicationServices
import Carbon

struct DriverFocusSnapshot {
    let pid: Int32
    let processStart: String
    let window: CFTypeRef?
    var windowKnown = true
    func same(_ other: DriverFocusSnapshot) -> Bool {
        guard pid == other.pid, processStart == other.processStart else { return false }
        if let window = window, let otherWindow = other.window { return CFEqual(window, otherWindow) }
        return window == nil && other.window == nil
    }
}

struct DriverFocusFault: Error {
    let cause: Error
    let unhealthy: Bool
    let focusChanged: Bool
    let focusRestored: Bool
    let fakeActiveMs: Double
    var beliefUnconfirmed = false
    var cleanupFailed = false
    var beliefCleared = false
    var targetFrontmost = false
    var frontmostChangedAway = false
    var activationCancelled = false
}

private final class DriverFocusMainSample<T> {
    let ready = DispatchSemaphore(value: 0)
    private let lock = NSLock()
    private var expired = false
    private var value: T?
    func finish(_ read: () -> T?) {
        lock.lock(); let shouldRead = !expired; lock.unlock()
        guard shouldRead else { return }
        let sampled = read()
        lock.lock(); defer { lock.unlock() }
        guard !expired else { return }
        value = sampled; ready.signal()
    }
    func take(_ completed: Bool) -> T? {
        lock.lock(); defer { lock.unlock() }
        expired = true
        return completed ? value : nil
    }
}

// The closures are the OS boundary. Creating this provider never samples or posts.
struct DriverFocusProviders {
    var heldModifiers: () -> UInt64
    var snapshot: (Double) throws -> DriverFocusSnapshot
    var belief: (Int32, Double) throws -> Bool
    var makeEvent: (Bool) throws -> (Int32) throws -> Void
    var now: () -> Double
    var pause: (Double) -> Void
    var restore: (DriverFocusSnapshot, Int32, Double) throws -> Bool
    var frontmost: () throws -> DriverFocusSnapshot
    var personInputSince: (Double) -> Bool
    // Installed pid-only input is guarded by DriverPersonWatch. Global activity
    // and another app's focus must not also revoke that target's authority.
    var targetPersonWatch: Bool = false
    // K6-K8: true only for the system providers. Their activation event,
    // its deactivation and the previous-app restore go through DriverGate.
    // Fixture providers keep their injected closures.
    var gated: Bool = false
    func owner(_ budget: Double) throws -> DriverFocusSnapshot {
        if targetPersonWatch { return DriverFocusSnapshot(pid: 0, processStart: "target-watch", window: nil) }
        return try snapshot(budget)
    }
    func ownerChanged(_ owner: DriverFocusSnapshot, budget: Double) throws -> Bool {
        guard !targetPersonWatch else { return false }
        return !(try snapshot(budget)).same(owner)
    }

    private static func sampleMain<T>(timeout: Double = 0.05, _ read: @escaping () -> T?) throws -> T? {
        guard timeout.isFinite, timeout > 0 else { return nil }
        let sample = DriverFocusMainSample<T>()
        if Thread.isMainThread { sample.finish(read); return sample.take(true) }
        DispatchQueue.main.async(execute: { sample.finish(read) })
        guard sample.ready.wait(timeout: .now() + min(0.05, timeout)) == .success else {
            _ = sample.take(false)
            throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=frontmost-timeout", site: .focusBeliefKeyFocusUnavailable)
        }
        return sample.take(true)
    }

    static func frontmost() throws -> DriverFocusSnapshot {
        return try frontmost(timeout: 0.05)
    }
    private static func frontmost(timeout: Double) throws -> DriverFocusSnapshot {
        guard let sampled = try sampleMain(timeout: timeout, { () -> (pid: Int32, start: String)? in
            guard let app = NSWorkspace.shared.frontmostApplication, !app.isTerminated,
                  let start = start(app) else { return nil }
            return (app.processIdentifier, start)
        }) else {
            throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=frontmost", site: .focusBeliefKeyFocusUnavailable2)
        }
        return DriverFocusSnapshot(pid: sampled.pid, processStart: sampled.start, window: nil)
    }
    static func scopedTouchSince(_ started: Double) -> Bool {
        return DriverPersonTouches.shared.since(started)
    }

    static func start(_ app: NSRunningApplication) -> String? {
        let pid = app.processIdentifier
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        guard pid > 0, proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size,
              info.pbi_pid == UInt32(pid), info.pbi_status != 5,
              info.pbi_start_tvsec > 0, info.pbi_start_tvusec < 1_000_000 else { return nil }
        return "\(info.pbi_start_tvsec).\(info.pbi_start_tvusec)"
    }
    static func messagingBudget(_ budget: Double) -> Double {
        // AX's default is 6 s; live focus reads measured 0.2 to 12 ms. Allow
        // 100 ms for scheduling variance, bounded again by the caller's budgets.
        min(0.1, budget)
    }
    static func snapshot(_ initialBudget: Double) throws -> DriverFocusSnapshot {
        guard initialBudget.isFinite, initialBudget > 0 else { throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=snapshot-budget", site: .focusBeliefKeyFocusUnavailable3) }
        let began = ProcessInfo.processInfo.systemUptime
        let owner = try frontmost(timeout: min(0.05, initialBudget))
        let budget = initialBudget - max(0, ProcessInfo.processInfo.systemUptime - began)
        guard budget > 0 else { throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=snapshot-budget", site: .focusBeliefKeyFocusUnavailable4) }
        let ax = AXUIElementCreateApplication(owner.pid)
        AXUIElementSetMessagingTimeout(ax, Float(messagingBudget(budget)))
        var window: CFTypeRef?
        DriverGuardPhases.axCopy()
        let status = AXUIElementCopyAttributeValue(ax, kAXFocusedWindowAttribute as CFString, &window)
        guard status == .success || status == .noValue || status == .attributeUnsupported else {
            var fault = DriverFault("KEY_FOCUS_UNAVAILABLE", status == .cannotComplete
                ? "KEY_FOCUS_UNAVAILABLE step=snapshot-timeout" : "KEY_FOCUS_UNAVAILABLE step=snapshot-read", site: .focusBeliefSnapshotTimeout)
            fault.axAttribute = DriverRefusalDiagnostics.attribute(kAXFocusedWindowAttribute); fault.axError = status.rawValue; throw fault
        }
        guard window == nil || CFGetTypeID(window!) == AXUIElementGetTypeID() else { throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=snapshot-type", site: .focusBeliefKeyFocusUnavailable5) }
        return DriverFocusSnapshot(pid: owner.pid, processStart: owner.processStart, window: window,
                                   windowKnown: status == .success ? window != nil : status == .noValue && window == nil)
    }
    static func activationEvent(_ active: Bool, source: CGEventSource) throws -> CGEvent {
        let subtype: NSEvent.EventSubtype = active ? .applicationActivated : .applicationDeactivated
        guard let event = NSEvent.otherEvent(with: .appKitDefined, location: .zero, modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: 0, context: nil,
            subtype: subtype.rawValue, data1: 0, data2: 0), let cg = event.cgEvent else {
            throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=activation-event", site: .focusBeliefKeyFocusUnavailable6)
        }
        cg.setSource(source)
        guard let back = NSEvent(cgEvent: cg), back.type == .appKitDefined, back.subtype == subtype else {
            throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=activation-roundtrip", site: .focusBeliefKeyFocusUnavailable7)
        }
        return cg
    }
    // K8 (P9): restore only our accidental activation. Every base check stays
    // in front of the gate's restoreFront decision (D83). ArmedRestore has one
    // meaning at every producer (K8, L1, T6): activationRevision is sampled when
    // the route has just proved the owned process frontmost, so any activation
    // after that proof refuses; spaceRevision is the one from the start of
    // ownership, so a Space change during it refuses (Astra-2 11).
    static func restoreFront(_ previous: DriverFocusSnapshot, target: Int32, started: Double, armed: (UInt64, UInt64),
                             dispatch: (ArmedRestore) throws -> Void) throws -> Bool {
        let proved = DriverLaunchObserver.shared.revisions()
        let elapsed = ProcessInfo.processInfo.systemUptime - started
        guard elapsed >= 0, elapsed < 600, !scopedTouchSince(started),
              let owned = try? frontmost(), owned.pid == target,
              let app = NSRunningApplication(processIdentifier: previous.pid), !app.isTerminated,
              start(app) == previous.processStart else { return false }
        guard proved.1 == armed.1 else { return false }
        // Base: a failed activation is "not restored", never a new fault.
        do {
            try dispatch(ArmedRestore(previousPID: previous.pid, previousStart: previous.processStart, ownedPID: owned.pid,
                                  ownedStart: owned.processStart, activationRevision: proved.0, spaceRevision: armed.1,
                                  armedAt: started))
        } catch { return false }
        let until = ProcessInfo.processInfo.systemUptime + 0.1
        repeat {
            if let current = try? frontmost(),
               current.pid == previous.pid, current.processStart == previous.processStart { return true }
            Thread.sleep(forTimeInterval: 0.01)
        } while ProcessInfo.processInfo.systemUptime < until
        return false
    }
    static var system: DriverFocusProviders {
        return DriverFocusProviders(
            heldModifiers: { CGEventSource.flagsState(.hidSystemState).rawValue },
            snapshot: snapshot,
            belief: { pid, budget in
                guard budget.isFinite, budget > 0 else { throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=belief-read-budget", site: .focusBeliefKeyFocusUnavailable8) }
                let app = AXUIElementCreateApplication(pid)
                AXUIElementSetMessagingTimeout(app, Float(messagingBudget(budget)))
                var value: CFTypeRef?
                let status = AXUIElementCopyAttributeValue(app, kAXFrontmostAttribute as CFString, &value)
                guard status == .success else { var fault = DriverFault("KEY_FOCUS_UNAVAILABLE", status == .cannotComplete
                    ? "KEY_FOCUS_UNAVAILABLE step=belief-timeout" : "KEY_FOCUS_UNAVAILABLE step=belief-read", site: .focusBeliefBeliefTimeout)
                    fault.axAttribute = DriverRefusalDiagnostics.attribute(kAXFrontmostAttribute); fault.axError = status.rawValue; throw fault }
                guard let value = value, CFGetTypeID(value) == CFBooleanGetTypeID() else {
                    throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=belief-type", site: .focusBeliefKeyFocusUnavailable9)
                }
                return CFEqual(value, kCFBooleanTrue)
            },
            makeEvent: { _ in
                // The gate builds the activation event itself (K6). A system
                // provider reached without the gate refuses before any post.
                throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=gate-ticket", site: .focusBeliefProviderGateTicket)
            },
            now: { ProcessInfo.processInfo.systemUptime }, pause: { Thread.sleep(forTimeInterval: $0) },
            restore: { _, _, _ in true }, // permission only; the gate performs the restore
            frontmost: frontmost, personInputSince: scopedTouchSince, targetPersonWatch: true, gated: true)
    }
}

// Diagnostic output never blocks a guard, AX poll or Stop cleanup. A session
// bounds queued records even if its stderr consumer stops draining.
private final class DriverInputDiagnostics {
    static let shared = DriverInputDiagnostics()
    private let lock = NSLock()
    private let writer = DispatchQueue(label: "sleight.input-diagnostics")
    private var count = 0, verifyPending = 0, verifyCount = 0
    private var proofPending = 0, proofCount = 0
    func flushForFixture() { writer.sync {} }
    func emit(_ record: DriverObject) {
        let verify = ["dialog-wait", "safari-popup-proof", "safari-popup-read", "safari-popup-candidates", "safari-popup-check", "guarded-text", "fill-readback", "guarded-text-stop", "close-proof", "image-reveal", "web-reveal", "web-reveal-retry", "text-epoch-proof", "safari-value-focus", "safari-value-census", "text-belief-focus", "gnat1-compare"].contains(record["event"] as? String ?? "")
        lock.lock()
        let proof = record["event"] as? String == "person-proof"
        if proof {
            guard proofPending < 32, proofCount < 4096 else { lock.unlock(); return }
            proofPending += 1; proofCount += 1
        } else if verify {
            guard verifyPending < 32, verifyCount < 4096 else { lock.unlock(); return }
            verifyPending += 1; verifyCount += 1
        } else {
            // A dense AX comparison trace must leave room for pointer receipts.
            let limit = record["event"] as? String == "pointer-scroll-drag" ? 64 : 56
            guard count < limit else { lock.unlock(); return }
            count += 1
        }
        lock.unlock()
        writer.async {
            defer {
                if proof {
                    self.lock.lock(); self.proofPending -= 1; self.lock.unlock()
                }
                if verify {
                    self.lock.lock(); self.verifyPending -= 1; self.lock.unlock()
                }
            }
            if var data = try? JSONSerialization.data(withJSONObject: record, options: [.sortedKeys]) {
                data.append(10); FileHandle.standardError.write(data)
            }
        }
    }
}
func driverInputDiagnostic(_ record: DriverObject) { DriverInputDiagnostics.shared.emit(record) }
func driverFlushInputDiagnosticsForFixture() { DriverInputDiagnostics.shared.flushPopupForFixture(); DriverInputDiagnostics.shared.flushForFixture() }

// Recovery state must reach the parent at the activation boundary. Click and
// menu and key beliefs use the same authenticated record and recovery implementation.
func driverBeliefRecovery(_ state: String, pid: Int, start: String, windowID: String, ownedActivationRequired: Bool = false) {
    var record: DriverObject = ["event": "menu-belief-recovery", "state": state,
        "pid": pid, "processStart": start, "windowId": windowID]
    if ownedActivationRequired { record["ownedActivationRequired"] = true }
    if var data = try? JSONSerialization.data(withJSONObject: record, options: [.sortedKeys]) {
        data.append(10); FileHandle.standardError.write(data)
    }
}

private final class DriverBeliefClear {
    private let lock = NSLock()
    private var value: (frontmost: Bool, at: Double)?
    // A chord and its release race for this one start. If release wins,
    // the unsent chord needs a fresh interval. Otherwise the owner handles cleanup.
    private var claimed = false
    func claimStart() -> Bool {
        lock.withLock {
            guard !claimed else { return false }
            claimed = true
            return true
        }
    }
    func record(frontmost: Bool, at: Double) {
        lock.lock(); value = (frontmost, at); lock.unlock()
    }
    func sample() -> (frontmost: Bool, at: Double)? { lock.lock(); defer { lock.unlock() }; return value }
}

// A literal Safari write is a separate request. Preserve every observation,
// including failed samples, without changing the ordinary focus receipt.
final class DriverSafariOwnership {
    private(set) var owner: DriverFocusSnapshot?
    init(_ first: DriverFocusSnapshot?) { owner = first?.windowKnown == true ? first : nil }
    func observe(_ sample: DriverFocusSnapshot?, processOnly: Bool = false) {
        guard let original = owner, let sample, sample.pid == original.pid,
              sample.processStart == original.processStart,
              processOnly || sample.windowKnown && sample.same(original) else { owner = nil; return }
    }
}

final class DriverFocusBelief {
    let providers: DriverFocusProviders
    let trace: (DriverObject) -> Void
    init(providers: DriverFocusProviders = .system, trace: @escaping (DriverObject) -> Void = { record in driverInputDiagnostic(record) }) { self.providers = providers; self.trace = trace }
    // A physical modifier can turn text into a clipboard command (protection 7),
    // and holding it is the person's touch (protection 2): wait until they let go,
    // then continue (strip2 F6). `check` carries Stop, Escape and the deadline.
    // Secure input is checked per key post by the input ticket, for the approved
    // app only (strip2 F1).
    func preflight(check: () throws -> Void) throws {
        let mask: UInt64 = 0x20000 | 0x40000 | 0x80000 | 0x100000 | 0x800000
        guard !providers.targetPersonWatch else { return }
        while providers.heldModifiers() & mask != 0 {
            try check()
            providers.pause(0.02)
        }
    }
    func restoreAfterAction(_ previous: DriverFocusSnapshot, pid: Int32, started: Double,
                            attempted: Bool, budget: Double, armed: (UInt64, UInt64)? = nil,
                            gateTicket: (() throws -> DriverGateTicket)? = nil,
                            realPrevious: DriverFocusSnapshot? = nil,
                            safari: DriverSafariOwnership? = nil) throws -> (changed: Bool, restored: Bool, snapshotFailed: Bool) {
        if providers.targetPersonWatch && !attempted { return (false, false, false) }
        let final: DriverFocusSnapshot?
        var snapshotFailed = false
        do { final = try providers.snapshot(DriverFocusProviders.messagingBudget(budget)) }
        catch { final = nil; snapshotFailed = true }
        safari?.observe(final)
        // Process identity alone can restore an activation, but cannot prove window focus.
        // gopen5: a target person watch's owner is a PID 0 sentinel, never a real snapshot. The interval's real
        // foreground, sampled before it activated, is the comparison when it is known.
        let changed = snapshotFailed || final?.same(realPrevious ?? previous) != true
        traceTextBeliefFocus(previous, attempted: attempted, changed: changed, snapshotFailed: snapshotFailed)
        guard attempted, final == nil || final?.pid == pid, previous.pid != pid, !providers.personInputSince(started) else {
            return (changed, false, snapshotFailed)
        }
        var current = try? providers.frontmost()
        safari?.observe(current, processOnly: true)
        if current == nil {
            providers.pause(0.02)
            current = try? providers.frontmost()
        }
        // The restore closure rechecks the target and the recorded original
        // process. A failed advisory sample must not strand our activation.
        let sameProcess = current.map { $0.pid == pid && (final == nil || $0.processStart == final?.processStart) } ?? true
        guard sameProcess && !providers.personInputSince(started) else { return (changed, false, snapshotFailed) }
        guard providers.gated else { return (changed, try providers.restore(previous, pid, started), snapshotFailed) }
        // Gated providers' restore closure is the caller's permission (the system
        // providers allow it; a caller that overrides it with false opts out).
        guard try providers.restore(previous, pid, started) else { return (changed, false, snapshotFailed) }
        // Without a ticket and an armed revision there is no authorized restore.
        guard let gateTicket, let armed else { return (changed, false, snapshotFailed) }
        let restored = try DriverFocusProviders.restoreFront(previous, target: pid, started: started, armed: armed) { record in
            _ = try DriverGate.post(.restoreFront(record), gateTicket())
        }
        return (changed, restored, snapshotFailed)
    }

    func run(pid: Int32, background: Bool = true, restoreFocus: Bool = true,
             // gopen5: a tagged browser chord compares the real foreground before and after its interval.
             realForeground: Bool = false,
             safari: DriverSafariOwnership? = nil,
             check: @escaping () throws -> Void, identity: @escaping () throws -> Void,
             cheapCheck: (() throws -> Void)? = nil,
             witnessStarted: Double? = nil,
             clickWitnessTiming: DriverGuardPhases? = nil,
             witnessAge: ((Double) -> Void)? = nil,
             cleanupIdentity: (() throws -> Void)? = nil,
             launchCheck: @escaping () throws -> Void = {},
             remaining: @escaping () -> Double = { 30 },
             guardCost: @escaping (Double) -> Void = { _ in },
             cleanupCost: (Double) -> Void = { _ in },
             cleanupReserve: @escaping () -> Double = { 0.02 },
             intervalLimit: Double = 0.4,
             clickInterval: Bool = false,
             cleanupAfterInterval: Bool = false,
             keyInterval: Bool = false, retryUnsentChord: Bool = false,
             inputRelease: DriverInputRelease? = nil,
             stopRequested: @escaping () -> Bool = { false },
             projection: () -> DriverObject = { [:] },
             clickBudgetCause: @escaping () -> Int = { 0 },
             pointerFailureSite: @escaping (Error?) -> Int? = { _ in nil },
             activationExtended: @escaping () -> Void = {},
             bodyBudgetLeft: @escaping () -> Double = { 0 },
             willActivate: @escaping () -> Void = {},
             intervalState: @escaping (Bool) -> Void = { _ in },
             admit: () throws -> Void = {},
             // gcell1 review round 1 (Astra 2): the request's input ticket, checked right before the activation is
             // posted on the unmanaged path (a managed post passes the registry, which checks it).
             activationTicket: () throws -> Void = {},
             // K6-K8: the request's gate ticket. A system provider with no
             // ticket refuses before its activation (fail closed).
             gateTicket: (() throws -> DriverGateTicket)? = nil,
             keySendTrace: DriverKeySendTrace? = nil,
             body: (_ guardInput: () throws -> Void, _ fakeActiveMs: () -> Double) throws -> DriverObject) throws -> DriverObject {
        let previousPhases = Thread.current.threadDictionary[DriverGuardPhases.key]
        let phases = clickWitnessTiming ?? DriverGuardPhases()
        Thread.current.threadDictionary[DriverGuardPhases.key] = phases
        defer { Thread.current.threadDictionary[DriverGuardPhases.key] = previousPhases }
        func phaseInterval(_ active: Bool) { phases.active = active; intervalState(active) }
        try DriverGuardPhases.measure("securePreflight") { try preflight(check: cheapCheck ?? check) }
        let started = providers.now()
        let previous = try background ? DriverFocusSnapshot(pid: pid, processStart: "", window: nil) : providers.frontmost()
        // Command and Control chords opt into belief. Plain keys and text
        // keep background delivery, and an already frontmost target needs none.
        let needsBelief = !background && previous.pid != pid
        let managedBelief = keyInterval || clickInterval
        let gatedChord = needsBelief && keyInterval && retryUnsentChord && providers.gated && inputRelease != nil
        func activationSend(_ operation: (Int32) throws -> Void, _ phase: DriverKeySendTrace.Phase) throws {
            do {
                try operation(pid)
                keySendTrace?.record(phase, .posted)
            } catch {
                let fault = error as? DriverFault
                let failed = fault == nil || fault?.disposition["delivery"] as? String == "unknown"
                keySendTrace?.record(phase, failed ? .failed : .refused, error)
                throw error
            }
        }
        // Both allocations precede the first post. Restoration is available even
        // when activation delivery throws after accepting its event.
        // The activation Hold is this interval's ownership record. The
        // deactivation is its unhold, which needs no ticket after Stop.
        // Stop and the belief timer reach it on other threads (review 1, Sonnet 6).
        // The owner keeps a cleanup decision made before the Hold arrives and
        // applies exactly one: deactivate, or leave the person's app alone
        // (round 4, Astra; ggate2 request 3).
        let activationOwner = DriverGateActivationOwner()
        // Review 5, Astra 10: a leave-foreground decision whose abandonment fails
        // (another app came forward between the samples) still spends this exact
        // Hold, so the settled owner never strands it.
        func applyActivationCleanup(_ cleanup: DriverGateActivationOwner.Cleanup?) throws {
            guard let cleanup else { return }
            do { try cleanup.apply() }
            catch {
                guard case .leaveForeground = cleanup.decision else { throw error }
                try DriverGate.unhold(cleanup.hold)
            }
        }
        let enterBelief: ((Int32) throws -> Void)?, deactivate: ((Int32) throws -> Void)?
        if needsBelief && providers.gated {
            guard let gateTicket else { throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=gate-ticket", site: .focusBeliefAdmissionGateTicket) }
            enterBelief = { _ in
                let hold = try DriverGate.post(.activation(witnessStarted: nil), gateTicket())
                guard let hold else {
                    throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=activation-unowned", site: .focusBeliefUnownedPendingActivation)
                }
                // Stop or a person yield already settled the cleanup: apply it
                // to this Hold once and end the interval.
                if let cleanup = try activationOwner.attach(hold) {
                    try applyActivationCleanup(cleanup)
                    try check()
                }
            }
            // Before the Hold arrives this records the decision for attach.
            // After a settled owner there is nothing left to deactivate.
            deactivate = { _ in try applyActivationCleanup(activationOwner.settle(.deactivate)) }
        } else {
            enterBelief = needsBelief ? try providers.makeEvent(true) : nil
            deactivate = needsBelief ? try providers.makeEvent(false) : nil
        }
        var attempted = false, changed = false, restored = false, unhealthy = false
        var establishingBelief = false
        var effectiveInterval = clickInterval ? 0.4 : intervalLimit
        if keyInterval { effectiveInterval = 0.4 }
        var clickSamples = [DriverObject](), phaseIndexes: [String: [Int]] = [:]
        defer { for record in clickSamples { trace(record) } }
        var failure: Error?, cleanupFailure: Error?, result: DriverObject = [:]
        var targetFrontmost = false
        var frontmostAfterPID: Int32 = -1
        var timeToTrueMs = -1.0, timeToClearMs = -1.0
        var frontmostChangedAway = false
        defer { phaseInterval(false) }
        func checkLaunch() throws { try launchCheck() }
        var clearing = false
        var activeStarted: Double?, activeEnded: Double?, clearStarted: Double?
        let beliefClear = DriverBeliefClear()
        var guardMs = 0.0, snapshotMs = 0.0, beliefMs = 0.0, restoreMs = 0.0
        var checkMs = 0.0, identityMs = 0.0, preflightMs = 0.0, guardCount = 0, largestActiveIdentityMs = 0.0
        func sample<T>(_ total: inout Double, _ body: () throws -> T) rethrows -> T {
            let began = providers.now()
            defer { total += max(0, (providers.now() - began) * 1000) }
            return try body()
        }
        func elapsed() -> Double {
            guard let start = activeStarted else { return 0 }
            let ended = managedBelief ? beliefClear.sample()?.at ?? activeEnded : activeEnded
            return max(0, (ended ?? providers.now()) - start)
        }
        func checkInterval() throws {
            if stopRequested() || inputRelease?.revoked == true { throw DriverFault("USER_STOPPED", site: .focusBeliefUserStopped) }
        }
        func clickPhase(_ phase: String, _ belief: Int = -1) {
            guard clickInterval else { return }
            var record: DriverObject = ["event": "click-belief", "phase": phase,
                "elapsedMs": elapsed() * 1000, "budgetLeftMs": max(0, effectiveInterval - elapsed()) * 1000,
                "bodyBudgetLeftMs": max(0, bodyBudgetLeft()),
                "budgetCause": clickBudgetCause() == 0 && (failure as? DriverFault)?.message == "KEY_FOCUS_UNAVAILABLE step=belief-read-budget" ? 3 : clickBudgetCause(),
                "frontmostBeforePID": Int(previous.pid), "frontmostAfterPID": Int(frontmostAfterPID),
                "targetPID": Int(pid), "belief": belief, "timeToTrueMs": timeToTrueMs, "timeToClearMs": timeToClearMs]
            record["call"] = DriverRefusalDiagnostics.call
            if phase == "complete" {
                let primarySite = (failure as? DriverFault)?.diagnosticSite ?? pointerFailureSite(failure)
                let cleanupSite = (cleanupFailure as? DriverFault)?.diagnosticSite
                record["failureSite"] = primarySite
                record["cleanupSite"] = cleanupSite
                // Emit after cleanup on the refusal allowance. Earlier AX
                // comparisons can exhaust the ordinary timing allowance.
                DriverRefusalDiagnostics.recordClickFailure(primary: primarySite, cleanup: cleanupSite,
                    elapsedMs: elapsed() * 1000)
            }
            let indexes = phaseIndexes[phase] ?? []
            let cap = ["belief-true", "belief-clear"].contains(phase) ? 2 : 1
            if indexes.count < cap {
                phaseIndexes[phase, default: []].append(clickSamples.count); clickSamples.append(record)
            } else if cap == 2 { clickSamples[indexes[1]] = record }
        }
        func realFrontmost() throws -> DriverFocusSnapshot {
            frontmostAfterPID = -1
            let real = try providers.frontmost()
            frontmostAfterPID = real.pid
            return real
        }
        func observe(_ budget: Double) throws {
            if clearing, let safari { safari.observe(try? providers.snapshot(budget)) }
            if clickInterval && clearing {
                let real = try realFrontmost()
                if real.pid != previous.pid || real.processStart != previous.processStart {
                    changed = true; frontmostChangedAway = real.pid != pid
                }
                return
            }
            if !providers.targetPersonWatch {
                let current = try sample(&snapshotMs, { try providers.snapshot(budget) })
                frontmostAfterPID = current.pid
                if !current.same(previous) { changed = true }
                if current.pid != pid && (current.pid != previous.pid || current.processStart != previous.processStart) {
                    frontmostChangedAway = true
                }
            }
        }
        func clearBelief() throws {
            if gatedChord ? beliefClear.claimStart() : !attempted { return }
            // The reader thread uses process identity only, never an AX witness.
            try (cleanupIdentity ?? identity)()
            if clickInterval || providers.personInputSince(started) {
                let real = try providers.frontmost()
                if real.pid == pid {
                    // The person owns the target: forget the activation Hold so no
                    // later cleanup deactivates their app. A Hold not yet attached
                    // keeps this decision, and a later deactivate cannot undo it.
                    try applyActivationCleanup(activationOwner.settle(.leaveForeground(.init(pid: real.pid, start: real.processStart))))
                    beliefClear.record(frontmost: true, at: providers.now()); return
                }
            }
            if let deactivate { try activationSend(deactivate, .deactivation) }
            beliefClear.record(frontmost: false, at: providers.now())
        }
        var activationBoundary = false
        let guardInput = {
            let began = self.providers.now()
            defer {
                // The initial bind runs before fake activation and is not a post cost.
                if activeStarted != nil { guardCost(max(0, (self.providers.now() - began) * 1000)) }
            }
            try checkLaunch()
            try checkInterval()
            guardCount += 1
            try sample(&guardMs) {
                try sample(&checkMs) { try (activeStarted == nil && !activationBoundary ? check : cheapCheck ?? check)() }
                let identityBegan = self.providers.now()
                try sample(&identityMs) { try identity() }
                if activeStarted != nil {
                    largestActiveIdentityMs = max(largestActiveIdentityMs, (self.providers.now() - identityBegan) * 1000)
                }
                try sample(&preflightMs) { try DriverGuardPhases.measure("securePreflight") { try self.preflight(check: cheapCheck ?? check) } }
            }
            // A guard can itself stall. Report the interval cap before asking
            // an AX provider to sample with a budget that is already exhausted.
            try checkInterval()
        }
        do {
            try guardInput()
            if let enterBelief = enterBelief {
                establishingBelief = true
                try DriverGuardPhases.measure("person") { try admit() }
                func activationGuard() throws {
                    if managedBelief, cheapCheck != nil {
                        activationBoundary = true; defer { activationBoundary = false }; try guardInput()
                    }
                    if let oldest = witnessStarted { witnessAge?(self.providers.now() - oldest) }
                }
                try activationGuard()
                // Write the click recovery record before acquiring the release lock.
                // A blocked pipe must not delay the reader's Stop handling.
                if clickInterval { willActivate() }
                let postActivation = {
                    if !clickInterval { willActivate() }
                    // Recovery output can wait for its pipe. Recheck at the
                    // actual activation boundary after that write as well.
                    try activationGuard()
                    if gatedChord && !beliefClear.claimStart() { return }
                    attempted = true; activeStarted = self.providers.now()
                    phaseInterval(true); clickPhase("activation"); try activationSend(enterBelief, .activation)
                }
                if managedBelief, let registry = inputRelease, providers.gated {
                    // K6 (ggconvD): the gate reads AX before it dispatches, so the
                    // activation cannot run inside the registry's send without making
                    // Stop wait on Accessibility (design 3.8). The base send still runs
                    // every check it had (D83): Stop latch, interrupted unit, witness,
                    // yielding, the registry ticket check, the belief lane's release,
                    // its released-set entry and generation. Its send is empty.
                    try registry.runLegacyDispatch("belief", release: clearBelief) {}
                    try postActivation()
                    try checkInterval()
                    if !activationOwner.holding { try guardInput() }
                } else if managedBelief, let registry = inputRelease {
                    // Injected fixture providers keep the base registry send.
                    try registry.runLegacyDispatch("belief", release: clearBelief) {
                        try postActivation()
                    }
                } else {
                    try activationTicket(); try postActivation()
                    if providers.gated && !activationOwner.holding {
                        throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=activation-unowned", site: .focusBeliefUnownedActivation)
                    }
                }
                establishingBelief = false
            }
            // Start with a 20 ms estimate and retain measured cleanup across
            // intervals. Every cleanup read also has a fresh hard interval bound.
            cleanupCost(largestActiveIdentityMs + 20)
            // A release during the gate can also settle the Hold before attach.
            // Let the keyboard loop retry without posting a single key in either case.
            if !gatedChord || activationOwner.holding {
                clickPhase("body"); result = try body(guardInput, { elapsed() * 1000 })
            }
            try checkInterval()
        } catch { failure = error }
        let cleanupStarted = providers.now()
        if managedBelief && !attempted { inputRelease?.clear("belief") }
        if attempted, let deactivate = deactivate {
            do {
                if managedBelief, let registry = inputRelease {
                    try registry.unwind("belief", clearBelief)
                } else if managedBelief { try clearBelief() }
                if managedBelief, let cleared = beliefClear.sample() {
                    if clickInterval && !cleared.frontmost { clickPhase("deactivation") }
                    targetFrontmost = cleared.frontmost
                    if cleared.frontmost { activeEnded = cleared.at } else { clearStarted = cleared.at }
                }
                var ownerFront: DriverFocusSnapshot?
                if !managedBelief && (!restoreFocus || providers.personInputSince(started)) {
                    let real: DriverFocusSnapshot
                    do { real = try realFrontmost() }
                    catch {
                        // Fix check, Astra 6: with the foreground unreadable, the gate's
                        // guarded exact-Hold release decides; the cleanup stays unresolved.
                        try? applyActivationCleanup(activationOwner.settle(.deactivate))
                        throw error
                    }
                    targetFrontmost = real.pid == pid && previous.pid != pid
                    ownerFront = real
                }
                if targetFrontmost {
                    // The person now owns the target. Deactivation would make
                    // their real active app believe it is inactive. The first
                    // corroborated sample makes the one decision; a failed abandonment
                    // still spends the Hold (review 6, Astra 6).
                    if let real = ownerFront ?? (try? realFrontmost()), real.pid == pid {
                        do { try applyActivationCleanup(activationOwner.settle(.leaveForeground(.init(pid: real.pid, start: real.processStart)))) }
                        catch { unhealthy = true; if failure == nil { failure = error } }
                    }
                    changed = true; activeEnded = providers.now()
                } else {
                    // Deactivate even after takeover/deadline, with identity intact.
                    if !managedBelief {
                        clearStarted = providers.now(); try (cleanupIdentity ?? identity)(); try activationSend(deactivate, .deactivation)
                    }
                    clearing = true
                    activeEnded = beliefClear.sample()?.at ?? providers.now()
                    timeToClearMs = max(0, (activeEnded! - (clearStarted ?? cleanupStarted)) * 1000)
                }
            } catch { unhealthy = true; cleanupFailure = error; if failure == nil { failure = error } }
        }
        let beliefCleanupFailed = unhealthy
        phaseInterval(false)
        do { try checkInterval() } catch { if failure == nil { failure = error } }
        let fakeActiveMs = elapsed() * 1000
        // The launch guard owns its one restoration attempt. Keyboard cleanup
        // cannot retry after an activation first seen during keyboard belief.
        do { try checkLaunch() } catch { if failure == nil { failure = error } }
        if attempted {
            clickPhase("complete", activeEnded != nil && !targetFrontmost ? 0 : -1)
            let cleanupMs = max(0, (providers.now() - cleanupStarted) * 1000)
            cleanupCost(cleanupMs)
            var record: DriverObject = ["event": "keyboard-belief", "fakeActiveMs": fakeActiveMs, "beliefCleared": activeEnded != nil && !targetFrontmost,
                "elapsedMs": max(0, (providers.now() - started) * 1000), "guardMs": guardMs,
                "snapshotMs": snapshotMs, "beliefMs": beliefMs, "restoreMs": restoreMs,
                "checkMs": checkMs, "identityMs": identityMs, "preflightMs": preflightMs, "guardCount": guardCount, "cleanupMs": cleanupMs]
            if let oldest = witnessStarted, let posted = activeStarted {
                record["phaseAMs"] = max(0, (started - oldest) * 1000)
                record["witnessAgeMs"] = (posted - oldest) * 1000
            }
            for (key, value) in phases.record { record[key] = value }
            let decision = projection()
            for key in ["estimatedKeyMs", "projectedMs", "cleanupReserveMs", "finalGuardMs", "strokePosts", "yielded"] {
                record[key] = decision[key]
            }
            if let fault = failure as? DriverFault, fault.code == "KEY_FOCUS_UNAVAILABLE" { record["fault"] = fault.message }
            trace(record)
        }
        if let failure = failure {
            let launch = (failure as? DriverFault)?.disposition ?? [:]
            throw DriverFocusFault(cause: failure, unhealthy: unhealthy || (failure as? DriverFault)?.unhealthy == true,
                focusChanged: changed || launch["focusChanged"] as? Bool == true,
                focusRestored: restored || launch["focusRestored"] as? Bool == true, fakeActiveMs: fakeActiveMs,
                beliefUnconfirmed: establishingBelief, cleanupFailed: beliefCleanupFailed,
                beliefCleared: activeEnded != nil && !(establishingBelief && inputRelease?.failed == true),
                targetFrontmost: targetFrontmost, frontmostChangedAway: frontmostChangedAway,
                activationCancelled: managedBelief && !attempted)
        }
        result["focusChanged"] = changed; result["focusRestored"] = restored
        result["fakeActiveMs"] = fakeActiveMs
        result["targetFrontmost"] = targetFrontmost
        result["frontmostChangedAway"] = frontmostChangedAway
        return result
    }
}

extension DriverInputDiagnostics {
    private static let popupSampler = DispatchQueue(label: "sleight.popup-diagnostics", qos: .utility)
    private static let popupSlots = DispatchSemaphore(value: 2)

    func flushPopupForFixture() { Self.popupSampler.sync {} }

    func samplePopup(to output: @escaping () -> FileHandle?, _ build: @escaping () -> DriverObject) {
        // Charge each sample to the existing verify allowance before doing AX work.
        guard Self.popupSlots.wait(timeout: .now()) == .success else { return }
        lock.lock()
        guard verifyPending < 32, verifyCount < 4096 else {
            lock.unlock(); Self.popupSlots.signal(); return
        }
        verifyPending += 1; verifyCount += 1
        lock.unlock()
        Self.popupSampler.async {
            let bytes: Data?
            if let file = output(), var data = try? JSONSerialization.data(withJSONObject: build(), options: [.sortedKeys]) {
                data.append(10)
                try? file.write(contentsOf: data)
                bytes = data
            } else {
                bytes = nil
            }
            self.writer.async {
                defer {
                    self.lock.lock(); self.verifyPending -= 1; self.lock.unlock()
                    Self.popupSlots.signal()
                }
                if let bytes = bytes { FileHandle.standardError.write(bytes) }
            }
        }
    }
}

private extension DriverFocusBelief {
    func traceTextBeliefFocus(_ previous: DriverFocusSnapshot, attempted: Bool, changed: Bool, snapshotFailed: Bool) {
        guard attempted, DriverRefusalDiagnostics.operation == 4, let call = DriverRefusalDiagnostics.call else { return }
        let sentinel = previous.pid == 0 && previous.processStart == "target-watch"
        trace(["event": "text-belief-focus", "version": 1, "call": call,
            "sentinel": sentinel ? 1 : 0, "sample": snapshotFailed ? 3 : changed ? 2 : 1])
    }
}

func driverSamplePopupDiagnostic(to output: @escaping () -> FileHandle?, _ build: @escaping () -> DriverObject) {
    DriverInputDiagnostics.shared.samplePopup(to: output, build)
}

private extension DriverInputDiagnostics {
    func reservePrivate() -> ((@escaping () -> Void) -> Void)? {
        lock.lock()
        guard verifyPending < 32, verifyCount < 4096 else { lock.unlock(); return nil }
        verifyPending += 1; verifyCount += 1
        lock.unlock()
        return { write in
            self.writer.async {
                defer { self.lock.withLock { self.verifyPending -= 1 } }
                write()
            }
        }
    }
}
func driverReservePrivateDiagnostic() -> ((@escaping () -> Void) -> Void)? {
    DriverInputDiagnostics.shared.reservePrivate()
}
