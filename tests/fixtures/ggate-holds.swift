import Foundation

let driverProtocol = "sleight.driver/1"
struct DriverRowWindowObservation {}
func driverInputDiagnostic(_ record: DriverObject) {}

final class DriverRequest {
    let id = 1
    let operation = "click"
    var params: DriverObject = ["readId": 7]
    var sheet = false
    var locked = false
    var secure = false
    var inputTicketOwner: ObjectIdentifier { ObjectIdentifier(self) }
    func check() throws { if locked { throw DriverFault("SCREEN_LOCKED") } }
    func sheetAttached(selecting: Bool) -> Bool { sheet }
    func secureInputActive() -> Bool { secure }
}

@main enum HoldFixture {
    private static let process = DriverGateHoldBank.Transport.process(.init(pid: 42, start: "1.2"))

    private final class Trace: @unchecked Sendable {
        private let lock = NSLock()
        private var rows = [String]()
        func record(_ row: String) { lock.withLock { rows.append(row) } }
        var events: [String] { lock.withLock { rows } }
    }

    private static func stopDuringDown() -> Bool {
        let registry = DriverInputRelease(), trace = Trace()
        let entered = DispatchSemaphore(value: 0), finish = DispatchSemaphore(value: 0)
        let stopStarted = DispatchSemaphore(value: 0), stopReturned = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            _ = dispatch(registry, down(.key(4), up: { _, _ in trace.record("up"); return true }), sink: {
                trace.record("down")
                entered.signal()
                _ = finish.wait(timeout: .now() + 2)
            })
        }
        guard entered.wait(timeout: .now() + 2) == .success else { return false }
        DispatchQueue.global().async {
            stopStarted.signal()
            trace.record(registry.stop() ? "complete" : "uncertain")
            stopReturned.signal()
        }
        guard stopStarted.wait(timeout: .now() + 2) == .success else { return false }
        finish.signal()
        guard stopReturned.wait(timeout: .now() + 2) == .success else { return false }
        return trace.events == ["down", "up", "complete"]
    }

    private static func down(_ control: DriverGateHoldBank.Control, point: CGPoint? = nil,
                             up: @escaping (CGPoint?, UInt64) -> Bool = { _, _ in true }) -> DriverGateCGStep {
        .down(.init(transport: process, control: control, origin: point, up: up))
    }
    private static func dispatch(_ registry: DriverInputRelease, _ step: DriverGateCGStep, stop: DriverUserStop = DriverUserStop(),
                                 claim: () -> Bool = { true }, sink: () -> Void = {}) -> DriverGateCGResult {
        registry.dispatchGatedCG(step, before: ProcessInfo.processInfo.systemUptime + 1,
                                stop: stop, claimEffect: claim, dispatch: sink)
    }
    private static func token(_ result: DriverGateCGResult) -> DriverGateHoldBank.Token? {
        if case let .dispatched(token) = result { return token }
        return nil
    }

    static func main() throws {
        let blocked = DriverInputRelease()
        _ = blocked.stop()
        var blockedCount = 0
        let declined = dispatch(blocked, down(.key(0)), sink: { blockedCount += 1 })
        let stopped: Bool
        if case .stopped = declined { stopped = true } else { stopped = false }
        let earlyStop = DriverUserStop()
        _ = earlyStop.enqueue(1)
        earlyStop.cancel(1)
        let early = dispatch(DriverInputRelease(), down(.key(0)), stop: earlyStop, sink: { blockedCount += 1 })
        let stoppedBeforeRelease: Bool
        if case .stopped = early { stoppedBeforeRelease = true } else { stoppedBeforeRelease = false }
        var expiredCount = 0
        let pastDeadline = DriverInputRelease().dispatchGatedCG(down(.key(0)), before: 0,
            stop: DriverUserStop(), claimEffect: { true }, dispatch: { expiredCount += 1 })
        let expired: Bool
        if case .expired = pastDeadline { expired = true } else { expired = false }

        let registry = DriverInputRelease()
        var firstRelease = 0, secondRelease = 0, observedFlags: UInt64 = 0
        let first = token(dispatch(registry, down(.modifier(key: 56, mask: 0x20000), up: { _, _ in
            firstRelease += 1; return true
        })))!
        let firstUp = registry.releaseGateHold(first)
        let second = token(dispatch(registry, down(.modifier(key: 56, mask: 0x20000), up: { _, flags in
            secondRelease += 1; observedFlags = flags; return true
        })))!
        let stale = registry.releaseGateHold(first)
        let meta = token(dispatch(registry, down(.modifier(key: 55, mask: 0x100000))))!
        let secondUp = registry.releaseGateHold(second)
        let metaUp = registry.releaseGateHold(meta)
        let flagsMatched = observedFlags == 0x100000

        let pointer = DriverInputRelease()
        let from = CGPoint(x: 1, y: 2), accepted = CGPoint(x: 3, y: 4), refused = CGPoint(x: 5, y: 6)
        var releasedAt: CGPoint?
        let button = token(dispatch(pointer, down(.button(0), point: from, up: { point, _ in
            releasedAt = point; return true
        })))!
        _ = dispatch(pointer, .move(button, process, accepted))
        _ = dispatch(pointer, .move(button, process, refused), claim: { false })
        let stoppedCleanly = pointer.stop()
        let failed = DriverInputRelease()
        _ = dispatch(failed, down(.key(8), up: { _, _ in false }))
        let stopClaim = failed.stop()
        let reentry = dispatch(failed, down(.key(9)))
        let uncertain: Bool
        if case .unresolved = reentry { uncertain = true } else if case .stopped = reentry { uncertain = true } else { uncertain = false }

        let belief = DriverInputRelease(), owner = NSObject()
        var deactivations = 0
        let activation = token(dispatch(belief, .down(.init(transport: process, control: .activation,
            origin: nil, owner: ObjectIdentifier(owner), up: { _, _ in deactivations += 1; return true }))))!
        let earlyAcknowledgment = belief.stop(), beforeOwner = deactivations
        let publication = belief.finishGateHolds(owner: ObjectIdentifier(owner), includingPersistent: true)
        let relinquished = belief.forgetGateActivation(activation)
        let spentActivation = belief.releaseGateHold(activation)
        let ordinary = DriverInputRelease()
        let ordinaryToken = token(dispatch(ordinary, down(.key(4))))!
        let refusedForget = !ordinary.forgetGateActivation(ordinaryToken)
        let ordinaryRelease = ordinary.releaseGateHold(ordinaryToken)

        let preflight = DriverInputRelease(requireTicket: true)
        let trace = Trace()
        var samples = 0
        preflight.setWitnessPostCheck {
            samples += 1
            if samples == 3 { throw DriverFault("PERSON_TOOK_OVER") }
        }
        let witnessCheck: (DriverPostKind) throws -> Void = { kind in if case .pointer = kind { trace.record("ticket") } }
        preflight.arm(witnessCheck, validating: witnessCheck)
        try preflight.beginUnit()
        try preflight.preflightGatedEffect("pointer", beforeSend: { trace.record("beforeSend") })
        let postPreflight = dispatch(preflight, .transient(process), sink: { trace.record("effect") })
        let witnessWon: Bool
        if case .person = postPreflight { witnessWon = true } else { witnessWon = false }
        preflight.endUnit()

        let request = DriverRequest(), receiptRegistry = DriverInputRelease(requireTicket: true)
        let receipt = DriverInputTicket(issuing: request)
        receiptRegistry.arm({ try receipt.check(request, $0) }, validating: { try receipt.validate(request, $0) })
        try receiptRegistry.preflightGatedEffect("pointer")
        request.sheet = true
        var delivery: String?
        do { try receipt.validate(request, .pointer) }
        catch let fault as DriverFault { delivery = fault.disposition["delivery"] as? String }

        let cleanPreflight = !receipt.posted && delivery == nil
        request.sheet = false
        var legacySends = 0
        try receiptRegistry.runLegacyDispatch("keys", release: nil) { legacySends += 1 }
        request.locked = true
        var lockRefusal: String?, secureRefusal: String?
        do { try receiptRegistry.runLegacyDispatch("keys", release: nil) { legacySends += 1 } }
        catch let fault as DriverFault { lockRefusal = fault.code }
        request.locked = false; request.secure = true
        do { try receiptRegistry.runLegacyDispatch("keys", release: nil) { legacySends += 1 } }
        catch let fault as DriverFault { secureRefusal = fault.code }

        let openRequest = DriverRequest(), openRegistry = DriverInputRelease(requireTicket: true)
        openRequest.params["openStep"] = ["stage": "focus"]
        let openTicket = DriverInputTicket(issuing: openRequest)
        openRegistry.arm({ try openTicket.check(openRequest, $0) }, validating: { try openTicket.validate(openRequest, $0) })
        try openRegistry.preflightGatedEffect("pointer")
        var openUps = 0
        let openHold = token(dispatch(openRegistry, .down(.init(transport: process, control: .button(0), origin: .zero,
            owner: openRequest.inputTicketOwner, up: { _, _ in openUps += 1; return true }))))!
        let foreignOwner = DriverRequest()
        let foreignRelease = try? openRegistry.trackGatedPointerRelease(owner: foreignOwner.inputTicketOwner) {}
        var acceptedOpen = false
        do {
            try openRegistry.trackGatedPointerRelease(owner: openRequest.inputTicketOwner) { _ = openRegistry.releaseGateHold(openHold) }
            try openRegistry.runLegacyDispatch("pointer", release: nil, finishing: true) { _ = openRegistry.releaseGateHold(openHold) }
            acceptedOpen = true
        } catch { _ = openRegistry.releaseGateHold(openHold) }

        let openKey = DriverRequest(), keyRegistry = DriverInputRelease(requireTicket: true)
        openKey.params["openStep"] = ["stage": "write"]
        let keyTicket = DriverInputTicket(issuing: openKey)
        keyRegistry.arm({ try keyTicket.check(openKey, $0) }, validating: { try keyTicket.validate(openKey, $0) })
        var legacyKeyFault: String?
        do { try keyRegistry.runLegacyDispatch("keyboard", release: {}) {} }
        catch let fault as DriverFault { legacyKeyFault = fault.message }
        var keyUps = 0
        try keyRegistry.prepareGatedKeyboardDown {}
        let keyHold = token(dispatch(keyRegistry, .down(.init(transport: process, control: .key(36), origin: .zero,
            owner: openKey.inputTicketOwner, up: { _, _ in keyUps += 1; return true }))))!
        try keyRegistry.runGatedKeyboardRelease(finishing: true) { _ = keyRegistry.releaseGateHold(keyHold) }
        openKey.secure = true
        var gatedKeyFault: String?
        do { try keyRegistry.prepareGatedKeyboardDown {} }
        catch let fault as DriverFault { gatedKeyFault = fault.code }

        let result = [stopped, stoppedBeforeRelease, blockedCount == 0, expired, expiredCount == 0, stopDuringDown(), firstUp == .posted, stale == .absent,
                      secondUp == .posted, metaUp == .posted, firstRelease == 1, secondRelease == 1, flagsMatched,
                      stoppedCleanly, releasedAt?.x == accepted.x && releasedAt?.y == accepted.y,
                      !stopClaim, !failed.confirmed, uncertain,
                      !earlyAcknowledgment, beforeOwner == 0, publication == .unconfirmed,
                      relinquished, spentActivation == .absent, deactivations == 0, belief.confirmed,
                      refusedForget, ordinaryRelease == .posted,
                      witnessWon, samples == 3, trace.events == ["ticket", "beforeSend"],
                      cleanPreflight, legacySends == 1 && receipt.posted, lockRefusal == "SCREEN_LOCKED",
                      secureRefusal == "SECURE_INPUT_ACTIVE", acceptedOpen && openUps == 1 && openRegistry.confirmed,
                      // clean1a (DriverStop.trackGatedPointerRelease): a down with no owned CG Hold registers its
                      // release through the ticketed legacy path, so Stop still lifts the button (protection 1).
                      foreignRelease != nil && openTicket.posted,
                      legacyKeyFault == nil && keyTicket.posted,
                      keyUps == 1 && keyRegistry.confirmed, gatedKeyFault == "SECURE_INPUT_ACTIVE"]
        print(String(decoding: try JSONEncoder().encode(result), as: UTF8.self))
    }
}
