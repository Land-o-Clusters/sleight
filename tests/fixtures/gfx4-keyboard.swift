// Inert keyboard provider over the recorded tree. Faults and responder changes
// are controlled replies; this never opens an app or posts an OS event.
let gfx4Field = (data["control"] as! DriverObject)["fieldPath"] as! String
let gfx4PID = Int32(driverInteger((data["windows"] as! [DriverObject])[0]["pid"])!)
let gfx4Pending = (data["control"] as! DriverObject)["switchOnSelection"] as? Bool == true
var gfx4Selected = !gfx4Pending, gfx4Selections = 0
var gfx4Events = [DriverObject]()
var gfx4Faults = 0
let gfx4Cache = DriverKeyboardResponderCache()
let gfx4Access = DriverTextAccess(application: { _ in "app" as CFString },
    isElement: { CFGetTypeID($0) == CFStringGetTypeID() }, pid: { _ in gfx4PID }, copy: { raw, name, budget in
        let path = raw as! String
        if path == gfx4Field, name == control["faultAttribute"] as? String {
            let count = driverInteger(control["faultTimes"]) ?? 10000
            if gfx4Faults < count {
                gfx4Faults += 1
                if control["exhaustBudget"] as? Bool == true { Thread.sleep(forTimeInterval: budget + 0.002) }
                throw DriverFault(control["faultCode"] as? String ?? "AX_UNAVAILABLE")
            }
        }
        if name == kAXSelectedTextRangeAttribute, let range = records[path]?[name] as? [Int], range.count == 2 {
            var value = CFRange(location: range[0], length: range[1]); return AXValueCreate(.cfRange, &value)
        }
        if name == kAXFocusedWindowAttribute { return (gfx4Selected ? "7" : "other-window") as CFString }
        if name == kAXFocusedUIElementAttribute { return (control["postResponder"] as? String ?? gfx4Field) as CFString }
        // Pending selection uses GSA1's controlled standard-window subtype
        // reply. The text recording does not claim to expose that attribute.
        if gfx4Pending, path == "7", name == kAXSubroleAttribute { return "AXStandardWindow" as CFString }
        if name == kAXParentAttribute { return parents[path].map { $0 as CFString } }
        // Positive live focus and child handles are controlled AX replies.
        // The recording supplies only the roles and child edges.
        if name == kAXFocusedAttribute { return path == (control["postResponder"] as? String ?? gfx4Field) ? kCFBooleanTrue : kCFBooleanFalse }
        if name == kAXChildrenAttribute {
            return (records[path]?["children"] as? [DriverObject] ?? []).indices.map { path + "/\($0)" } as CFArray
        }
        if name == "AXSheets" { return [] as CFArray }
        let value = records[path]?[name]
        if (value as? DriverObject)?["axError"] != nil { throw DriverFault("AX_UNAVAILABLE") }
        if value is NSNull { return nil }
        return value.map { $0 as CFTypeRef }
    })
core.keyboardAncestorAccess = gfx4Access
core.keyboardTargetSnapshot = { pid, id, budget, _ in
    try DriverKeyboardTarget.baseline(pid, windowID: id, budget: budget, root: "7" as CFString, access: gfx4Access)
}
let gfx4Focus = DriverFocusBelief(providers: DriverFocusProviders(heldModifiers: { 0 },
    snapshot: { _ in DriverFocusSnapshot(pid: 1, processStart: "owner", window: nil) }, belief: { _, _ in false },
    makeEvent: { _ in { _ in fatalError("unexpected activation") } }, now: { ProcessInfo.processInfo.systemUptime }, pause: { _ in },
    restore: { _, _, _ in false }, frontmost: { DriverFocusSnapshot(pid: 1, processStart: "owner", window: nil) }, personInputSince: { _ in false }))
let gfx4Target: ((Int32, String, Double, CFTypeRef?, DriverKeyboardTarget?) throws -> DriverKeyboardTarget)? =
    (data["control"] as! DriverObject)["snapshotOnly"] as? Bool == true ? nil : { pid, id, budget, _, identity in
        try DriverKeyboardTarget.sample(pid, windowID: id, budget: budget, root: "7" as CFString, access: gfx4Access, identity: identity, cache: gfx4Cache)
    }
