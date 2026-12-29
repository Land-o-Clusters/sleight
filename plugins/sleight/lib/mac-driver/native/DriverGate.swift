import Foundation
import AppKit
import ApplicationServices
import CoreGraphics

// Each logical request retains its first sample. A proved pause appends a
// receipt covering a particular prefix of observations, without rebasing it.
final class DriverGatePersonHistory {
    enum Evidence: Equatable { case pointer, keyboard, uncertain }
    enum Verdict: Equatable { case quiet, pointerPause, takenOver }

    struct Baseline {
        let at: Double
        let counters: [UInt32: UInt64]?
        let keyboardHeld: Bool?
        let pointerHeld: Bool?
        let touchEpoch: UInt64
        let strict: Bool
        let tap: TapCheckpoint?
        let parentToken: String?
        var pointerLocation: CGPoint? = nil
        var pointerPID: Int? = nil
        var frontmostPID: Int? = nil
    }

    struct TapCheckpoint: Equatable {
        let sequence: UInt64
        let lossGeneration: UInt64
        var up = true
    }

    struct TapEvent {
        let sequence: UInt64
        let kind: Evidence?
        let at: Double
    }

    struct Observation {
        let kind: Evidence
        let at: Double
    }

    struct Resumption {
        let through: Int
    }

    final class QuietSample {
        let through: Int
        let at: Double
        fileprivate init(through: Int, at: Double) { self.through = through; self.at = at }
    }

    let first: Baseline
    private let lock = NSLock()
    private var observations: [Observation] = []
    private var resumptions: [Resumption] = []
    private var pending: Verdict = .quiet
    private var pendingTouch = false
    private var outstandingQuiet: QuietSample?
    private var lastPointer: Double = -.infinity
    private var effectsStarted = 0
    private var keyboardCounters: [UInt32: UInt64]?
    private var lastSampleAt: Double
    private var tap: TapCheckpoint?
    private var includedParentTap = false
    private var pendingTapSequences: Set<UInt64> = []
    private var returnedRow = false
    func markRowReturned() { lock.withLock { returnedRow = true } }
    var rowReturned: Bool { lock.withLock { returnedRow } }
    func whileQuiet(_ sendRelease: () -> Bool) -> Bool {
        lock.withLock { pending == .quiet && pendingTapSequences.isEmpty && sendRelease() }
    }

    static let keyboardTypes: [UInt32] = [10, 11, 12]

    init(_ baseline: Baseline) {
        first = baseline
        lastSampleAt = baseline.at
        tap = baseline.tap
        keyboardCounters = baseline.counters
    }

    var verdict: Verdict { lock.withLock { pending } }
    var effectCount: Int { lock.withLock { effectsStarted } }
    var effectWasStarted: Bool { lock.withLock { effectsStarted != 0 } }
    var hasSingleStartedEffect: Bool { lock.withLock { effectsStarted == 1 } }
    var observationCount: Int { lock.withLock { observations.count } }
    var lastResumption: Resumption? { lock.withLock { resumptions.last } }
    var requiresTap: Bool { lock.withLock { tap?.up == true } }
    var tapSequence: UInt64? { lock.withLock { tap?.sequence } }
    var pendingPointerAt: Double? { lock.withLock { pending == .pointerPause ? lastPointer : nil } }

    // The writer performs only an in-memory selection here. An observation
    // ordered before this handoff can still change the prepared disposition.
    func withPublishEvidence<T>(reportedPointerPause: Bool = false, _ seal: (Bool, Bool) -> T) -> T {
        withPublishEvidence(reportedPointerPause: reportedPointerPause) { person, pointer, _ in seal(person, pointer) }
    }

    func withPublishEvidence<T>(reportedPointerPause: Bool = false, _ seal: (Bool, Bool, Bool) -> T) -> T {
        lock.withLock {
            let person = pending == .takenOver || pending == .pointerPause && !reportedPointerPause || !pendingTapSequences.isEmpty
            // A callback ahead of the ring cursor can hide an earlier key.
            let cursor = tap?.sequence ?? 0
            let hasGap = pendingTapSequences.max().map { $0 < cursor || $0 - cursor != UInt64(pendingTapSequences.count) } ?? false
            return seal(person, pending == .pointerPause && !hasGap, pending == .takenOver && !pendingTouch)
        }
    }

    func observe(_ evidence: Evidence, at: Double) {
        lock.withLock { observeLocked(evidence, at: at) }
    }

    func observeTap(_ evidence: Evidence, sequence: UInt64, at: Double) {
        lock.withLock {
            guard sequence > (tap?.sequence ?? 0), pendingTapSequences.insert(sequence).inserted else { return }
            observeLocked(evidence, at: at)
            if pendingTapSequences.count > 4096 {
                pendingTapSequences.removeAll()
                observeLocked(.uncertain, at: at)
            }
        }
    }

    func includeParentTap(_ parent: TapCheckpoint?, retained: [TapEvent] = []) {
        lock.withLock {
            guard !includedParentTap else { return }
            includedParentTap = true
            guard let parent else { return }
            // D113: loss before request start is advisory. Keep affirmative
            // events the tap recorded during that interval and the new cursor.
            if let tap, tap.lossGeneration != parent.lossGeneration {
                for event in retained where event.sequence > parent.sequence && event.sequence <= tap.sequence {
                    if let kind = event.kind { observeLocked(kind, at: event.at) }
                }
                return
            }
            if tap == nil || parent.sequence < tap!.sequence { tap = parent }
        }
    }

    // Observer delivery may race the polling thread. Only the complete ordered
    // ring advances the cursor, and an observer entry suppresses that exact event.
    func reconcileTap(_ sample: TapCheckpoint?, events: [TapEvent], at: Double) {
        lock.withLock {
            guard pending != .takenOver else { return }
            guard let before = tap else {
                tap = sample
                if let sample { pendingTapSequences = pendingTapSequences.filter { $0 > sample.sequence } }
                return
            }
            // A listener that was down when the request began can remain
            // unavailable. If it recovers, the cursor still precedes its
            // first recovered event. An already running listener cannot vanish.
            if sample == nil, !before.up { return }
            guard let sample, sample.lossGeneration == before.lossGeneration,
                  sample.sequence >= before.sequence, sample.up || !before.up else {
                observeLocked(.uncertain, at: at); return
            }
            var cursor = before.sequence
            for event in events where event.sequence > before.sequence {
                guard event.sequence - 1 == cursor, event.sequence <= sample.sequence else {
                    observeLocked(.uncertain, at: at); return
                }
                cursor = event.sequence
                if pendingTapSequences.remove(cursor) == nil, let kind = event.kind { observeLocked(kind, at: event.at) }
            }
            guard cursor == sample.sequence else { observeLocked(.uncertain, at: at); return }
            tap = sample
        }
    }

    private func observeLocked(_ evidence: Evidence, at: Double) {
        outstandingQuiet = nil
        observations.append(Observation(kind: evidence, at: at))
        if evidence != .uncertain && at.isFinite && at >= 0 {
            pendingTouch = true
            lastPointer = max(lastPointer, at)
            if pending == .quiet { pending = .pointerPause }
        } else {
            pending = .takenOver
        }
    }

    func compareKeyboard(counters: [UInt32: UInt64]?, at: Double, inScope: Bool = true) {
        lock.withLock {
            guard at.isFinite, at >= lastSampleAt, let before = keyboardCounters, let counters else {
                observeLocked(.uncertain, at: at); return
            }
            for type in Self.keyboardTypes {
                guard let prior = before[type], let current = counters[type], current >= prior else {
                    observeLocked(.uncertain, at: at); return
                }
                if inScope && current != prior { observeLocked(.keyboard, at: at) }
            }
            keyboardCounters = counters
            lastSampleAt = at
        }
    }

    // The dispatch path calls this at effect entry. Passing an earlier check
    // does not create a delivery record.
    func recordEffectStart() -> Bool {
        lock.withLock {
            guard pending == .quiet, pendingTapSequences.isEmpty else { return false }
            effectsStarted += 1
            return true
        }
    }

    func proveQuiet(at: Double, held: Bool) -> QuietSample? {
        lock.withLock {
            guard pending == .pointerPause, !held, at.isFinite, at - lastPointer >= 0.5 else { return nil }
            let sample = QuietSample(through: observations.count, at: at)
            outstandingQuiet = sample
            return sample
        }
    }

    // D78: "It continues with the remainder and publishes verified, with no
    // error to the model, and the immutable person history keeps the pause."
    func resume(_ quiet: QuietSample) -> Bool {
        lock.withLock {
            guard pending == .pointerPause, pendingTapSequences.isEmpty,
                  outstandingQuiet === quiet, quiet.through == observations.count else { return false }
            resumptions.append(Resumption(through: quiet.through))
            pendingTouch = false
            outstandingQuiet = nil
            pending = .quiet
            return true
        }
    }
}

struct DriverGateOpenKeyboard: Equatable {
    let counts: [UInt32: UInt64]
    let tap: DriverGatePersonHistory.TapCheckpoint?
}

#if !SLEIGHT_DRIVER_GATE_MINIMAL
final class DriverGate {
    final class Ticket {
        // Read-only result. The authority to act stays in ScopedAdmission.
        fileprivate(set) var openedStatusMenu: DriverNode?
    }

    // Swift compiles the staged source as one file. The handle carries no
    // writable authority. All admitted state stays private to this type.
    private class LiveAdmission {
        let handle = Ticket()
        let request: DriverRequest
        let legacy: DriverInputTicket
        let runtime: DriverGateRuntime
        let history: DriverGatePersonHistory
        let effectLock = NSLock()
        let terminalLock = NSLock()
        var sealed = false
        var ended: Bool { terminalLock.withLock { sealed } }

        init(_ request: DriverRequest, legacy: DriverInputTicket, runtime: DriverGateRuntime, history: DriverGatePersonHistory) {
            self.request = request; self.legacy = legacy; self.runtime = runtime; self.history = history
        }
    }

    private final class ScopedAdmission: LiveAdmission {
        let purpose: DriverGateScopedPurpose
        let parameters: DriverObject
        let frontRestoreGrant: ArmedRestore?
        var started = false
        var effectWindow: DriverBoundWindow?
        var launchReceipt: DriverGateHoldBank.Process?
        var launchProcess: DriverGateHoldBank.Process?
        var launchForeground: DriverGateHoldBank.Process?
        var launchSpaceRevision: UInt64?
        var frontRestoreStarted = false
        var rendererOwned: [DriverGateRendererAttribute: DriverGateRendererProof] = [:]
        var rendererEnabling = Set<DriverGateRendererAttribute>()
        var rendererRestoring = Set<DriverGateRendererAttribute>()
        var statusClickStarted = false
        var statusAXStarted = false
        var statusOpening: StatusOpening?

        init(_ request: DriverRequest, legacy: DriverInputTicket, runtime: DriverGateRuntime, history: DriverGatePersonHistory,
             purpose: DriverGateScopedPurpose, parameters: DriverObject, frontRestoreGrant: ArmedRestore?) {
            self.purpose = purpose; self.parameters = parameters
            self.frontRestoreGrant = frontRestoreGrant
            super.init(request, legacy: legacy, runtime: runtime, history: history)
        }
    }

    private struct StatusOpening {
        let opener: DriverNode
        var menu: DriverNode?
        let owner: DriverGateHoldBank.Process
        let sequence: UInt64
        var panel: DriverStatusPanel?
        var menuSurface: DriverStatusPanel?
        var submenus = [DriverNode]()

        func matchesMenu(_ scope: DriverGateStatusScope, core: DriverCore, request: DriverRequest,
                         before deadline: Double) throws -> Bool {
            guard let menu, let icon = try core.gateStatusIcon(scope, request: request, before: deadline) else { return false }
            guard let menuSurface else { return icon.expanded && icon.menu?.same(menu) == true }
            guard scope.hosted, icon.menu == nil,
                  let state = try core.gateStatusPanels(scope, request: request, before: deadline,
                                                        rootMenu: submenus.isEmpty ? nil : menuSurface.number),
                  state.panels.isEmpty, let found = state.menu else { return false }
            return found.surface == menuSurface && menu.same(found.node)
        }

        func matches(_ scope: DriverGateStatusScope, sequence: UInt64) -> Bool {
            owner == scope.owner && self.sequence == sequence && opener.same(scope.item)
        }
    }

    // A close in a later call must still name this helper session's opening.
    private static weak var statusCore: DriverCore?
    private static var statusReceipt: StatusOpening?

    private final class Admission: LiveAdmission {
        let bound: DriverBoundWindow
        let map: DriverReadMap?
        let process: DriverGateHoldBank.Process
        let windowID: String
        var dragHold: DriverGateHoldBank.Token?
        var dragUps: [(CGPoint, CGEvent)] = []
        var rowBridge: PointerBridge?
        var dragSurface: (UInt32, CGRect)?

        init(_ request: DriverRequest, legacy: DriverInputTicket, runtime: DriverGateRuntime,
             history: DriverGatePersonHistory, bound: DriverBoundWindow, map: DriverReadMap?,
             process: DriverGateHoldBank.Process, windowID: String) {
            self.bound = bound; self.map = map
            self.process = process; self.windowID = windowID
            super.init(request, legacy: legacy, runtime: runtime, history: history)
        }
    }

    // Both the ordinary release and the asynchronous Stop cleanup sample
    // foreground ownership. Keep their observations on the same activation.
    fileprivate final class ActivationForeground {
        let core: DriverCore
        private let lock = NSLock()
        private let original: DriverGateHoldBank.Process?
        private var moved = false
        init(_ core: DriverCore, original: DriverGateHoldBank.Process?) {
            self.core = core; self.original = original
        }
        func gateSelectionForeground() -> DriverGateHoldBank.Process? {
            let sample = core.gateSelectionForeground()
            if let original, sample != original { lock.withLock { moved = true } }
            return sample
        }
        var unchanged: Bool { lock.withLock { !moved } }
    }

    final class Hold {
        fileprivate let bank: DriverInputRelease
        fileprivate let token: DriverGateHoldBank.Token
        fileprivate let activation: (core: ActivationForeground, process: DriverGateHoldBank.Process)?
        fileprivate let checkNormalUp: (() throws -> Void)?
        fileprivate let afterUp: (() -> Void)?
        fileprivate let keyboardTicket: Ticket?
        fileprivate let keyboardStop: DriverUserStop?
        fileprivate init(_ bank: DriverInputRelease, _ token: DriverGateHoldBank.Token,
                         activation: (ActivationForeground, DriverGateHoldBank.Process)? = nil, checkNormalUp: (() throws -> Void)? = nil,
                         keyboardTicket: Ticket? = nil, keyboardStop: DriverUserStop? = nil, afterUp: (() -> Void)? = nil) {
            self.bank = bank; self.token = token
            self.activation = activation
            self.checkNormalUp = checkNormalUp
            self.afterUp = afterUp
            self.keyboardTicket = keyboardTicket
            self.keyboardStop = keyboardStop
        }
    }

    // Both release callbacks for a planned stroke retain this same slot.
    // A later down with the same key code still needs a new slot.
    final class KeyboardStroke {
        private enum State { case ready, claimed, held(Hold), spent }
        private let lock = NSLock()
        private let expected: KeyboardKey
        private var state = State.ready

