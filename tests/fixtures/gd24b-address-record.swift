// All AX nodes are fixture dictionaries. Both keyboard routes use inert sends.
let data = try DriverJSON.decode(Data(readLine()!.utf8))
let wireNonce = ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]
let nonce = wireNonce ?? "gd24b"
let replayDrain = ReplayDrain(data["drainHostMs"] as? Int)
let witness = DriverInputWitness(providers: DriverWitnessProviders(preflight: { true },
    install: { _ in true }, enabled: { true }, secure: { false }, drain: replayDrain.complete, now: personNow))
let core = DriverCore(fixture: data, personProviders: DriverPersonProviders(sample: {
    DriverPersonSample(at: personNow(), quietAge: 10, frontmostPID: 42, pointerPID: 42)
}, now: personNow, wait: personWait, inputSequence: { witness.proof().sequence }, witness: witness))
let runtime = DriverRuntime(core: core, nonce: nonce)
let binding: DriverObject = ["windowId": "7", "processStart": "1.2"]
let fieldPath = data["fieldPath"] as! String
var receiverPath = fieldPath
let gd24bAfterAddressSample: (() -> Void)? = data["moveReceiverDuringCapture"] as? Bool == true
    ? { receiverPath = "7/candidate/0/1" } : nil
var posts = [String]()
var gd24PrivateValueReads = 0
func advancePage() {
    var next = data
    var windows = data["axWindows"] as! [DriverObject]
    var contents = windows[0]["children"] as! [DriverObject]
    contents[1][kAXURLAttribute] = data["url"]
    if wireNonce != nil {
        // A post-key field can already display the reached URL. Only the
        // value sampled before the key should decide the comparison.
        var toolbar = contents[0]["children"] as! [DriverObject]
        toolbar[0][kAXValueAttribute] = data["url"]
        contents[0]["children"] = toolbar
    }
    windows[0]["children"] = contents
    next["axWindows"] = windows
    core.inventory.fixture = next
}
func post(_ type: String) {
    posts.append(type)
    if wireNonce != nil && type == "keyDown" { advancePage() }
}
func target(_ root: CFTypeRef?) -> DriverKeyboardTarget {
    DriverKeyboardTarget(window: root ?? ("7/candidate/0" as CFString), responder: receiverPath as CFString, modals: [])
}
core.keyboardTargetSnapshot = { _, _, _, root in target(root) }
let keys = DriverKeyboard(layout: { [:] }, makeEvent: { event in { _ in post(event.type) } },
    pause: {}, targetSnapshot: { _, _, _, root, _ in target(root) }, beforeInput: { _, _ in })
