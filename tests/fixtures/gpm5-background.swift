var gpm5GuardPhases: [String: [Double]] = [:]
func gpm5Measure(_ phase: String, _ body: () throws -> Void) rethrows {
    let began = ProcessInfo.processInfo.systemUptime
    defer { gpm5GuardPhases[phase, default: []].append((ProcessInfo.processInfo.systemUptime - began) * 1000) }
    try body()
}
let control = try DriverJSON.decode(ProcessInfo.processInfo.environment["GPM5_BACKGROUND_CLIENT"] == "1"
    ? Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments.last!)) : Data(readLine()!.utf8))
if control["adapter"] as? Bool == true {
    let variant = control["case"] as? String ?? "normal"
    var valueReads = 0, copies = 0, childReads = 0, identityCopies = 0, attempts = 0
    var phaseMs: [String: Double] = [:]
    let access = DriverTextAccess(application: { _ in "app" as CFString },
        isElement: { CFGetTypeID($0) == CFStringGetTypeID() },
        pid: { _ in variant == "foreign" ? 99 : 42 }, copy: { raw, name, _ in
            let node = raw as! String
            copies += 1
            if name == kAXFocusedWindowAttribute { attempts += 1 }
            if [kAXIdentifierAttribute, kAXPositionAttribute, kAXSizeAttribute].contains(name) { identityCopies += 1 }
            let phase = name == "AXSheets" ? "sheets" : [kAXFocusedWindowAttribute, "AXWindowNumber", kAXFocusedUIElementAttribute].contains(name) ? "binding" : "responder"
            let began = ProcessInfo.processInfo.systemUptime
            defer { phaseMs[phase, default: 0] += (ProcessInfo.processInfo.systemUptime - began) * 1000 }
            if name == kAXChildrenAttribute { childReads += 1 }
            if name == kAXSelectedTextAttribute { fatalError("selected content read") }
            if name == kAXValueAttribute { valueReads += 1; return nil }
            if name == kAXFocusedWindowAttribute { return variant == "outside-window" ? nil : "window" as CFString }
            if name == kAXFocusedUIElementAttribute { return variant == "no-responder" || variant == "window-focus" && node == "app" ? nil : (variant == "bound-window" ? "window" : "field") as CFString }
            if name == "AXWindowNumber" { return variant == "window" ? NSNumber(value: 8) : variant == "numbered" ? NSNumber(value: 7) : variant == "malformed" ? "bad" as CFString : nil }
            // Native role variants: Safari NewTabButton and toolbar in the
            // GLR1E2 form recordings, Calculator HistoryView in calculator-tree.txt.
            if name == kAXRoleAttribute { return (["window", "other-window"].contains(node) ? "AXWindow" : node == "sheet" ? "AXSheet" :
                variant == "button" ? "AXButton" : variant == "toolbar" ? "AXToolbar" : variant == "list" ? "AXList" : "AXTextField") as CFString }
            if name == kAXSubroleAttribute { return variant == "secure" && node == "field" ? "AXSecureTextField" as CFString : nil }
            if name == kAXParentAttribute { return variant == "outside-window" && node == "other-window" ? nil : (variant == "outside-window" ? "other-window" : variant == "cycle" ? "field" : "window") as CFString }
            if name == "AXSheets" && ["sheet", "nested-sheet"].contains(variant) { return ["sheet"] as CFArray }
            if name == kAXChildrenAttribute && node == "window" { return (variant == "large" ? Array(repeating: "field", count: 2000) : ["field"]) as CFArray }
            return nil
        })
    var output: DriverObject
    let sampleBegan = ProcessInfo.processInfo.systemUptime
    do {
        let snapshot = try DriverKeyboardTarget.sample(42, windowID: "7", budget: 1, root: variant == "root" ? "other" as CFString : variant == "no-root" ? nil : "window" as CFString, access: access)
        output = ["ok": true, "modals": snapshot.modals.count]
    } catch { output = ["ok": false, "code": (error as? DriverFault)?.code ?? "unexpected", "message": (error as? DriverFault)?.message ?? "unexpected"] }
    output["sampleMs"] = (ProcessInfo.processInfo.systemUptime - sampleBegan) * 1000
    output["valueReads"] = valueReads; output["copies"] = copies; output["childReads"] = childReads; output["phaseMs"] = phaseMs; output["nonIdentityCopies"] = copies - identityCopies; output["attempts"] = attempts
    print(String(data: try JSONSerialization.data(withJSONObject: output), encoding: .utf8)!)
    exit(0)
}
let mode = control["mode"] as? String ?? "none", after = driverInteger(control["after"]) ?? 1
let frame: DriverObject = ["x": 0, "y": 0, "width": 100, "height": 100]
var fixture: DriverObject = ["apps": [["id": "test.fake", "name": "Fixture", "pid": 42, "processStart": "start"]],
    "windows": [["windowId": "7", "pid": 42, "processStart": "start", "app": "Fixture", "title": "Untitled", "bounds": frame,
        "onScreen": true, "layer": 0, "hidden": false]],
    "trees": ["7": ["AXRole": "AXWindow", "AXTitle": "Untitled", "AXMinimized": false, "AXFullScreen": control["fullScreen"] as? Bool ?? false, "frame": frame, "children": []]]]