        init(_ spec: DriverKeyboardEvent) { expected = KeyboardKey(spec) }

        fileprivate func matches(_ spec: DriverKeyboardEvent) -> Bool { expected == KeyboardKey(spec) }

        fileprivate func claimIfReady(_ claim: () -> Bool) -> Bool {
            lock.withLock {
                guard case .ready = state, claim() else { return false }
                state = .claimed
                return true
            }
        }

        fileprivate func retain(_ hold: Hold) -> Bool {
            lock.withLock {
                guard case .claimed = state else { return false }
                state = .held(hold)
                return true
            }
        }

        fileprivate func spend() -> Hold? {
            lock.withLock {
                defer { state = .spent }
                guard case let .held(hold) = state else { return nil }
                return hold
            }
        }
    }

    final class Published {
        private let owner: ObjectIdentifier
        private let lock = NSLock()
        private var outcome: DriverOutcome?
        fileprivate init(_ request: DriverRequest, _ outcome: DriverOutcome) {
            owner = request.inputTicketOwner; self.outcome = outcome
        }
        func spend(for request: DriverRequest) -> DriverOutcome? {
            lock.withLock {
                guard request.inputTicketOwner == owner else { return nil }
                defer { outcome = nil }
                return outcome
            }
        }
    }

    private enum Primitive {
        case keyboard(DriverKeyboardEvent, modifier: Int?, mask: UInt64)
        case writeValue(DriverNode, DriverGateAXValue)
        case writeAttribute(DriverNode, String, CFTypeRef)
        case focusForTyping(DriverNode)
        case action(DriverNode, String)
        case selectWindow(DriverNode, SelectStep)
        case activation
        case restoreFront(DriverGateHoldBank.Process, ArmedRestore)
        case pointerClick(ClickSeries, ordinal: Int)
        case pointerWheel(CGEvent, PointerBridge)
        case scrollBar(DriverNode, Double)
        case pointerDrag(PointerBridge, CGEvent, CGEvent)
    }

    private struct ClickSeries {
        let bridge: PointerBridge
        let location: DriverGatePointerLocation
        let button: CGMouseButton
        let command: Bool
        let pairs: [(down: CGEvent, up: CGEvent)]
    }

    private struct PointerLocationBridge {
        let encode: (CGEvent, CGPoint) -> Void
        let decode: (CGEvent) -> CGPoint
    }

    private final class PointerBridge {
        var rowEnd: CGPoint?
        private let source: CGEventSource
        private let coordinates: PointerLocationBridge

        init() throws {
            guard let source = CGEventSource(stateID: .privateState),
                  let coordinates = DriverGate.pointerLocationBridge() else {
                throw DriverFault("ACTION_UNSUPPORTED", "Window-local event construction is unavailable.", site: .gatePointerUnavailable)
            }
            self.source = source
            self.coordinates = coordinates
            try checkSource()
        }

        func checkSource() throws {
            #if SLEIGHT_DRIVER_FIXTURES
            let fixtureFlags = DriverGateFixtureCounter.shared.pointerFlagsPresent()
            #else
            let fixtureFlags = false
            #endif
            guard !fixtureFlags, CGEventSource.flagsState(source.sourceStateID).isEmpty else {
                throw DriverFault("PERSON_HOLDS_MODIFIER", "The private pointer source has modifier flags set.", site: .gatePointerSourceFlags)
            }
        }

        func event(type: CGEventType, button: CGMouseButton, count: Int, command: Bool, delta: ScrollDelta?,
                   location: DriverGatePointerLocation, window: UInt32, pid: pid_t) throws -> CGEvent {
            let wheel = type == .scrollWheel
            let event: CGEvent
            if wheel {
                guard let delta, let scroll = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2,
                    wheel1: delta.y, wheel2: delta.x, wheel3: 0) else { throw Self.buildFault() }
                event = scroll
            } else {
                guard let kind = NSEvent.EventType(rawValue: UInt(type.rawValue)) else { throw Self.buildFault() }
                let up = [CGEventType.leftMouseUp, .rightMouseUp, .otherMouseUp].contains(type)
                let point = NSPoint(x: location.local.x, y: location.frame.height - location.local.y)
                guard let mouse = NSEvent.mouseEvent(with: kind, location: point, modifierFlags: [],
                    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: Int(window), context: nil,
                    eventNumber: 1, clickCount: count, pressure: up ? 0 : 1)?.cgEvent?.copy() else {
                    throw Self.buildFault()
                }
                event = mouse
                event.type = type
                event.setSource(source)
            }
            guard !command || (type == .leftMouseDown || type == .leftMouseUp) && button == .left && count == 1,
                  let firstWindow = CGEventField(rawValue: 91), let secondWindow = CGEventField(rawValue: 92),
                  let wheelWindow = CGEventField(rawValue: 51) else {
                throw Self.buildFault()
            }
            let flags: CGEventFlags = command ? .maskCommand : []
            event.flags = flags
            try encode(location, on: event)
            event.setIntegerValueField(.eventTargetUnixProcessID, value: Int64(pid))
            if !wheel {
                event.setIntegerValueField(.mouseEventSubtype, value: 3)
                event.setIntegerValueField(.mouseEventClickState, value: Int64(count))
                event.setIntegerValueField(.mouseEventButtonNumber, value: Int64(button.rawValue))
                event.setIntegerValueField(firstWindow, value: Int64(window))
                event.setIntegerValueField(secondWindow, value: Int64(window))
            } else {
                // Quartz drops fields 91 and 92 on a wheel. Mouse events get this one from their NSEvent. Without it
                // the wheel names no window, and a Chrome page got none of 11 wheels (4 of 4 with it, 2026-12-24).
                event.setIntegerValueField(wheelWindow, value: Int64(window))
            }
            guard event.type == type, event.flags == flags,
                  event.getIntegerValueField(.eventSourceStateID) == Int64(source.sourceStateID.rawValue),
                  event.getIntegerValueField(.eventTargetUnixProcessID) == Int64(pid),
                  wheel ? event.getIntegerValueField(wheelWindow) == Int64(window)
                    : event.getIntegerValueField(firstWindow) == Int64(window) &&
                    event.getIntegerValueField(secondWindow) == Int64(window) else { throw Self.buildFault() }
            return event
        }

        func encode(_ location: DriverGatePointerLocation, on event: CGEvent) throws {
            event.location = location.screen
            coordinates.encode(event, location.local)
            let measured = coordinates.decode(event)
            guard event.location == location.screen, measured.x.isFinite, measured.y.isFinite,
                  abs(measured.x - location.local.x) <= 0.5, abs(measured.y - location.local.y) <= 0.5 else { throw Self.buildFault() }
        }

