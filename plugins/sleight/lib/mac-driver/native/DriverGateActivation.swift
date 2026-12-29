import Foundation

#if !SLEIGHT_DRIVER_GATE_MINIMAL
// Stop or a person yield can reach the interval owner after the raw activation
// and before its Hold reaches the caller. Preserve that cleanup decision.
final class DriverGateActivationOwner {
    enum Decision {
        case deactivate
        case leaveForeground(DriverGateHoldBank.Process)
    }

    struct Cleanup {
        let hold: DriverGateHold
        let decision: Decision

        func apply() throws {
            switch decision {
            case .deactivate: try DriverGate.unhold(hold)
            case let .leaveForeground(process): try DriverGate.abandonActivation(hold, foreground: process)
            }
        }
    }

    private enum State {
        case awaitingHold(Decision?)
        case holding(DriverGateHold)
        case settled
    }

    private let lock = NSLock()
    private var state: State = .awaitingHold(nil)

    var holding: Bool {
        lock.withLock {
            if case .holding = state { return true }
            return false
        }
    }

    func attach(_ hold: DriverGateHold) throws -> Cleanup? {
        try lock.withLock {
            switch state {
            case .awaitingHold(nil):
                state = .holding(hold)
                return nil
            case let .awaitingHold(decision?):
                state = .settled
                return Cleanup(hold: hold, decision: decision)
            case .holding, .settled:
                throw DriverInputTicket.missing("activation-hold-repeat")
            }
        }
    }

    func settle(_ decision: Decision) -> Cleanup? {
        lock.withLock {
            switch state {
            case .awaitingHold(.some(.leaveForeground(_))):
                // A later caller cannot undo the decision to leave the person’s app alone.
                return nil
            case .awaitingHold:
                state = .awaitingHold(decision)
                return nil
            case let .holding(hold):
                state = .settled
                return Cleanup(hold: hold, decision: decision)
            case .settled:
                return nil
            }
        }
    }
}
#endif
