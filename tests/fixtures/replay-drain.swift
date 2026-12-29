// One real descheduling interval on the first inert drain. The person
// watch and action queue may both ask for a proof.
final class ReplayDrain {
    private let lock = NSLock()
    private var pending: Int
    init(_ ms: Int?) {
        pending = ms ?? 0
        precondition([0, 60, 150].contains(pending))
    }
    func complete() -> Bool {
        let ms = lock.withLock { let value = pending; pending = 0; return value }
        if ms > 0 {
            let start = Foundation.ProcessInfo.processInfo.systemUptime
            Thread.sleep(forTimeInterval: Double(ms) / 1000)
            precondition(Foundation.ProcessInfo.processInfo.systemUptime - start >= Double(ms) / 1000)
        }
        return true
    }
    func check() { precondition(lock.withLock { pending == 0 }) }
}
