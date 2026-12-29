// A real keyboard or menu request, release registry, gate and reply. The event recorder replaces OS delivery.
var onRecovery: (String) -> Void = { _ in }
var lostForeground = false
var onMonitor: (String) throws -> Void = { _ in }
struct NoPointer: DriverPointerSink {
    func prepare(_ steps: [DriverPointerStep], window: DriverPointerWindow) throws -> DriverPointerPrepared {
        fatalError("expected a menu press")
    }
}
func run(touchAt round: Int) throws -> DriverObject {
    let menu = round == 7
    lostForeground = false
    let epoch = ProcessInfo.processInfo.systemUptime
    var clock = 100.0, scrolls: UInt64 = 0, keys: UInt64 = 0, begins = 0, recovery = [String]()
    var providers = DriverPersonProviders(sample: {
        DriverPersonSample(at: clock, quietAge: 10, frontmostPID: 1, pointerPID: 42, keyboardHeld: false, pointerHeld: false)
    }, now: { clock }, wait: { clock += $0 })
    providers.hidCounters = { [22: scrolls, 10: keys] }
    providers.escapeHeld = { false }
    let frame: DriverObject = ["x": 0, "y": 0, "width": 100, "height": 100]
    let leaf: DriverObject = ["AXRole": "AXMenuItem", "AXTitle": "Preview", "AXEnabled": true, "actions": ["AXPress"]]
    let list: DriverObject = ["AXRole": "AXMenu", "AXEnabled": true, "actions": ["AXCancel"], "children": [leaf]]
    let title: DriverObject = ["AXRole": "AXMenuBarItem", "AXTitle": "File", "AXEnabled": true, "actions": ["AXPress"], "children": [list]]
    let bar: DriverObject = ["AXRole": "AXMenuBar", "children": [title]]
    let core = DriverCore(fixture: [
        "menu": bar,
        "frontmostPID": 1, "frontmostProcessStart": "owner",
        "apps": [["id": "test.app", "name": "Fixture", "pid": 42, "processStart": "start"]],
        "windows": [["windowId": "7", "pid": 42, "processStart": "start", "bounds": frame, "onScreen": true, "layer": 0, "hidden": false]],
        "trees": ["7": ["AXRole": "AXWindow", "AXMinimized": false, "AXFullScreen": false, "pid": 42,
                         "frame": frame, "children": []] as DriverObject]], personProviders: providers)
    let nonce = String(repeating: "a", count: 64), runtime = DriverRuntime(core: core, nonce: nonce, clipboardCount: { 0 })
    let owner = DriverFocusSnapshot(pid: 1, processStart: "owner", window: nil)
    onRecovery = { state in
        recovery.append(state)
        if state == "begin" {
            begins += 1
            if round <= 2 && begins == round { scrolls += 1 } // In willActivate, just before the last guard.
        }
    }
    let focus = DriverFocusBelief(providers: DriverFocusProviders(heldModifiers: { 0 }, snapshot: { _ in owner },
        belief: { _, _ in
            // To reach the retry, spend the first activation during the readiness poll.
            if round == 2 && scrolls == 0 { scrolls += 1; return false }
            return true
        }, makeEvent: { _ in fatalError("expected gated activation") },
        now: { round == 5 && begins < 2 ? epoch + 100 : ProcessInfo.processInfo.systemUptime + clock }, pause: { clock += $0 },
        restore: { _, _, _ in false }, frontmost: { owner }, personInputSince: { _ in scrolls > 0 },
        targetPersonWatch: true, gated: true), trace: { _ in })
    DriverKeyboard(layout: { ["t": DriverKeyboardMapping(keyCode: 17, modifiers: [])] },
        makeEvent: { _ in { _ in } }, pause: {}, focus: focus, intervalGuards: { request, core in
            let guards = try core.keyboardIntervalGuards(request)
            request.personWatch?.finish() // Let only the guard sample the injected scroll.
            onMonitor = { point in
                guard scrolls == 0, (round == 4 && point == "unlock") || (round >= 5 && point == "gate") else { return }
                scrolls += 1
                lostForeground = round == 6
                // Run the monitor's check and yield synchronously at the selected boundary.
                if try request.personWatch?.check() != nil { request.inputRelease?.yieldForPerson() }
            }
            return (guards.check, {
                if round == 3 && begins == 1 && keys == 0 { keys += 1 }
                try guards.identity()
            })
        }, beforeInput: { request, core in try core.checkPersonBeforeInput(request) })
        .register(in: runtime, fault: { driverInputFault($0.json, origin: $0.refusalOrigin) })
    var params: DriverObject = ["windowId": "7", "processStart": "start", "args": ["super+t"]]
    if menu {
        core.observeRead = { _ in DriverReadObservation(sample: { 0 }) }
        var access = DriverSemanticAccess.system
        access.parent = { node, _ in
            if node.path == "7/menu/0/0/0" { return DriverNode(fake: list, path: "7/menu/0/0") }
            if node.path == "7/menu/0/0" { return DriverNode(fake: title, path: "7/menu/0") }
            if node.path == "7/menu/0" { return DriverNode(fake: bar, path: "7/menu") }
            return nil
        }
        let semantic = DriverSemantic(access: access, beforeInput: { request, _ in
            request.personWatch?.finish()
            onMonitor = { point in
                guard point == "body", scrolls == 0 else { return }
                scrolls += 1
                if try request.personWatch?.check() != nil { request.inputRelease?.yieldForPerson() }
            }
        }, menuFocus: focus)
        runtime.registerRuntimeInputs(pointerSink: NoPointer(), semantic: semantic)
        params["args"] = [["label": "Preview"]]
        params["read"] = "none"
    }
    params["personToken"] = try core.person.state(window: core.inventory.bound(params))["token"]
    let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce,
        "id": 1, "method": menu ? "click" : "pressKey", "params": params,
        "deadline": Int(Date().timeIntervalSince1970 * 1000) + 10000], nonce: nonce, previous: 0)
    if menu {
        let read: DriverObject = ["windowId": "7", "processStart": "start", "menuRequests": ["File"]]
        _ = try core.readTree(read, request: DriverRequest(copying: request, method: "getAXState", params: read))
    }
    let ticket = runtime.userStop.enqueue(1)
    runtime.userStop.begin(1)
    defer { request.personWatch?.finish(); runtime.userStop.end(1) }
    request.stopCheck = { try ticket.check() }
    request.inputRelease = runtime.inputRelease
    var bytes = Data(), result: DriverObject?, failure: DriverFault?
    request.progressReply = { bytes = $0 }
    do { result = try request.withSessionCheck({}) { try runtime.handle(request) } }
    catch let fault as DriverFault { failure = fault }
    request.finishInputRequest(registry: runtime.inputRelease)
    let clean = runtime.inputRelease.confirmed
    let restart = runtime.reply(request, result: result, error: failure)!
    let wire = try DriverJSON.decode(bytes)
    onMonitor = { _ in }
    precondition(round != 3 || keys == 1)
    return ["events": DriverGateFixtureCounter.shared.drain(), "pauses": request.personPauseCount,
            "recovery": recovery, "cleanBeforeReply": clean, "cleanAfterReply": runtime.inputRelease.confirmed,
            "restart": restart, "error": wire["error"] ?? NSNull()]
}
let rows = try (1...7).map { try run(touchAt: $0) }
print(String(decoding: try JSONSerialization.data(withJSONObject: rows), as: UTF8.self))