keys.register(in: runtime, fault: { failure in
    var fault = DriverFault(failure.code); fault.disposition = failure.json; return fault
})
func call(_ id: Int, _ method: String, _ params: DriverObject = [:], context: DriverObject? = nil) throws -> DriverRequest {
    var object: DriverObject = ["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": id, "method": method,
        "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000, "params": binding.merging(params) { _, new in new }]
    object["context"] = context
    let request = try DriverRequest(object, nonce: nonce, previous: 0)
    request.parentAdmission = {}
    return request
}
runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
// Register the production census here.
if wireNonce != nil {
    runtime.register(method: "ping") { _, _ in
        ["protocol": driverProtocol, "apiVersion": driverAPIVersion, "build": driverBuild, "platform": "darwin", "methods": runtime.methods]
    }
    runtime.register(method: "personState") { request, core in
        try core.person.state(window: core.inventory.bound(request.params))
    }
    runtime.register(method: "settle") { _, _ in ["settled": true, "reason": "quiet"] }
    var previous = 0
    while let line = readLine() {
        let request = try DriverRequest(DriverJSON.decode(Data(line.utf8)), nonce: nonce, previous: previous)
        previous = request.id
        request.parentAdmission = {}
        do {
            let answer = try runtime.handle(request)
            driverFlushInputDiagnosticsForFixture()
            runtime.reply(request, result: answer, checkClipboard: false)
        } catch let fault as DriverFault {
            runtime.reply(request, error: fault, checkClipboard: false)
        }
    }
    exit(0)
}
let read = try runtime.handle(call(1, "getAXState"))
let completionProbe = data["allowSafariCompletion"] as? Bool == true
let keyRead = data["staleCompletionRead"] as? Bool == true ? try runtime.handle(call(2, "getAXState")) : read
var censusParams: DriverObject = completionProbe ? ["readId": read["readId"]!] : [:]
if data["ownTabCensus"] as? Bool == true { censusParams["ownTab"] = ["token": "fixture", "touchEpoch": 0] }
// gsaf1 (Q6): the favorites-dropdown census; `surface` may be any value so the handler's refusal is testable.
if let surface = data["addressSurface"] { censusParams["addressSurface"] = surface }
if data["noCensusReadId"] as? Bool == true { censusParams.removeValue(forKey: "readId") }
if data["incompleteCompletionMap"] as? Bool == true { core.maps["7"]?.subtreesComplete = false }
if data["seededCompletionMap"] as? Bool == true { core.maps["7"]?.seeded = true }
if data["liveCompletionSheet"] as? Bool == true {
    var live = data
    var windows = data["axWindows"] as! [DriverObject]
    var children = windows[0]["children"] as! [DriverObject]
    windows[0]["AXSheets"] = [children.count]
    children.append(["AXRole": "AXSheet", "pid": 42])
    windows[0]["children"] = children
    live["axWindows"] = windows
    live["trees"] = ["7": windows[0]]
    core.inventory.fixture = live
}
let census = try (try? call(2, "appModals", censusParams, context: ["addressRecorder": "open-write"])) ?? call(2, "appModals", censusParams)
let envelope: DriverObject
do {
    var sample: (DriverBoundWindow, [DriverNode])?
    if let path = data["completionPath"] as? String {
        let bound = try core.boundWindow(census.params, request: census)
        let extras = (data["axWindows"] as! [DriverObject]).dropFirst().enumerated().map { index, node in
            DriverNode(fake: node, path: index == 0 ? path : "extra/\(index)")
        }
        sample = (bound, [bound.root] + extras)
    }
    if data["ownTabCensus"] as? Bool == true || data["handlerCensus"] as? Bool == true { envelope = try runtime.handle(census) }
    else { envelope = try core.appModals(census.params, request: census, sampled: sample,
                                         safariCompletionReadID: driverInteger(census.params["readId"]),
                                         safariFavorites: census.params["addressSurface"] as? String == "favorites") }
}
catch let fault as DriverFault where data["ownTabCensus"] as? Bool == true || data["handlerCensus"] as? Bool == true { envelope = ["code": fault.code] }
catch where completionProbe { envelope = ["modal": "unknown"] }
let person = try core.person.state(window: core.inventory.bound(binding))
let key = try call(3, "pressKey", ["args": [data["key"]!], "readId": keyRead["readId"]!, "read": "none",
    "personToken": person["token"]!], context: data["intent"] as? Bool == true ? ["addressRecorder": "intent-key"] : nil)
var outcome: DriverObject
do {
    if completionProbe && !(envelope["modal"] is NSNull) { outcome = ["delivery": "not-sent"] }
    else {
        let result = try runtime.handle(key)
        outcome = result.filter { ["delivery", "requiresRead", "reason", "keysDelivered", "direct"].contains($0.key) }
    }
} catch let fault as DriverFault {
    outcome = ["error": fault.code, "step": fault.disposition["step"] as? String ?? "", "delivery": fault.disposition["delivery"] as? String ?? ""]
}
advancePage()
_ = try runtime.handle(call(4, "getAXState"))
driverFlushInputDiagnosticsForFixture()
let result: DriverObject = ["posts": posts, "envelope": envelope, "outcome": outcome,
    "privateValueReads": gd24PrivateValueReads]
replayDrain.check()
print(String(data: try JSONSerialization.data(withJSONObject: result), encoding: .utf8)!)