        private static func buildFault() -> DriverFault {
            DriverFault("ACTION_UNSUPPORTED", "The window-local pointer event could not be encoded and checked.", site: .gatePointerEventBuild)
        }
    }

    private struct KeyboardKey: Hashable {
        let type: String
        let code: Int
        let flags: UInt64
        let units: [UInt16]?

        init(_ spec: DriverKeyboardEvent) {
            type = spec.type; code = spec.keyCode; flags = spec.flags
            units = spec.unicode.map { Array($0.utf16) }
        }
    }

    private struct KeyboardPair {
        let down: CGEvent
        let up: CGEvent
        let emergencyUp: CGEvent?
    }

    private final class KeyboardReservation {
        let owner: ObjectIdentifier
        var pairs: [KeyboardKey: [KeyboardPair]]?

        init(_ request: DriverRequest) { owner = request.inputTicketOwner }
    }

    private static let lock = NSLock()
    private static var current: LiveAdmission?
    private static var keyboardReservation: KeyboardReservation?

    // The route supplies a full plan before any effect, including a focus
    // write, activation or row editor opening. Only the gate owns the event
    // objects. A failed plan stays refused until the request retires.
    static func reserveKeyboard(_ plan: [DriverKeyboardEvent], for request: DriverRequest) throws {
        try request.checkGateIngress()
        let reservation = KeyboardReservation(request)
        try lock.withLock {
            guard keyboardReservation == nil,
                  current == nil || current?.request.inputTicketOwner == reservation.owner && current?.history.effectWasStarted == false
            else { throw DriverInputTicket.missing("keyboard-plan-state") }
            keyboardReservation = reservation
        }
        guard let source = CGEventSource(stateID: .privateState) else { throw DriverInputTicket.missing("keyboard-plan-source") }
        var pairs: [KeyboardKey: [KeyboardPair]] = [:]
        for spec in plan {
            try request.check()
            guard spec.keyCode >= 0, spec.keyCode <= Int(UInt16.max), ["keyDown", "flagsChanged"].contains(spec.type) else {
                throw DriverInputTicket.missing("keyboard-plan-edge")
            }
            let pair = try buildKeyboardPair(spec, source: source)
            pairs[KeyboardKey(spec), default: []].append(pair)
        }
        try request.checkGateIngress()
        try lock.withLock {
            guard keyboardReservation === reservation else { throw DriverInputTicket.missing("keyboard-plan-retired") }
            reservation.pairs = pairs
        }
    }

    // Older clients request a correlation token for a sequence of open calls.
    static func openEnvelope(_ request: DriverRequest, core: DriverCore, command: DriverObject) throws -> DriverObject {
        try request.checkGateRevocations()
        guard request.gateRuntime?.stop.stopped == false else { throw appKitStopped() }
        switch command["phase"] as? String {
        case "start": return ["openStepToken": UUID().uuidString]
        case "publish": return [:]
        default: throw request.invalidParams("phase")
        }
    }

    static func admit(_ incoming: DriverRequest) throws -> Ticket {
        let request = incoming.fullReadAdmission ?? incoming
        let scoped = try request.gateScopedIngress()
        if scoped == nil { try request.checkGateIngress() }
        if let existing = lock.withLock({ current }), existing.request.inputTicketOwner == request.inputTicketOwner {
            guard existing.request.gateOperation == request.gateOperation, !existing.ended, !existing.legacy.retired else {
                throw DriverInputTicket.missing("other-request")
            }
            if existing is Admission {
                guard scoped == nil else {
                    throw DriverInputTicket.missing("other-request")
                }
            } else {
                guard let prior = existing as? ScopedAdmission, prior.purpose == scoped?.purpose else {
                    throw DriverInputTicket.missing("other-request")
                }
            }
            return existing.handle
        }
        guard lock.withLock({ current == nil }), let runtime = request.gateRuntime,
              let history = request.gatePersonHistory else { throw DriverInputTicket.missing("gate-binding") }
        if let scoped {
            let frontRestoreGrant: ArmedRestore?
            if case .restoreFront = scoped.purpose {
                guard let retained = runtime.core.localTools.takeGateFrontRestore(request) else {
                    throw DriverInputTicket.missing("front-restore-proof")
                }
                frontRestoreGrant = retained
            } else {
                frontRestoreGrant = nil
            }
            let legacy = try request.admittedGateInput ?? request.admitConvertedInput()
            return try issue(ScopedAdmission(request, legacy: legacy, runtime: runtime, history: history,
                                             purpose: scoped.purpose, parameters: scoped.parameters, frontRestoreGrant: frontRestoreGrant))
        }
        guard request.personWatch != nil, let windowID = request.params["windowId"] as? String,
              let start = request.params["processStart"] as? String else {
            throw DriverInputTicket.missing("gate-binding")
        }
        let bound = try runtime.core.boundWindow(request.params, request: request)
        let map = runtime.core.maps[windowID]
        guard let pid = driverInteger(bound.window["pid"]), let pid = pid_t(exactly: pid),
              pid > 0 else { throw DriverInputTicket.missing("gate-root") }
        let process: DriverGateHoldBank.Process = .init(pid: pid, start: start)
        let legacy = try request.admittedGateInput ?? request.admitConvertedInput()
        return try issue(Admission(request, legacy: legacy, runtime: runtime, history: history,
                                   bound: bound, map: map, process: process, windowID: windowID))
    }

    private static func issue(_ ticket: LiveAdmission) throws -> Ticket {
        return try lock.withLock {
            guard current == nil else { throw DriverInputTicket.missing("gate-busy") }
            current = ticket
            return ticket.handle
        }
    }

    static func post(_ intent: Intent, _ handle: Ticket, belief: DriverGateBeliefProof? = nil,
                     routeDeadline: Double? = nil, stroke: KeyboardStroke? = nil) throws -> Hold? {
        guard let ticket = lock.withLock({ current }), ticket.handle === handle else {
            throw DriverInputTicket.missing("gate-expired-ticket")
        }
        while true {
            try ticket.request.resumePersonInput()
            let before = ticket.history.effectCount
            do {
                return try postOnce(intent, ticket, belief: belief, stroke: stroke)
            } catch let fault as DriverFault where fault.code == "PERSON_TOOK_OVER" &&
                ticket.history.verdict != .takenOver && ticket.history.effectCount == before {
                // Only the unsent primitive can be resumed. Its dispatch locks
                // have unwound, so Stop remains available during the wait.
                guard let watch = ticket.request.personWatch else { throw fault }
                watch.touch()
                ticket.request.inputRelease?.preparePersonWait()
            }
        }
    }

    private static func postOnce(_ intent: Intent, _ ticket: LiveAdmission, belief: DriverGateBeliefProof?,
                                 stroke: KeyboardStroke?) throws -> Hold? {
        let belief = ticket.request.focusBeliefActive ? belief : nil
        let deadline = ticket.request.deadline
        do {
            if stroke != nil {
                guard ticket is Admission else { throw changed(ticket) }
                switch intent {
                case .key, .text, .modifier, .selectKey: break
                default: throw changed(ticket)
                }
            }
            try ticket.runtime.releases.checkGateDispatchContext(before: deadline)
            if let scoped = ticket as? ScopedAdmission {
                guard belief == nil, scoped.purpose.accepts(intent) else { throw changed(ticket) }
                switch intent {
                case .launch, .openDocument, .restoreFront:
                    let completionDeadline: Double
                    if case .restoreFront = intent { completionDeadline = deadline }
                    else { completionDeadline = ticket.request.deadline }
                    return try onAppKitWorker(scoped, before: deadline, waitUntil: completionDeadline) { worker in
                        try dispatchScoped(intent, scoped, before: deadline, appKit: worker)
                    }
                default: break
                }
                return try dispatchScoped(intent, scoped, before: deadline)
            }
            guard let ticket = ticket as? Admission else { throw changed(ticket) }
            if case .ax(_, .commandPress) = intent {
                return try onAXWorker(intent, ticket, belief: belief, before: deadline)
            }
            if case .restoreFront = intent {
                return try onAppKitWorker(ticket, before: deadline, waitUntil: deadline) { worker in
                    try dispatch(intent, ticket, belief: belief, before: deadline, appKit: worker)
                }
            }
            return try dispatch(intent, ticket, belief: belief, before: deadline, stroke: stroke)
        }
        catch let fault as DriverFault { throw uncertain(ticket, fault) }
    }

    // The caller can revoke queued or reading work. Only the worker can
    // transition to invoking, at the same boundary as its attempt record.
    private final class EffectWorker {
        private let lock = NSLock()
        private var cancelled = false
        private var began = false
        private var appKitReserved = false
        private var appKitWorking = false
        private var outcome: Result<Hold?, Error>?
        let ready = DispatchSemaphore(value: 0)

        func startAppKitWork() -> Bool {
            lock.withLock {
                guard !cancelled else { return false }
                appKitWorking = true
                return true
            }
        }

        func reserveAppKit() -> Bool {
            lock.withLock {
                guard !cancelled, !appKitReserved, !began else { return false }
                appKitReserved = true
                return true
            }
        }

        func enter(before deadline: Double, appKit: Bool = false, record: () -> Bool) -> Bool {
            lock.withLock {
                guard !cancelled, !began, !appKit || appKitReserved,
                      ProcessInfo.processInfo.systemUptime < deadline, record() else { return false }
                began = true
                return true
            }
        }

        func complete(_ result: Result<Hold?, Error>) {
            lock.withLock { outcome = result }
            ready.signal()
        }

        func cancel() -> Bool {
            lock.withLock { cancelled = true; return began }
        }

        var pending: Bool { lock.withLock { !cancelled && !began } }
        var started: Bool { lock.withLock { began } }
        var canInvokeAppKit: Bool { lock.withLock { began && !cancelled } }
        var unfinishedAppKitWork: Bool { lock.withLock { appKitWorking && outcome == nil } }
        func takeResult() -> Result<Hold?, Error>? { lock.withLock { outcome } }
    }

    private static func onAXWorker(_ intent: Intent, _ ticket: Admission, belief: DriverGateBeliefProof?,
                                   before deadline: Double) throws -> Hold? {
        let worker = EffectWorker()
        DriverMenuPress.enqueueGateDecision {
            worker.complete(Result { try dispatch(intent, ticket, belief: belief, before: deadline, worker: worker) })
        }
        do {
            while true {
                if ticket.runtime.stop.stopped { throw DriverFault("USER_STOPPED", site: .gateMenuWaitStopped) }
                try ticket.request.check()
                if ticket.history.verdict == .takenOver { throw DriverPersonWatch.historyRefusal() }
                let limit = deadline
                let remaining = limit - ProcessInfo.processInfo.systemUptime
                guard remaining > 0 else { throw DriverFault("DEADLINE_EXCEEDED", site: .gateMenuWaitExpired) }
                if let result = worker.takeResult() {
                    // The caller still owns the posting request's session check.
                    // Revalidate before exposing a worker success or its fault.
                    try ticket.request.check()
                    if ticket.runtime.stop.stopped { throw DriverFault("USER_STOPPED", site: .gateMenuAcceptanceStopped) }
                    if ticket.history.verdict == .takenOver { throw DriverPersonWatch.historyRefusal() }
                    guard ProcessInfo.processInfo.systemUptime < limit, !ticket.ended else { throw expired(ticket) }
                    return try result.get()
                }
                _ = worker.ready.wait(timeout: .now() + min(remaining, 0.005))
            }
        } catch let fault as DriverFault {
            let started = worker.cancel()
            var failure = fault
            if started && worker.takeResult() == nil {
                failure = fault.requiringRestart()
            }
            failure.disposition["commandPress"] = started ? "maybe-sent" : "not-sent"
            throw failure
        } catch {
            _ = worker.cancel()
            throw error
        }
    }

    private static let appKitQueue = DispatchQueue(label: "sleight.driver.appkit-effects")

    private static func appKitStopped() -> DriverFault {
        DriverFault("USER_STOPPED", site: .gateAppKitStopped)
    }

    private static func checkAppKitRevocations(_ ticket: LiveAdmission) throws {
        if ticket.runtime.stop.stopped || ticket.runtime.releases.revoked {
            throw appKitStopped()
        }
        try ticket.request.checkGateRevocations()
        if ticket.history.verdict != .quiet { throw DriverPersonWatch.historyRefusal() }
    }

    private static func onAppKitWorker(_ ticket: LiveAdmission, before deadline: Double, waitUntil completionDeadline: Double,
                                       _ run: @escaping (EffectWorker) throws -> Hold?) throws -> Hold? {
        let worker = EffectWorker()
        appKitQueue.async {
            guard worker.startAppKitWork() else { return }
            worker.complete(Result {
                #if SLEIGHT_DRIVER_FIXTURES
                DriverGateFixtureCounter.shared.beforeAppKitDecision()
                #endif
                try checkAppKitRevocations(ticket)
                guard worker.pending, ProcessInfo.processInfo.systemUptime < deadline else { throw expired(ticket) }
                return try run(worker)
            })
            #if SLEIGHT_DRIVER_FIXTURES
            DriverGateFixtureCounter.shared.afterAppKitCompletion()
            #endif
        }
        do {
            while true {
                try checkAppKitRevocations(ticket)
                let remaining = (worker.started ? completionDeadline : deadline) - ProcessInfo.processInfo.systemUptime
                guard remaining > 0 else { throw expired(ticket) }
                if let result = worker.takeResult() { return try result.get() }
                _ = worker.ready.wait(timeout: .now() + min(remaining, 0.005))
            }
        } catch let fault as DriverFault {
            _ = worker.cancel()
            // An outstanding AppKit call or live proof must not share state
            // with a new request after this caller has returned.
            guard worker.unfinishedAppKitWork else { throw fault }
            throw fault.requiringRestart()
        } catch {
            _ = worker.cancel()
            throw error
        }
    }

    // D106: "The Stop lock never spans an AppKit call". Reserve the
    // attempt under the short dispatch lock, then recheck Stop before
    // marking the call started and invoking it on this worker.
    private static func startAppKit(_ worker: EffectWorker, _ ticket: LiveAdmission, before deadline: Double,
                                    sameRevision: () -> Bool = { true }, sampleEscape: () throws -> Void = {},
                                    claim: () -> Bool, refusal: () -> Error?,
                                    invoke: () -> Void) throws {
        var changedBeforeClaim = false
        let reserved = ticket.runtime.releases.dispatchGatedCG(.appKitReservation, before: deadline, stop: ticket.runtime.stop, claimEffect: {
            guard sameRevision() else { changedBeforeClaim = true; return false }
            return worker.reserveAppKit()
        }, dispatch: {})
        guard case .dispatched = reserved else {
            throw dispatchFault(reserved, ticket, refusal: changedBeforeClaim ? changed(ticket) : refusal())
        }
        #if SLEIGHT_DRIVER_FIXTURES
        DriverGateFixtureCounter.shared.afterAppKitReservation()
        #endif
        // Sample held state on the worker, outside both dispatch locks.
        try sampleEscape()
        try checkAppKitRevocations(ticket)
        func recordAttempt() -> Bool {
            guard sameRevision() else { changedBeforeClaim = true; return false }
            return worker.enter(before: deadline, appKit: true, record: {
                #if SLEIGHT_DRIVER_FIXTURES
                DriverGateFixtureCounter.shared.recordAppKitClaimLock(ticket.runtime.stop.dispatchLockedForFixture())
                #endif
                return claim()
            })
        }
        let started = ticket.runtime.releases.dispatchGatedCG(.appKitReservation, before: deadline, stop: ticket.runtime.stop,
                                                               claimEffect: recordAttempt, dispatch: {})
        guard case .dispatched = started else {
            throw dispatchFault(started, ticket, refusal: changedBeforeClaim ? changed(ticket) : refusal())
        }
        #if SLEIGHT_DRIVER_FIXTURES
        DriverGateFixtureCounter.shared.afterAppKitEntry()
        #endif
        try sampleEscape()
        guard sameRevision() else { throw changed(ticket) }
        guard ProcessInfo.processInfo.systemUptime < deadline else { throw expired(ticket) }
        try checkAppKitRevocations(ticket)
        guard !ticket.runtime.stop.stopped else { throw appKitStopped() }
        guard worker.canInvokeAppKit else { throw expired(ticket) }
        invoke()
    }

    private static func dispatch(_ intent: Intent, _ ticket: Admission, belief: DriverGateBeliefProof?,
                                 before deadline: Double, worker: EffectWorker? = nil, appKit: EffectWorker? = nil,
                                 stroke: KeyboardStroke? = nil) throws -> Hold? {
        #if SLEIGHT_DRIVER_FIXTURES
        if worker != nil { DriverGateFixtureCounter.shared.beforeWorkerDecision() }
        #endif
        if let worker {
            if ticket.runtime.stop.stopped { throw DriverFault("USER_STOPPED", site: .gateMenuWorkerStopped) }
            guard worker.pending else { throw expired(ticket) }
        }
        let wait = deadline - ProcessInfo.processInfo.systemUptime
        guard wait > 0, ticket.effectLock.lock(before: Date(timeIntervalSinceNow: wait)) else { throw expired(ticket) }
        defer { ticket.effectLock.unlock() }
        let request = ticket.request
        guard lock.withLock({ current === ticket }), !ticket.ended, !ticket.legacy.retired else {
            throw DriverInputTicket.missing("gate-expired-ticket")
        }
        try request.check()
        guard let watch = request.personWatch else { throw DriverInputTicket.missing("person-watch") }
        try watch.admitWitness()
        let primitive = try prepare(intent, ticket, before: deadline)
        try ticket.runtime.core.verifyDesktopInput(.ordinary(ticket.bound, intent), request: request)
        try watch.checkPostLatch()
        guard liveProcess(ticket) else { throw windowChanged(ticket) }
        var refused: Error?
        func claim() -> Bool {
            do {
                try request.checkGateRevocations()
                // The registry's dispatch lock still holds. A cancelled or
                // replaced activation cannot authorize this effect.
                try ticket.terminalLock.withLock {
                    guard !ticket.sealed, !ticket.legacy.retired,
                          ProcessInfo.processInfo.systemUptime < deadline else { throw expired(ticket) }
                    if case .keyboard = primitive, request.secureInputActive(for: ticket.process.pid) { throw secureInput(ticket) }
                    guard liveProcess(ticket) else { throw windowChanged(ticket) }
                    if let worker {
                        guard worker.enter(before: deadline, record: ticket.history.recordEffectStart) else {
                            if ticket.history.verdict != .quiet { throw DriverPersonWatch.historyRefusal() }
                            throw expired(ticket)
                        }
                    } else {
                        guard ticket.history.recordEffectStart() else { throw DriverPersonWatch.historyRefusal() }
                    }
                    if case .selectWindow = primitive { request.recordWindowSelectionAttempt() }
                }
                return true
            } catch { refused = error; return false }
        }
        switch primitive {
        case let .keyboard(spec, modifier, mask):
            guard !request.secureInputActive(for: ticket.process.pid) else { throw secureInput(ticket) }
            return try dispatchKey(spec, modifier: modifier, mask: mask, ticket: ticket,
                                   process: ticket.process, requiresReservation: isSelectKey(intent), before: deadline,
                                   stroke: stroke, claim: claim, refusal: { refused })
        case let .pointerClick(series, ordinal):
            return try dispatchPointerClick(series, ordinal: ordinal, ticket, belief: belief,
                                            before: deadline, claim: claim, refusal: { refused })
        case let .pointerDrag(bridge, event, up):
            return try dispatchPointerDrag(bridge, event, up, ticket, belief: belief, before: deadline, claim: claim, refusal: { refused })
        case let .pointerWheel(event, bridge):
            try bridge.checkSource()
            let result = ticket.runtime.releases.dispatchGatedCG(.transient(.process(ticket.process)), before: deadline,
                stop: ticket.runtime.stop, claimEffect: claim) {
                invokeEvent(event, pid: ticket.process.pid)
            }
            guard case .dispatched = result else { throw dispatchFault(result, ticket, refusal: refused) }
        case let .scrollBar(node, value):
            try node.timeout(request, before: deadline)
            try startAX(ticket, before: deadline, claim: claim, refusal: { refused })
            #if !SLEIGHT_DRIVER_FIXTURES
            DriverOwnPosts.shared.record(type: CGEventType.scrollWheel.rawValue, target: ticket.process.pid)
            #endif
            try invokeAttribute(node, kAXValueAttribute, NSNumber(value: value))
        case let .action(node, action):
            try node.timeout(request, before: deadline)
            try startAX(ticket, before: deadline, claim: claim, refusal: { refused })
            try invokeAction(node, action)
        case let .writeValue(node, value):
            let argument = attributeValue(value)
            try node.timeout(request, before: deadline)
            try startAX(ticket, before: deadline, claim: claim, refusal: { refused })
            try invokeAttribute(node, kAXValueAttribute, argument)
            if case .text = value { settleTextWrite(ticket, before: deadline) }
        case let .writeAttribute(node, attribute, value):
            try node.timeout(request, before: deadline)
            try startAX(ticket, before: deadline, claim: claim, refusal: { refused })
            try invokeAttribute(node, attribute, value)
            if attribute == kAXSelectedTextAttribute { settleTextWrite(ticket, before: deadline) }
        case let .focusForTyping(node):
            try node.timeout(request, before: deadline)
            try startAX(ticket, before: deadline, claim: claim, refusal: { refused })
            try invokeAttribute(node, kAXFocusedAttribute, kCFBooleanTrue)
        case let .selectWindow(node, step):
            try node.timeout(request, before: deadline)
            try startAX(ticket, before: deadline, claim: claim, refusal: { refused })
            switch step {
            case .main: try invokeAttribute(node, kAXMainAttribute, kCFBooleanTrue)
            case .raise: try invokeAction(node, kAXRaiseAction)
            }
        case .activation:
            return try dispatchActivation(ticket, before: deadline, claim: claim, refusal: { refused })
        case let .restoreFront(previous, armed):
            guard let appKit else { throw changed(ticket) }
            try dispatchFrontRestore(previous, armed: armed, ticket, before: deadline, worker: appKit, claim: claim, refusal: { refused })
        }
        return nil
    }

    private static func dispatchScoped(_ intent: Intent, _ ticket: ScopedAdmission, before deadline: Double,
                                       appKit: EffectWorker? = nil) throws -> Hold? {
        let left = deadline - ProcessInfo.processInfo.systemUptime
        guard left > 0, ticket.effectLock.lock(before: Date(timeIntervalSinceNow: left)) else { throw expired(ticket) }
        defer { ticket.effectLock.unlock() }
        let request = ticket.request, core = ticket.runtime.core
        guard lock.withLock({ current === ticket }), !ticket.ended, !ticket.legacy.retired else {
            throw DriverInputTicket.missing("gate-expired-ticket")
        }
        if case let .rendererMode(enabling, attribute?) = intent {
            try dispatchRendererMode(attribute, enabling: enabling, ticket, before: deadline)
            return nil
        }
        try request.check()
        if case let .launch(disk) = intent, let appKit {
            return try dispatchWorkspace(disk, document: nil, ticket, before: deadline, worker: appKit)
        }
        if case let .openDocument(disk, document) = intent {
            guard let appKit else { throw changed(ticket) }
            return try dispatchWorkspace(disk, document: document, ticket, before: deadline, worker: appKit)
        }
        if case let .restoreFront(armed) = intent {
            guard let appKit else { throw changed(ticket) }
            return try dispatchScopedFrontRestore(armed, ticket, before: deadline, worker: appKit)
        }
        if case let .textMove(plan) = intent {
            return try dispatchTextMove(plan, ticket, before: deadline)
        }
        if case let .statusItem(node) = intent {
            return try dispatchStatusItem(node, ticket, before: deadline)
        }
        if case let .ax(node, effect) = intent {
            switch ticket.purpose {
            case let .statusItem(operation):
                try dispatchStatusAX(node, effect: effect, operation: operation, ticket, before: deadline)
                return nil
            case .notification:
                guard case let .secondary(action) = effect,
                      let proof = try core.proveGateNotification(node, action: action, parameters: ticket.parameters,
                                                                request: request, before: deadline) else { throw changed(ticket) }
                try dispatchScopedSurfaceAX(proof.node, action: proof.action, owner: proof.owner, window: nil, ticket, before: deadline) {
                    ticket.statusAXStarted = true
                }
                return nil
            default: break
            }
        }
        let bound: DriverBoundWindow, process: DriverGateHoldBank.Process
        let effect: ScopedPrimitive
        switch intent {
        case .key:
            guard case .escape = ticket.purpose, !ticket.started,
                  let proof = try core.proveGateEscape(ticket.parameters, request: request, before: deadline) else { throw changed(ticket) }
            bound = proof.window; process = proof.process; effect = .escape
        case let .ax(node, attribute):
            guard ticket.purpose == .selectWindow || ticket.purpose == .openDocument,
                  let proof = try core.proveGateLocalSelection(node, purpose: ticket.purpose, parameters: ticket.parameters,
                                                               request: request, before: deadline) else { throw changed(ticket) }
            let step: SelectStep
            switch attribute {
            case .raise:
                step = .raise
            case .setMain:
                step = .main
            default: throw changed(ticket)
            }
            bound = proof.window; process = proof.process; effect = .select(step)
        default:
            throw DriverInputTicket.missing("scoped-intent-proof")
        }
        let postKind: DriverPostKind
        switch effect {
        case .escape: postKind = .key
        case .select: postKind = .windowSelection
        }
        let watch = try request.personWatch ?? core.person.beginGateScope(pid: Int(process.pid), history: ticket.history)
        guard watch.watchesGateProcess(Int(process.pid)) else { throw DriverPersonWatch.historyRefusal() }
        request.personWatch = watch
        try watch.admitWitness()
        try ticket.legacy.validate(request, postKind)
        try core.verifyDesktopInput(.visible([bound]), request: request)
        try watch.checkPostLatch()
        guard liveProcess(ticket, process) else { throw changed(ticket) }
        var refused: Error?
        func claim() -> Bool {
            do {
                try request.checkGateRevocations()
                try ticket.terminalLock.withLock {
                    guard !ticket.sealed, !ticket.legacy.retired, ProcessInfo.processInfo.systemUptime < deadline else { throw expired(ticket) }
                    if case .escape = effect {
                        guard !request.secureInputActive(for: process.pid) else { throw secureInput(ticket) }
                        guard ticket.runtime.releases.gateModifierFlags(for: process) == 0 else { throw changed(ticket) }
                    }
                    if !ticket.history.recordEffectStart() { throw DriverPersonWatch.historyRefusal() }
                    ticket.started = true
                    ticket.effectWindow = bound
                    if case .select = effect { request.recordWindowSelectionAttempt() }
                }
                return true
            } catch { refused = error; return false }
        }
        switch effect {
        case .escape:
            return try dispatchKey(.init(type: "keyDown", keyCode: 53, flags: 0), modifier: nil, mask: 0, ticket: ticket,
                                   process: process, requiresReservation: false, before: deadline, claim: claim, refusal: { refused })
        case let .select(step):
            try bound.root.timeout(request, before: deadline)
            try startAX(ticket, process: process, before: deadline, claim: claim, refusal: { refused })
            switch step {
            case .raise:
                try invokeAction(bound.root, kAXRaiseAction)
                guard ProcessInfo.processInfo.systemUptime < deadline else { throw expired(ticket) }
            case .main: try invokeAttribute(bound.root, kAXMainAttribute, kCFBooleanTrue)
            }
            return nil
        }
    }

    private static func dispatchWorkspace(_ disk: DiskIdentity, document: URL?, _ ticket: ScopedAdmission,
                                          before deadline: Double, worker: EffectWorker) throws -> Hold? {
        let request = ticket.request, core = ticket.runtime.core
        guard !ticket.started,
              let proof = try core.prepareGateLaunch(disk, document: document, purpose: ticket.purpose,
                                                     parameters: ticket.parameters, request: request, before: deadline) else { throw changed(ticket) }
        let process = proof.boundProcess
        let watch = try request.personWatch ?? core.person.beginGateScope(pid: process.map { Int($0.pid) }, history: ticket.history)
        guard watch.watchesGateProcess(process.map { Int($0.pid) } ?? 0) else { throw DriverPersonWatch.historyRefusal() }
        request.personWatch = watch
        try watch.admitWitness()
        try ticket.legacy.validate(request, .ax)
        let invoke = try prepareWorkspaceEffect(proof)
        let complete = DispatchSemaphore(value: 0), result = DriverLaunchResult()
        let launchForeground = core.gateSelectionForeground(), launchSpace = core.gateRestoreRevisions().space
        if let process, !liveProcess(ticket, process) { throw changed(ticket) }
        try core.verifyDesktopInput(.system, request: request)
        try watch.checkWorkspaceLatch()
        var refused: Error?
        try startAppKit(worker, ticket, before: deadline, sampleEscape: watch.sampleEscape, claim: {
            do {
                try request.checkGateRevocations()
                try ticket.terminalLock.withLock {
                    guard !ticket.sealed, !ticket.legacy.retired, ProcessInfo.processInfo.systemUptime < deadline else { throw expired(ticket) }
                    guard ticket.history.recordEffectStart() else { throw DriverPersonWatch.historyRefusal() }
                    ticket.started = true
                    ticket.launchForeground = launchForeground
                    ticket.launchSpaceRevision = launchSpace
                }
                return true
            } catch { refused = error; return false }
        }, refusal: { refused }, invoke: { invoke(result, complete) })
        while complete.wait(timeout: .now() + min(0.005, max(0, request.remaining))) != .success {
            guard request.remaining > 0 else { throw DriverFault("DEADLINE_EXCEEDED", unhealthy: true, site: .gateWorkspaceTimeout) }
            try request.check()
            if ticket.runtime.stop.stopped || ticket.runtime.releases.revoked { throw DriverFault("USER_STOPPED", site: .gateWorkspaceStopped) }
            try watch.checkWorkspaceLatch()
        }
        try request.check()
        if ticket.runtime.stop.stopped || ticket.runtime.releases.revoked { throw DriverFault("USER_STOPPED", site: .gateWorkspaceCompletedAfterStop) }
        try watch.checkWorkspaceLatch()
        guard let launched = try core.proveGateWorkspaceCompletion(result, identity: proof.identity, request: request),
              process.map({ $0 == launched }) ?? true else { throw DriverFault("LAUNCH_FAILED", site: .gateWorkspaceIdentityUnconfirmed) }
        try watch.checkWorkspaceLatch()
        try checkAppKitRevocations(ticket)
        try ticket.terminalLock.withLock {
            guard !ticket.sealed else { throw expired(ticket) }
            ticket.launchReceipt = launched
            ticket.launchProcess = launched
            ticket.started = true
        }
        return nil
    }

    static func takeLaunchProcess(_ handle: Ticket) -> DriverGateHoldBank.Process? {
        guard let scoped = lock.withLock({ current as? ScopedAdmission }), scoped.handle === handle else { return nil }
        return scoped.terminalLock.withLock {
            guard !scoped.sealed else { return nil }
            defer { scoped.launchReceipt = nil }
            return scoped.launchReceipt
        }
    }

    private static func dispatchScopedFrontRestore(_ armed: ArmedRestore, _ ticket: ScopedAdmission,
                                                    before deadline: Double, worker: EffectWorker) throws -> Hold? {
        let request = ticket.request, core = ticket.runtime.core
        let owned: DriverGateHoldBank.Process = .init(pid: armed.ownedPID, start: armed.ownedStart)
        let prior: DriverGateHoldBank.Process = .init(pid: armed.previousPID, start: armed.previousStart)
        guard !ticket.frontRestoreStarted else { throw changed(ticket) }
        guard case .restoreFront = ticket.purpose, !ticket.started,
              let args = (ticket.parameters["args"] as? [Any])?.last as? DriverObject,
              let token = armed.token, !token.isEmpty, args["token"] as? String == token,
              ticket.frontRestoreGrant == armed else { throw changed(ticket) }
        let watch = try request.personWatch ?? core.person.beginGateScope(pid: Int(owned.pid), history: ticket.history)
        guard watch.watchesGateProcess(Int(owned.pid)) else {
            throw DriverPersonWatch.historyRefusal()
        }
        request.personWatch = watch
        try watch.admitWitness()
        try ticket.legacy.validate(request, .activation)
        try watch.checkPostLatch()
        var refused: Error?
        func claim() -> Bool {
            do {
                try request.checkGateRevocations()
                try ticket.terminalLock.withLock {
                    guard !ticket.sealed, !ticket.legacy.retired else { throw expired(ticket) }
                    guard ticket.history.recordEffectStart() else { throw DriverPersonWatch.historyRefusal() }
                    ticket.frontRestoreStarted = true
                    if !ticket.started { ticket.started = true }
                }
                return true
            } catch { refused = error; return false }
        }
        try dispatchFrontRestore(prior, armed: armed, ticket, before: deadline, worker: worker, claim: claim, refusal: { refused })
        return nil
    }

    private static func dispatchFrontRestore(_ previous: DriverGateHoldBank.Process, armed: ArmedRestore,
                                             _ ticket: LiveAdmission, before deadline: Double,
                                             worker: EffectWorker,
                                             checkPreviousWindow: ((Double) -> Bool)? = nil,
                                             claim: () -> Bool, refusal: () -> Error?) throws {
        let core = ticket.runtime.core
        guard core.proveGateFrontRestore(armed, before: deadline) == previous else { throw changed(ticket) }
        if let checkPreviousWindow, !checkPreviousWindow(deadline) { throw changed(ticket) }
        try core.verifyDesktopInput(.system, request: ticket.request)
        try ticket.request.personWatch?.checkPostLatch()
        let invoke = try prepareFrontActivation(previous)
        var activated = false
        try startAppKit(worker, ticket, before: deadline, sameRevision: {
            let revisions = core.gateRestoreRevisions()
            return revisions.activation == armed.activationRevision && revisions.space == armed.spaceRevision
        }, claim: claim, refusal: refusal, invoke: { activated = invoke() })
        try checkAppKitRevocations(ticket)
        guard activated else { throw DriverFault("ACTION_UNCONFIRMED", site: .gateFrontActivationUnconfirmed) }
    }

    private enum ScopedPrimitive {
        case escape
        case select(SelectStep)
    }

    private static func dispatchStatusAX(_ node: DriverNode, effect: AXEffect, operation: DriverGateScopedPurpose.StatusOperation,
                                         _ ticket: ScopedAdmission, before deadline: Double) throws {
        let core = ticket.runtime.core, request = ticket.request
        guard let scope = try core.proveGateStatusScope(ticket.parameters, request: request, before: deadline),
              let args = (ticket.parameters["args"] as? [Any])?.last as? DriverObject else { throw changed(ticket) }
        let action: String
        let sequence = core.person.inputSequence()
        var next: StatusOpening?, closing: StatusOpening?, choice: StatusOpening?
        var submenu: DriverNode?
        var watch: DriverStatusMenuWatch?
        var priorNumbers = Set<Int>()
        var verifyChoice: (() throws -> Bool)?
        switch (operation, effect) {
        case (.openMenu, .press) where node.same(scope.item), (.choose, .press) where node.same(scope.item):
            guard !ticket.statusAXStarted,
                  let prior = try core.gateStatusPanels(scope, request: request, before: deadline, opening: true),
                  let menu = try core.gateStatusIcon(scope, request: request, before: deadline), !menu.expanded else { throw changed(ticket) }
            if scope.hosted && menu.menu == nil {
                try scope.app.timeout(request, before: deadline)
                guard let observation = DriverStatusMenuWatch(scope) else { throw changed(ticket) }
                watch = observation
                verifyChoice = { observation.matches(nil) }
            }
            priorNumbers = prior.numbers
            action = kAXPressAction
            next = StatusOpening(opener: node, menu: menu.menu, owner: scope.owner, sequence: sequence)
        case (.close, .press) where node.same(scope.item):
            guard let prior = lock.withLock({ statusCore === core ? statusReceipt : nil }),
                  prior.matches(scope, sequence: sequence), let panel = prior.panel,
                  let current = try core.gateStatusIcon(scope, request: request, before: deadline), current.menu == nil,
                  let state = try core.gateStatusPanels(scope, request: request, before: deadline),
                  state.menu == nil, state.panels == [panel] else { throw changed(ticket) }
            closing = prior
            action = kAXPressAction
        default:
            guard let opening = ticket.statusOpening, opening.matches(scope, sequence: sequence),
                  let menu = opening.menu,
                  try opening.matchesMenu(scope, core: core, request: request, before: deadline) else { throw changed(ticket) }
            switch (operation, effect) {
            case (.openMenu, .cancel) where menu.same(node), (.choose, .cancel) where menu.same(node):
                closing = opening
                action = kAXCancelAction
            case (.choose, .press):
                guard let path = args["path"] as? [String], opening.submenus.count < path.count else { throw changed(ticket) }
                choice = opening
                verifyChoice = {
                    guard let step = try core.gateStatusMenuLeaf(path, menu: menu, opened: opening.submenus,
                                                                request: request, before: deadline),
                          step.node.same(node) else { return false }
                    submenu = step.submenu
                    return true
                }
                action = kAXPressAction
            default: throw changed(ticket)
            }
        }
        let previous = request.pressTarget
        if choice != nil { request.pressTarget = node }
        defer { request.pressTarget = previous }
        do {
            try dispatchScopedSurfaceAX(node, action: action, owner: scope.owner, window: scope.window, ticket,
                                        consumesOpening: ticket.statusOpening != nil, sequence: sequence,
                                        verifyChoice: verifyChoice, before: deadline) {
                ticket.statusAXStarted = true
                if let submenu {
                    ticket.statusOpening?.submenus.append(submenu)
                } else {
                    ticket.statusOpening = nil
                    ticket.handle.openedStatusMenu = nil
                }
                lock.withLock { statusReceipt = nil }
            }
        } catch let fault as DriverFault where fault.code == "ACTION_UNCONFIRMED" &&
            fault.axError == AXError.cannotComplete.rawValue && ticket.statusAXStarted && (next != nil || closing != nil) {
            // A tracking menu can hold AXPress until dismissal. Observe, never resend.
        }
        guard var opening = next ?? closing ?? choice else { return }
        let dismissing = closing != nil || choice != nil
        let until = min(deadline, ProcessInfo.processInfo.systemUptime + 0.6)
        repeat {
            try request.checkGateRevocations()
            if ticket.runtime.stop.stopped { throw DriverFault("USER_STOPPED", site: .gateStatusOpeningStopped) }
            try request.personWatch?.checkPostLatch()
            guard opening.matches(scope, sequence: core.person.inputSequence()) else { throw changed(ticket) }
            do {
                if let submenu {
                    let rows = try submenu.attributes([kAXVisibleChildrenAttribute], request: request, strict: true, before: deadline)
                    if let visible = rows[kAXVisibleChildrenAttribute] as? [Any], !visible.isEmpty { return }
                } else if let current = try core.gateStatusIcon(scope, request: request, before: deadline) {
                    if let surface = opening.menuSurface {
                        if dismissing, let now = try core.gateStatusPanels(scope, request: request, before: deadline,
                                                                          rootMenu: opening.submenus.isEmpty ? nil : surface.number),
                           !now.numbers.contains(surface.number), now.menu == nil { return }
                    } else if let menu = opening.menu {
                        guard current.menu?.same(menu) == true else { throw changed(ticket) }
                        if dismissing && !current.expanded { return }
                        if next != nil && current.expanded { break }
                    } else if current.menu == nil,
                              let now = try core.gateStatusPanels(scope, request: request, before: deadline, tracking: opening.panel) {
                        if next != nil, let found = now.menu {
                            guard now.panels.isEmpty, !priorNumbers.contains(found.surface.number) else { throw changed(ticket) }
                            if watch?.matches(found.node) == true {
                                opening.menu = found.node
                                opening.menuSurface = found.surface
                                break
                            }
                        } else if let panel = opening.panel, !now.numbers.contains(panel.number) && !current.expanded { return }
                        if next != nil, now.menu == nil, watch?.matches(nil) != false,
                           now.panels.count == 1, let panel = now.panels.first, !priorNumbers.contains(panel.number) {
                            opening.panel = panel
                            break
                        }
                    }
                }
            } catch let fault as DriverFault where fault.code == "AX_UNAVAILABLE" && fault.axError == AXError.cannotComplete.rawValue {
                // The app can still be preparing its menu. Only repeat the read.
            }
            guard ProcessInfo.processInfo.systemUptime < until else { throw axUnconfirmed() }
            try request.pause(0.02)
        } while true
        // Keep a cleanup handle before any fallible publication check. AXCancel
        // still proves the opening, owner, person sequence and Stop again.
        if opening.menu != nil {
            try ticket.terminalLock.withLock {
                guard !ticket.sealed else { throw expired(ticket) }
                ticket.statusOpening = opening
                ticket.handle.openedStatusMenu = opening.menu
            }
        }
        try request.checkGateRevocations()
        try request.personWatch?.checkPostLatch()
        guard let live = try core.proveGateStatusScope(ticket.parameters, request: request, before: deadline),
              opening.matches(live, sequence: core.person.inputSequence()) else { throw changed(ticket) }
        if opening.menuSurface != nil {
            guard try opening.matchesMenu(live, core: core, request: request, before: deadline),
                  watch?.matches(opening.menu) == true else { throw changed(ticket) }
        }
        try request.personWatch?.checkPostLatch()
        guard opening.sequence == core.person.inputSequence() else { throw changed(ticket) }
        try ticket.terminalLock.withLock {
            guard !ticket.sealed, ProcessInfo.processInfo.systemUptime < deadline else { throw expired(ticket) }
            if opening.panel != nil { lock.withLock { statusCore = core; statusReceipt = opening } }
        }
    }

    private static func dispatchScopedSurfaceAX(_ node: DriverNode, action: String, owner: DriverGateHoldBank.Process,
                                               window: DriverBoundWindow?, _ ticket: ScopedAdmission,
                                               consumesOpening: Bool = false, sequence: UInt64? = nil, verifyChoice: (() throws -> Bool)? = nil,
                                               before deadline: Double, record: () -> Void) throws {
        let core = ticket.runtime.core, request = ticket.request, pid = Int(owner.pid)
        guard !ticket.statusAXStarted || consumesOpening, !ticket.statusClickStarted else { throw changed(ticket) }
        let watch = try request.personWatch ?? core.person.beginGateScope(pid: pid, history: ticket.history)
        guard watch.watchesGateProcess(pid) else { throw DriverPersonWatch.historyRefusal() }
        request.personWatch = watch
        try watch.admitWitness()
        try ticket.legacy.validate(request, .ax)
        try node.timeout(request, before: deadline)
        try core.verifyDesktopInput(window.map { .visible([$0]) } ?? .system, request: request)
        if let verifyChoice, try !verifyChoice() { throw changed(ticket) }
        try watch.checkPostLatch()
        guard liveProcess(ticket, owner) else { throw changed(ticket) }
        // inputSequence can consult the main queue and WindowServer. Under
        // Stop only compare the epoch and let the existing HID latch run.
        if let sequence, sequence != core.person.inputSequence() { throw DriverPersonWatch.historyRefusal() }
        var refused: Error?
        func claim() -> Bool {
            do {
                try request.checkGateRevocations()
                try ticket.terminalLock.withLock {
                    guard !ticket.sealed, !ticket.legacy.retired, ProcessInfo.processInfo.systemUptime < deadline else { throw expired(ticket) }
                    if let sequence, sequence != DriverPersonTouches.shared.epoch { throw DriverPersonWatch.historyRefusal() }
                    guard ticket.history.recordEffectStart() else { throw DriverPersonWatch.historyRefusal() }
                    record()
                    ticket.started = true
                    ticket.effectWindow = window
                }
                return true
            } catch { refused = error; return false }
        }
        try startAX(ticket, process: owner, before: deadline, claim: claim, refusal: { refused })
        try invokeAction(node, action)
    }

    private static func dispatchStatusItem(_ node: DriverNode, _ ticket: ScopedAdmission, before deadline: Double) throws -> Hold? {
        let core = ticket.runtime.core, request = ticket.request
        guard case let .statusItem(stage) = ticket.purpose, stage == .openMenu || stage == .choose, !ticket.statusClickStarted,
              let proof = try core.proveGateStatusItem(node, parameters: ticket.parameters, request: request, before: deadline) else { throw changed(ticket) }
        guard !ticket.statusAXStarted else { throw changed(ticket) }
        let owner = proof.owner, pid = Int(owner.pid)
        let watch = try request.personWatch ?? core.person.beginGateScope(pid: pid, history: ticket.history)
        guard watch.watchesGateProcess(pid) else { throw DriverPersonWatch.historyRefusal() }
        request.personWatch = watch
        try watch.admitWitness()
        try ticket.legacy.validate(request, .pointer)
        guard let source = CGEventSource(stateID: .privateState), let saved = statusCursorPosition(),
              let down = CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: proof.point, mouseButton: .left),
              let up = CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: proof.point, mouseButton: .left) else { throw changed(ticket) }
        let motion = statusCursorMotion(), sequence = core.person.inputSequence()
        try core.verifyDesktopInput(.visible([proof.window]), request: request)
        try watch.checkPostLatch()
        guard liveProcess(ticket, owner) else { throw changed(ticket) }
        let bank = ticket.runtime.releases
        var stationary = false
        let held = DriverGateHoldBank.Down(transport: .systemTap(owner: owner), control: .button(Int(CGMouseButton.left.rawValue)),
            origin: proof.point, owner: request.inputTicketOwner) { point, flags in
                let cursor = statusCursorPosition()
                up.location = cursor ?? point ?? proof.point
                up.flags = CGEventFlags(rawValue: flags)
                invokeStatusClick(up, owner: owner.pid)
                stationary = cursor == point
                return true
            }
        var refused: Error?
        let accepted = bank.dispatchGatedCG(.down(held), before: deadline, stop: ticket.runtime.stop, claimEffect: {
            do {
                try request.checkGateRevocations()
                try ticket.terminalLock.withLock {
                    guard !ticket.sealed, !ticket.legacy.retired, ProcessInfo.processInfo.systemUptime < deadline else { throw expired(ticket) }
                    guard statusCursorMotion() == motion, statusCursorPosition() == saved else { throw DriverPersonWatch.historyRefusal() }
                    guard ticket.history.recordEffectStart() else { throw DriverPersonWatch.historyRefusal() }
                    ticket.statusClickStarted = true
                    ticket.started = true
                    ticket.effectWindow = proof.window
                }
                return true
            } catch { refused = error; return false }
        }, dispatch: { invokeStatusClick(down, owner: owner.pid) })
        guard case let .dispatched(token?) = accepted else { throw dispatchFault(accepted, ticket, refusal: refused) }
        // Balancing up is unconditional. A warp is a new effect and cannot
        // take the dispatch lock recursively from the release callback.
        return Hold(bank, token, afterUp: {
            guard stationary else { return }
            do {
                try core.verifyDesktopInput(.visible([proof.window]), request: request)
                try watch.checkPostLatch()
            } catch { return }
            _ = bank.dispatchGatedCG(.transient(.systemTap(owner: owner)), before: deadline, stop: ticket.runtime.stop,
                claimEffect: {
                    do { try request.checkGateRevocations() } catch { return false }
                    return !ticket.ended && !ticket.legacy.retired && core.person.inputSequence() == sequence &&
                        statusCursorMotion() == motion && statusCursorPosition() == proof.point && liveProcess(ticket, owner)
                }, dispatch: { restoreStatusCursor(saved) })
        })
    }

    private static func statusCursorMotion() -> UInt32 {
        #if SLEIGHT_DRIVER_FIXTURES
        return DriverGateFixtureCounter.shared.statusCursor().motion
        #else
        CGEventSource.counterForEventType(.hidSystemState, eventType: .mouseMoved)
        #endif
    }

    private static func statusCursorPosition() -> CGPoint? {
        #if SLEIGHT_DRIVER_FIXTURES
        return DriverGateFixtureCounter.shared.statusCursor().point
        #else
        return CGEvent(source: nil)?.location
        #endif
    }

    private static func dispatchTextMove(_ plan: TextMovePlan, _ ticket: ScopedAdmission, before deadline: Double) throws -> Hold? {
        let request = ticket.request, core = ticket.runtime.core
        guard case let .textMove(sameWindow) = ticket.purpose else { throw changed(ticket) }
        let step: DriverCore.TextMoveWindowStep = plan.stage == .insert ? .insert : .cut
        guard let proof = try core.proveGateTextMove(plan, sameWindow: sameWindow, effectStep: step,
                                                    parameters: ticket.parameters, request: request, before: deadline) else { throw changed(ticket) }
        let process = proof.process, pid = Int(process.pid)
        let watch = try request.personWatch ?? core.person.beginGateScope(pid: pid, history: ticket.history)
        guard watch.watchesGateProcess(pid) else { throw DriverPersonWatch.historyRefusal() }
        request.personWatch = watch
        try watch.admitWitness()
        let write: (name: String, value: CFTypeRef)
        switch plan.step {
        case let .selectRange(next), let .reselect(next):
            var range = next
            guard let value = AXValueCreate(.cfRange, &range) else { throw changed(ticket) }
            write = (kAXSelectedTextRangeAttribute, value)
        case let .replace(text):
            write = (kAXSelectedTextAttribute, text as CFString)
        }
        try ticket.legacy.validate(request, .ax)
        try plan.field.timeout(request, before: deadline)
        try core.verifyDesktopInput(.visible([proof.source, proof.destination]), request: request)
        try watch.checkPostLatch()
        guard liveProcess(ticket, process) else { throw changed(ticket) }
        var refused: Error?
        func claim() -> Bool {
            do {
                try request.checkGateRevocations()
                try ticket.terminalLock.withLock {
                    guard !ticket.sealed, !ticket.legacy.retired, ProcessInfo.processInfo.systemUptime < deadline else { throw expired(ticket) }
                    guard ticket.history.recordEffectStart() else { throw DriverPersonWatch.historyRefusal() }
                    ticket.started = true
                    ticket.effectWindow = proof.effect
                }
                return true
            } catch { refused = error; return false }
        }
        try startAX(ticket, process: process, before: deadline, claim: claim, refusal: { refused })
        try invokeAttribute(plan.field, write.name, write.value)
        return nil
    }

    private static func dispatchRendererMode(_ attribute: DriverGateRendererAttribute, enabling: Bool,
                                             _ ticket: ScopedAdmission, before deadline: Double) throws {
        let request = ticket.request, core = ticket.runtime.core
        guard case let .renderer(lease) = ticket.purpose else { throw changed(ticket) }
        let name = attribute.rawValue
        // gopen5 (sleight-arch ruling 1): a rendererHold request. Its begin moves the enable's ownership to the hold
        // for its lease; a later request of the same lease (or the begin itself, after an unconfirmed enable) restores.
        let hold = ticket.request.gateOperation == "rendererHold" ? try DriverRendererHold.envelope(ticket.parameters) : nil
        if let hold {
            guard hold.lease == lease, attribute == DriverRendererHold.attribute else { throw changed(ticket) }
        }
        if !enabling, hold != nil {
            guard let proof = lock.withLock({ rendererHolds[lease.token] }), proof.lease == lease, proof.attribute == attribute else { throw changed(ticket) }
            // An ended process took its attribute with it: the hold is spent with nothing to write (gopen5 r2, Sonnet B5).
            guard try core.gateRendererHoldAlive(proof, request: request) else {
                lock.withLock { _ = rendererHolds.removeValue(forKey: lease.token) }
                throw changed(ticket)
            }
            try ticket.terminalLock.withLock {
                try request.checkGateCleanupSession()
                guard !ticket.sealed, !ticket.legacy.retired, ProcessInfo.processInfo.systemUptime < deadline else { throw expired(ticket) }
                guard ticket.rendererRestoring.insert(attribute).inserted else { throw changed(ticket) }
            }
            try invokeRendererHoldAttribute(proof.app, name, kCFBooleanFalse)
            // The write was attempted. The service confirms by effect, or keeps the restore record and says so.
            lock.withLock { _ = rendererHolds.removeValue(forKey: lease.token) }
            return
        }
        if !enabling {
            guard let proof = ticket.terminalLock.withLock({ ticket.rendererOwned[attribute] }), proof.lease == lease,
                  let value = try core.gateRendererCleanupValue(proof, request: request, before: deadline) else { throw changed(ticket) }
            if value {
                try ticket.terminalLock.withLock {
                    try request.checkGateCleanupSession()
                    guard !ticket.sealed, !ticket.legacy.retired, ProcessInfo.processInfo.systemUptime < deadline else { throw expired(ticket) }
                    guard ticket.rendererRestoring.insert(attribute).inserted else { throw changed(ticket) }
                }
                try invokeAttribute(proof.app, name, kCFBooleanFalse)
                guard try core.gateRendererCleanupValue(proof, request: request, before: deadline) == false else {
                    throw DriverFault("ACTION_UNCONFIRMED", site: .gateRendererRestoreUnconfirmed)
                }
            }
            _ = ticket.terminalLock.withLock { ticket.rendererOwned.removeValue(forKey: attribute) }
            return
        }
        try request.check()
        if let hold {
            guard hold.phase == .begin, lock.withLock({ rendererHolds[lease.token] == nil }) else { throw changed(ticket) }
        }
        guard !ticket.rendererEnabling.contains(attribute),
              let proof = try hold != nil ?
                  core.proveGateRendererHold(lease: lease, parameters: ticket.parameters, request: request, before: deadline) :
                  core.proveGateRendererEnable(attribute, lease: lease, parameters: ticket.parameters, request: request, before: deadline)
        else { throw changed(ticket) }
        let process = proof.process
        let watch = try request.personWatch ?? core.person.beginGateScope(pid: Int(process.pid), history: ticket.history)
        guard watch.watchesGateProcess(Int(process.pid)) else { throw DriverPersonWatch.historyRefusal() }
        request.personWatch = watch
        try watch.admitWitness()
        try ticket.legacy.validate(request, .ax)
        try proof.app.timeout(request, before: deadline)
        try core.verifyDesktopInput(.system, request: request)
        try watch.checkPostLatch()
        guard liveProcess(ticket, process) else { throw changed(ticket) }
        var refused: Error?
        func claim() -> Bool {
            do {
                try request.checkGateRevocations()
                try ticket.terminalLock.withLock {
                    guard !ticket.sealed, !ticket.legacy.retired, ProcessInfo.processInfo.systemUptime < deadline else { throw expired(ticket) }
                    guard ticket.history.recordEffectStart() else { throw DriverPersonWatch.historyRefusal() }
                    ticket.rendererEnabling.insert(attribute)
                    ticket.rendererOwned[attribute] = proof
                    ticket.started = true
                    ticket.effectWindow = proof.window
                }
                return true
            } catch { refused = error; return false }
        }
        try startAX(ticket, process: process, before: deadline, claim: claim, refusal: { refused })
        if hold != nil {
            // The hold owns the enable before the write, so an ambiguous write error still leaves its restore to the end
            // request (gopen5 r2, Astra). The begin request itself ends owning nothing.
            lock.withLock { rendererHolds[lease.token] = proof }
            ticket.terminalLock.withLock { _ = ticket.rendererOwned.removeValue(forKey: attribute) }
            try invokeRendererHoldAttribute(proof.app, name, kCFBooleanTrue)
            return
        }
        try invokeAttribute(proof.app, name, kCFBooleanTrue)
    }

    // gopen5: held enhanced-UI attributes by lease token. Only the same lease's rendererHold request can restore one.
    private static var rendererHolds: [String: DriverGateRendererProof] = [:]
    static func rendererHeld(_ token: String) -> Bool { lock.withLock { rendererHolds[token] != nil } }

    @discardableResult static func unhold(_ hold: Hold, cleanup: Bool = false) throws -> DriverGateHoldBank.Release {
        let result: DriverGateHoldBank.Release
        var checkFailure: Error?
        if let owned = hold.activation, owned.core.gateSelectionForeground() == owned.process {
            _ = hold.bank.forgetGateActivation(hold.token)
            result = .absent
        } else {
            result = hold.bank.releaseGateHold(hold.token, stop: hold.keyboardStop) {
                if !cleanup, let check = hold.checkNormalUp {
                    do { try check() } catch { checkFailure = error }
                }
            }
        }
        guard result != .unconfirmed, !hold.bank.failed else {
            throw DriverFault("ACTION_UNCONFIRMED", unhealthy: true, site: .gateReleaseUnconfirmed)
        }
        if var fault = checkFailure as? DriverFault {
            fault.disposition = ["delivery": "sent-unverified", "retry": "read-first", "requiresRead": true]
            throw fault
        }
        if let checkFailure { throw checkFailure }
        if result == .posted && !cleanup { hold.afterUp?() }
        return result
    }

    @discardableResult static func unhold(_ stroke: KeyboardStroke) throws -> DriverGateHoldBank.Release {
        guard let hold = stroke.spend() else { return .absent }
        return try unhold(hold)
    }

    @discardableResult static func unhold(_ hold: Hold, finishing: Bool, _ handle: Ticket) throws -> DriverGateHoldBank.Release {
        guard let ticket = lock.withLock({ current as? Admission }), ticket.handle === handle,
              hold.keyboardTicket === handle, ticket.runtime.releases === hold.bank,
              ["setValue", "pressKey", "typeText"].contains(ticket.request.gateOperation) else {
            throw DriverInputTicket.missing("key-release-hold")
        }
        let validation = Result { if !finishing { try ticket.legacy.validate(ticket.request, .key) } }
        do {
            let result = try hold.bank.releaseGateKeyEdge(hold.token, owner: ticket.request.inputTicketOwner,
                                                          stop: ticket.runtime.stop, finishing: finishing)
            try validation.get()
            return result
        } catch let fault as DriverFault { throw uncertain(ticket, fault) }
    }

    static func abandonActivation(_ hold: Hold, foreground: DriverGateHoldBank.Process) throws {
        guard let activation = hold.activation, activation.process == foreground,
              activation.core.gateSelectionForeground() == foreground else { throw DriverInputTicket.missing("activation-owner") }
        _ = hold.bank.forgetGateActivation(hold.token)
    }

    static func finish(_ request: DriverRequest, _ outcome: DriverOutcome) -> Published {
        let ticket = lock.withLock { current }
        guard let ticket, ticket.request.inputTicketOwner == request.inputTicketOwner else {
            return Published(request, outcome)
        }
        // The watchdog seals the request without waiting on a blocked AX
        // call. It publishes the attempted effect without doing more AX work.
        ticket.terminalLock.withLock { ticket.sealed = true }
        request.sealGateAdmission()
        let includingPersistent: Bool
        if case .fault = outcome { includingPersistent = true } else { includingPersistent = false }
        let release = ticket.runtime.releases.finishGateHolds(owner: request.inputTicketOwner,
                                                             includingPersistent: includingPersistent)
        let rendererUnrestored = (ticket as? ScopedAdmission).map { scoped in
            scoped.terminalLock.withLock { !scoped.rendererOwned.isEmpty }
        } ?? false
        let unrestored = rendererUnrestored
        guard ticket.history.effectWasStarted else { return Published(request, outcome) }
        switch outcome {
        case let .fault(cause):
            var fault = uncertain(ticket, cause)
            if release == .unconfirmed || unrestored { fault.disposition["cleanup"] = "unconfirmed" }
            return Published(request, .fault(fault))
        case let .result(value):
            let returned = ticket.history.rowReturned && driverBoolean(value["personPaused"]) != true
            if release != .absent || unrestored || returned {
                var fault = uncertain(ticket, DriverFault("ACTION_UNCONFIRMED", unhealthy: release == .unconfirmed,
                                                          site: .gatePublicationCleanupUnconfirmed))
                fault.disposition["cleanup"] = release != .unconfirmed && !unrestored ? "confirmed" : "unconfirmed"
                return Published(request, .fault(fault))
            }
            return Published(request, outcome)
        }
    }

    static func retire(_ request: DriverRequest) {
        lock.withLock {
            if keyboardReservation?.owner == request.inputTicketOwner {
                request.sealGateAdmission()
                keyboardReservation = nil
            }
            if current?.request.inputTicketOwner == request.inputTicketOwner {
                request.sealGateAdmission()
                current = nil
            }
        }
    }

    // Routes resolve operands once. The dispatch edge owns process targeting,
    // clipboard policy, Stop, person admission and balanced releases.
    private static func prepare(_ intent: Intent, _ ticket: Admission, before deadline: Double) throws -> Primitive {
        func keyboard(_ spec: DriverKeyboardEvent, modifier: Int? = nil, mask: UInt64 = 0) throws -> Primitive {
            if spec.flags & CGEventFlags.maskCommand.rawValue != 0 {
                try DriverKeyboard.refuseClipboardKeys([spec], layout: DriverKeyboard.systemLayout())
            }
            return .keyboard(spec, modifier: modifier, mask: mask)
        }
        func address(_ point: WindowPoint, dragStep: Int? = nil) throws -> (DriverGatePointerLocation, UInt32) {
            guard var number = UInt32(ticket.windowID) else { throw ticket.request.invalidParams("windowId") }
            var frame = point.captureFrame
            // A drag's move, down, all samples and balanced up stay in the source window's coordinates.
            if let step = dragStep, step > 0 {
                if let source = ticket.dragSurface { (number, frame) = source }
            } else {
                if let surface = point.surface, let rect = try? surface.node.frame(ticket.request, before: deadline),
                   let match = ticket.runtime.core.inventory.menuWindow(pid: ticket.process.pid, frame: rect,
                       point: point.screen, menu: surface.menu) {
                    var popup: UInt32?
                    if case let .popup(id, bounds) = match { (popup, number, frame) = (id, id, bounds) }
                    if surface.menu && point.menuNumber != popup { throw changed(ticket) }
                } else if point.surface?.menu == true { throw changed(ticket) }
                if dragStep != nil { ticket.dragSurface = (number, frame) }
            }
            guard let local = DriverGatePointerLocation(screen: point.screen, frame: frame) else { throw ticket.request.invalidParams("point") }
            return (local, number)
        }
        switch intent {
        case let .key(key):
            return try keyboard(.init(type: "keyDown", keyCode: key.keyCode, flags: key.flags))
        case let .modifier(key):
            return try keyboard(.init(type: key.edge.rawValue, keyCode: key.keyCode, flags: key.flags),
                                modifier: key.keyCode, mask: key.mask)
        case let .text(chunk):
            return try keyboard(.init(type: "keyDown", keyCode: chunk.keyCode, flags: chunk.flags, unicode: chunk.text))
        case let .selectKey(key): return try keyboard(key.planned)
        case let .selectWindow(step): return .selectWindow(ticket.bound.root, step)
        case .activation: return .activation
        case let .restoreFront(armed):
            return .restoreFront(.init(pid: armed.previousPID, start: armed.previousStart), armed)
        case let .click(button, count, point, target):
            guard (1...3).contains(count.count), (1...count.count).contains(count.ordinal) else {
                throw ticket.request.invalidParams("count")
            }
            let mouse: CGMouseButton = button == .left ? .left : button == .right ? .right : .center
            var (local, window) = try address(point)
            if case let .menuView(menu, number) = target {
                let frame = try? menu.frame(ticket.request, before: deadline)
                let match = ticket.runtime.core.inventory.menuWindow(pid: ticket.process.pid, frame: frame, point: point.screen)
                if count.ordinal > 1, case .document? = match { throw DriverPickerClosed() }
                guard case let .popup(current, bounds)? = match,
                      current == number, let hit = DriverGatePointerLocation(screen: point.screen, frame: bounds) else { throw changed(ticket) }
                (local, window) = (hit, number)
            }
            let (bridge, pairs) = try buildPointerPairs(mouse, count: count.count, command: count.command,
                location: local, window: window, pid: ticket.process.pid)
            return .pointerClick(ClickSeries(bridge: bridge, location: local, button: mouse,
                                             command: count.command, pairs: pairs), ordinal: count.ordinal)
        case let .wheel(point, delta):
            let bridge = try PointerBridge()
            let (local, window) = try address(point)
            let event = try bridge.event(type: .scrollWheel, button: .left, count: 0, command: false, delta: delta,
                                         location: local, window: window, pid: ticket.process.pid)
            return .pointerWheel(event, bridge)
        case let .drag(plan):
            if plan.ordinal == 0 { ticket.rowBridge = nil }
            if plan.webRows { try ticket.rowBridge?.checkSource() }
            let bridge = try (plan.webRows ? ticket.rowBridge : nil) ?? PointerBridge()
            if plan.webRows { ticket.rowBridge = bridge; bridge.rowEnd = plan.destination?.screen }
            let (local, window) = try address(plan.point, dragStep: plan.ordinal)
            let type: CGEventType = plan.phase == .move ? .mouseMoved : plan.phase == .down ? .leftMouseDown : .leftMouseDragged
            func event(_ kind: CGEventType) throws -> CGEvent {
                try bridge.event(type: kind, button: .left, count: 1, command: false, delta: nil,
                                 location: local, window: window, pid: ticket.process.pid)
            }
            return try .pointerDrag(bridge, event(type), event(.leftMouseUp))
        case let .ax(node, effect):
            if node.ax != nil, node.pid() != ticket.process.pid { throw windowChanged(ticket) }
            let row = ticket.map?.elements.values.first { $0.node.same(node) }
            if row?.secure == true { throw DriverFault("SECURE_FIELD", site: .gateSecureFieldFocus) }
            switch effect {
            case .press, .safariPopupOpen, .commandPress:
                try DriverKeyboard.refuseClipboardMenu(node.attributes(DriverKeyboard.clipboardMenuAttributes,
                    request: ticket.request, strict: true, before: deadline), layout: node.fake == nil ? nil : [:])
                return .action(node, kAXPressAction)
            case .showMenu: return .action(node, kAXShowMenuAction)
            case .confirm: return .action(node, kAXConfirmAction)
            case .cancel: return .action(node, kAXCancelAction)
            case .scrollToVisible: return .action(node, "AXScrollToVisible")
            case .showAlternateUI: return .action(node, "AXShowAlternateUI")
            case .showDefaultUI: return .action(node, "AXShowDefaultUI")
            case .raise: return .action(node, kAXRaiseAction)
            case let .secondary(name):
                try DriverKeyboard.refuseClipboardAction(name)
                return .action(node, name)
            case let .setValue(value): return .writeValue(node, value)
            case .setFocused: return .focusForTyping(node)
            case let .setSelectedRange(selection):
                var range = selection
                guard let value = AXValueCreate(.cfRange, &range) else { throw ticket.request.invalidParams("range") }
                return .writeAttribute(node, kAXSelectedTextRangeAttribute, value)
            case let .setSelectedText(text): return .writeAttribute(node, kAXSelectedTextAttribute, text as CFString)
            case let .setSelected(selected): return .writeAttribute(node, kAXSelectedAttribute, NSNumber(value: selected))
            case let .setScrollBar(value): return .scrollBar(node, value)
            case .setMain: return .writeAttribute(node, kAXMainAttribute, kCFBooleanTrue)
            }
        case .statusItem, .launch, .openDocument, .rendererMode, .textMove:
            throw DriverInputTicket.missing("scoped-intent")
        }
    }

    private static func buildPointerPairs(_ mouse: CGMouseButton, count: Int, command: Bool, location: DriverGatePointerLocation,
                                          window: UInt32, pid: pid_t) throws -> (bridge: PointerBridge, pairs: [(down: CGEvent, up: CGEvent)]) {
        #if SLEIGHT_DRIVER_FIXTURES
        try DriverGateFixtureCounter.shared.beforePointerConstruction()
        #endif
        let bridge = try PointerBridge()
        let down: CGEventType = mouse == .left ? .leftMouseDown : mouse == .right ? .rightMouseDown : .otherMouseDown
        let up: CGEventType = mouse == .left ? .leftMouseUp : mouse == .right ? .rightMouseUp : .otherMouseUp
        let pairs = try (1...count).map { ordinal in
            (down: try bridge.event(type: down, button: mouse, count: ordinal, command: command, delta: nil,
                                    location: location, window: window, pid: pid),
             up: try bridge.event(type: up, button: mouse, count: ordinal, command: command, delta: nil,
                                  location: location, window: window, pid: pid))
        }
        return (bridge, pairs)
    }

    private static func dispatchPointerClick(_ series: ClickSeries, ordinal: Int, _ ticket: Admission,
                                             belief: DriverGateBeliefProof?, before deadline: Double,
                                             claim: () -> Bool, refusal: () -> Error?) throws -> Hold? {
        // strip2 F6: a modifier the person holds would join a command-click. Wait
        // until they let go (protection 2); the private source's flags still refuse.
        if series.command { try ticket.request.waitForPersonModifiers { ticket.runtime.core.person.heldModifiers() } }
        try series.bridge.checkSource()
        let process = ticket.process, bank = ticket.runtime.releases, pair = series.pairs[ordinal - 1]
        let down = DriverGateHoldBank.Down(transport: .process(process), control: .button(Int(series.button.rawValue)),
                                           origin: series.location.screen, owner: ticket.request.inputTicketOwner, belief: belief) { _, _ in
            guard liveProcess(ticket) else { return false }
            invokeEvent(pair.up, pid: process.pid)
            return true
        }
        let result = bank.dispatchGatedCG(.down(down), before: deadline, stop: ticket.runtime.stop, claimEffect: claim) {
            invokeEvent(pair.down, pid: process.pid)
        }
        if case let .dispatched(token?) = result { return Hold(bank, token, checkNormalUp: { try series.bridge.checkSource() }) }
        throw dispatchFault(result, ticket, refusal: refusal())
    }

    private static func dispatchPointerDrag(_ bridge: PointerBridge, _ event: CGEvent, _ up: CGEvent, _ ticket: Admission,
                                             belief: DriverGateBeliefProof?,
                                             before deadline: Double, claim: () -> Bool, refusal: () -> Error?) throws -> Hold? {
        try bridge.checkSource()
        let process = ticket.process, bank = ticket.runtime.releases
        ticket.terminalLock.withLock { ticket.dragUps.append((event.location, up)) }
        var finishing = false
        let transport = DriverGateHoldBank.Transport.process(process)
        let step: DriverGateCGStep
        switch event.type {
        case .leftMouseDown:
            let origin = up, destination = bridge.rowEnd
            step = .down(.init(transport: transport, control: .button(0), origin: event.location,
                              owner: ticket.request.inputTicketOwner, belief: belief) { point, _ in
                guard liveProcess(ticket) else { return false }
                func send(_ up: CGEvent) -> Bool { invokeEvent(up, pid: process.pid); return true }
                guard let destination else {
                    guard let up = ticket.terminalLock.withLock({ ticket.dragUps.last(where: { $0.0 == point })?.1 }) else { return false }
                    return send(up)
                }
                // The bank has spent the token. Hold every writer out through the planned post.
                let dropped = finishing && point == destination && ticket.runtime.stop.withGateStopState { stopped in
                    ticket.terminalLock.withLock {
                        guard !stopped, !ticket.sealed, let last = ticket.dragUps.last, last.0 == point else { return false }
                        return ticket.request.whileInputActive {
                            ticket.history.whileQuiet { ticket.request.remaining > 0 && send(last.1) }
                        }
                    }
                }
                if dropped { return true }
                _ = send(origin)
                ticket.history.markRowReturned()
                return true
            })
        case .leftMouseDragged:
            guard let token = ticket.dragHold else { throw changed(ticket) }
            step = .move(token, transport, event.location)
        default:
            step = .transient(transport)
        }
        let result = bank.dispatchGatedCG(step, before: deadline, stop: ticket.runtime.stop, claimEffect: claim) {
            invokeEvent(event, pid: process.pid)
        }
        guard case let .dispatched(token) = result else { throw dispatchFault(result, ticket, refusal: refusal()) }
        guard let token else { return nil }
        ticket.dragHold = token
        return Hold(bank, token, checkNormalUp: { try bridge.checkSource(); finishing = true })
    }

    private static func isSelectKey(_ intent: Intent) -> Bool {
        if case .selectKey = intent { return true }
        return false
    }

    private static func buildKeyboardPair(_ spec: DriverKeyboardEvent, source: CGEventSource) throws -> KeyboardPair {
        let release = DriverKeyboardEvent(type: spec.type == "flagsChanged" ? "flagsChanged" : "keyUp",
                                          keyCode: spec.keyCode, flags: 0)
        #if SLEIGHT_DRIVER_FIXTURES
        try DriverGateFixtureCounter.shared.beforeKeyConstruction(spec)
        #endif
        let down = try DriverKeyboard.systemCGEvent(spec, source: source)
        #if SLEIGHT_DRIVER_FIXTURES
        try DriverGateFixtureCounter.shared.beforeKeyConstruction(release)
        #endif
        let up = try DriverKeyboard.systemCGEvent(release, source: source)
        let emergencyUp: CGEvent?
        if spec.type == "flagsChanged" {
            let keyUp = DriverKeyboardEvent(type: "keyUp", keyCode: spec.keyCode, flags: 0)
            #if SLEIGHT_DRIVER_FIXTURES
            try DriverGateFixtureCounter.shared.beforeKeyConstruction(keyUp)
            #endif
            emergencyUp = try DriverKeyboard.systemCGEvent(keyUp, source: source)
        } else { emergencyUp = nil }
        return KeyboardPair(down: down, up: up, emergencyUp: emergencyUp)
    }

    private static func dispatchKey(_ spec: DriverKeyboardEvent, modifier: Int?, mask: UInt64,
                                    ticket: LiveAdmission, process: DriverGateHoldBank.Process, requiresReservation: Bool,
                                    before deadline: Double, stroke: KeyboardStroke? = nil, retryUndispatchedUp: Bool = false, claim: () -> Bool,
                                    refusal: () -> Error?) throws -> Hold? {
        guard stroke?.matches(spec) != false else { throw keyPlanChanged(ticket) }
        let key = KeyboardKey(spec)
        let reservation = lock.withLock { keyboardReservation }
        let pair: KeyboardPair
        if let reservation {
            guard reservation.owner == ticket.request.inputTicketOwner,
                  let matching = lock.withLock({ reservation.pairs?[key]?.last }) else { throw keyReservationChanged(ticket) }
            pair = matching
        } else {
            guard !requiresReservation else { throw keyReservationChanged(ticket) }
            guard let source = CGEventSource(stateID: .privateState) else { throw keyPlanChanged(ticket) }
            pair = try buildKeyboardPair(spec, source: source)
        }
        let down = pair.down, up = pair.up
        let control: DriverGateHoldBank.Control = modifier == nil ? .key(UInt16(spec.keyCode))
            : .modifier(key: UInt16(spec.keyCode), mask: mask)
        let persistent = modifier != nil && ticket.request.gateOperation == "modifiers"
        let emergencyUp: ((UInt64) -> Bool)? = pair.emergencyUp.map { event in
            { flags in
                guard liveProcess(ticket, process) else { return false }
                event.flags = CGEventFlags(rawValue: flags)
                invokeEvent(event, pid: process.pid)
                return true
            }
        }
        let step = DriverGateHoldBank.Down(transport: .process(process), control: control, origin: nil,
                                           owner: ticket.request.inputTicketOwner, persistent: persistent,
                                           retryUndispatchedUp: retryUndispatchedUp, emergencyUp: emergencyUp) { _, flags in
            guard liveProcess(ticket, process) else { return false }
            up.flags = CGEventFlags(rawValue: flags)
            invokeEvent(up, pid: process.pid)
            return true
        }
        let bank = ticket.runtime.releases
        var strokeSpent = false
        func claimStroke() -> Bool {
            guard let stroke else { return claim() }
            strokeSpent = true
            return stroke.claimIfReady {
                strokeSpent = false
                return claim()
            }
        }
        let result = bank.dispatchGatedCG(.down(step), before: deadline, stop: ticket.runtime.stop, claimEffect: claimStroke) {
            invokeEvent(down, pid: process.pid)
        }
        if case let .dispatched(token?) = result {
            if let reservation { lock.withLock { _ = reservation.pairs?[key]?.popLast() } }
            let hold = Hold(bank, token, keyboardTicket: ticket.handle, keyboardStop: ticket.runtime.stop)
            guard let stroke else { return hold }
            // A release racing the claim owns this same balancing up. The
            // bank may already have spent the token through Stop or yield.
            if !stroke.retain(hold) { try unhold(hold) }
            return nil
        }
        throw dispatchFault(result, ticket, refusal: strokeSpent ? keyPlanChanged(ticket) : refusal())
    }

    private static func dispatchActivation(_ ticket: Admission, before deadline: Double, claim: () -> Bool,
                                           refusal: () -> Error?) throws -> Hold? {
        guard let source = CGEventSource(stateID: .privateState) else { throw changed(ticket) }
        let enter = try DriverFocusProviders.activationEvent(true, source: source)
        let leave = try DriverFocusProviders.activationEvent(false, source: source)
        let process = ticket.process, bank = ticket.runtime.releases, core = ticket.runtime.core
        let owner = ActivationForeground(core, original: nil)
        let active = DriverGateHoldBank.Down(transport: .process(process), control: .activation, origin: nil,
                                             owner: ticket.request.inputTicketOwner) { _, _ in
            guard liveProcess(ticket, process), let foreground = owner.gateSelectionForeground(), foreground != process else { return false }
            invokeEvent(leave, pid: process.pid)
            return true
        }
        let result = bank.dispatchGatedCG(.down(active), before: deadline, stop: ticket.runtime.stop, claimEffect: claim) {
            invokeEvent(enter, pid: process.pid)
        }
        if case let .dispatched(token?) = result { return Hold(bank, token, activation: (owner, process)) }
        throw dispatchFault(result, ticket, refusal: refusal())
    }

    // tx2: after an Accessibility text write, TextEdit's next Cmd+S waited forever on its document's save lock
    // (main thread in -[_NSDocumentSerializationSemaphore wait], every other thread idle) in 5 of 12 replays, with
    // the new text already in the editor. A 400 ms wait or an AX read before the save didn't help. One Shift press and
    // release posted to the app's process after the write took the same hang from 5 in 8 to 0 in 10 (2026-10-09).
    // It runs for every app: a lone Shift types nothing. Both events post in one gated dispatch, so Stop or a person
    // pause sends neither and never leaves Shift down. The write already happened, so a refused settle is not a fault.
    private static func settleTextWrite(_ ticket: Admission, before deadline: Double) {
        let shift = 56, process = ticket.process
        guard let source = CGEventSource(stateID: .privateState),
              let down = try? DriverKeyboard.systemCGEvent(.init(type: "flagsChanged", keyCode: shift,
                                                                 flags: CGEventFlags.maskShift.rawValue), source: source),
              let up = try? DriverKeyboard.systemCGEvent(.init(type: "flagsChanged", keyCode: shift, flags: 0), source: source)
        else { return }
        do {
            guard try ticket.runtime.core.probeFocusedIsBound(ticket.bound, pid: Int(process.pid), request: ticket.request, before: deadline) else { return }
            try ticket.runtime.core.verifyDesktopInput(.visible([ticket.bound]), request: ticket.request)
            try ticket.request.personWatch?.checkPostLatch()
        } catch { return }
        _ = ticket.runtime.releases.dispatchGatedCG(.transient(.process(process)), before: deadline, stop: ticket.runtime.stop,
                                                    claimEffect: { !ticket.runtime.desktopChanged && liveProcess(ticket, process) }) {
            invokeEvent(down, pid: process.pid)
            invokeEvent(up, pid: process.pid)
        }
    }

    private static func startAX(_ ticket: Admission, before deadline: Double, claim: () -> Bool,
                                refusal: () -> Error?) throws {
        try startAX(ticket, process: ticket.process, before: deadline, claim: claim, refusal: refusal)
    }

    private static func startAX(_ ticket: LiveAdmission, process: DriverGateHoldBank.Process, before deadline: Double,
                                claim: () -> Bool, refusal: () -> Error?) throws {
        // Claim on the AX caller's thread and leave the short registry lock
        // before AX IPC. Stop never waits on a remote Accessibility call.
        let result = ticket.runtime.releases.dispatchGatedCG(.transient(.process(process)), before: deadline,
                                                           stop: ticket.runtime.stop, claimEffect: claim, dispatch: {})
        if case .dispatched = result { return }
        throw dispatchFault(result, ticket, refusal: refusal())
    }

    private static func dispatchFault(_ result: DriverGateCGResult, _ ticket: LiveAdmission, refusal: Error?) -> Error {
        if let refusal { return refusal }
        switch result {
        case .stopped: return uncertain(ticket, DriverFault("USER_STOPPED", site: .gateDispatchStopped))
        case .person: return uncertain(ticket, DriverPersonWatch.historyRefusal())
        case .expired: return expired(ticket)
        case .unresolved, .dispatched: return uncertain(ticket, DriverFault("ACTION_UNCONFIRMED", unhealthy: true, site: .gateDispatchUnconfirmed))
        }
    }

    private static func liveProcess(_ ticket: Admission) -> Bool {
        liveProcess(ticket, ticket.process)
    }

    private static func liveProcess(_ ticket: LiveAdmission, _ process: DriverGateHoldBank.Process) -> Bool {
        #if SLEIGHT_DRIVER_FIXTURES
        if ticket.runtime.core.inventory.fixture != nil { return true }
        #endif
        return sameProcess(process)
    }

    private static func sameProcess(_ process: DriverGateHoldBank.Process) -> Bool { driverStart(process.pid) == process.start }

    private static func uncertain(_ ticket: LiveAdmission, _ cause: DriverFault) -> DriverFault {
        var fault = cause
        if ticket.history.effectWasStarted || ticket.request.inputTicketPosted() {
            fault.disposition.merge(["delivery": "sent-unverified", "retry": "read-first", "requiresRead": true]) { _, new in new }
        } else if fault.disposition["delivery"] == nil {
            fault.disposition["delivery"] = "not-sent"
            if fault.disposition["retry"] == nil { fault.disposition["retry"] = "safe" }
        }
        return fault
    }

    private static func expired(_ ticket: LiveAdmission) -> DriverFault {
        uncertain(ticket, DriverFault("DEADLINE_EXCEEDED", unhealthy: true, site: .gateDeadlineExceeded))
    }

    // gopen5 r4: the shared site carries its source line, so a receipt tells the 277 callers apart.
    private static func changed(_ ticket: LiveAdmission, line: Int = #line) -> DriverFault {
        var fault = DriverFault("TARGET_CHANGED", site: .gateTargetChanged)
        fault.disposition["gateLine"] = line
        return uncertain(ticket, fault)
    }

    private static func windowChanged(_ ticket: LiveAdmission) -> DriverFault {
        uncertain(ticket, DriverFault("TARGET_CHANGED", "TARGET_CHANGED step=keyboard-window", site: .gateKeyboardWindowChanged))
    }

    private static func keyPlanChanged(_ ticket: LiveAdmission) -> DriverFault {
        uncertain(ticket, DriverFault("TARGET_CHANGED", "TARGET_CHANGED step=keyboard-stroke-plan", site: .gateKeyboardPlanChanged))
    }

    private static func keyReservationChanged(_ ticket: LiveAdmission) -> DriverFault {
        uncertain(ticket, DriverFault("TARGET_CHANGED", "TARGET_CHANGED step=keyboard-reservation", site: .gateKeyboardReservationChanged))
    }

    private static func secureInput(_ ticket: LiveAdmission) -> DriverFault {
        uncertain(ticket, DriverFault("SECURE_INPUT_ACTIVE", site: .gateSecureInputActive))
    }

    private static func attributeValue(_ value: DriverGateAXValue) -> CFTypeRef {
        switch value {
        case let .text(text): return text as CFString
        case let .boolean(value): return value ? kCFBooleanTrue : kCFBooleanFalse
        case let .number(number): return NSNumber(value: number)
        }
    }

    private static func axUnconfirmed(_ status: AXError? = nil) -> DriverFault {
        var fault = DriverFault("ACTION_UNCONFIRMED", site: .gateAXUnconfirmed)
        fault.axError = status?.rawValue
        return fault
    }

    #if SLEIGHT_DRIVER_FIXTURES
    private static func pointerLocationBridge() -> PointerLocationBridge? {
        let lock = NSLock()
        var encoded: [ObjectIdentifier: CGPoint] = [:]
        return .init(encode: { event, point in lock.withLock { encoded[ObjectIdentifier(event)] = point } },
                     decode: { event in lock.withLock {
                         encoded[ObjectIdentifier(event)] ?? CGPoint(x: CGFloat.infinity, y: CGFloat.infinity)
                     } })
    }

    private static func invokeStatusClick(_ event: CGEvent, owner: pid_t) {
        DriverGateFixtureCounter.shared.recordStatusClick(event, owner: owner)
    }
    private static func restoreStatusCursor(_ point: CGPoint) { DriverGateFixtureCounter.shared.recordStatusRestore(point) }
    private static func prepareFrontActivation(_ previous: DriverGateHoldBank.Process) throws -> () -> Bool {
        { DriverGateFixtureCounter.shared.recordFrontRestore(previous); return true }
    }
    private static func prepareWorkspaceEffect(_ proof: DriverGateLaunchProof) throws -> (DriverLaunchResult, DispatchSemaphore) -> Void {
        { _, complete in
            DriverGateFixtureCounter.shared.recordWorkspace(proof)
            complete.signal()
        }
    }
    private static func invokeEvent(_ event: CGEvent, pid: pid_t) {
        DriverGateFixtureCounter.shared.recordEvent(event, pid: pid)
    }
    private static func invokeAction(_ node: DriverNode, _ action: String) throws {
        try DriverGateFixtureCounter.shared.recordAX(node, attribute: action)
        if let delay = node.fake?["delayEffectMs"] as? Int { Thread.sleep(forTimeInterval: Double(delay) / 1000) }
        if driverBoolean(node.fake?["failEffect"]) == true { throw axUnconfirmed(.cannotComplete) }
    }
    private static func invokeAttribute(_ node: DriverNode, _ name: String, _ value: CFTypeRef) throws {
        try DriverGateFixtureCounter.shared.recordAX(node, attribute: name, value: value)
        if driverBoolean(node.fake?["failAttribute"]) == true { throw axUnconfirmed(.attributeUnsupported) }
    }
    private static func invokeRendererHoldAttribute(_ node: DriverNode, _ name: String, _ value: CFTypeRef) throws {
        try invokeAttribute(node, name, value)
    }
    #endif
}

