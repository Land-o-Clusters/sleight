#if SLEIGHT_DRIVER_FIXTURES || SLEIGHT_INERT_REPLAY
import Foundation

// These replays compile as a single Swift file. Resolve only its unqualified
// ProcessInfo reads here, so even the hash-checked gate sees the provider's
// timeline. Date, DispatchTime, timers and semaphore timeouts remain real.
// Explicit Foundation.ProcessInfo reads also stay real (latency measurements).
private struct ProcessInfo {
    static let processInfo = ProcessInfo()
    var environment: [String: String] { Foundation.ProcessInfo.processInfo.environment }
    var systemUptime: Double { GateReplayClock.now() }
}

enum GateReplayClock {
    private static let lock = NSLock()
    private static var seconds = 1024.0
    private static var hostStart: Double?

    // Select before a request or watch exists. Core runs independent rows
    // in one process, including real latency controls between scripted rows.
    static func beginRow(scripted: Bool) {
        lock.withLock {
            let host = Foundation.ProcessInfo.processInfo.systemUptime
            if let start = hostStart { seconds += host - start }
            if !scripted { seconds = max(seconds, host) }
            hostStart = scripted ? nil : host
        }
    }
    static func useHostTime() { beginRow(scripted: false) }
    static func now() -> Double {
        lock.withLock {
            guard let start = hostStart else { return seconds }
            return seconds + (Foundation.ProcessInfo.processInfo.systemUptime - start)
        }
    }
    static func wait(_ interval: Double) {
        precondition(interval.isFinite && interval >= 0)
        let real = lock.withLock {
            if hostStart == nil { seconds += interval }
            return hostStart != nil
        }
        if real { Thread.sleep(forTimeInterval: interval) }
    }
    // A host stall doesn't spend any of the fixture's decision budget.
    static func stall(_ ms: Int) {
        guard ms != 0 else { return }
        precondition(ms == 60 || ms == 150)
        let start = Foundation.ProcessInfo.processInfo.systemUptime
        Thread.sleep(forTimeInterval: Double(ms) / 1000)
        precondition(Foundation.ProcessInfo.processInfo.systemUptime - start >= Double(ms) / 1000)
    }
}
#endif
