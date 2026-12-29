// The fake tap drains synchronously. Scheduling pauses on the host aren't
// elapsed input time. Only an explicit quiet wait advances the replay clock.
// The person watch also reads this clock from its sampling timer.
private let personClockLock = NSLock()
private var personTime = ProcessInfo.processInfo.systemUptime
func personNow() -> Double { personClockLock.withLock { personTime } }
func personWait(_ seconds: Double) { personClockLock.withLock { personTime += seconds } }
