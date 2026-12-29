// The complete driver is compiled, but only a fixture inventory, a fake clock and a fake app run. The fake app does what
// Safari does: its page gets the key first, and the menu runs the command `menuMs` later, only if the app is active then.
while let line = readLine() {
    let control = try! DriverJSON.decode(Data(line.utf8))
    let frame: DriverObject = ["x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0]
    var time = 0.0, active = false, ran = false, stopped = false, reads = 0
    // The person: one key at `typeMs` in the app `typeIn` (1 is the app in front, 42 the one Glide drives), or Escape.
    var keys: UInt64 = 5, escape = false, typed = false
    let typeIn = driverInteger(control["typeIn"]) ?? 1, person = control["typeMs"] as? Double
    // Scroll once per activation, over the target while another app stays in front.
    let touches = driverInteger(control["touches"]) ?? 0, interrupt = control["interrupt"] as? String
    let watching = person != nil || touches > 0
    var activatedAt = 0.0, activations = 0, scrolls = 0, intervals = 0, switched = false
    var providers = DriverPersonProviders(sample: {
        DriverPersonSample(at: 100 + time, quietAge: 10, frontmostPID: switched ? 42 : (typed ? typeIn : 1),
            pointerPID: touches > 0 ? 42 : 1, keyboardHeld: false, pointerHeld: false)
    }, now: { 100 + time }, wait: {
        time += $0
        if interrupt == "front" { switched = true }
        if scrolls == 2 && interrupt == "stop" { stopped = true }
        if scrolls == 2 && interrupt == "deadline" { Thread.sleep(forTimeInterval: 1.6) }
    })
    if watching { providers.hidCounters = { [10: keys, 22: UInt64(scrolls)] }; providers.escapeHeld = { escape } }
    let core = DriverCore(fixture: [
        "apps": [["id": "test.fake", "name": "Fixture", "pid": 42, "processStart": "start"]],
        "windows": [["windowId": "7", "pid": 42, "processStart": "start", "bounds": frame, "onScreen": true, "layer": 0, "hidden": false]],
        "trees": ["7": ["key": "original", "AXRole": "AXWindow", "AXMinimized": false, "AXFullScreen": false, "frame": frame, "children": []] as DriverObject]], personProviders: providers, sessionProviders: DriverSessionProviders(dictionary: {
            ["kCGSSessionOnConsoleKey": true, "kCGSessionLoginDoneKey": true, "CGSSessionScreenIsLocked": false]
        }, acquireSleep: { 1 }, releaseSleep: { _ in 0 }, secureInput: { false }))
    var due: Double?, posts = [String]()
    let menuMs = control["menuMs"] as? Double ?? 40, text = control["text"] as? String ?? "some text"
    var firstMs = -1.0, released = -1.0, attempts = 0, longest = 0.0
    let focus = DriverFocusBelief(providers: DriverFocusProviders(
        heldModifiers: { 0 }, snapshot: { _ in DriverFocusSnapshot(pid: 1, processStart: "owner", window: "owner" as CFString) },
        belief: { _, budget in
            attempts += 1; longest = max(longest, budget)
            if control["unavailable"] as? Bool == true { throw DriverFault("AX_UNAVAILABLE") }
            let ready = active && (time - activatedAt) * 1000 >= (control["readyMs"] as? Double ?? 0)
            if ready && control["onRead"] as? Bool == true && scrolls < touches { scrolls += 1 }
            return ready
        },
        makeEvent: { activation in { _ in
            active = activation; posts.append(activation ? "activate" : "deactivate")
            if !activation && released < 0 { released = time * 1000 }
            if activation { activatedAt = time; activations += 1; time += 0.001 }
        } },
        now: { time }, pause: {
            time += $0
            if active && scrolls < min(touches, activations) && (time - activatedAt) >= 0.040 { scrolls += 1 }
            if let at = due, time >= at { due = nil; if active { ran = true } }
            if let at = person, !typed, time * 1000 >= at { typed = true; keys += 1; escape = control["escape"] as? Bool == true }
            if let at = control["stopMs"] as? Double, time * 1000 >= at { stopped = true }
        }, restore: { _, _, _ in false },
        frontmost: { DriverFocusSnapshot(pid: switched || control["front"] as? Bool == true ? 42 : 1, processStart: "owner", window: nil) },
        personInputSince: { _ in false }), trace: { _ in })
    let letters = ["a": 0, "z": 6, "s": 1, "c": 8, "f": 3, "t": 17]
    let keyboard = DriverKeyboard(layout: { letters.mapValues { DriverKeyboardMapping(keyCode: $0, modifiers: []) } },
        makeEvent: { spec in { _ in
            if firstMs < 0 { firstMs = time * 1000 }
            posts.append(spec.type)
            if spec.type == "keyDown" { due = time + menuMs / 1000 }
        } }, pause: {}, focus: focus,
        textSnapshot: { _, _, _, _, _ in
            reads += 1
            if control["unreadable"] as? Bool == true { throw DriverFault("AX_UNAVAILABLE") }
            let shown = ran && control["neverShows"] as? Bool != true
            return DriverTextSnapshot(element: "field" as CFString, window: "window" as CFString, value: text,
                selection: NSRange(location: 0, length: shown ? text.utf16.count : 0))
        }, intervalGuards: !watching ? nil : { request, core in
            intervals += 1
            let guards = try core.keyboardIntervalGuards(request)
            request.personWatch?.finish() // Its real 10 ms timer must not see the key before the guard does.
            return guards
        }, beforeInput: { _, _ in })
    let nonce = String(repeating: "a", count: 64)
    if let modifier = control["held"] as? String {
        let hold = try DriverRequest(["protocol": "sleight.driver/1", "platform": "darwin", "nonce": nonce, "id": 1, "method": "modifiers",
            "params": ["windowId": "7", "processStart": "start", "args": [["keys": [modifier], "state": "down"] as DriverObject],
                "personToken": core.person.state(window: ["windowId": "7", "processStart": "start", "pid": 42])["token"]!] as DriverObject,
            "deadline": Int(Date().timeIntervalSince1970 * 1000) + 30000], nonce: nonce, previous: 0)
        hold.startGatePersonHistory(core.person.startRequestHistory())
        _ = try keyboard.handle(hold, core: core)
        firstMs = -1
    }
    let input = try DriverRequest(["protocol": "sleight.driver/1", "platform": "darwin", "nonce": nonce, "id": 2, "method": "pressKey",
        "params": ["windowId": "7", "processStart": "start", "args": [control["chord"] as! String],
            "personToken": core.person.state(window: ["windowId": "7", "processStart": "start", "pid": 42])["token"]!] as DriverObject,
        "deadline": Int(Date().timeIntervalSince1970 * 1000) + (interrupt == "deadline" ? 1500 : 30000)], nonce: nonce, previous: 0)
    input.startGatePersonHistory(core.person.startRequestHistory())
    if watching { input.inputRelease = DriverInputRelease() }
    input.stopCheck = { if stopped { throw DriverFault("USER_STOPPED") } }
    var output: DriverObject
    do { output = ["ok": true, "result": try keyboard.handle(input, core: core)] }
    catch let fault as DriverKeyboardFault { output = ["ok": false, "code": fault.json["code"] ?? "", "error": fault.json] }
    catch let fault as DriverFault { output = ["ok": false, "code": fault.code, "error": fault.json] }
    let ms = time * 1000
    // The page can still answer after Glide is done.
    focus.providers.pause(1)
    output["firstMs"] = firstMs; output["released"] = released; output["attempts"] = attempts; output["longest"] = longest
    output["ran"] = ran; output["ms"] = ms; output["posts"] = posts; output["reads"] = reads
    output["intervals"] = intervals
    print(String(data: try! JSONSerialization.data(withJSONObject: output, options: [.sortedKeys]), encoding: .utf8)!)
}
