// No desktop access. Simulate quiet HID reads and record actual calls, with
// no synthetic latency. The timings include state issuance and witness drains.
final class HeldSensors {
    var keys = 0, buttons = 0
    var key: CGKeyCode?, button: UInt32?
    var counts: [UInt32: UInt64] = [:]
    var missing = false
    var enabled = true, granted = true, secure = false, drained = true
    var onDrain: (() -> Void)?
    var onScan: (() -> Void)?
    var flags = CGEventFlags(rawValue: 0)
    lazy var witness = DriverInputWitness(providers: DriverWitnessProviders(
        preflight: { [unowned self] in granted }, install: { _ in true },
        enabled: { [unowned self] in enabled }, secure: { [unowned self] in secure },
        drain: { [unowned self] in onDrain?(); return drained }, rebuild: { [unowned self] _ in enabled = true; return true }))
    func flagsState(_ id: CGEventSourceStateID) -> CGEventFlags { flags }
    func keyState(_ id: CGEventSourceStateID, key: CGKeyCode) -> Bool {
        keys += 1
        if key == 127 { onScan?() }
        return key == self.key
    }
    func buttonState(_ id: CGEventSourceStateID, button: CGMouseButton) -> Bool {
        buttons += 1
        return button.rawValue == self.button
    }
    func counters(types: [UInt32] = DriverHIDOnsets.all) -> [UInt32: UInt64] {
        if missing { return [:] }
        return Dictionary(uniqueKeysWithValues: types.map { ($0, counts[$0] ?? 0) })
    }
    func ages() -> [UInt32: Double] {
        Dictionary(uniqueKeysWithValues: DriverHIDOnsets.all.map { ($0, 3600) })
    }
}
extension DriverPersonProviders {
    static func inertHeld(_ sensors: HeldSensors) -> DriverPersonProviders {
        // SYSTEM SAMPLE
        }, witness: sensors.witness)
        providers.frontmost = { 321 }
        providers.pointerOwner = { 321 }
        providers.requestHIDCounters = { sensors.counters(types: DriverHIDOnsets.all + [11, 2, 4, 26]) }
        return providers
    }
}
do {
    let sensors = HeldSensors()
    let person = DriverPerson(providers: .inertHeld(sensors))
    let window: DriverObject = ["windowId": "44", "pid": 321, "processStart": "held"]
    var times = [Double]()
    for _ in 0..<100 {
        let start = ProcessInfo.processInfo.systemUptime
        let result = try person.state(window: window)
        times.append((ProcessInfo.processInfo.systemUptime - start) * 1000)
        precondition(result["targetActive"] as? Bool == false)
    }
    times.sort()
    check("100 state calls p50=\(times[49])ms p95=\(times[94])ms keys=\(sensors.keys) buttons=\(sensors.buttons)",
        sensors.keys == 127 && sensors.buttons == 32)
}
for cause in ["silently-disabled", "known-timeout", "known-user", "mid-action", "failed-scan"] {
    let s = HeldSensors(), p = DriverPersonProviders.inertHeld(s)
    let person = DriverPerson(providers: p)
    let window: DriverObject = ["windowId": "44", "pid": 321, "processStart": "held"]
    _ = try person.state(window: window)
    if cause == "known-timeout" { s.witness.receive(CGEventType.tapDisabledByTimeout.rawValue, at: p.now()) }
    if cause == "known-user" { s.witness.receive(CGEventType.tapDisabledByUserInput.rawValue, at: p.now()) }
    if cause == "silently-disabled" || cause == "failed-scan" { s.enabled = false }
    if cause == "failed-scan" { s.missing = true }
    let history = person.startRequestHistory()
    if cause == "mid-action" { s.enabled = false }
    let watch = try person.begin(window: window, requestHistory: history)
    let quiet = try watch.check() == nil
    let posts = quiet && history.recordEffectStart() ? 1 : 0
    let refused = cause == "mid-action" || cause == "failed-scan"
    check("first warm action after \(cause), posts=\(posts)", s.keys >= 254 && s.buttons >= 64 &&
          posts == (refused ? 0 : 1) && (!refused || history.verdict == .takenOver))
}
do {
    let s = HeldSensors()
    var p = DriverPersonProviders.inertHeld(s)
    let sample = p.sample
    p.sample = {
        let result = try sample()
        if !s.enabled { throw DriverFault("DRIVER_INTERNAL") }
        return result
    }
    let person = DriverPerson(providers: p)
    let window: DriverObject = ["windowId": "44", "pid": 321, "processStart": "held"]
    _ = try person.state(window: window)
    s.enabled = false
    let history = person.startRequestHistory()
    let watch = try person.begin(window: window, requestHistory: history)
    _ = try? watch.check()
    check("a thrown fallback at entry prevents any post even after rebuild", s.keys >= 254 &&
        s.buttons >= 64 && history.verdict == .takenOver && !history.recordEffectStart() && history.effectCount == 0)
}
for cause in ["callback", "missed-key", "missed-button", "secure", "disabled", "grant", "drain",
              "rebuild", "during-drain", "counter-during-drain", "during-scan", "missing"] {
    let s = HeldSensors(), p = DriverPersonProviders.inertHeld(s)
    if cause == "during-scan" {
        s.onScan = { [unowned s] in s.counts[10] = 1 }
    }
    _ = try p.targetSample(321)
    s.key = 127
    s.button = 31
    switch cause {
    case "callback": s.witness.receive(10, at: ProcessInfo.processInfo.systemUptime)
    case "missed-key": s.counts[10] = 1
    case "missed-button": s.counts[25] = 1
    case "secure": s.secure = true
    case "disabled": s.enabled = false
    case "grant": s.granted = false
    case "drain": s.drained = false
    case "rebuild": s.witness.invalidate("tap-disabled"); s.witness.rebuildIfDown()
    case "during-drain":
        s.onDrain = { [unowned s] in s.witness.receive(1, at: ProcessInfo.processInfo.systemUptime) }
    case "counter-during-drain": s.onDrain = { [unowned s] in s.counts[3] = 1 }
    case "missing": s.missing = true
    default: break
    }
    let held = try p.targetSample(321)
    check("full held scan after \(cause)", held.keyboardHeld == true && held.pointerHeld == true &&
        s.keys == 254 && s.buttons == 64)
    s.onDrain = nil
    s.key = nil
    s.button = nil
    check("release after \(cause) cannot stick", try !p.targetSample(321).held)
}
do {
    let s = HeldSensors(), p = DriverPersonProviders.inertHeld(s)
    _ = try p.targetSample(321)
    s.flags = .maskCommand
    check("modifier remains live on a quiet tap", try p.targetSample(321).keyboardHeld == true)
}
