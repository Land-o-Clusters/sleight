// Keep the production pointer plan, admission and Hold release. Record effects
// only at the gate's fixture transport, after the final live proofs.
#if SLEIGHT_DRIVER_FIXTURES
private(set) var gateCaptureInProgress = false

func recordGateCapture<T>(_ sample: () throws -> T) rethrows -> T {
    gateCaptureInProgress = true
    defer { gateCaptureInProgress = false }
    return try sample()
}

struct GatedPointerRecorder: DriverPointerSink {
    let onPrepare: () -> Void
    let record: (String) -> Void

    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared {
        try prepare(steps, window: window, target: .unbound)
    }

    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow,
                 target: DriverPointerGateTarget) throws -> DriverPointerPrepared {
        onPrepare()
        return Prepared(sink: try DriverPointerNativeSink().prepare(steps, window: window, target: target),
                        pid: window.pid, record: record)
    }

    private struct Prepared: DriverPointerPrepared {
        let sink: DriverPointerPrepared
        let pid: pid_t
        let record: (String) -> Void

        func validate(_ index: Int) throws { try sink.validate(index) }
        func send(_ index: Int) throws { defer { drain() }; try sink.send(index) }
        func release(_ index: Int) throws { defer { drain() }; try sink.release(index) }

        private func drain() {
            for event in DriverGateFixtureCounter.shared.drain() {
                switch event {
                case "\(pid):1", "\(pid):3", "\(pid):25": record("down")
                case "\(pid):2", "\(pid):4", "\(pid):26": record("up")
                default: break
                }
            }
        }
    }
}
#endif
