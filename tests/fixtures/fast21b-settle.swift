
var samples = [Double](), finalBudgets = [Double](), lateStart: Double?, changedAt: Double?
func recordWalk(_ staged: Bool, _ end: Double) {
    let left = end - ProcessInfo.processInfo.systemUptime
    if staged {
        samples.append(left)
        if lateStart == nil { Thread.sleep(forTimeInterval: 0.210) }
    } else { finalBudgets.append(left) }
}
let nonce = String(repeating: "a", count: 64)
let frame: DriverObject = ["x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0]
let window: DriverObject = ["windowId": "42", "pid": 321, "processStart": "start", "bounds": frame,
                            "onScreen": true, "layer": 0, "hidden": false]
let children = NSMutableArray()
func show(_ title: String) {
    children.removeAllObjects()
    children.add(["key": "item", "AXRole": "AXButton", "AXTitle": title, "pid": 321, "frame": frame] as DriverObject)
}
let root: DriverObject = ["key": "root", "AXRole": "AXWindow", "AXTitle": "Sample", "pid": 321,
                          "frame": frame, "children": children]
let core = DriverCore(fixture: ["apps": [["pid": 321, "processStart": "start"]], "windows": [window],
    "trees": ["42": root]], personProviders: DriverPersonProviders(sample: {
        DriverPersonSample(at: 10, quietAge: 10, frontmostPID: 999, pointerPID: nil)
    }))
core.liveObserver = { _, signal in DriverReadObservation(sample: { signal.sample().revision }, stop: {}) }
let runtime = DriverRuntime(core: core, nonce: nonce)
runtime.registerSettleAndPerson()
runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
func read(_ id: Int) throws -> DriverObject {
    var params: DriverObject = ["windowId": "42", "processStart": "start"]
    if id > 1 {
        core.live?.begin() // As in checkActionProcess, start this action after any earlier refresh.
        params["read"] = "full"; params["settleCapMs"] = 500
    }
    let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": id,
        "method": "getAXState", "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000],
        nonce: nonce, previous: id - 1)
    return try runtime.handle(request)
}
show("Original")
let first = try read(1)
show("Updated")
let slow = try read(2)
let count = samples.count
// A previous cut prevents a background refresh. The action still needs live observation.
core.maps["42"]!.truncated = true
core.maps["42"]!.settleTree = nil
show("Latest")
let signal = core.live!.signal
signal.receive()
Thread.sleep(forTimeInterval: 0.050)
core.refreshLive(signal, stop: runtime.userStop)
let skipped = count == samples.count
let large = try read(3)
var output: DriverObject = ["samples": samples, "finalBudgets": finalBudgets, "skipped": skipped,
    "reads": [first, slow, large].compactMap { driverInteger($0["readId"]) },
    "capped": slow["settled"] as? Bool == false && (slow["nativeSettle"] as? DriverObject)?["reason"] as? String == "cap",
    "finalFresh": (slow["text"] as? String)?.contains("Updated") == true && (large["text"] as? String)?.contains("Latest") == true]
// The filtered list stays small through both quick samples. Deliver its update
// after the walk has rendered the old rows but before it can publish them.
func finishList() {
    guard let start = lateStart, changedAt == nil else { return }
    Thread.sleep(forTimeInterval: max(0, start + 0.110 - ProcessInfo.processInfo.systemUptime))
    show("Filled in")
    signal.receive()
    changedAt = ProcessInfo.processInfo.systemUptime - start
}
core.maps["42"]!.truncated = true
core.maps["42"]!.settleTree = nil
show("Filtered")
lateStart = ProcessInfo.processInfo.systemUptime
let late = try read(4)
output["changedAt"] = changedAt
output["lateRead"] = late["readId"]
output["settled"] = late["settled"]
output["fresh"] = (late["text"] as? String)?.contains("Filled in") == true
output["old"] = (late["text"] as? String)?.contains("Filtered") == true
output["observation"] = late["nativeSettle"]
// Invalidate just the first two staged views between quiet and publication.
func beforeTake(_ id: Int) {
    if id == 5 || id == 6 {
        show("Arrived \(id)")
        signal.receive()
    }
}
runtime.registerAction(method: "click") { request, core in
    try request.admitInput()
    return ["window": window, "delivery": "sent-verified", "retry": "read-first"]
}
func action(_ id: Int) throws -> DriverObject {
    core.live?.begin()
    let params: DriverObject = ["windowId": "42", "processStart": "start", "readId": id - 1,
                                "args": [1], "read": "full", "settleCapMs": 500]
    let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": id,
        "method": "click", "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000],
        nonce: nonce, previous: id - 1)
    return try runtime.handle(request)
}
for (id, name) in [(5, "read"), (6, "action"), (7, "readQuiet"), (8, "actionQuiet")] {
    let reply = try id.isMultiple(of: 2) ? action(id) : read(id)
    var facts = reply.filter { ["settled", "quietBasis", "reason", "delivery"].contains($0.key) }
    facts["staged"] = (reply["receipt"] as? DriverObject)?["liveState"] as? Bool == true
    facts["updated"] = (reply["text"] as? String)?.contains("Arrived \(id)") == true
    facts["native"] = (reply["timing"] as? DriverObject ?? reply)["nativeSettle"]
    output[name] = facts
}
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: output))