let fixtureApps = NSMutableArray(array: fixture["apps"] as! [DriverObject])
fixture["apps"] = fixtureApps
if control["truncatedRead"] as? Bool == true {
    var trees = fixture["trees"] as! DriverObject, window = trees["7"] as! DriverObject
    window["children"] = [["AXRole": "AXTextField", "AXTitle": "Fixture", "pid": 42, "frame": frame]]
    trees["7"] = window; fixture["trees"] = trees
}
if control["disabledSave"] as? Bool == true {
    var trees = fixture["trees"] as! DriverObject, window = trees["7"] as! DriverObject
    window["children"] = [["AXRole": "AXMenuBar", "children": [["AXRole": "AXMenuBarItem", "AXTitle": "File", "children": [["AXRole": "AXMenu", "children": [["AXRole": "AXMenuItem", "AXTitle": "Save", "AXEnabled": false]]]]]]]]
    trees["7"] = window; fixture["trees"] = trees
}
let core = DriverCore(fixture: fixture)
var events = [DriverObject](), activations = 0, restores = 0
var time = 0.0, active = false, deactivations = 0
var deliveredRead = false
var largeChildrenReads = 0
var targetSampleMs = [Double]()
var targetFaults = 0
var targetCopies = [[String: Int]]()
func triggered() -> Bool { deliveredRead && (events.count >= after || control["stale"] as? Bool == true) }
func targetSample(_ pid: Int32, _ window: String, _ budget: Double, _ root: CFTypeRef?, _ identity: DriverKeyboardTarget?) throws -> DriverKeyboardTarget {
    let began = ProcessInfo.processInfo.systemUptime
    var copies = [String: Int]()
    defer { targetSampleMs.append((ProcessInfo.processInfo.systemUptime - began) * 1000); targetCopies.append(copies) }
    if mode == "no-baseline" && !deliveredRead { throw DriverFault("AX_UNAVAILABLE") }
    let access = DriverTextAccess(application: { _ in "app" as CFString },
        isElement: { CFGetTypeID($0) == CFStringGetTypeID() }, pid: { _ in 42 }, copy: { raw, name, allowance in
            let node = raw as! String
            copies[name, default: 0] += 1
            let changed = triggered() || active && mode == "belief-target"
            if name == kAXFocusedWindowAttribute {
                if mode == "background-window" { return nil }
                return (active && mode == "belief-window" ? "other-window" : "window") as CFString
            }
            if name == kAXFocusedUIElementAttribute {
                if control["windowFocus"] as? Bool == true && node == "app" { return nil }
                if changed && mode == "word-descendant" { return "page-content" as CFString }
                if changed && ["rebuilt-field", "different-id", "secure-field"].contains(mode) { return "rebuilt" as CFString }
                return (mode == "responder" && changed || active && mode == "belief-target" ? "other" : "field") as CFString
            }
            if name == "AXWindowNumber" { return control["number"] as? NSNumber }
            // TextEdit's First Text View is recorded at gint11c textedit-edit,
            // transcript lines 8 and 15. Its caret moves from 0 to 7 after one
            // character; no AXWindowNumber or child frame was recorded.
            // Word's focused AXSplitGroup ID Document Pane is recorded at
            // gint11c word-memo transcript line 25 and gpause1 word-memo.
            if name == kAXIdentifierAttribute, ["field", "rebuilt"].contains(node), ["caret-update", "word-descendant", "rebuilt-field", "different-id", "secure-field"].contains(mode) {
                if node == "rebuilt" && mode == "different-id" { return "different-field" as CFString }
                return (control["word"] as? Bool == true ? "Document Pane" : "First Text View") as CFString
            }
            // Adversarial capabilities, not facts recorded from Word. Never
            // read AXValue to prove that a role accepts text.
            if name == "AXEditable", node == "page-content" { return control["editable"] as? CFTypeRef }
            if name == kAXRoleAttribute {
                if changed && mode == "target-unavailable" { throw DriverFault("AX_UNAVAILABLE") }
                if changed && mode == "transient-target" && targetFaults == 0 { targetFaults += 1; throw DriverFault("AX_UNAVAILABLE") }
                if node == "rebuilt" && mode == "secure-field" { return "AXSecureTextField" as CFString }
                if mode == "slow-attribute" && allowance < 0.015 { throw DriverFault("AX_UNAVAILABLE") }
                let wordRoles = ["page-content": "AXTextArea", "page-group": "AXGroup", "page-parent": "AXGroup",
                    "page-layout": "AXLayoutArea", "page-scroll": "AXScrollArea", "page-container": "AXGroup",
                    "word-split3": "AXSplitGroup", "word-group2": "AXGroup", "word-split1": "AXSplitGroup", "text-scroll": "AXScrollArea"]
                if node == "page-content", let role = control["descendantRole"] as? String { return role as CFString }
                if node == "page-parent", control["twoFields"] as? Bool == true { return "AXTextField" as CFString }
                if node == "field", let role = control["containerRole"] as? String { return role as CFString }
                return (node == "window" ? "AXWindow" : wordRoles[node] ?? (control["word"] as? Bool == true ? "AXSplitGroup" : "AXTextArea")) as CFString
            }
            if name == kAXParentAttribute {
                let wordParents = ["page-content": "page-group", "page-group": "page-parent", "page-parent": "page-layout",
                    "page-layout": "page-scroll", "page-scroll": "page-container", "page-container": "field",
                    "word-split3": "word-group2", "word-group2": "word-split1"]
                if ["field", "rebuilt"].contains(node) {
                    return (control["word"] as? Bool == true ? "word-split3" : "text-scroll") as CFString
                }
                return (wordParents[node] ?? "window") as CFString
            }
            if name == "AXSheets" { return (mode == "close-sheet" ? (changed ? [] : ["sheet"]) : mode == "new-sheet" && changed ? ["sheet"] : []) as CFArray }
            if name == kAXChildrenAttribute { largeChildrenReads += 1; return Array(repeating: "field", count: 2000) as CFArray }
            return nil
        }, settable: { node, name, _ in
            copies["settable:" + name, default: 0] += 1
            return node as? String == "page-content" && control["settable"] as? Bool == true
        })
    return try DriverKeyboardTarget.sample(pid, windowID: window, budget: budget, root: "window" as CFString, access: access, identity: identity)
}
core.keyboardTargetSnapshot = { try targetSample($0, $1, $2, $3, nil) }
// strip2 F6: the person lets go of the modifier during the guard's pause.
var modifierReleased = false
let focus = DriverFocusBelief(providers: DriverFocusProviders(
    heldModifiers: { mode == "modifier" && triggered() && !modifierReleased ? 0x100000 : 0 },
    snapshot: { _ in DriverFocusSnapshot(pid: (mode == "front" && triggered() || mode == "belief-front" && active) ? 9 : control["foreground"] as? Bool == true ? 42 : 1,
        processStart: "owner", window: (mode == "window" && triggered() ? "other" : "owner") as CFString) },
    belief: { _, _ in mode == "belief-timeout" ? false : mode == "belief-stuck" && deactivations > 0 ? true : active },
    makeEvent: { state in { _ in active = state; if state { activations += 1 } else { deactivations += 1 } } },
    now: { time }, pause: { time += $0; if mode == "modifier" && triggered() { modifierReleased = true } }, restore: { _, _, _ in restores += 1; return true },
    frontmost: { DriverFocusSnapshot(pid: 1, processStart: "owner", window: nil) },
    personInputSince: { _ in (mode == "person" && triggered() || mode == "belief-person" && active) }, targetPersonWatch: control["targetScoped"] as? Bool == true), trace: { _ in })
