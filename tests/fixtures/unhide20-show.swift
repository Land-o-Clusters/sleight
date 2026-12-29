// The show-again rule against a scripted app, through the production runtime and on its own. The process is this
// test's own, so its start time is real. No app, no desktop.
let pid = getpid(), start = driverStart(getpid())!, nonce = String(repeating: "a", count: 64)
var rows = DriverObject()

// One key at a time through the runtime, each with no read. This runs before anything records a person's touch. The key
// sink is fake and hides the scripted app, as macOS would.
let frame: DriverObject = ["x": 0.0, "y": 0.0, "width": 400.0, "height": 300.0]
let data: DriverObject = ["apps": [["id": "test.fake", "name": "Fixture", "pid": Int(pid), "processStart": start]],
    "windows": [["windowId": "7", "pid": Int(pid), "processStart": start, "bundleId": "test.fake", "app": "Fixture",
        "title": "Untitled", "bounds": frame, "onScreen": true, "layer": 0, "hidden": false] as DriverObject],
    "trees": ["7": ["AXRole": "AXWindow", "AXTitle": "Untitled", "AXMinimized": false, "AXFullScreen": false, "pid": Int(pid),
        "frame": frame, "children": [DriverObject]()] as DriverObject]]
let core = DriverCore(fixture: data, personProviders: DriverPersonProviders.fixture)
let runtime = DriverRuntime(core: core, nonce: nonce)
let keys = DriverKeyboard(layout: { ["h": DriverKeyboardMapping(keyCode: 4, modifiers: []), "H": DriverKeyboardMapping(keyCode: 4, modifiers: ["shift"])] }, makeEvent: { event in
    { _ in if event.type == "keyDown", event.keyCode == 4 || event.keyCode == 53 { ScriptedApp.hides = [true] } }
}, pause: {}, beforeInput: { _, _ in })
runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
runtime.registerSettleAndPerson()
runtime.registerRuntimeInputs(keyboard: keys)
var number = 0
func send(_ method: String, _ params: DriverObject) throws -> DriverObject {
    number += 1
    return try runtime.handle(try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": number,
        "method": method, "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000], nonce: nonce, previous: number - 1))
}
let binding: DriverObject = ["windowId": "7", "processStart": start]
var keyRows = DriverObject()
for (name, chord) in [("cmdH", "super+h"), ("capital", "super+H"), ("escape", "Escape")] {
    ScriptedApp.hides = [false]; ScriptedApp.looks = 0; ScriptedApp.shows = 0
    do {
        let read = try send("getAXState", binding), person = try send("personState", binding)
        var params = binding
        params["args"] = [chord]; params["readId"] = read["readId"]!; params["personToken"] = person["token"]!; params["read"] = "none"
        let result = try send("pressKey", params)
        keyRows[name] = ["result": result, "shows": ScriptedApp.shows, "hidden": ScriptedApp.shows == 0 && ScriptedApp.hides == [true]] as DriverObject
    } catch let fault as DriverFault { keyRows[name] = ["fault": fault.message] }
}
rows["keys"] = keyRows

// before: isHidden when the key is about to be sent, then what each later look finds.
func run(_ name: String, _ hides: [Bool], start: String = start, unsure: Bool = false, personActed: Bool = false,
         stops: Bool = false, stubborn: Bool = false, quits: Bool = false, front: [Int?] = [7, 7]) {
    ScriptedApp.hides = hides; ScriptedApp.looks = 0; ScriptedApp.shows = 0; ScriptedApp.stubborn = stubborn; ScriptedApp.gone = false
    var acted = unsure, stopped = false, fronts = front
    let held = DriverKeyHide(pid: pid, start: start, stopped: { stopped }, untouched: { !acted })
    // The key goes out here.
    acted = acted || personActed
    stopped = stops
    ScriptedApp.gone = quits
    let began = ProcessInfo.processInfo.systemUptime
    let found = held?.showAgain(front: { fronts.count > 1 ? fronts.removeFirst() : fronts[0] })
    rows[name] = ["shows": ScriptedApp.shows, "shown": found.map { $0.shown } as Any? ?? NSNull(),
        "tookFront": found.map { $0.tookFront } as Any? ?? NSNull(), "ms": (ProcessInfo.processInfo.systemUptime - began) * 1000]
}
run("ours", [false, false, false, true])
run("hidden before the key", [true])
run("unsure before the key", [false, true], unsure: true)
run("the person acted after the key", [false, true], personActed: true)
run("stopped while waiting", [false], stops: true)
run("stopped as the app hid", [false, true], stops: true)
run("the key hid nothing", [false])
run("the app quit instead", [false, true], quits: true)
run("the process id now belongs to another process", [false, true], start: "1.0")
run("stubborn", [false, true], stubborn: true)
run("fronted", [false, true], front: [7, Int(pid)])

// The real check, against real touch times. Nothing is held down here.
let now = ProcessInfo.processInfo.systemUptime, none = { false }
var check = DriverObject()
check["no input at all"] = driverHandsOff(since: now, down: none)
DriverPersonTouches.shared.touch(nil, at: now - 2)
check["input two seconds before"] = driverHandsOff(since: now, down: none)
check["something held down now"] = driverHandsOff(since: now, down: { true })
DriverPersonTouches.shared.touch(99, at: now - 0.05)
check["input 50 ms before, at another app"] = driverHandsOff(since: now, down: none)
DriverPersonTouches.shared.touch(Int(pid), at: now + 5)
check["input after the key"] = driverHandsOff(since: now + 1, down: none)
rows["check"] = check
print(String(decoding: try JSONSerialization.data(withJSONObject: rows), as: UTF8.self))
