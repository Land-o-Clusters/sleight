// No desktop reads or posts. The only OS identity queried is this test process.
final class Gint3RunningApp: NSRunningApplication, @unchecked Sendable {
    let testPID: pid_t
    init(_ pid: pid_t) { testPID = pid; super.init() }
    override var processIdentifier: pid_t { testPID }
    override var launchDate: Date? { nil }
}

func gint3Require(_ value: Bool, _ message: String) {
    if !value { fputs("selftest assertion: \(message)\n", stderr); exit(1) }
}

guard let line = readLine(), let data = line.data(using: .utf8),
      let input = try? JSONSerialization.jsonObject(with: data) as? [String: String],
      input.count == 1, let mode = input["mode"],
      ["identity", "expiry", "timeout"].contains(mode) else { exit(64) }

switch mode {
case "identity":
    let ownPID = getpid()
    let ownApp = Gint3RunningApp(ownPID)
    let start = DriverFocusProviders.start(ownApp)
    gint3Require(ownApp.launchDate == nil, "launchDate is absent")
    gint3Require(start != nil && start == driverStart(ownPID), "real proc_pidinfo agrees with driverStart")
    gint3Require(DriverFocusProviders.start(Gint3RunningApp(-1)) == nil, "bad pid refuses")
    gint3Require(DriverFocusProviders.start(Gint3RunningApp(Int32.max)) == nil, "missing pid refuses")
    print("identity passed")
case "expiry":
    let late = DriverFocusMainSample<Int>()
    gint3Require(late.take(false) == nil, "expiry returns nil")
    var reads = 0
    late.finish { reads += 1; return 42 }
    gint3Require(reads == 0, "a queued late block never reads")
    gint3Require(late.ready.wait(timeout: .now()) == .timedOut, "late block never signals")
    let racing = DriverFocusMainSample<Int>()
    racing.finish {
        gint3Require(racing.take(false) == nil, "expiry during read returns nil")
        return 42
    }
    gint3Require(racing.ready.wait(timeout: .now()) == .timedOut, "an in-flight read cannot publish after expiry")
    gint3Require(racing.take(true) == nil, "expired sample holds no value")
    print("expiry passed")
case "timeout":
    let finished = DispatchSemaphore(value: 0)
    DispatchQueue.global().async {
        let began = ProcessInfo.processInfo.systemUptime
        do {
            // The main thread is waiting below, so this cannot reach NSWorkspace or AX.
            _ = try DriverFocusProviders.snapshot(1)
            gint3Require(false, "an unserviced main hop must refuse")
        } catch let fault as DriverFault {
            gint3Require(fault.code == "KEY_FOCUS_UNAVAILABLE", "timeout code")
            gint3Require(fault.message == "KEY_FOCUS_UNAVAILABLE step=frontmost-timeout", "distinct timeout step")
        } catch { gint3Require(false, "unexpected timeout error") }
        let elapsed = ProcessInfo.processInfo.systemUptime - began
        gint3Require(elapsed >= 0.035 && elapsed < 1.5, "50 ms timeout remains bounded")
        finished.signal()
    }
    gint3Require(finished.wait(timeout: .now() + 2) == .success, "main hop never deadlocks")
    print("timeout passed")
default: exit(64)
}