let gfx4Keys = DriverKeyboard(layout: { ["x": DriverKeyboardMapping(keyCode: 7, modifiers: [])] },
    makeEvent: { event in { _ in
        gfx4Events.append(event.json)
        if event.type == "keyDown", let text = event.unicode, (data["control"] as! DriverObject)["echo"] as? Bool == true {
            let value = (records[gfx4Field]?[kAXValueAttribute] as? String ?? "") + text
            records[gfx4Field]?[kAXValueAttribute] = value
            records[gfx4Field]?[kAXSelectedTextRangeAttribute] = [value.utf16.count, 0]
        }
    } }, pause: {}, focus: gfx4Focus,
    textSnapshot: { pid, id, budget, includeValue, _ in
        try DriverKeyboard.sampleTextSnapshot(pid, id, budget, includeValue, root: "7" as CFString, access: gfx4Access, cache: gfx4Cache)
    }, targetSnapshot: gfx4Target, responderCache: gfx4Cache, beforeInput: { request, core in try core.checkPersonBeforeInput(request) })
gfx4Keys.register(in: runtime, fault: { failure in
    var fault = DriverFault(failure.code); fault.disposition = failure.json; return fault
})
runtime.register(method: "fixturePolicy") { request, _ in
    func policyNode(_ path: String) -> DriverObject {
        var attrs = records[path]!
        attrs.removeValue(forKey: "children")
        if path == "7" { attrs["key"] = "gfx4-root" }
        if let parent = parents[path] { attrs[kAXParentAttribute] = policyNode(parent) }
        return attrs
    }
    var field = policyNode(gfx4Field)
    let mode = control["policyMode"] as? String ?? "plain"
    if mode == "not-reached" { field.removeValue(forKey: kAXParentAttribute) }
    let result = try driverWindowPolicy([:], root: DriverNode(fake: policyNode("7"), path: "7"),
        focused: mode == "absent" ? nil : DriverNode(fake: field, path: gfx4Field), secureInput: false, request: request)
    return result
}
runtime.register(method: "fixtureKeyboardControl") { request, _ in
    gfx4Events = []
    change(gfx4Field, (request.params["args"] as! [DriverObject])[0])
    return [:]
}
// Model the observations within one call: a plain A, typing, another
// responder/window, then A again. These are adversarial focus replies over
// the recorded nodes, not a claim that the recording changed windows.
runtime.register(method: "fixtureMaskSequence") { request, _ in
    let mode = (request.params["args"] as! [String])[0]
    let other = (data["control"] as! DriverObject)["otherField"] as! String
    var window = "7", responder = gfx4Field
    let cache = gfx4Cache
    cache.resetCall()
    let sequenceAccess = DriverTextAccess(application: { _ in "app" as CFString },
        isElement: gfx4Access.isElement, pid: gfx4Access.pid, copy: { raw, name, budget in
            if name == kAXFocusedWindowAttribute { return window as CFString }
            if name == kAXFocusedUIElementAttribute { return responder as CFString }
            if name == kAXParentAttribute, let parent = parents[raw as! String] {
                return (parent == "7" ? window : parent) as CFString
            }
            return try gfx4Access.copy((raw as! String == "other-window" ? "7" as CFString : raw), name, budget)
        })
    func sample() throws {
        _ = try DriverKeyboardTarget.sample(gfx4PID, windowID: "7", budget: request.remaining,
            root: window as CFString, access: sequenceAccess, cache: cache)
    }
    if mode == "budget" { try sample(); return ["plain": true] }
    if mode == "direct" {
        _ = try DriverKeyboardTarget.click(gfx4PID, windowID: "7", budget: request.remaining,
            root: "7" as CFString, element: gfx4Field as CFString, access: sequenceAccess)
        return ["plain": true]
    }
    records[gfx4Field]?[kAXValueAttribute] = "plain"
    records[other]?[kAXValueAttribute] = "plain"
    try sample()
    cache.typed = true
    if mode == "responder" { responder = other; try sample(); responder = gfx4Field }
    if mode == "window" { window = "other-window"; try sample(); window = "7" }
    if mode == "new-node" { responder = other }
    records[responder]?[kAXValueAttribute] = "••••"
    try sample()
    return ["plain": true]
}
runtime.register(method: "fixtureKeyboardState") { _, _ in ["events": gfx4Events, "selections": gfx4Selections, "faults": gfx4Faults] }
runtime.register(method: "fixtureTextSnapshot") { request, _ in
    _ = try DriverKeyboard.sampleTextSnapshot(gfx4PID, "7", request.remaining, control["includeValue"] as? Bool == true, root: "7" as CFString, access: gfx4Access)
    return ["plain": true]
}
