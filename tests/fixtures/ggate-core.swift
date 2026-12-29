// Run only with the fixture build. All sinks are local arrays.
let process = DriverGateHoldBank.Transport.process(.init(pid: 42, start: "1.2"))
let registry = DriverInputRelease(), stop = DriverUserStop()
var events = [String]()
func post(_ step: DriverGateCGStep) -> DriverGateCGResult {
    registry.dispatchGatedCG(step, before: ProcessInfo.processInfo.systemUptime + 1, stop: stop,
        claimEffect: { true }, dispatch: { events.append("down") })
}
let button = DriverGateCGStep.down(.init(transport: process, control: .button(0), origin: .zero,
    up: { _, _ in events.append("up"); return true }))
guard case let .dispatched(hold?) = post(button), registry.stop() else { exit(1) }
guard case .stopped = post(button), registry.releaseGateHold(hold) == .absent, registry.confirmed else { exit(2) }
let history = DriverGatePersonHistory(.init(at: 10, counters: [10: 0, 11: 0, 12: 0, 22: 0],
    keyboardHeld: false, pointerHeld: false, touchEpoch: 7, strict: false, tap: nil, parentToken: nil))
for evidence in [DriverGatePersonHistory.Evidence.keyboard, .pointer] {
    history.observe(evidence, at: 11)
    guard !history.recordEffectStart(), history.proveQuiet(at: 11.49, held: false) == nil,
          let quiet = history.proveQuiet(at: 11.51, held: false), history.resume(quiet),
          history.recordEffectStart() else { exit(3) }
}
print(String(decoding: try JSONEncoder().encode(events), as: UTF8.self))