// Route files can name the opaque handles in properties without treating the
// gate type as a value. Only admission or a dispatch can produce a usable one.
typealias DriverGateTicket = DriverGate.Ticket
typealias DriverGateHold = DriverGate.Hold
typealias DriverGateKeyboardStroke = DriverGate.KeyboardStroke

#if SLEIGHT_DRIVER_FIXTURES
final class DriverGateFixtureCounter {
    static let shared = DriverGateFixtureCounter()
    private let lock = NSLock()
    private var entries: [String] = []
    struct Write {
        let path: String
        let attribute: String
        let value: CFTypeRef
    }
    private var writes: [Write] = []
    private var workerSetup: (() -> Void)?
    private var menuStageSetup: (() -> Void)?
    private var axEffect: ((DriverNode, String, CFTypeRef?) throws -> Void)?
    private var keyConstruction: ((DriverKeyboardEvent) throws -> Void)?
    private var pointerFlags = false
    private var pointerConstruction: (() throws -> Void)?
    func setPointerFlags(_ present: Bool) { lock.withLock { pointerFlags = present } }
    // D132: the time each D126 classifier preflight took, in milliseconds.
    private var classifierMs: [Double] = []
    fileprivate func recordClassifier(_ ms: Double) { lock.withLock { classifierMs.append(ms) } }
    func drainClassifierMs() -> [Double] { lock.withLock { defer { classifierMs.removeAll() }; return classifierMs } }
    fileprivate func pointerFlagsPresent() -> Bool { lock.withLock { pointerFlags } }
    func setPointerConstruction(_ check: (() throws -> Void)?) { lock.withLock { pointerConstruction = check } }
    fileprivate func beforePointerConstruction() throws { try lock.withLock { pointerConstruction }?() }
    private var pointerEvents: [DriverObject] = []
    private var keyboardEvents: [[UInt64]] = []
    func recordEvent(_ event: CGEvent, pid: pid_t) {
        lock.withLock {
            entries.append("\(pid):\(event.type.rawValue)")
            if [.flagsChanged, .keyDown, .keyUp].contains(event.type) {
                keyboardEvents.append([UInt64(event.type.rawValue),
                    UInt64(event.getIntegerValueField(.keyboardEventKeycode)), event.flags.rawValue])
            }
            if [.leftMouseDown, .leftMouseUp, .rightMouseDown, .rightMouseUp, .otherMouseDown, .otherMouseUp,
                .mouseMoved, .leftMouseDragged].contains(event.type) {
                pointerEvents.append(["flags": event.flags.rawValue, "clickState": event.getIntegerValueField(.mouseEventClickState),
                                      "point": [event.location.x, event.location.y]])
            }
        }
    }
    fileprivate func recordAX(_ node: DriverNode, attribute: String, value: CFTypeRef? = nil) throws {
        let effect = lock.withLock {
            entries.append("\(node.path):\(attribute)")
            if let value { writes.append(Write(path: node.path, attribute: attribute, value: value)) }
            return axEffect
        }
        try effect?(node, attribute, value)
    }
    func setAXEffect(_ effect: ((DriverNode, String, CFTypeRef?) throws -> Void)?) { lock.withLock { axEffect = effect } }
    func setKeyConstruction(_ check: ((DriverKeyboardEvent) throws -> Void)?) { lock.withLock { keyConstruction = check } }
    fileprivate func beforeKeyConstruction(_ spec: DriverKeyboardEvent) throws { try lock.withLock { keyConstruction }?(spec) }
    func drain() -> [String] {
        lock.withLock {
            defer { entries.removeAll(); writes.removeAll(); pointerEvents.removeAll(); keyboardEvents.removeAll() }
            return entries
        }
    }
    func drainKeyboardEvents() -> [[UInt64]] { lock.withLock { defer { keyboardEvents.removeAll() }; return keyboardEvents } }
    func drainPointerEvents() -> [DriverObject] { lock.withLock { defer { pointerEvents.removeAll() }; return pointerEvents } }
    func drainWrites() -> [Write] { lock.withLock { defer { writes.removeAll() }; return writes } }
    func setWorkerSetup(_ setup: (() -> Void)?) { lock.withLock { workerSetup = setup } }
    func beforeWorkerDecision() { lock.withLock { workerSetup }?() }
    func setMenuStageSetup(_ setup: (() -> Void)?) { lock.withLock { menuStageSetup = setup } }
    func beforeMenuStageAcceptance() { lock.withLock { menuStageSetup }?() }
    private var cursorPoint = CGPoint(x: 25, y: 30)
    private var cursorMotion: UInt32 = 0
    private var launchDispatchObserver: (() -> Void)?
    func setLaunchDispatchObserver(_ observer: (() -> Void)?) { lock.withLock { launchDispatchObserver = observer } }
    private var appKitDecision: (() -> Void)?
    private var appKitReservation: (() -> Void)?
    func setAppKitDecision(_ observer: (() -> Void)?) { lock.withLock { appKitDecision = observer } }
    func setAppKitReservation(_ observer: (() -> Void)?) { lock.withLock { appKitReservation = observer } }
    private var appKitEntry: (() -> Void)?
    private var appKitCompletion: (() -> Void)?
    private var appKitClaimLock: Bool?
    func setAppKitEntry(_ observer: (() -> Void)?) { lock.withLock { appKitEntry = observer } }
    func setAppKitCompletion(_ observer: (() -> Void)?) { lock.withLock { appKitCompletion = observer } }
    func takeAppKitClaimLock() -> Bool? { lock.withLock { defer { appKitClaimLock = nil }; return appKitClaimLock } }
    fileprivate func recordAppKitClaimLock(_ held: Bool) { lock.withLock { appKitClaimLock = held } }
    fileprivate func beforeAppKitDecision() { lock.withLock { appKitDecision }?() }
    fileprivate func afterAppKitReservation() { lock.withLock { appKitReservation }?() }
    fileprivate func afterAppKitEntry() { lock.withLock { appKitEntry }?() }
    fileprivate func afterAppKitCompletion() { lock.withLock { appKitCompletion }?() }
    func statusCursorMoved(_ point: CGPoint) { lock.withLock { cursorPoint = point; cursorMotion &+= 1 } }
    fileprivate func statusCursor() -> (point: CGPoint, motion: UInt32) { lock.withLock { (cursorPoint, cursorMotion) } }
    fileprivate func recordStatusClick(_ event: CGEvent, owner: pid_t) {
        lock.withLock { cursorPoint = event.location; entries.append("\(owner):\(event.type.rawValue)") }
    }
    fileprivate func recordStatusRestore(_ point: CGPoint) {
        lock.withLock { cursorPoint = point; entries.append("status-cursor-restored") }
    }
    fileprivate func recordWorkspace(_ proof: DriverGateLaunchProof) {
        lock.withLock {
            launchDispatchObserver?()
            entries.append(proof.document == nil ? "workspace:launch" : "workspace:document")
        }
    }
    fileprivate func recordFrontRestore(_ previous: DriverGateHoldBank.Process) {
        lock.withLock {
            launchDispatchObserver?()
            entries.append("restore:\(previous.pid)")
        }
    }
}
#endif
#endif