let keyboard = DriverKeyboard(layout: { ["s": DriverKeyboardMapping(keyCode: 1, modifiers: []), "q": DriverKeyboardMapping(keyCode: 12, modifiers: []), "c": DriverKeyboardMapping(keyCode: 8, modifiers: []), "x": DriverKeyboardMapping(keyCode: 7, modifiers: []), "v": DriverKeyboardMapping(keyCode: 9, modifiers: [])] },
    makeEvent: { spec in { pid in
        var e = spec.json; e["pid"] = Int(pid); events.append(e)
        if control["cleanupFails"] as? Bool == true && spec.type == "keyUp" { throw DriverFault("AX_UNAVAILABLE") }
        if mode == "identity" && triggered(), var app = fixtureApps[0] as? DriverObject { app["processStart"] = "new"; fixtureApps[0] = app }
    } },
    pause: {}, focus: focus,
    targetSnapshot: targetSample, beforeInput: { _, _ in
        if control["targetTouch"] as? Bool == true && triggered() { throw DriverFault("PERSON_TOOK_OVER") }
        if triggered() && mode == "sheet" { throw DriverFault("IDENTITY_CHANGED") }
    })
let nonce = String(repeating: "a", count: 64)
func request(_ id: Int, _ method: String, _ params: DriverObject) throws -> DriverRequest {
    try DriverRequest(["protocol": "sleight.driver/1", "platform": "darwin", "nonce": nonce, "id": id,
        "method": method, "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 30000], nonce: nonce, previous: id - 1)
}
if ProcessInfo.processInfo.environment["GPM5_BACKGROUND_CLIENT"] == "1" {
    let runtime = DriverRuntime(core: core, nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!)
    runtime.register(method: "ping") { _, _ in ["protocol": driverProtocol, "apiVersion": driverAPIVersion, "build": driverBuild, "platform": "darwin", "methods": runtime.methods] }
    keyboard.register(in: runtime, fault: { var f = DriverFault($0.code); f.disposition = $0.json; return f })
    runtime.register(method: "getAXState") { req, core in
        var result = try core.readTree(req.params, request: req)
        result["fixtureKeyboardEvents"] = events
        result["fixtureTargetCopies"] = targetCopies
        result["fixtureActivations"] = activations; result["fixtureDeactivations"] = deactivations
        deliveredRead = true
        return result
    }
    runtime.serve()
    exit(0)
}
var initialParams: DriverObject = ["windowId": "7", "processStart": "start"]
if control["truncatedRead"] as? Bool == true { initialParams["depth"] = 0 }
let initialRead = try core.readTree(initialParams, request: request(1, "getAXState", initialParams))
let readSampleMs = targetSampleMs
deliveredRead = true
if control["stale"] as? Bool == true { _ = try core.readTree(["windowId": "7", "processStart": "start"], request: request(2, "getAXState", ["windowId": "7", "processStart": "start"])) }
if mode == "identity" && after == 0, var app = fixtureApps[0] as? DriverObject { app["processStart"] = "new"; fixtureApps[0] = app }
let text = control["text"] as? String
let params: DriverObject = ["windowId": "7", "processStart": "start", "readId": control["stale"] as? Bool == true ? 2 : 1, "keyboardReadId": 1, "args": [text ?? control["chord"] as? String ?? "cmd+s"]]
let action = try request(2, text == nil ? "pressKey" : "typeText", params)
// This arm isolates the keyboard handler and its fault type from the wire registrar above.
action.startGatePersonHistory(core.person.startRequestHistory(parentToken: nil))
var result: DriverObject
 do {
    result = ["ok": true, "result": try keyboard.handle(action, core: core)]
} catch let fault as DriverKeyboardFault { result = ["ok": false, "error": fault.json] }
result["guardPhases"] = gpm5GuardPhases; result["largeChildrenReads"] = largeChildrenReads
result["targetCopies"] = targetCopies; result["targetSampleMs"] = targetSampleMs
result["readTargetSamples"] = readSampleMs; result["truncatedRead"] = initialRead["truncated"]
result["deactivations"] = deactivations; result["events"] = events; result["activations"] = activations; result["restores"] = restores
print(String(data: try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]), encoding: .utf8)!)
