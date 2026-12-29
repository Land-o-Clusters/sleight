// The complete driver is compiled, but only fixture inventory and injected OS
// providers run. No NSApplication, windows, input posts or live AX reads.
while let line = readLine() {
    let control = try! DriverJSON.decode(Data(line.utf8))
    // strip1a deleted DriverKeyboard.checkSampleAge (the keyboard-side sample age); its partialURL probe is gone.
    let frame: DriverObject = ["x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0]
    let windows = NSMutableArray(array: [["windowId": "7", "pid": 42, "processStart": "start", "bounds": frame,
                                         "onScreen": true, "layer": 0, "hidden": false]])
    let trees = NSMutableDictionary(dictionary: ["7": ["key": "original", "AXRole": "AXWindow", "AXMinimized": false,
                                                      "AXFullScreen": false, "frame": frame, "children": []]])
    var fixture: DriverObject = [
        "apps": [["id": "test.fake", "name": "Fixture", "pid": 42, "processStart": "start"]],
        "windows": windows, "trees": trees]
    // GPAUSE1 re-proves binding at each resumed input boundary. Inventory
    // remains available; stale process/root cases below still change it.
    var personSample = DriverPersonSample(at: 100, quietAge: 10, frontmostPID: 1, pointerPID: nil)
    var time = 0.0, active = false, downs = 0, ups = 0, guards = 0, intervals = 0, activeGuards = 0
    var watchTick: (() -> Void)?
    var stopped = false, secure = false, person = false, cleared = false
    // strip2 F1: secure input comes from the session, owned by the target (42) unless secureOwner names another pid.
    let core = DriverCore(fixture: fixture, personProviders: DriverPersonProviders(sample: {
        DriverPersonSample(at: 100 + time, quietAge: personSample.quietAge,
            frontmostPID: personSample.frontmostPID, pointerPID: personSample.pointerPID, held: personSample.held)
    }, now: { 100 + time }, wait: { time += $0 }), sessionProviders: DriverSessionProviders(dictionary: {
        ["kCGSSessionOnConsoleKey": true, "kCGSessionLoginDoneKey": true, "CGSSessionScreenIsLocked": false,
         "kCGSSessionSecureInputPID": driverInteger(control["secureOwner"]) ?? 42]
    }, acquireSleep: { 1 }, releaseSleep: { _ in 0 }, secureInput: { secure }))
    var stoppedAt: Double?, stopObservedAt: Double?, betweenPersonAt: Double?
    var held: UInt64 = 0
    var records = [DriverObject](), posts = [String]()
    let focus = DriverFocusBelief(providers: DriverFocusProviders(
        heldModifiers: { held }, snapshot: { budget in
            guard budget > 0 else { throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=snapshot-budget") }
            if cleared { time += (control["restoreMs"] as? Double ?? 0) / 1000 }
            return DriverFocusSnapshot(pid: 1, processStart: "owner", window: "owner" as CFString)
        }, belief: { _, _ in
            if !active { time += (control["clearMs"] as? Double ?? 0) / 1000; cleared = true }
            return active
        }, makeEvent: { activation in { _ in
            active = activation; posts.append(activation ? "activate" : "deactivate")
            if !activation {
                time += (control["deactivateMs"] as? Double ?? 0) / 1000
                if intervals == 1, control["personBetween"] as? Bool == true { betweenPersonAt = time; time += 0.001 }
                if intervals == 1, control["stopBetween"] as? Bool == true { stopped = true; stoppedAt = time }
            }
            if activation {
                cleared = false; intervals += 1
                time += (control["activationMs"] as? Double ?? 0) / 1000
                if intervals == 1 { time += (control["firstActivationMs"] as? Double ?? 0) / 1000 }
            }
        } }, now: { time }, pause: {
            time += $0
            // strip2 F6: the person lets go of the modifier during the pause.
            if control["modifierReleases"] as? Bool == true { held = 0 }
        }, restore: { _, _, _ in false },
        frontmost: { DriverFocusSnapshot(pid: 1, processStart: "owner", window: nil) },
        personInputSince: { since in person || betweenPersonAt.map { $0 >= since } == true }),
        trace: { if $0["event"] as? String == "keyboard-belief" { records.append($0) } })
    // Inert window identities supply the real responder sampler. Root changes
    // after phase A must be caught by that sample, without another AX census.
    func focusedRoot() -> CFTypeRef { ((trees["7"] as? DriverObject)?["key"] as? String ?? "missing") as CFString }
    let keyAccess = DriverTextAccess(application: { _ in "app" as CFString },
        isElement: { CFGetTypeID($0) == CFStringGetTypeID() }, pid: { _ in 42 }, copy: { _, name, _ in
            switch name {
            case kAXFocusedWindowAttribute, kAXFocusedUIElementAttribute: return focusedRoot()
            case kAXRoleAttribute: return "AXWindow" as CFString
            case "AXSheets": return [] as CFArray
            default: return nil
            }
        }, settable: { _, _, _ in false })
    core.keyboardTargetSnapshot = { pid, id, budget, _ in
        try DriverKeyboardTarget.baseline(pid, windowID: id, budget: budget, root: "original" as CFString, access: keyAccess)
    }
    let keyboard = DriverKeyboard(layout: { ["s": DriverKeyboardMapping(keyCode: 1, modifiers: []), "S": DriverKeyboardMapping(keyCode: 1, modifiers: ["shift"])] },
        makeEvent: { spec in { _ in
            if spec.type == "keyDown", spec.unicode != nil {
                downs += 1
                if downs == driverInteger(control["stallAt"]) { time += (control["stallMs"] as? Double ?? 401) / 1000 }
                if downs == driverInteger(control["personAt"]) { person = true }
                if downs == driverInteger(control["watchAt"]) {
                    personSample = DriverPersonSample(at: 101, quietAge: 0, frontmostPID: 42, pointerPID: 42, held: true)
                }
                if downs == driverInteger(control["stopAt"]) { stopped = true; stoppedAt = time }
                if downs == driverInteger(control["secureAt"]) { secure = true }
                if downs == driverInteger(control["modifierAt"]) { held = 0x100000 }
                if downs == driverInteger(control["rootAt"]), var tree = trees["7"] as? DriverObject {
                    tree["key"] = "replacement"; trees["7"] = tree
                }
                if downs == driverInteger(control["pidAt"]), var window = windows[0] as? DriverObject {
                    window["pid"] = 99; windows[0] = window; _ = core.inventory.state()
                }
                if downs == driverInteger(control["startAt"]), var window = windows[0] as? DriverObject {
                    window["processStart"] = "replacement"; windows[0] = window; _ = core.inventory.state()
                }
                if downs == driverInteger(control["hiddenAt"]), var window = windows[0] as? DriverObject {
                    window["hidden"] = true; windows[0] = window; _ = core.inventory.state()
                }
                if downs == driverInteger(control["offSpaceAt"]), var window = windows[0] as? DriverObject {
                    window["onScreen"] = false; windows[0] = window; _ = core.inventory.state()
                }
                if downs == driverInteger(control["moveAt"]), var window = windows[0] as? DriverObject {
                    window["bounds"] = ["x": 1.0, "y": 0.0, "width": 100.0, "height": 100.0]
                    windows[0] = window; _ = core.inventory.state()
                }
            }
            if spec.type == "keyUp", spec.unicode != nil { ups += 1 }
            watchTick?()
        } }, pause: { time += (control["keyMs"] as? Double ?? 0) / 1000 }, focus: focus,
        intervalGuards: control["fastGuard"] as? Bool == true ? { request, core in
            let guards = try core.keyboardIntervalGuards(request)
            request.personWatch?.finish() // This virtual clock drives its own timer ticks below.
            return guards
        } : nil,
        targetSnapshot: { pid, id, budget, _, identity in
            try DriverKeyboardTarget.sample(pid, windowID: id, budget: budget, root: "original" as CFString, access: keyAccess, identity: identity)
        }, beforeInput: { _, _ in
            guards += 1
            if active { activeGuards += 1 }
            let ordinary = control[active ? "guardMs" : "admissionGuardMs"] as? Double ?? control["guardMs"] as? Double ?? 0
            time += (active && activeGuards == 1 ? control["firstGuardMs"] as? Double ?? ordinary : ordinary) / 1000
        })
    let binding: DriverObject = ["windowId": "7", "processStart": "start"]
    func request(_ id: Int, _ method: String, _ params: DriverObject) throws -> DriverRequest {
        try DriverRequest(["protocol": "sleight.driver/1", "platform": "darwin", "nonce": String(repeating: "a", count: 64),
                           "id": id, "method": method, "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 30000],
                          nonce: String(repeating: "a", count: 64), previous: id - 1)
    }
    _ = try core.readTree(binding, request: request(1, "getAXState", binding))
    var params = binding
    params["readId"] = 1
    params["personToken"] = try core.person.state(window: ["windowId": "7", "processStart": "start", "pid": 42])["token"]
    params["args"] = [control["text"] as? String ?? String(repeating: "s", count: driverInteger(control["count"]) ?? 24)]
    let input = try request(2, "typeText", params)
    input.startGatePersonHistory(core.person.startRequestHistory(parentToken: nil))
    watchTick = { _ = try? input.personWatch?.check() }
    // The installed registrar supplies this registry. The direct interval
    // fixture must also finish the current character before testing its watch.
    if control["fastGuard"] as? Bool == true { input.inputRelease = DriverInputRelease() }
    input.stopCheck = {
        if stopped { stopObservedAt = time; throw DriverFault("USER_STOPPED") }
        if active { time += (control["requestCheckMs"] as? Double ?? 0) / 1000 }
    }
    var output: DriverObject
    do { output = ["ok": true, "result": try keyboard.handle(input, core: core)] }
    catch let fault as DriverKeyboardFault { output = ["ok": false, "error": fault.json] }
    catch let fault as DriverFault { output = ["ok": false, "error": fault.json] }
    catch let pause as DriverPersonPause { output = ["ok": false, "paused": true, "status": pause.disposition] }
    output["downs"] = downs; output["ups"] = ups; output["guards"] = guards
    output["elapsedMs"] = time * 1000; output["traces"] = records; output["posts"] = posts
    if let stoppedAt = stoppedAt, let observed = stopObservedAt { output["stopDelayMs"] = (observed - stoppedAt) * 1000 }
    print(String(data: try! JSONSerialization.data(withJSONObject: output, options: [.sortedKeys]), encoding: .utf8)!)
}
