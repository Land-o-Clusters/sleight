if CommandLine.arguments.dropFirst() == ["--dump-layout"] {
    let layout = try DriverKeyboard.systemLayout(), source = CGEventSource(stateID: .privateState)!
    let specs = [DriverKeyboardEvent(type: "flagsChanged", keyCode: 55, flags: 0x100000),
        DriverKeyboardEvent(type: "keyDown", keyCode: 1, flags: 0x100000),
        DriverKeyboardEvent(type: "keyUp", keyCode: 0, flags: 0, unicode: "🪄")]
    var events = [DriverObject]()
    for spec in specs {
        let event = try DriverKeyboard.systemCGEvent(spec, source: source)
        var length = 0, units = [UniChar](repeating: 0, count: 32)
        event.keyboardGetUnicodeString(maxStringLength: 32, actualStringLength: &length, unicodeString: &units)
        events.append(["type": event.type.rawValue, "keyCode": event.getIntegerValueField(.keyboardEventKeycode),
            "flags": event.flags.rawValue, "keyboardType": event.getIntegerValueField(.keyboardEventKeyboardType),
            "sourceState": event.getIntegerValueField(.eventSourceStateID),
            "unicode": String(utf16CodeUnits: units, count: length)])
    }
    var belief = [DriverObject]()
    for active in [true, false] {
        let event = try DriverFocusProviders.activationEvent(active, source: source), back = NSEvent(cgEvent: event)!
        belief.append(["type": event.type.rawValue, "subtype": back.subtype.rawValue,
                       "sourceState": event.getIntegerValueField(.eventSourceStateID)])
    }
    let group = DispatchGroup()
    var backgroundCount = -1
    group.enter()
    DispatchQueue(label: "sleight.layout-fixture").async {
        backgroundCount = (try? DriverKeyboard.systemLayout().count) ?? -1
        group.leave()
    }
    guard group.wait(timeout: .now() + 5) == .success else { exit(2) }
    let result: DriverObject = ["layoutCount": layout.count, "backgroundLayoutCount": backgroundCount,
        "sCode": layout["s"].map { $0.keyCode as Any } ?? NSNull(), "sourceState": source.sourceStateID.rawValue,
        "keyboardType": Int(LMGetKbdType()), "events": events, "belief": belief]
    print(String(data: try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]), encoding: .utf8)!)
    exit(0)
}
var fixture = try! DriverJSON.decode(Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
let fixtureWindows = NSMutableArray(array: fixture["windows"] as? [DriverObject] ?? [])
fixture["windows"] = fixtureWindows
let fixtureApps = NSMutableArray(array: fixture["apps"] as? [DriverObject] ?? [])
fixture["apps"] = fixtureApps
let control = fixture["control"] as? DriverObject ?? [:]
let gpm5MenuMutation = control["menuGuardMutation"] as? String ?? ""
let gpm5DeliveryRefused = control["deliveryRefused"] as? Bool == true
if let rows = (fixture["control"] as? DriverObject)?["menus"] as? [DriverObject], !rows.isEmpty {
    let items = rows.map { item -> DriverObject in
        ["AXRole": "AXMenuItem", "AXTitle": item["title"] as? String ?? "Return command", "AXEnabled": true,
            "actions": ["AXPress"], "children": []]
    }
    fixture["menu"] = ["AXRole": "AXMenuBar", "children": [["AXRole": "AXMenuBarItem", "AXTitle": "File", "AXEnabled": true,
        "children": [["AXRole": "AXMenu", "AXExpanded": false, "children": items]]]]]
}
var fixtureClipboardCount = 0
let core = DriverCore(fixture: fixture), runtime = DriverRuntime(core: core, nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"] ?? String(repeating: "a", count: 64), clipboardCount: { fixtureClipboardCount })
runtime.register(method: "ping") { request, _ in
    try request.keys([])
    return ["protocol": driverProtocol, "apiVersion": driverAPIVersion, "build": driverBuild, "platform": "darwin", "methods": runtime.methods]
}
var active = false
var menuPhase = false
var menuOwnerChanged = false
var front: Int32 = 1
var keyDownSeen = false
var time = 0.0
var posted = 0
var intervals = 0
var menuReads = 0
var betweenChunks = false
var secureBetween = false
let focus = DriverFocusBelief(providers: DriverFocusProviders(
    heldModifiers: { menuPhase && control["menuModifier"] as? Bool == true ? 0x100000 : betweenChunks && control["betweenChunkModifier"] as? Bool == true ? 0x100000 : UInt64(control["held"] as? Int ?? 0) },
    snapshot: { _ in
        if let after = driverInteger(control["focusTimeoutAfterPosts"]), posted >= after {
            throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=snapshot-timeout")
        }
        return DriverFocusSnapshot(pid: menuOwnerChanged || menuPhase && control["focusAtMenu"] as? Bool == true ? 9 : front,
        processStart: "owner", window: (betweenChunks && control["betweenChunkSnapshot"] as? Bool == true ? "changed-window" : "owner-window") as CFString) },
    belief: { _, _ in
        if active && control["beliefThrows"] as? Bool == true { throw DriverFault("AX_UNAVAILABLE") }
        return active && !gpm5DeliveryRefused && control["beliefTimeout"] as? Bool != true
    }, makeEvent: { state in { _ in
        fputs(state ? "belief:activate\n" : "belief:deactivate\n", stderr)
        active = state
        if state { intervals += 1 }
        if !state && control["focusDuringRestore"] as? Bool == true { front = 42 }
    } },
    now: { time }, pause: { time += $0 }, restore: { previous, _, _ in
        fputs("focus:restore\n", stderr)
        front = previous.pid; return true
    }, frontmost: { DriverFocusSnapshot(pid: front, processStart: "owner", window: nil) },
    personInputSince: { _ in control["personInput"] as? Bool == true || betweenChunks && control["betweenChunkPersonInput"] as? Bool == true }))
let menuValidationAccess = DriverSemanticAccess(attributes: { node, names, request in try node.attributes(names, request: request) },
    isSettable: { _, _, _ in false }, set: { _, _, _, _ in throw DriverFault("ACTION_UNSUPPORTED") },
    actionNames: { node, _ in node.fake?["actions"] as? [String] ?? [] }, secondaryActions: { try $0.secondaryActions($1) },
    perform: { _, _, _ in fatalError("validation sent input") }, parent: { node, _ in
        if menuReads >= 3, control["reparentedAfterAdmission"] as? Bool == true, node.fake?["AXRole"] as? String == "AXMenuItem" { return nil }
        guard let slash = node.path.lastIndex(of: "/") else { return nil }
        return core.maps["7"]?.elements.values.first(where: { $0.node.path == String(node.path[..<slash]) })?.node
    }, children: { node, request in
        if menuReads >= 3, control["submenuAfterAdmission"] as? Bool == true, node.fake?["AXRole"] as? String == "AXMenuItem" {
            return [DriverNode(fake: ["AXRole": "AXMenu"], path: node.path + "/new-submenu")]
        }
        return try node.children(request, limit: 256).0
    }, focused: { _, _ in nil })
let keyboard = DriverKeyboard(layout: { ["s": DriverKeyboardMapping(keyCode: driverInteger(control["sCode"]) ?? 1, modifiers: []),
    "w": DriverKeyboardMapping(keyCode: 13, modifiers: []),
    "z": DriverKeyboardMapping(keyCode: 6, modifiers: []), "Z": DriverKeyboardMapping(keyCode: 6, modifiers: ["shift"]),
    "g": DriverKeyboardMapping(keyCode: 5, modifiers: []),
    "c": DriverKeyboardMapping(keyCode: 8, modifiers: []),
    "x": DriverKeyboardMapping(keyCode: 7, modifiers: []),
    "v": DriverKeyboardMapping(keyCode: 9, modifiers: []),
    "d": DriverKeyboardMapping(keyCode: 2, modifiers: []),
    "k": DriverKeyboardMapping(keyCode: 40, modifiers: []),
    "q": DriverKeyboardMapping(keyCode: 12, modifiers: []), "Q": DriverKeyboardMapping(keyCode: 12, modifiers: ["shift"])] },
    makeEvent: { spec in { _ in
        posted += 1
        if spec.type == "keyDown" { keyDownSeen = true; if control["clipboardAfterKey"] as? Bool == true { fixtureClipboardCount += 1 } }
        fputs("key:\(spec.type):\(spec.keyCode)\n", stderr)
        // Cmd+W closes the leased document at keyDown. No AX fields are invented.
        if spec.type == "keyDown", spec.keyCode == 13, control["closeWindowAfterKey"] as? Bool == true {
            fixtureWindows.removeAllObjects()
            if control["recycleProcessAtClose"] as? Bool == true, var app = fixtureApps.firstObject as? DriverObject {
                app["processStart"] = "replacement"; fixtureApps[0] = app
            }
        }
        if posted == driverInteger(control["stallPost"]) { time += 0.401 }
    } },
    pause: { time += (control["paceMs"] as? Double ?? 0) / 1000 }, focus: focus, beforeInput: { _, _ in
        if intervals > 0 && !active {
            betweenChunks = true
            if control["betweenChunkIdentity"] as? Bool == true, var window = fixtureWindows[0] as? DriverObject {
                window["pid"] = 99; fixtureWindows[0] = window
            }
            secureBetween = control["betweenChunkPreflight"] as? Bool == true
            if let failure = control["betweenChunkFailure"] as? String { throw DriverFault(failure) }
        }
        if keyDownSeen && control["takeoverAfterKeyDown"] as? Bool == true { throw DriverFault("PERSON_TOOK_OVER") }
        if menuPhase && control["takeoverAtMenu"] as? Bool == true { throw DriverFault("PERSON_TOOK_OVER") }
    })
keyboard.register(in: runtime, fault: {
    var error = DriverFault($0.code, unhealthy: $0.unhealthy); error.disposition = $0.json; return error
})
runtime.register(method: "getAXState") { request, core in
    let result = try core.readTree(request.params, request: request)
    if var map = core.maps["7"] {
        if control["changedTree"] as? Bool == true { map.text = "different pre-chord tree" }
        if control["partialTree"] as? Bool == true { map.truncated = true }
        core.maps["7"] = map
    }
    return result
}
runtime.register(method: "settle") { _, _ in
    menuPhase = true
    if control["menuIdentity"] as? Bool == true, var window = fixtureWindows[0] as? DriverObject { window["pid"] = 99; fixtureWindows[0] = window }
    var result: DriverObject = ["settled": control["settled"] as? Bool ?? true, "reason": control["reason"] as? String ?? "quiet"]
    for key in ["personTookOver", "focusChanged"] {
        if let value = control[key] as? Bool { result[key] = value }
    }
    return result
}
runtime.serve()
