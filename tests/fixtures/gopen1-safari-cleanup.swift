// Replays the click's cleanup with fake time and no OS providers or event sink.
while let line = readLine() {
    let replay = try! JSONSerialization.jsonObject(with: Data(line.utf8)) as! DriverObject
    let mode = replay["mode"] as! String
    let activatedAt = (replay["activationMs"] as! Double) / 1000
    let deactivatedAt = (replay["deactivationMs"] as! Double) / 1000
    let axError = replay["axError"] as! Int32
    let attribute = replay["attribute"] as! Int
    let owner = DriverFocusSnapshot(pid: 1, processStart: "owner", window: nil)
    var now = 0.0, active = false, stopped = false
    var clearReads = [DriverObject](), posts = [String](), traces = [DriverObject]()

    let focus = DriverFocusBelief(providers: DriverFocusProviders(
        heldModifiers: { 0 }, snapshot: { _ in owner },
        belief: { _, budget in
            if active { now = activatedAt; return true }
            let index = clearReads.count
            // The recording gives the first true and terminal failure. In the
            // transient arm the retry needs 35 ms. The slow arm models a
            // successful read like the passing GSPD8 rerun's late clear.
            let falseReadCost = mode == "slow" ? 0.085 : 0.035
            let canClear = mode == "slow" || (["transient", "slack"].contains(mode) && index > 1)
            let observation: String
            if index == 0 { observation = "true" }
            else if canClear && budget >= falseReadCost { observation = "false" }
            else { observation = "cannot-complete" }
            clearReads.append(["budgetMs": budget * 1000, "atMs": (now - deactivatedAt) * 1000, "result": observation])
            if observation == "true" { now += mode == "slack" ? 0.03 : 0; return true }
            if observation == "false" { now += falseReadCost; return false }
            now += budget
            if mode == "stop" { stopped = true }
            var fault = DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=belief-timeout")
            fault.axError = axError
            fault.axAttribute = attribute
            throw fault
        }, makeEvent: { activate in { _ in
            active = activate
            posts.append(activate ? "activate" : "deactivate")
        } }, now: { now }, pause: { now += $0 }, restore: { _, _, _ in false },
        frontmost: { owner }, personInputSince: { _ in false }), trace: { traces.append($0) })

    var result: DriverObject = [:]
    do {
        _ = try focus.run(pid: 42, background: false, restoreFocus: false, check: {}, identity: {},
            clickInterval: true, cleanupAfterInterval: true, stopRequested: { stopped }) { guardInput, _ in
            try guardInput()
            posts.append("pointer-down")
            try guardInput()
            posts.append("pointer-up")
            now = deactivatedAt
            return [:]
        }
    } catch let failure as DriverFocusFault {
        let cause = failure.cause as! DriverFault
        result["error"] = ["code": cause.code, "message": cause.message, "unhealthy": failure.unhealthy,
            "fakeActiveMs": failure.fakeActiveMs, "delivery": "sent-unverified", "retry": "read-first"] as DriverObject
    }
    result["posts"] = posts
    result["clearReads"] = clearReads
    result["belief"] = traces.first { $0["event"] as? String == "keyboard-belief" }
    print(String(decoding: try! JSONSerialization.data(withJSONObject: result), as: UTF8.self))
}
