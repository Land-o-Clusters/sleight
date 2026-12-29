var fixture = try DriverJSON.decode(Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
let window = (fixture["windows"] as! [DriverObject])[0]
let fixtureWindows = NSMutableArray(array: [window])
fixture["windows"] = fixtureWindows
let mode = (fixture["control"] as? DriverObject)?["mode"] as? String ?? "normal"
let pid = Int32(driverInteger(window["pid"])!), windowID = window["windowId"] as! String
let core = DriverCore(fixture: fixture)
var focused: String? = mode == "responder-read-focus" ? "window" : mode.hasPrefix("absent-focus") ? nil : "other-window", front: Int32 = mode.hasSuffix("frontmost") ? pid : 1, mainCalls = 0, raiseCalls = 0, activations = 0
// Fixture-only observation of the injected raise, not an AX attribute.
var raised = false
var selectionTime = 0.0
var events = [DriverObject]()
let access = DriverTextAccess(application: { _ in "app" as CFString },
    isElement: { CFGetTypeID($0) == CFStringGetTypeID() }, pid: { _ in pid }, copy: { raw, name, _ in
        let node = raw as! String
        if name == kAXFocusedUIElementAttribute {
            // Unknown focus and inaccessible ancestry are injected OS replies.
            // They are absent from the saved read, not claimed as recordings.
            if mainCalls == 0 { throw DriverFault("AX_UNAVAILABLE") }
            return "field" as CFString
        }
        if mainCalls == 0 {
            if mode == "read-number", name == "AXWindowNumber" { throw DriverFault("AX_UNAVAILABLE") }
            if mode == "read-role", name == kAXRoleAttribute { throw DriverFault("AX_UNAVAILABLE") }
            if mode == "read-subrole", name == kAXSubroleAttribute { throw DriverFault("AX_UNAVAILABLE") }
            if mode == "read-focus", name == kAXFocusedWindowAttribute { throw DriverFault("AX_UNAVAILABLE") }
            if mode == "read-sheets", name == "AXSheets" { throw DriverFault("AX_UNAVAILABLE") }
        }
        if name == kAXSubroleAttribute, node == "window" { return (mode == "nonstandard" ? "AXDialog" : "AXStandardWindow") as CFString }
        if name == kAXFocusedWindowAttribute { return focused.map { $0 as CFString } }
        if name == kAXRoleAttribute { return (node == "window" ? "AXWindow" : node == "field" ? "AXTextField" : node == "toolbar" ? "AXToolbar" : "AXGroup") as CFString }
        if name == kAXSubroleAttribute, node == "field", mode == "secure", mainCalls > 0 { return "AXSecureTextField" as CFString }
        if name == kAXEnabledAttribute { return kCFBooleanTrue }
        if name == kAXIdentifierAttribute, node == "field" { return "WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD" as CFString }
        if name == kAXParentAttribute {
            if node == "other-window" { return nil }
            return (mode == "wrong-responder" && mainCalls > 0 ? "other-window" : node == "field" ? "group" : node == "group" ? "toolbar" : "window") as CFString
        }
        if name == "AXSheets" { return (mode == "new-sheet" && mainCalls > 0 ? ["sheet"] : []) as CFArray }
        if name == "AXWindowNumber", mode == "number-changed", mainCalls > 0 { return NSNumber(value: 8) }
        // These recordings expose no AXWindowNumber. Window identity is the
        // inventory's pid, bounds and AX identifier, never an invented number.
        return nil
    })
func sample(_ pid: Int32, _ id: String, _ budget: Double, _ root: CFTypeRef?, _ identity: DriverKeyboardTarget?) throws -> DriverKeyboardTarget {
    try DriverKeyboardTarget.sample(pid, windowID: id, budget: budget, root: "window" as CFString, access: access, identity: identity)
}
// gcell1 review round 1 (Astra 1): the input ticket probe's full window check finds a dialog.
if mode == "probe-dialog" { core.probeForceDialog = true }
core.keyboardTargetSnapshot = { pid, id, budget, _ in try DriverKeyboardTarget.baseline(pid, windowID: id, budget: budget, root: "window" as CFString, access: access) }
let focus = DriverFocusBelief(providers: DriverFocusProviders(heldModifiers: { 0 },
    snapshot: { _ in DriverFocusSnapshot(pid: front, processStart: "owner", window: nil) }, belief: { _, _ in false },
    makeEvent: { _ in { _ in activations += 1 } }, now: { ProcessInfo.processInfo.systemUptime }, pause: { _ in },
    restore: { _, _, _ in false }, frontmost: { DriverFocusSnapshot(pid: front, processStart: "owner", window: nil) }, personInputSince: { _ in false }))
let keys = DriverKeyboard(layout: { [:] }, makeEvent: { event in { target in
    var row = event.json; row["pid"] = Int(target); events.append(row)
} }, pause: {}, focus: focus, targetSnapshot: mode == "no-sampler" ? nil : sample, beforeInput: { _, _ in })
let runtime = DriverRuntime(core: core, nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!)
runtime.register(method: "ping") { _, _ in ["protocol": driverProtocol, "apiVersion": driverAPIVersion, "build": driverBuild, "platform": "darwin", "methods": runtime.methods] }
runtime.register(method: "resolveApp") { request, core in try core.inventory.resolve(request.params["selector"]!, launch: false, request: request) }
runtime.register(method: "verifyWindowIdentity") { request, core in ["window": try core.boundWindow(request.params, request: request).window] }
runtime.register(method: "rendererRestore") { request, _ in
    let options = (request.params["args"] as! [DriverObject])[0]
    return ["restored": true, "token": (options["lease"] as! DriverObject)["token"]!]
}
runtime.registerSettleAndPerson()
runtime.register(method: "settle") { _, _ in ["settled": true, "reason": "quiet"] }
runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
runtime.register(method: "fixtureState") { _, _ in ["events": events, "front": Int(front), "mainCalls": mainCalls, "raiseCalls": raiseCalls, "raised": raised, "activations": activations] }
keys.register(in: runtime, fault: { failure in var fault = DriverFault(failure.code); fault.disposition = failure.json; return fault })
var writtenValues = [String: Any]()
var recordedNodes = [String: DriverNode]()
func remember(_ node: DriverObject, path: String) {
    recordedNodes[path] = DriverNode(fake: node, path: path)
    for (index, child) in (node["children"] as? [DriverObject] ?? []).enumerated() { remember(child, path: path + "/\(index)") }
}
remember((fixture["trees"] as! DriverObject)[windowID] as! DriverObject, path: windowID)
let semanticAccess = DriverSemanticAccess(attributes: { node, names, request in
    var result = try node.attributes(names, request: request, strict: true)
    if names.contains(kAXValueAttribute), let value = writtenValues[node.path] { result[kAXValueAttribute] = value }
    return result
}, isSettable: { node, _, _ in node.fake?["settable"] as? Bool == true }, set: { node, _, value, _ in
    writtenValues[node.path] = value
}, actionNames: { _, _ in [] }, secondaryActions: { _, _ in [] }, perform: { _, _, _ in fatalError("unexpected action") },
parent: { node, _ in
    guard let slash = node.path.lastIndex(of: "/") else { return nil }
    return recordedNodes[String(node.path[..<slash])]
}, children: { node, request in try node.children(request, limit: 256).0 }, focused: { _, _ in nil })
let semantic = DriverSemantic(access: semanticAccess, beforeInput: { _, _ in })
runtime.registerRuntimeInputs(keyboard: keys, semantic: semantic)
runtime.serve()