#if !SLEIGHT_DRIVER_FIXTURES
private extension DriverGate {
    private static func pointerLocationBridge() -> PointerLocationBridge? {
        let handle = UnsafeMutableRawPointer(bitPattern: -2)
        guard let set = dlsym(handle, "CGEventSetWindowLocation"),
              let get = dlsym(handle, "CGEventGetWindowLocation") else { return nil }
        let setter = unsafeBitCast(set, to: (@convention(c) (CGEvent, CGPoint) -> Void).self)
        let getter = unsafeBitCast(get, to: (@convention(c) (CGEvent) -> CGPoint).self)
        return .init(encode: { setter($0, $1) }, decode: { getter($0) })
    }
    static func invokeStatusClick(_ event: CGEvent, owner: pid_t) {
        DriverHIDPosts.shared.beginButton()
        defer { DriverHIDPosts.shared.endButton() }
        event.timestamp = DispatchTime.now().uptimeNanoseconds
        DriverOwnPosts.shared.stamp(event, target: owner)
        DriverHIDPosts.shared.register(type: event.type.rawValue)
        event.post(tap: .cghidEventTap)
    }
    static func restoreStatusCursor(_ point: CGPoint) {
        CGWarpMouseCursorPosition(point)
    }
    static func prepareFrontActivation(_ previous: DriverGateHoldBank.Process) throws -> () -> Bool {
        guard let app = NSRunningApplication(processIdentifier: previous.pid), !app.isTerminated,
              driverStart(previous.pid) == previous.start else { throw DriverFault("TARGET_CHANGED", site: .gateFrontActivationIdentity) }
        return { app.activate(options: []) }
    }
    typealias OpenDocuments = @convention(c) (NSWorkspace, Selector, NSArray, NSURL, NSWorkspace.OpenConfiguration, @escaping @convention(block) (NSRunningApplication?, NSError?) -> Void) -> Void

