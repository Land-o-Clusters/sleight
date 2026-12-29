import Foundation

extension DriverCore {
    func gateRestoreRevisions() -> (activation: UInt64, space: UInt64) {
        if let fixture = inventory.fixture {
            return (driverInteger(fixture["activationRevision"]).flatMap(UInt64.init(exactly:)) ?? .max,
                    driverInteger(fixture["spaceRevision"]).flatMap(UInt64.init(exactly:)) ?? .max)
        }
        return DriverLaunchObserver.shared.revisions()
    }

    func proveGateFrontRestore(_ armed: ArmedRestore, before deadline: Double) -> DriverGateHoldBank.Process? {
        let now = ProcessInfo.processInfo.systemUptime
        guard let armedAt = armed.armedAt, armedAt.isFinite, now >= armedAt, now - armedAt < 600,
              armed.previousPID > 0, armed.ownedPID > 0, armed.previousPID != armed.ownedPID else { return nil }
        let previous: DriverGateHoldBank.Process = .init(pid: armed.previousPID, start: armed.previousStart)
        let owned: DriverGateHoldBank.Process = .init(pid: armed.ownedPID, start: armed.ownedStart)
        guard gateSelectionForeground() == owned else { return nil }
        // A3 finding 11: "For front restoration bind before/after processes and
        // the uninterrupted activation/Space generation."
        if let fixture = inventory.fixture {
            guard let activation = driverInteger(fixture["activationRevision"]).flatMap(UInt64.init(exactly:)),
                  let space = driverInteger(fixture["spaceRevision"]).flatMap(UInt64.init(exactly:)),
                  let starts = fixture["processStarts"] as? [String: String], starts[String(previous.pid)] == previous.start,
                  driverBoolean(fixture["personTouched"]) == false,
                  activation == armed.activationRevision, space == armed.spaceRevision else { return nil }
        } else {
            guard driverStart(previous.pid) == previous.start, driverStart(owned.pid) == owned.start,
                  !DriverFocusProviders.scopedTouchSince(armedAt) else { return nil }
            let revisions = gateRestoreRevisions()
            guard revisions.activation == armed.activationRevision && revisions.space == armed.spaceRevision else { return nil }
        }
        return ProcessInfo.processInfo.systemUptime < deadline ? previous : nil
    }
}
