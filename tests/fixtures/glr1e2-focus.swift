// Inert AX provider. Recorded text supplies the tree; controls supply focus
// relations and failures that the text-only live transcript did not capture.
runtime.register(method: "fixtureFocus") { request, core in
    let params = (request.params["args"] as! [DriverObject])[0]
    glr1e3Mutation = params["mutation"] as? String ?? "none"
    glr1e3Census = params["nodeCount"] != nil
    defer { glr1e3Census = false }
    var nodes = params["nodes"] as! [String: DriverObject]
    let field = params["field"] as! String, web = params["web"] as! String
    // Controlled faults and focus relations are separate from recorded roles.
    nodes[field]![kAXFocusedAttribute] = params["fieldFocused"]
    if let count = driverInteger(params["nodeCount"]) {
        var children = [web]
        for index in 2..<count {
            let key = "padding-\(index)"
            nodes[key] = [kAXRoleAttribute: "AXButton", kAXParentAttribute: "7", "key": key]
            children.append(key)
        }
        nodes["7"]!["children"] = children
    }
    var links = [String: String]()
    if let count = driverInteger(params["focusLinks"]), count > 0 {
        for index in 0..<count {
            let key = "iframe-\(index)"
            nodes[key] = [kAXRoleAttribute: "AXWebArea", kAXParentAttribute: web, "key": key]
            links[key] = index == count - 1 ? field : "iframe-\(index + 1)"
        }
    }
    if params["twoWebAreas"] as? Bool == true {
        nodes["otherWeb"] = nodes[web]
        nodes["otherField"] = nodes[field]
        nodes["otherField"]![kAXParentAttribute] = "otherWeb"
        var children = nodes["7"]!["children"] as! [String]
        children.append("otherWeb"); nodes["7"]!["children"] = children
    }
    if params["otherWindow"] as? Bool == true {
        nodes["other"] = ["AXRole": "AXWindow", "pid": 42, "key": "other"]
        nodes[field]![kAXParentAttribute] = "other"
    }
    if params["brokenParent"] as? Bool == true { nodes[field]!.removeValue(forKey: kAXParentAttribute) }
    if params["nonText"] as? Bool == true { nodes[field]![kAXRoleAttribute] = "AXButton" }
    if params["secure"] as? String == "role" { nodes[field]![kAXRoleAttribute] = "AXSecureTextField" }
    if params["secure"] as? String == "subrole" { nodes[field]![kAXSubroleAttribute] = "AXSecureTextField" }
    if params["secure"] as? String == "ancestor" { nodes[web]![kAXSubroleAttribute] = "AXSecureTextField" }
    if params["password"] as? Bool == true { nodes[field]![kAXTitleAttribute] = "Password" }
    if params["masked"] as? Bool == true { nodes[field]![kAXValueAttribute] = "••••" }
    if params["unreadable"] as? Bool == true { nodes[field]![kAXRoleAttribute] = ["axError": -25204] }
    // Secure ancestry must refuse before any value can be read.
    if params["secure"] != nil { nodes[field]!["forbidReads"] = [kAXValueAttribute] }
    if let secureNode = params["secureWalkNode"] as? String { nodes[secureNode]![kAXSubroleAttribute] = "AXSecureTextField" }
    if params["reverseChildren"] as? Bool == true { nodes["7"]!["children"] = Array((nodes["7"]!["children"] as! [String]).reversed()) }
    var copies = 0, childReads = 0, events = [DriverObject](), samples = [DriverObject]()
    var phase = "policy", changing = false
    let cache = DriverKeyboardResponderCache()
    func changed() -> Bool { changing && events.contains(where: { $0["type"] as? String == "keyDown" }) }
    let access = DriverTextAccess(application: { _ in "app" as CFString },
        isElement: { CFGetTypeID($0) == CFStringGetTypeID() },
        pid: { raw in
            let key = raw as! String
            return key == params["foreign"] as? String || changed() && params["change"] as? String == "pid" && key == web ? 99 : 42
        },
        copy: { raw, name, _ in
            copies += 1
            let node = raw as! String
            if name == kAXFocusedWindowAttribute { return "7" as CFString }
            if name == kAXFocusedUIElementAttribute {
                if changed(), ["toolbar", "address"].contains(params["change"] as? String ?? ""), node == "7" {
                    return params["changeNode"] as? String as CFTypeRef?
                }
                if let next = links[node] { return next as CFString }
                if node == web, params["focusLinks"] != nil { return "iframe-0" as CFString }
                if node == "otherWeb" { return "otherField" as CFString }
                return (params[node == "app" ? "appFocus" : node == "7" ? "windowFocus" : node == web ? "webFocus" : "none"] as? String).map { $0 as CFString }
            }
            if name == kAXChildrenAttribute {
                childReads += 1
                if params["overflow"] as? Bool == true { return Array(repeating: "overflow", count: 257) as CFArray }
                return (nodes[node]?["children"] as? [String]).map { $0 as CFArray }
            }
            if name == kAXFocusedAttribute, node == field, changed(), params["change"] as? String == "focus" { return kCFBooleanFalse }
            if name == kAXSubroleAttribute, node == web, changed(), params["change"] as? String == "secure" { return "AXSecureTextField" as CFString }
            if name == kAXParentAttribute, node == field, changed(), params["change"] as? String == "parent" { return "otherWindow" as CFString }
            if name == "AXWindowNumber" || name == "AXSheets" { return nil }
            // Single-line values supply mask evidence before posts. Multiline
            // document content stays unread, including during policy sampling.
            if name == kAXValueAttribute, nodes[node]?[kAXRoleAttribute] as? String == "AXTextArea" { throw DriverFault("DRIVER_INTERNAL") }
            return nodes[node]?[name].map { $0 as CFTypeRef }
        })
    func sample(_ pid: Int32, _ window: String, _ budget: Double, _ root: CFTypeRef?) throws -> DriverKeyboardTarget {
        let beforeCopies = copies, beforeChildren = childReads, began = ProcessInfo.processInfo.systemUptime
        defer { samples.append(["phase": phase, "copies": copies - beforeCopies, "childReads": childReads - beforeChildren,
            "ms": (ProcessInfo.processInfo.systemUptime - began) * 1000]) }
        return try DriverKeyboardTarget.sample(pid, windowID: window, budget: budget,
            root: "7" as CFString, access: access, cache: cache)
    }
    var output: DriverObject = [:]
    do {
        let target = try sample(42, "7", 1, nil)
        let name = target.responder! as! String
        func policyNode(_ key: String, depth: Int = 0) -> DriverObject {
            var node = nodes[key] ?? [:]
            if depth < 66, let parent = node[kAXParentAttribute] as? String {
                node[kAXParentAttribute] = policyNode(parent, depth: depth + 1)
            }
            return node
        }
        output = try driverWindowPolicy([:], root: DriverNode(fake: nodes["7"]!, path: "7"),
            focused: DriverNode(fake: policyNode(name), path: name), secureInput: false, request: request)
        output["responder"] = name
    } catch let fault as DriverFault {
        if fault.code == "SECURE_FIELD" { output["focusedSecureField"] = true }
        output["sampleCode"] = fault.code
    }
    output["childReads"] = childReads
    if params["typing"] as? Bool == true || params["chord"] as? String != nil {
        // Exercise the actual keyboard planner and per-post sampler through the
        // real client. AX and the event sink remain inert.
        phase = "read"; cache.reset()
        let oldAccess = core.keyboardAncestorAccess
        core.keyboardAncestorAccess = access
        defer { core.keyboardAncestorAccess = oldAccess }
        core.keyboardTargetSnapshot = sample
        defer { core.keyboardTargetSnapshot = nil }
        let nonce = String(repeating: "b", count: 64)
        func req(_ id: Int, _ method: String, _ args: DriverObject) throws -> DriverRequest {
            try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": id,
                "method": method, "params": args, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 10000], nonce: nonce, previous: id - 1)
        }
        do {
            let binding: DriverObject = ["windowId": "7", "processStart": "1.2"]
            let read = try core.readTree(binding, request: req(1, "getAXState", binding))
            let keyboard = DriverKeyboard(layout: { ["s": DriverKeyboardMapping(keyCode: 1, modifiers: [])] }, makeEvent: { spec in { pid in
                var row = spec.json; row["pid"] = Int(pid); events.append(row)
            } }, pause: {}, targetSnapshot: { pid, window, budget, root, _ in try sample(pid, window, budget, root) }, responderCache: cache, beforeInput: { _, _ in })
            let chord = params["chord"] as? String
            let outputKey = chord == nil ? "typing" : "keyboard"
            var args = binding; args["readId"] = read["readId"]; args["args"] = [chord ?? "abc"]
            phase = "typing"; changing = true
            let input = try req(2, chord == nil ? "typeText" : "pressKey", args)
            input.startGatePersonHistory(core.person.startRequestHistory(parentToken: nil))
            let result = try keyboard.handle(input, core: core)
            output[outputKey] = result.merging(["ok": true]) { _, new in new }
        } catch let fault as DriverKeyboardFault { output[params["chord"] == nil ? "typing" : "keyboard"] = fault.json.merging(["ok": false]) { _, new in new } }
        catch let fault as DriverFault { output[params["chord"] == nil ? "typing" : "keyboard"] = ["ok": false, "code": fault.code] }
    }
    output["copies"] = copies; output["samples"] = samples; output["events"] = events
    return output
}