    static func prepareWorkspaceEffect(_ proof: DriverGateLaunchProof) throws -> (DriverLaunchResult, DispatchSemaphore) -> Void {
        let workspace = NSWorkspace.shared, config = NSWorkspace.OpenConfiguration()
        config.activates = false; config.addsToRecentItems = false
        if let document = proof.document {
            let selector = #selector(NSWorkspace.open(_:withApplicationAt:configuration:completionHandler:))
            guard let implementation = workspace.method(for: selector) else { throw DriverFault("LAUNCH_FAILED", site: .gateWorkspaceDocumentBridge) }
            let invoke = unsafeBitCast(implementation, to: OpenDocuments.self)
            let documents = [document as NSURL] as NSArray
            return { result, complete in
                invoke(workspace, selector, documents, proof.application, config) { app, error in
                    result.set(app, error); complete.signal()
                }
            }
        }
        let selector = #selector(NSWorkspace.openApplication(at:configuration:completionHandler:))
        guard let implementation = workspace.method(for: selector) else { throw DriverFault("LAUNCH_FAILED", site: .gateWorkspaceLaunchBridge) }
        let invoke = unsafeBitCast(implementation, to: DriverWorkspaceOpen.self)
        return { result, complete in
            invoke(workspace, selector, proof.application, config) { app, error in
                result.set(app, error); complete.signal()
            }
        }
    }
    static func invokeEvent(_ event: CGEvent, pid: pid_t) {
        event.timestamp = DispatchTime.now().uptimeNanoseconds
        DriverOwnPosts.shared.stamp(event, target: pid)
        event.postToPid(pid)
    }
    static func invokeAction(_ node: DriverNode, _ action: String) throws {
        guard let ax = node.ax else { throw axUnconfirmed() }
        let status = AXUIElementPerformAction(ax, action as CFString)
        guard status == .success else { throw axUnconfirmed(status) }
    }
    static func invokeAttribute(_ node: DriverNode, _ name: String, _ value: CFTypeRef) throws {
        guard let ax = node.ax else { throw axUnconfirmed() }
        let status = AXUIElementSetAttributeValue(ax, name as CFString, value)
        guard status == .success else { throw axUnconfirmed(status) }
    }
    // gopen5: Firefox answers -25208 (not implemented) to the enhanced-UI write it acts on. That counts as attempted,
    // never as confirmed; the renderer service confirms by the chrome's effect.
    static func invokeRendererHoldAttribute(_ node: DriverNode, _ name: String, _ value: CFTypeRef) throws {
        guard let ax = node.ax else { throw axUnconfirmed() }
        let status = AXUIElementSetAttributeValue(ax, name as CFString, value)
        guard status == .success || status == .notImplemented else { throw axUnconfirmed(status) }
    }
}

extension DriverSpaceMembership {
    static func systemQuery() -> Query? {
        typealias Connection = @convention(c) () -> Int32
        typealias WindowSpaces = @convention(c) (Int32, Int32, CFArray) -> Unmanaged<CFTypeRef>?
        typealias DisplaySpaces = @convention(c) (Int32) -> Unmanaged<CFTypeRef>?
        let handle = UnsafeMutableRawPointer(bitPattern: -2)
        guard let main = dlsym(handle, "CGSMainConnectionID"),
              let windows = dlsym(handle, "CGSCopySpacesForWindows"),
              let displays = dlsym(handle, "CGSCopyManagedDisplaySpaces") else { return nil }
        return { number in
            let connection = unsafeBitCast(main, to: Connection.self)()
            // The result is a union. Only a singleton request proves membership of this window.
            let ids = [NSNumber(value: number)] as CFArray
            guard connection > 0,
                  let held = unsafeBitCast(windows, to: WindowSpaces.self)(connection, 7, ids)?.takeRetainedValue(),
                  let managed = unsafeBitCast(displays, to: DisplaySpaces.self)(connection)?.takeRetainedValue()
            else { return nil }
            return (held, managed)
        }
    }
}
#endif
