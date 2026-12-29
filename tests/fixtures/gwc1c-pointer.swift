import Foundation
import CoreGraphics

let fixture = try DriverJSON.decode(Data(readLine()!.utf8))
let mode = fixture["mode"] as? String ?? ""
let nonce = ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"] ?? String(repeating: "a", count: 64)
var writes = 0
var stoppedAt: Double?
let witness = DriverInputWitness(providers: DriverWitnessProviders(preflight: { true },
    install: { _ in true }, enabled: { true }, secure: { false }, drain: { true }, now: personNow))
var buttonAt = -Double.infinity
var providers = DriverPersonProviders(sample: {
    DriverPersonSample(at: personNow(), quietAge: 10, frontmostPID: 42, pointerPID: 42)
}, now: personNow, wait: personWait, inputSequence: { witness.proof().sequence }, witness: witness)
providers.hidCounters = { Dictionary(uniqueKeysWithValues: DriverHIDOnsets.all.map { ($0, $0 == 1 && buttonAt.isFinite ? UInt64(1) : 0) }) }
providers.hidAges = { Dictionary(uniqueKeysWithValues: DriverHIDOnsets.all.map { ($0, $0 == 1 && buttonAt.isFinite ? personNow() - buttonAt : 3600) }) }
let core = DriverCore(fixture: fixture, personProviders: providers,
    sessionProviders: DriverSessionProviders(dictionary: {
        // strip2 F1: secure-input-other names another process (99) as the secure input owner.
        ["kCGSSessionOnConsoleKey": true, "kCGSessionLoginDoneKey": true, "CGSSessionScreenIsLocked": false,
         "kCGSSessionSecureInputPID": mode == "secure-input-other" ? 99 : 42]
    }, acquireSleep: { 1 }, releaseSleep: { _ in 0 }, secureInput: { mode.hasPrefix("secure-input") }))
let runtime = DriverRuntime(core: core, nonce: nonce)

DriverGateFixtureCounter.shared.setAXEffect { _, _, _ in writes += 1 }
let front = DriverFocusSnapshot(pid: 42, processStart: "1.2", window: nil)
let focus = DriverFocusBelief(providers: DriverFocusProviders(
    heldModifiers: { mode == "modifier" ? 0x20000 : 0 },
    snapshot: { _ in front }, belief: { _, _ in false }, makeEvent: { _ in { _ in } },
    now: { ProcessInfo.processInfo.systemUptime }, pause: { _ in }, restore: { _, _, _ in false },
    frontmost: { front }, personInputSince: { _ in false }, targetPersonWatch: false))
func row(_ key: String) -> DriverElement? { core.maps["7"]?.elements.values.first { $0.node.fake?["key"] as? String == key } }
runtime.registerRuntimeInputs(pointerSink: DriverPointerNativeSink(), pointerFocus: focus,
    coordinateHitTest: { _ in nil })
runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
runtime.register(method: "settle") { _, _ in ["settled": true, "reason": "quiet"] }

var lineage: Any?
for (index, method) in ["getAXState", fixture["method"] as? String ?? "scroll"].enumerated() {
    var params: DriverObject = ["windowId": "7", "processStart": "1.2"]
    if index > 0 {
        let person = try core.person.state(window: core.inventory.bound(params))
        params["personToken"] = person["token"]
        params["readId"] = 1; params["read"] = fixture["read"] as? String ?? "full"; params["settleCapMs"] = 0
        let target = row(fixture["targetKey"] as? String ?? "target")?.number ?? 9999
        if method == "drag" { params["args"] = [target, row("end")?.number ?? 9998] }
        else { params["args"] = [target, fixture["direction"] as? String ?? "down", ["pixels": 120]] as [Any] }
    }
    var raw: DriverObject = ["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": index + 1,
        "method": method, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 29000, "params": params]
    if index > 0, let lineage { raw["readLineages"] = ["input": lineage] }
    let request = try DriverRequest(raw, nonce: nonce, previous: index)
    if index > 0 {
        request.inputRelease = runtime.inputRelease
        if mode == "person" { buttonAt = personNow(); DriverPersonTouches.shared.touch(42, at: buttonAt) }
        if mode == "stop" {
            stoppedAt = ProcessInfo.processInfo.systemUptime
            request.stopCheck = { throw DriverFault("USER_STOPPED") }
        }
        if mode == "relaunch" {
            var updated = fixture
            updated["apps"] = [["pid": 42, "processStart": "9.9"]]
            core.inventory.fixture = updated
        }
    }
    var reply: DriverObject
    do {
        let result = try request.withSessionCheck({
            if index > 0 && mode == "locked" { throw DriverFault("SCREEN_LOCKED") }
        }) { try runtime.handle(request) }
        if index == 0 { lineage = result["inputLineage"] }
        reply = runtime.replyEnvelope(request, result: result)
    } catch let fault as DriverFault { reply = runtime.replyEnvelope(request, error: fault) }
    reply["posts"] = DriverGateFixtureCounter.shared.drain()
    reply["writes"] = writes
    reply["wait"] = request.waitedForPersonMs
    if let stoppedAt = stoppedAt { reply["stoppedMs"] = (ProcessInfo.processInfo.systemUptime - stoppedAt) * 1000 }
    print(String(data: try JSONSerialization.data(withJSONObject: reply), encoding: .utf8)!)
}
driverFlushInputDiagnosticsForFixture()
