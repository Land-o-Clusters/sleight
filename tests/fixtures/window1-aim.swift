// Two documents of one background app. The request is bound to the first; the app has the second in front. The real keyboard
// and gate run, with recorded effects only. `drain()` keeps the order of window changes and keys.
func document(_ title: String, _ extra: DriverObject = [:]) -> DriverObject {
    var tree: DriverObject = ["AXRole": "AXWindow", "AXTitle": title, "AXMinimized": false, "AXFullScreen": false, "pid": 321,
        "frame": ["x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0] as DriverObject, "children": []]
    tree.merge(extra) { _, new in new }
    return tree
}
var results = DriverObject()
var midText: (() -> Void)?, afterSent: (() -> Void)?
func atGate(_ request: DriverRequest, _ index: Int) {
    guard index == 2, let act = midText else { return }
    midText = nil; act()
    // The person clicked in the app: Glide lets go and waits for quiet.
    request.gatePersonHistory!.observe(.pointer, at: ProcessInfo.processInfo.systemUptime)
    request.personWatch!.touch()
    request.inputRelease!.yieldForPerson()
}
func run(_ method: String, _ argument: Any, focused: Int, main: Int, obeys: [String] = [kAXMainAttribute], refuses: Bool = false,
         personGoesTo: Int? = nil, follows: Bool = false, inFront: Bool = false, touch: Bool = false) throws -> DriverObject {
    let first = document("first", refuses ? ["failAttribute": true] : [:])
    let bounds: DriverObject = ["x": 0, "y": 0, "width": 100, "height": 100]
    var providers = DriverPersonProviders(sample: { DriverPersonSample(at: ProcessInfo.processInfo.systemUptime, quietAge: 10, frontmostPID: inFront ? 321 : 1, pointerPID: 1) })
    providers.escapeHeld = { false }
    let second = document("second", ["frame": ["x": 200.0, "y": 0.0, "width": 100.0, "height": 100.0] as DriverObject])
    let core = DriverCore(fixture: ["apps": [["id": "test.editor", "name": "Editor", "pid": 321, "processStart": "start"]],
        "windows": [["windowId": "42", "pid": 321, "processStart": "start", "bounds": bounds, "onScreen": true, "layer": 0, "hidden": false],
            ["windowId": "43", "pid": 321, "processStart": "start", "bounds": ["x": 200, "y": 0, "width": 100, "height": 100] as DriverObject, "onScreen": true, "layer": 0, "hidden": false]],
        "trees": ["42": first, "43": second], "axWindows": [first, second], "axFocusedWindow": focused, "axMainWindow": main,
        "frontmostPID": inFront ? 321 : 1, "frontmostProcessStart": "start"], personProviders: providers)
    let nonce = String(repeating: "a", count: 64), runtime = DriverRuntime(core: core, nonce: nonce), stop = runtime.userStop, ticket = stop.enqueue(1)
    stop.begin(1)
    let params: DriverObject = ["windowId": "42", "processStart": "start", "args": [argument]]
    let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": 1, "method": method,
        "params": params,
        "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000], nonce: nonce, previous: 0)
    request.stopCheck = { try ticket.check() }
    request.inputRelease = runtime.inputRelease
    request.startGatePersonHistory(core.person.startRequestHistory())
    request.attachGateRuntime(DriverGateRuntime(core: core, stop: stop, releases: runtime.inputRelease))
    defer { request.personWatch?.finish(); DriverGate.retire(request) }
    func focus(_ index: Int) { core.inventory.fixture?["axFocusedWindow"] = index; core.inventory.fixture?["axMainWindow"] = index }
    DriverGateFixtureCounter.shared.setAXEffect { node, name, _ in if obeys.contains(name) { focus(node.path.hasPrefix("42") ? 0 : 1) } }
    midText = personGoesTo.map { index in { focus(index) } }
    // The input before this one opened the second window.
    if follows { request.priorInput = DriverLastInput(window: "42", pid: 321, app: nil, existed: [DriverNode(fake: first, path: "main/0")], sent: true) }
    let codes = ["a": 0, "b": 11, "c": 8]
    let keyboard = DriverKeyboard(layout: { codes.mapValues { DriverKeyboardMapping(keyCode: $0, modifiers: []) } },
        makeEvent: { spec in { _ in precondition(spec.type != "keyDown") } }, pause: {},
        focus: DriverFocusBelief(providers: DriverFocusProviders(heldModifiers: { 0 },
            snapshot: { _ in DriverFocusSnapshot(pid: 1, processStart: "owner", window: nil) }, belief: { _, _ in false }, makeEvent: { _ in { _ in } },
            now: { ProcessInfo.processInfo.systemUptime }, pause: { _ in }, restore: { _, _, _ in false },
            frontmost: { DriverFocusSnapshot(pid: 1, processStart: "owner", window: nil) }, personInputSince: { _ in false }), trace: { _ in }),
        intervalGuards: { request, core in try core.keyboardIntervalGuards(request) }, beforeInput: { _, _ in })
    var code = "done"
    do { _ = try keyboard.handle(request, core: core) }
    catch let fault as DriverKeyboardFault { code = fault.message ?? fault.code }
    catch let fault as DriverFault { code = fault.message }
    if touch { request.personWatch?.touch() }
    let aimsAgain = request.aimAgain != nil
    core.returnLentWindow(request)
    return ["code": code, "forgets": aimsAgain && request.aimAgain == nil, "events": DriverGateFixtureCounter.shared.drain().map { event in
        let parts = event.split(separator: ":", maxSplits: 1).map(String.init)
        return parts[1].hasPrefix("AX") && !parts[0].hasPrefix("42") ? "other:" + parts[1] : parts[1] }]
}
results["behind"] = try run("typeText", "abc", focused: 1, main: 1)
results["chord"] = try run("pressKey", "super+a", focused: 1, main: 1)
results["ahead"] = try run("typeText", "abc", focused: 0, main: 0)
results["panel"] = try run("typeText", "abc", focused: 1, main: 0)
results["raise"] = try run("typeText", "abc", focused: 1, main: 1, obeys: [kAXRaiseAction])
results["stuck"] = try run("typeText", "abc", focused: 1, main: 1, obeys: [])
results["refused"] = try run("typeText", "abc", focused: 1, main: 1, obeys: [kAXRaiseAction], refuses: true)
results["person"] = try run("typeText", "abc", focused: 1, main: 1, personGoesTo: 1)
results["personInNew"] = try run("typeText", "abc", focused: 1, main: 1, personGoesTo: 0, follows: true)
results["release"] = try run("modifiers", ["keys": ["shift"], "state": "up"] as DriverObject, focused: 1, main: 1)
results["front"] = try run("typeText", "abc", focused: 1, main: 1, inFront: true)
results["frontTouched"] = try run("typeText", "abc", focused: 1, main: 1, inFront: true, touch: true)
// Finder's rename: Return on the selected row opens the editor of whatever window has the keys.
do {
    let row: DriverObject = ["AXRole": "AXRow", "AXTitle": "file", "pid": 321, "frame": ["x": 0.0, "y": 0.0, "width": 90.0, "height": 20.0] as DriverObject, "children": []]
    let first = document("first", ["children": [["AXRole": "AXOutline", "pid": 321, "frame": ["x": 0.0, "y": 0.0, "width": 100.0, "height": 90.0] as DriverObject, "children": [row]] as DriverObject]])
    let core = DriverCore(fixture: ["apps": [["id": "test.files", "name": "Files", "pid": 321, "processStart": "start"]],
        "windows": [["windowId": "42", "pid": 321, "processStart": "start", "bounds": ["x": 0, "y": 0, "width": 100, "height": 100] as DriverObject, "onScreen": true, "layer": 0, "hidden": false]],
        "trees": ["42": first], "axWindows": [first, document("second", ["frame": ["x": 200.0, "y": 0.0, "width": 100.0, "height": 100.0] as DriverObject])],
        "axFocusedWindow": 1, "axMainWindow": 1], personProviders: DriverPersonProviders(sample: {
            DriverPersonSample(at: ProcessInfo.processInfo.systemUptime, quietAge: 10, frontmostPID: 1, pointerPID: 1) }))
    let nonce = String(repeating: "a", count: 64), runtime = DriverRuntime(core: core, nonce: nonce)
    func request(_ id: Int, _ method: String, _ params: DriverObject) throws -> DriverRequest {
        try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": id, "method": method, "params": params,
            "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000], nonce: nonce, previous: id - 1)
    }
    let binding: DriverObject = ["windowId": "42", "processStart": "start"]
    _ = try core.readTree(binding, request: request(1, "getAXState", binding))
    let map = core.maps["42"]!, number = map.elements.values.first { $0.role == "AXRow" }!.number
    let fill = try request(2, "setValue", binding.merging(["readId": map.id, "rowFill": true, "args": [number, "x"] as [Any]]) { _, new in new })
    fill.inputRelease = runtime.inputRelease
    fill.startGatePersonHistory(core.person.startRequestHistory())
    fill.attachGateRuntime(DriverGateRuntime(core: core, stop: runtime.userStop, releases: runtime.inputRelease))
    defer { fill.personWatch?.finish(); DriverGate.retire(fill) }
    try core.checkPersonBeforeInput(fill)
    core.rowEditorApp = DriverRowAppAccess(app: DriverNode(fake: ["pid": 321], path: "app")) { _, _, _ in
        DriverRowFocusSample(nodes: [kAXFocusedUIElementAttribute: DriverNode(fake: ["AXRole": "AXTextField", "pid": 321, "AXNumberOfCharacters": 4, "AXSelectedTextRange": [0, 4]], path: "editor")], windowError: nil, reportedMain: nil)
    }
    var steps = [String]()
    DriverGateFixtureCounter.shared.setAXEffect { _, name, _ in
        steps.append(name); core.inventory.fixture?["axFocusedWindow"] = 0; core.inventory.fixture?["axMainWindow"] = 0
    }
    try core.fillRow(fill, text: "x", number: number) { key in
        switch key { case .select: steps.append("select"); case .open: steps.append("open"); case .selectAll: steps.append("selectAll"); case .cancel: steps.append("cancel"); case .text(let text): steps.append(text) }
    }
    results["row"] = ["code": "done", "events": steps]
}
// Whole calls, one after the other, through the helper's own request handling: two documents, the first one bound and in front.
var windowRead: ((DriverRequest) throws -> DriverNode)?
func calls(_ steps: [String], replies: String? = nil) throws -> [[String]] {
    let first = document("first"), second = document("second", ["frame": ["x": 200.0, "y": 0.0, "width": 100.0, "height": 100.0] as DriverObject])
    let opened = document("opened", ["frame": ["x": 400.0, "y": 0.0, "width": 100.0, "height": 100.0] as DriverObject])
    var held = false
    var providers = DriverPersonProviders(sample: { DriverPersonSample(at: ProcessInfo.processInfo.systemUptime, quietAge: 10, frontmostPID: 1, pointerPID: 1, held: held) })
    providers.escapeHeld = { false }
    let core = DriverCore(fixture: ["apps": [["id": "test.editor", "name": "Editor", "pid": 321, "processStart": "start"]],
        "windows": [["windowId": "42", "pid": 321, "processStart": "start", "bundleId": "test.editor", "bounds": ["x": 0, "y": 0, "width": 100, "height": 100] as DriverObject, "onScreen": true, "layer": 0, "hidden": false]],
        "trees": ["42": first, "43": opened], "axWindows": [first, second], "axFocusedWindow": 0, "axMainWindow": 0], personProviders: providers)
    let nonce = String(repeating: "a", count: 64), runtime = DriverRuntime(core: core, nonce: nonce)
    func focus(_ index: Int) { core.inventory.fixture?["axFocusedWindow"] = index; core.inventory.fixture?["axMainWindow"] = index }
    DriverGateFixtureCounter.shared.setAXEffect { node, name, _ in if name == kAXMainAttribute { focus(node.path.hasPrefix("42") ? 0 : 1) } }
    let codes = ["a": 0, "b": 11, "c": 8, "n": 45, "m": 46, "t": 17]
    var posted = 0.0
    DriverKeyboard(layout: { codes.mapValues { DriverKeyboardMapping(keyCode: $0, modifiers: []) } },
        makeEvent: { spec in { _ in posted = ProcessInfo.processInfo.systemUptime; precondition(spec.type != "keyDown") } }, pause: {},
        focus: DriverFocusBelief(providers: DriverFocusProviders(heldModifiers: { 0 },
            snapshot: { _ in DriverFocusSnapshot(pid: 1, processStart: "owner", window: nil) }, belief: { _, _ in false }, makeEvent: { _ in { _ in } },
            now: { ProcessInfo.processInfo.systemUptime }, pause: { _ in }, restore: { _, _, _ in false },
            frontmost: { DriverFocusSnapshot(pid: 1, processStart: "owner", window: nil) }, personInputSince: { _ in false }), trace: { _ in }),
        intervalGuards: { request, core in try core.keyboardIntervalGuards(request) }, beforeInput: { _, _ in })
        .register(in: runtime, fault: { driverInputFault($0.json, origin: $0.refusalOrigin) })
    runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
    // The real answers' shapes. "Notes" is another running app, "Gone" isn't there.
    runtime.register(method: "resolveApp") { request, _ in
        guard let name = request.params["selector"] as? String, name != "Gone" else { throw DriverFault("APP_NOT_FOUND") }
        return ["app": ["name": name, "pid": name == "Editor" ? 321 : 654] as DriverObject, "windows": [] as [DriverObject]]
    }
    runtime.register(method: "localTool") { request, _ in
        let args = request.params["args"] as! [Any], app = (args[1] as! DriverObject)["app"] as? String
        return args[0] as? String == "select-window.js" ? ["ok": true, "identity": ["pid": app == "Editor" ? 321 : 654] as DriverObject] : ["ok": true]
    }
    // A click on a menu's title only lists the menu, as DriverSemantic answers it.
    runtime.registerAction(method: "click", handler: { request, core in
        ["window": try core.boundWindow(request.params, request: request).window, "delivery": "not-sent", "retry": "safe", "semantics": "menu-inspection", "personTookOver": false, "settled": false]
    })
    var id = 0, out = [[String]](), refuses = false, leaves = false
    func send(_ method: String, _ args: [Any]? = nil, address: Bool = false) throws {
        id += 1
        let input = ["pressKey", "typeText", "click"].contains(method)
        var params: DriverObject = ["windowId": "42", "processStart": "start"]
        if let args { params["args"] = args }
        if address { params["openAddress"] = true }
        if input { params["personToken"] = try core.person.state(window: core.inventory.bound(params))["token"] }
        if method == "resolveApp" { params = ["selector": args![0], "launch": false] } else if method == "localTool" { params = ["args": args!] }
        let budget = method == "typeText" ? ["deadline": 1650, "short": 550, "held": 750][replies ?? ""] ?? 5000 : 5000
        let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": id, "method": method, "params": params,
            "deadline": Int(Date().timeIntervalSince1970 * 1000) + budget], nonce: nonce, previous: id - 1)
        var said = [String]()
        if method == "typeText", let replies {
            var attempts = 0
            windowRead = { input in
                attempts += 1
                if replies == "ready" || ["late", "slot", "pointer", "keyboard", "held", "uncertain"].contains(replies) && attempts == 3 {
                    if input.personWatch != nil { said.append("early watch") }
                    said.append("answered"); return DriverNode(fake: [:], path: "app")
                }
                if attempts == 2 {
                    let now = ProcessInfo.processInfo.systemUptime
                    switch replies {
                    case "keyboard": input.gatePersonHistory?.observe(.keyboard, at: now)
                    case "pointer", "held": held = replies == "held"; input.gatePersonHistory?.observe(.pointer, at: now)
                    case "uncertain": input.gatePersonHistory?.observe(.uncertain, at: now)
                    default: break
                    }
                }
                if replies == "deadline" || replies == "short" { Thread.sleep(forTimeInterval: 0.1) }
                if replies == "stop" && attempts == 2 { runtime.userStop.cancel(id) }
                if attempts <= 2 { said.append("miss") }
                if replies == "slot" {
                    let failure: DriverObject = ["axError": Int(AXError.cannotComplete.rawValue)]
                    return DriverNode(fake: [kAXWindowsAttribute: failure], path: "app")
                }
                var error = DriverFault("AX_UNAVAILABLE")
                error.axError = (replies == "unsupported" ? AXError.attributeUnsupported : .cannotComplete).rawValue
                throw error
            }
        }
        if input {
            let ticket = runtime.userStop.enqueue(id)
            request.stopCheck = { try ticket.check() }; request.inputRelease = runtime.inputRelease
            runtime.userStop.begin(id)
        }
        // The parent, which judges what it is shown. It takes only an observation under the window of the call.
        request.parentAdmission = { [weak request] in
            guard let seen = request?.personObservation else { return }
            let window = seen["window"] as? DriverObject, text = seen["text"] as? String ?? ""
            said.append("judged " + (["first", "second", "opened"].first { text.contains($0) } ?? "nothing") + " as " + (window?["windowId"] as? String ?? "none"))
            if leaves { leaves = false; focus(1) }
            if refuses { refuses = false; said.append("refused"); throw DriverFault("PERSON_TOOK_OVER", "refused") }
        }
        let began = ProcessInfo.processInfo.systemUptime
        do {
            let result = try request.withSessionCheck({}) { try runtime.handle(request) }
            if result["keysFollowed"] as? Bool == true { said.append("followed") }
            if windowRead != nil, request.personPauseCount > 0, request.gatePersonHistory?.lastResumption != nil { said.append("resumed") }
            if result["personPaused"] as? Bool == true, result["delivery"] as? String == "not-sent" {
                try request.check() // the server checks once more before publishing a pause
                said.append("still paused")
            }
        } catch let fault as DriverFault {
            if said.last != "refused" { said.append(fault.code == "USER_STOPPED" ? "stopped" : "fault " + fault.message) }
            if replies == "deadline" { results["timeout"] = fault.json; results["elapsed"] = ProcessInfo.processInfo.systemUptime - began }
            if replies == "short" { results["left"] = request.remaining }
        } catch is DriverPersonPause { said.append("uncaught pause") }
        // As the helper's reply does. Without it the gate still holds this request's ticket and refuses every later input.
        request.personWatch?.finish(); DriverGate.retire(request)
        if input { runtime.userStop.end(id) }
        let events = DriverGateFixtureCounter.shared.drain()
        if windowRead != nil {
            windowRead = nil
            said.append("downs \(events.filter { $0.hasSuffix(":10") }.count)")
        }
        out.append(events.filter { $0.contains(":AX") }.map { $0.hasPrefix("42") ? "aim" : "other" } + said)
    }
    try send("getAXState")
    for step in steps {
        switch step {
        case "opens":
            var data = core.inventory.fixture!; data["axWindows"] = [first, second, opened]
            data["windows"] = (data["windows"] as! [DriverObject]) + [["windowId": "43", "pid": 321, "processStart": "start", "bundleId": "test.editor",
                "bounds": ["x": 400, "y": 0, "width": 100, "height": 100] as DriverObject, "onScreen": true, "layer": 0, "hidden": false]]
            core.inventory.fixture = data; focus(2)
        // TextEdit's new window grew for 127 ms. A scripted poll is one look at the window list or at one window in it.
        case "grows", "is listed late", "never holds still":
            var data = core.inventory.fixture!
            let rows = data["windows"] as! [DriverObject], still = rows[1]
            let steps = step == "never holds still" ? 1000 : 24
            data["windowSnapshots"] = (0..<steps).map { poll -> [DriverObject] in
                if step == "is listed late" { return [rows[0]] }
                var row = still; row["bounds"] = ["x": 400, "y": 0, "width": step == "grows" ? 76 + poll : 98 + poll % 3, "height": 100] as DriverObject
                return [rows[0], row]
            } + [rows]
            core.inventory.fixture = data; core.inventory.polls = 0
        case "stop soon":
            let next = id + 1
            DispatchQueue.global().asyncAfter(deadline: .now() + 0.2) { runtime.userStop.cancel(next) }
        // The read that closes the call fails, and the window's map goes with it.
        case "loses its read": afterSent = { afterSent = nil; core.maps = [:] }
        case "closes": focus(1)
        case "touch": DriverPersonTouches.shared.touch(321, at: ProcessInfo.processInfo.systemUptime)
        case "touch during": DriverPersonTouches.shared.touch(321, at: posted)
        case "read": try send("getAXState"); out.removeLast()
        case "Editor", "Notes", "Gone": try send("resolveApp", [step]); out.removeLast()
        case "open_file", "open_file in Notes": try send("localTool", ["open-file-window.js", ["op": "open", "appId": step == "open_file" ? "test.editor" : "test.notes"] as DriverObject]); out.removeLast()
        case "select_window", "select_window in Notes": try send("localTool", ["select-window.js", ["app": step == "select_window" ? "Editor" : "Notes"] as DriverObject]); out.removeLast()
        case "menu": try send("click", [1])
        case "refuses": refuses = true
        case "leaves": leaves = true
        case "text", "address": try send("typeText", ["abc"], address: step == "address")
        default: try send("pressKey", [step])
        }
    }
    return Array(out.dropFirst())
}
for mode in ["ready", "late", "stop", "deadline", "short", "unsupported", "keyboard", "pointer", "held", "slot", "uncertain"] {
    results[mode] = try calls(["super+t", "text"], replies: mode)
}
results["no chord"] = try calls(["text"], replies: "late")
results["new document"] = try calls(["super+n", "address"], replies: "late")
let N = "super+n"
for (name, steps) in [("same call or next", [N, "opens", "text"]), ("more text", [N, "opens", "text", "text", "super+a"]), ("a read between", [N, "opens", "read", "text"]),
    ("late, after a read", [N, "read", "opens", "text"]), ("closed again", [N, "opens", "closes", "text"]), ("person", [N, "opens", "touch", "text"]),
    ("person during", [N, "opens", "touch during", "text"]), ("open()", [N, "opens", "super+a", "address", "Return"]),
    ("a menu title looked into", [N, "opens", "menu", "text"]), ("a press", [N, "opens", "Return", "Space", "ctrl+m", "b", "super+Return", "ctrl+super+m", "super+BackSpace", "shift+super+a"]),
    ("another window meanwhile", [N, "opens", "leaves", "Return"]),
    ("the new window grows", [N, "opens", "grows", "text"]), ("the new window is listed late", [N, "opens", "is listed late", "text"]),
    ("the new window never holds still", [N, "opens", "never holds still", "text"]), ("the closing read failed", ["loses its read", N, "read", "opens", "text"]), ("Stop during the look", [N, "opens", "never holds still", "stop soon", "text"]),
    ("a refused press", [N, "opens", "refuses", "Return", "text"]),
    ("open_file", [N, "open_file", "opens", "text"]), ("select_window", [N, "opens", "select_window", "text"]), ("acquired", [N, "opens", "Editor", "text"]),
    ("another app looked up, opened and selected", [N, "opens", "Notes", "open_file in Notes", "select_window in Notes", "Gone", "text"]),
    ("no input before", ["opens", "text"])] { results["calls: " + name] = try calls(steps) }
print(String(decoding: try JSONSerialization.data(withJSONObject: results), as: UTF8.self))
