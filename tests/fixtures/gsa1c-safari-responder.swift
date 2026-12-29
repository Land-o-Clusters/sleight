// Tree metadata and parent edges come from the recording named by the JSON.
// Focus relations, latency and failures are injected OS replies, not recordings.
let fixture = try DriverJSON.decode(Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
let window = (fixture["windows"] as! [DriverObject])[0]
let pid = Int32(driverInteger(window["pid"])!), windowID = window["windowId"] as! String
var control = fixture["control"] as? DriverObject ?? [:]
let core = DriverCore(fixture: fixture)
var nodes = [String: DriverObject](), parents = [String: String]()
func remember(_ node: DriverObject, _ path: String) {
    nodes[path] = node
    for (index, child) in (node["children"] as? [DriverObject] ?? []).enumerated() {
        let next = path + "/\(index)"; parents[next] = path; remember(child, next)
    }
}
remember((fixture["trees"] as! DriverObject)[windowID] as! DriverObject, windowID)
let field = nodes.first { $0.value["AXIdentifier"] as? String == "WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD" }!.key
let web = nodes.first { $0.value["AXRole"] as? String == "AXWebArea" }?.key
let heading = nodes.first { $0.value["AXRole"] as? String == "AXHeading" }?.key
var events = [DriverObject](), baseline = false, postBudgets = [Double](), ancestorCapabilities = 0
func mode() -> String { control["mode"] as? String ?? "normal" }
func target() -> String { control["web"] as? Bool == true ? heading! : field }
let access = DriverTextAccess(application: { _ in "app" as CFString }, isElement: { CFGetTypeID($0) == CFStringGetTypeID() }, pid: { raw in
    let node = raw as! String
    return mode() == "ancestry-pid" && node == web ? pid + 1 : pid
}, copy: { raw, name, budget in
    let node = raw as! String
    if !baseline { postBudgets.append(budget) }
    let fail = control["attribute"] as? String
    let requestedNode = control["node"] as? String
    let failureNode = requestedNode == "$web" ? web : requestedNode == "window" ? windowID : requestedNode ?? target()
    if fail == name, node == failureNode { throw DriverFault("AX_UNAVAILABLE", "private provider data") }
    if name == kAXFocusedWindowAttribute {
        if !baseline, mode() == "slow-post" { Thread.sleep(forTimeInterval: 0.11) }
        return windowID as CFString
    }
    if name == kAXFocusedUIElementAttribute {
        if baseline, mode() == "slow-read" { guard budget > 0.06 else { throw DriverFault("AX_UNAVAILABLE") }; Thread.sleep(forTimeInterval: 0.06) }
        if mode() == "focus-missing" { return nil }
        if mode() == "focus-element" { return NSNumber(value: 1) }
        // The controlled native relation names the recorded heading. It does
        // not claim the web area's text-leaf relation names a heading.
        return node == web ? nil : target() as CFString
    }
    if name == kAXFocusedAttribute { return node == target() ? kCFBooleanTrue : kCFBooleanFalse }
    if name == kAXChildrenAttribute {
        return (nodes[node]?["children"] as? [DriverObject] ?? []).indices.map { node + "/\($0)" } as CFArray
    }
    if name == "AXSheets" { return (mode() == "new-sheet" && !baseline ? ["sheet"] : []) as CFArray }
    if node == "sheet", name == kAXRoleAttribute { return "AXSheet" as CFString }
    if name == "AXWindowNumber" { return nil } // No recording exposes it.
    if name == kAXEnabledAttribute { return kCFBooleanTrue }
    if name == kAXSubroleAttribute, node == web, mode() == "secure-marker" { return "AXSecureTextField" as CFString }
    if name == kAXParentAttribute {
        if node == target(), mode() == "ancestry-missing" { return nil }
        if node == target(), mode() == "ancestry-cycle" { return node as CFString }
        if node.hasPrefix("depth-") { return "depth-\((Int(node.dropFirst(6)) ?? 0) + 1)" as CFString }
        if node == target(), mode() == "ancestry-depth" { return "depth-0" as CFString }
        return parents[node].map { $0 as CFString }
    }
    if node.hasPrefix("depth-"), name == kAXRoleAttribute { return "AXGroup" as CFString }
    if name == "AXEditable", node == web { ancestorCapabilities += 1; throw DriverFault("AX_UNAVAILABLE") }
    if name == kAXPositionAttribute {
        var point = CGPoint(x: 0, y: 33); return AXValueCreate(.cgPoint, &point)
    }
    if name == kAXSizeAttribute {
        var size = CGSize(width: 1280, height: 900); return AXValueCreate(.cgSize, &size)
    }
    return nodes[node]?[name] as CFTypeRef?
}, settable: { raw, _, _ in
    if raw as! String == web { ancestorCapabilities += 1; throw DriverFault("AX_UNAVAILABLE") }
    return false
})
core.keyboardAncestorAccess = access
core.keyboardTargetSnapshot = { pid, id, budget, _ in
    baseline = true; defer { baseline = false }
    return try DriverKeyboardTarget.baseline(pid, windowID: id, budget: budget, root: windowID as CFString, access: access)
}
let focus = DriverFocusBelief(providers: DriverFocusProviders(heldModifiers: { 0 },
    snapshot: { _ in DriverFocusSnapshot(pid: 1, processStart: "owner", window: nil) }, belief: { _, _ in false },
    makeEvent: { _ in { _ in fatalError("unexpected activation") } }, now: { ProcessInfo.processInfo.systemUptime }, pause: { _ in },
    restore: { _, _, _ in false }, frontmost: { DriverFocusSnapshot(pid: 1, processStart: "owner", window: nil) }, personInputSince: { _ in false }))
let keys = DriverKeyboard(layout: { [:] }, makeEvent: { event in { target in
    var row = event.json; row["pid"] = Int(target); events.append(row)
} }, pause: {}, focus: focus, targetSnapshot: { pid, id, budget, _, identity in
    try DriverKeyboardTarget.sample(pid, windowID: id, budget: budget, root: windowID as CFString, access: access, identity: identity)
}, beforeInput: { _, _ in })
let runtime = DriverRuntime(core: core, nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!)
runtime.register(method: "ping") { _, _ in ["protocol": driverProtocol, "apiVersion": driverAPIVersion, "build": driverBuild, "platform": "darwin", "methods": runtime.methods] }
runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
runtime.registerSettleAndPerson()
runtime.register(method: "fixtureSecureSnapshot") { _, _ in
    _ = try DriverKeyboardTarget.sample(pid, windowID: windowID, budget: 0.1, root: windowID as CFString, access: access)
    return [:]
}
runtime.register(method: "fixtureState") { _, _ in ["events": events, "postBudgets": postBudgets, "ancestorCapabilities": ancestorCapabilities] }
keys.register(in: runtime, fault: { failure in var fault = DriverFault(failure.code); fault.disposition = failure.json; return fault })
runtime.serve()
