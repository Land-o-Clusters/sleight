import Foundation

// ggconvC A1 control. DriverMenuPress is compiled from the production source
// beside this harness. `perform` stands for the gate's decision and raw
// AXPress on the worker: it reads the shared state at decision time, exactly
// as DriverGate.post does on the issuing worker under A1, and counts sends.
let driverProtocol = "sleight.driver/1"
struct DriverRowWindowObservation {}
func driverInputDiagnostic(_ record: DriverObject) {}

final class Shared: @unchecked Sendable {
    private let lock = NSLock()
    private var _stopped = false, _focus = "bound", _sends = 0, _remaining: Double = -1, _decided = 0
    var stopped: Bool { get { lock.withLock { _stopped } } set { lock.withLock { _stopped = newValue } } }
    var focus: String { get { lock.withLock { _focus } } set { lock.withLock { _focus = newValue } } }
    var sends: Int { lock.withLock { _sends } }
    var decided: Int { lock.withLock { _decided } }
    var remaining: Double { lock.withLock { _remaining } }
    func decide(_ remaining: Double, dwell: Double) throws {
        lock.withLock { _decided += 1; _remaining = remaining }
        // The gate's step 5 rechecks Stop and the window envelope on the worker.
        if stopped { throw DriverFault("USER_STOPPED") }
        guard focus == "bound" else {
            var fault = DriverFault("TARGET_CHANGED", "TARGET_CHANGED step=sheet-read")
            fault.disposition["delivery"] = "not-sent"; throw fault
        }
        lock.withLock { _sends += 1 }
        if dwell > 0 { Thread.sleep(forTimeInterval: dwell) }
    }
}

@main enum MenuPressFixture {
    static func run(_ scenario: String) -> DriverObject {
        let shared = Shared()
        let entered = DispatchSemaphore(value: 0), release = DispatchSemaphore(value: 0)
        var held = false
        switch scenario {
        case "positive", "in-flight-stop": break
        default:
            held = true
            DriverMenuPress.fixtureBeforeEntry = { entered.signal(); release.wait() }
        }
        let start = ProcessInfo.processInfo.systemUptime
        let deadline = start + (["expired-before-entry", "entry-after-deadline"].contains(scenario) ? 0.15 : 0.5)
        var outcome: DriverObject = ["scenario": scenario]
        if held {
            DispatchQueue.global().async {
                entered.wait()
                switch scenario {
                case "stop-before-decision": shared.stopped = true
                case "focus-before-decision": shared.focus = "other"
                case "late-entry": Thread.sleep(forTimeInterval: 0.05)
                default: break
                }
                if ["expired-before-entry", "entry-after-deadline"].contains(scenario) { Thread.sleep(forTimeInterval: 0.3) }
                // Stop is seen by the caller first. The held worker is let go afterwards.
                if scenario == "stop-before-decision" { Thread.sleep(forTimeInterval: 0.05) }
                release.signal()
            }
        } else if scenario == "in-flight-stop" {
            DispatchQueue.global().async {
                while shared.sends == 0 { Thread.sleep(forTimeInterval: 0.002) }
                shared.stopped = true
            }
        }
        var checks = 0
        do {
            try DriverMenuPress.run(deadline: deadline, check: {
                checks += 1
                // A caller busy past the deadline: the worker's own entry check must refuse.
                if scenario == "entry-after-deadline" && checks == 2 { Thread.sleep(forTimeInterval: 0.4) }
                if shared.stopped { throw DriverFault("USER_STOPPED") }
            }) { remaining in
                try shared.decide(remaining, dwell: scenario == "in-flight-stop" ? 0.2 : 0)
            }
            outcome["result"] = "ok"
        } catch let fault as DriverFault {
            outcome["result"] = fault.code
            outcome["unhealthy"] = fault.unhealthy
            outcome["commandPress"] = fault.disposition["commandPress"] ?? NSNull()
            outcome["delivery"] = fault.disposition["delivery"] ?? NSNull()
        } catch { outcome["result"] = "other" }
        // Let a cancelled worker run to completion before counting sends.
        Thread.sleep(forTimeInterval: 0.35)
        outcome["sends"] = shared.sends
        outcome["decided"] = shared.decided
        outcome["remainingAtDecision"] = shared.remaining
        outcome["initialBudget"] = deadline - start
        DriverMenuPress.fixtureBeforeEntry = nil
        return outcome
    }

    static func main() {
        let rows = CommandLine.arguments.dropFirst().map(run)
        let data = try! JSONSerialization.data(withJSONObject: rows, options: [.sortedKeys])
        FileHandle.standardOutput.write(data)
    }
}
