// The OS-facing dependencies are inert. No system focus, key or pointer provider is used.
func runClosedSelect(_ input: DriverObject, wireNonce: String? = nil) throws -> DriverObject {
    let mode = input["mode"] as! String
    let source = input["fixture"] as! DriverObject
    let tree = (source["trees"] as! DriverObject)["7"] as! DriverObject
    let config = input["config"] as! DriverObject
    let sequence = input["sequence"] as? DriverObject
    let transitions = sequence?["values"] as? [String] ?? []
    let original = config["current"] as! String, wanted = config["wanted"] as! String
    let nonce = wireNonce ?? String(repeating: "a", count: 64)
    let binding: DriverObject = ["windowId": "7", "processStart": "1.2"]
    let root = "7/candidate/0"
    var records = [String: DriverObject](), parents = [String: String](), children = [String: [String]]()
    func collect(_ node: DriverObject, _ path: String, parent: String? = nil) {
        records[path] = node; parents[path] = parent
        let rows = node["children"] as? [DriverObject] ?? []
        children[path] = rows.indices.map { path + "/\($0)" }
        for (index, row) in rows.enumerated() { collect(row, children[path]![index], parent: path) }
    }
    collect(tree, root)
    let select = records.first(where: { $0.value["AXTitle"] as? String == config["label"] as? String })!.key
    let sibling = records.first(where: { $0.value["AXTitle"] as? String == "Fixture sibling" })!.key
    let field = records.first(where: { $0.value["AXTitle"] as? String == "Fixture text field" })!.key
    let web = records.first(where: { $0.value["AXRole"] as? String == "AXWebArea" })!.key
    let alternateWeb = "fixture/alternate-web"
    records[alternateWeb] = records[web]
    parents[alternateWeb] = root
    let options = ["option/current", "option/target", "option/other"]
    var order = mode == "up" ? [options[1], options[0], options[2]] : options
    if mode == "nonadjacent" { order.swapAt(1, 2) }
    for (path, label) in zip(options, [original, wanted, "Another choice"]) {
        records[path] = ["AXRole": "AXMenuItem", "AXTitle": label, "AXEnabled": true]
        parents[path] = select
    }
    if mode == "recorded-order" || mode == "flag-recorded-order" || sequence != nil {
        let labels = config["orderedLabels"] as! [String]
        order = labels.enumerated().map { index, label in
            if label == original { return options[0] }
            if label == wanted { return options[1] }
            let path = "option/recorded-\(index)"
            records[path] = ["AXRole": "AXMenuItem", "AXTitle": label, "AXEnabled": true]
            parents[path] = select
            return path
        }
    }
    if mode == "unowned" { parents[options[1]] = sibling }
    if mode == "duplicate" { records[options[2]]?["AXTitle"] = wanted }
    if mode == "blank" { records[options[2]]?["AXTitle"] = " " }
    if mode == "disabled" { records[options[1]]?["AXEnabled"] = false }
    if mode == "missing-option-state" { records[options[2]]?.removeValue(forKey: "AXEnabled") }
    var posted = [DriverObject](), valueReads = 0, selected = options[0], open = false
    var sequenceValue = original
    var sequenceReads = [DriverObject]()
    var downs = 0, lostFocus = false, personAtReceiver = false
    var activeRequest: DriverRequest?
    var personSequence: UInt64 = 0
    var person = DriverPersonProviders.fixture
    person.inputSequence = { personSequence }
    let core = DriverCore(fixture: source, personProviders: person)
    let runtime = DriverRuntime(core: core, nonce: nonce)
    let access = DriverTextAccess(application: { _ in "app" as CFString }, isElement: {
        CFGetTypeID($0) == CFStringGetTypeID()
    }, pid: { _ in 42 }, copy: { raw, attribute, _ in
        let node = raw as! String
        let admitted = activeRequest?.inputAdmitted == true
        switch attribute {
        case kAXFocusedWindowAttribute:
            if mode == "uncertain-window" || mode == "flag-uncertain-window" { return nil }
            return (mode == "wrong-window" ? "other" : root) as CFString
        case kAXFocusedUIElementAttribute:
            if lostFocus, [root, "app"].contains(node) { return field as CFString }
            if mode.hasPrefix("flag-") {
                if mode == "flag-conflict", node == web { return sibling as CFString }
                if mode == "flag-unreadable", node == web { throw DriverFault("AX_UNAVAILABLE") }
                return nil
            }
            guard node == root || node == "app" else { return nil }
            if mode == "recorded" || mode == "uncertain-focus" { return nil }
            if mode == "wrong-focus" { return sibling as CFString }
            if mode == "focus-at-send", admitted { return field as CFString }
            if mode == "focus-conflict", node == root { return alternateWeb as CFString }
            return select as CFString
        case kAXFocusedAttribute:
            if mode == "flag-ambiguous", node == sibling { return true as CFBoolean }
            if mode == "flag-lost-at-send", node == select, admitted { return false as CFBoolean }
        case kAXParentAttribute:
            if mode == "ancestry", admitted, node == select { return alternateWeb as CFString }
            return parents[node].map { $0 as CFString }
        case kAXChildrenAttribute:
            if node == select, sequence?["noCensus"] as? Bool == true { return [] as CFArray }
            if node == select, mode != "incomplete" { return order as CFArray }
            return (children[node] ?? []) as CFArray
        case "AXChildrenInNavigationOrder":
            if node == select, sequence?["noCensus"] as? Bool == true { return nil }
            if node == select, mode != "no-order", mode != "flag-no-order" {
                return (mode == "order" || mode == "order-at-send" && admitted ? Array(order.reversed()) : order) as CFArray
            }
        case "AXSheets": return [] as CFArray
        case "AXExpanded":
            if node == select {
                if personAtReceiver {
                    personAtReceiver = false
                    personSequence += 1
                }
                return (open || mode == "opens-at-sample" && admitted && valueReads >= 2) as CFBoolean
            }
        case kAXValueAttribute:
            if node == select {
                valueReads += 1
                if sequence != nil {
                    // The second read at this key count is the pre-post census.
                    // Inject after admission, past the earlier receiver checks.
                    if sequenceReads.last?["downs"] as? Int == downs {
                        if sequence?["lateFocusAt"] as? Int == downs + 1 { lostFocus = true }
                        if sequence?["latePersonAt"] as? Int == downs + 1 { personAtReceiver = true }
                    }
                    // The gated route can perform more than one immediate census.
                    // A delayed reversion belongs to the 100 ms confirmation.
                    if sequence?["revert"] as? Bool == true,
                       sequenceReads.last?["value"] as? String == wanted,
                       mode != "landing-reverted" || ProcessInfo.processInfo.systemUptime -
                           (sequenceReads.first { $0["value"] as? String == wanted }?["time"] as? Double ?? .infinity) >= 0.100 {
                        selected = options[0]
                        sequenceValue = original
                    }
                    sequenceReads.append(["value": sequenceValue, "downs": downs, "time": ProcessInfo.processInfo.systemUptime])
                    return sequenceValue as CFString
                }
                if mode == "reverted", valueReads == 4 { selected = options[0] }
                return records[selected]!["AXTitle"] as! String as CFString
            }
        case kAXSelectedAttribute:
            if order.contains(node) { return (selected == node) as CFBoolean }
        case kAXURLAttribute:
            if node == web, mode == "document-change", admitted { return "https://changed.invalid" as CFString }
        default: break
        }
        return records[node]?[attribute].map { $0 as CFTypeRef }
    })
    core.keyboardAncestorAccess = access
    core.keyboardTargetSnapshot = { pid, id, budget, _ in
        try DriverKeyboardTarget.baseline(pid, windowID: id, budget: budget, root: root as CFString, access: access)
    }
    let owner = DriverFocusSnapshot(pid: 1, processStart: "fixture-owner", window: nil)
    let focus = DriverFocusBelief(providers: DriverFocusProviders(heldModifiers: { 0 },
        snapshot: { _ in owner }, belief: { _, _ in false }, makeEvent: { _ in { _ in } },
        now: { ProcessInfo.processInfo.systemUptime }, pause: { _ in }, restore: { _, _, _ in false },
        frontmost: { owner }, personInputSince: { _ in false }))
    let keys = DriverKeyboard(layout: {
        ["c": DriverKeyboardMapping(keyCode: 8, modifiers: []), "d": DriverKeyboardMapping(keyCode: 2, modifiers: []),
         "j": DriverKeyboardMapping(keyCode: 38, modifiers: []), "p": DriverKeyboardMapping(keyCode: 35, modifiers: []),
         "l": DriverKeyboardMapping(keyCode: 37, modifiers: [])]
    }, makeEvent: { event in
        if sequence != nil, event.type == "keyDown" {
            if sequence?["loseFocusAt"] as? Int == downs + 1 { lostFocus = true }
            if sequence?["personAt"] as? Int == downs + 1 { personSequence += 1 }
        }
        return { pid in
            var row = event.json; row["pid"] = Int(pid); posted.append(row)
            if event.type == "keyDown" {
                if sequence != nil {
                    if downs < transitions.count { sequenceValue = transitions[downs] }
                    selected = order.first { records[$0]?["AXTitle"] as? String == sequenceValue } ?? selected
                    downs += 1
                    if sequence?["openAt"] as? Int == downs { open = true }
                    return
                }
                if mode == "post-opens" { open = true }
                if mode == "post-person" { personSequence += 1 }
                if mode != "unchanged", mode != "flag-unchanged" { selected = mode == "wrong-value" ? options[2] : options[1] }
            }
        }
    }, pause: {}, focus: focus, intervalGuards: { request, core in
        try core.keyboardIntervalGuards(request)
    }, beforeInput: { request, core in
        try core.checkPersonBeforeInput(request)
        if mode == "stop" { throw DriverFault("USER_STOPPED") }
        if mode == "person-at-send" { personSequence += 1 }
    })

    runtime.registerSettleAndPerson()
    runtime.registerRuntimeInputs(keyboard: keys)
    if wireNonce != nil {
        runtime.register(method: "ping") { _, _ in
            ["protocol": driverProtocol, "apiVersion": driverAPIVersion, "build": driverBuild, "methods": runtime.methods]
        }
        runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
        runtime.register(method: "fixtureStats") { _, _ in
            ["posts": posted, "valueReads": valueReads, "sequenceReads": sequenceReads]
        }
        DispatchQueue.global().async { runtime.serve() }
        RunLoop.main.run()
        return [:]
    }
    func request(_ method: String, _ id: Int, _ parameters: DriverObject) throws -> DriverRequest {
        let params = binding.merging(parameters) { _, supplied in supplied }
        let packet: DriverObject = ["protocol": driverProtocol, "platform": "darwin", "nonce": nonce,
            "id": id, "method": method, "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 12000]
        return try DriverRequest(DriverJSON.decode(JSONSerialization.data(withJSONObject: packet)), nonce: nonce, previous: id - 1)
    }
    let read = try core.readTree(binding, request: request("getAXState", 1, [:]))
    let map = core.maps["7"]!
    let row = map.elements.values.first { $0.node.path == select }!
    let token = try runtime.handle(request("personState", 2, [:]))["token"]!
    if mode == "person" { personSequence += 1 }
    if mode == "missing-person" { core.maps["7"]?.textInputEpoch = nil }
    if mode == "truncated" { core.maps["7"]?.truncated = true }
    var params: DriverObject = ["readId": read["readId"]!, "args": [row.number], "personToken": token, "selectOption": wanted]
    if sequence != nil { params["selectSequence"] = true }
    let action = try request("click", 3, params)
    activeRequest = action
    action.inputRelease = runtime.inputRelease
    action.stopCheck = {
        if mode == "stop-after-key", !posted.isEmpty { throw DriverFault("USER_STOPPED") }
    }
    let receipt: DriverObject
    do { receipt = runtime.replyEnvelope(action, result: try runtime.handle(action)) }
    catch let failure as DriverFault { receipt = runtime.replyEnvelope(action, error: failure) }
    return ["receipt": receipt, "posts": posted, "valueReads": valueReads, "sequenceReads": sequenceReads]
}

if let path = CommandLine.arguments.dropFirst(2).first {
    let input = try DriverJSON.decode(Data(contentsOf: URL(fileURLWithPath: path)))
    _ = try runClosedSelect(input, wireNonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!)
} else {
    let input = try DriverJSON.decode(Data(readLine()!.utf8))
    print(String(data: try JSONSerialization.data(withJSONObject: runClosedSelect(input)), encoding: .utf8)!)
}
