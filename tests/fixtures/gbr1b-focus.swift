// Roles and child edges are recorded. Focus relations, pid failures, secure
// markers and foreign ancestry below are explicit adversarial controls.
let fixture = try DriverJSON.decode(Data(readLine()!.utf8))
let nodes = fixture["nodes"] as! [String: DriverObject]
let root = fixture["root"] as! String, web = fixture["web"] as! String
let field = fixture["field"] as! String, address = fixture["address"] as! String
let runtime = DriverRuntime(core: DriverCore(fixture: [:]), nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!)
runtime.register(method: "fixtureFocus") { request, _ in
    let args = request.params["args"] as! [String]
    let mode = args[0]
    gbr1bMutation = args[1]
    var hasWindowNumber = false, readValue = false
    let access = DriverTextAccess(application: { _ in "app" as CFString },
        isElement: { CFGetTypeID($0) == CFStringGetTypeID() },
        pid: { node in mode == "foreign-pid" && node as! String == field ? 43 : 42 },
        copy: { node, name, _ in
            let path = node as! String
            if name == "AXWindowNumber" { hasWindowNumber = true; return nil }
            if name == kAXValueAttribute { readValue = true; return nil }
            if name == kAXFocusedWindowAttribute { return root as CFString }
            if name == kAXFocusedUIElementAttribute {
                if mode == "native", path == "app" { return address as CFString }
                if mode != "absent", path == web { return field as CFString }
                return nil
            }
            if name == kAXFocusedAttribute { return mode == "not-focused" ? kCFBooleanFalse : kCFBooleanTrue }
            if name == kAXRoleAttribute && path == "foreign-root" { return "AXWindow" as CFString }
            if name == kAXRoleAttribute { return (nodes[path]?["role"] as? String).map { $0 as CFString } }
            if name == kAXSubroleAttribute {
                if mode == "secure", path == web { return "AXSecureTextField" as CFString }
                return (nodes[path]?["subrole"] as? String).map { $0 as CFString }
            }
            if name == kAXParentAttribute {
                if mode == "foreign-root", path == field { return "foreign-root" as CFString }
                return (nodes[path]?["parent"] as? String).map { $0 as CFString }
            }
            if name == kAXChildrenAttribute { return (nodes[path]?["children"] as? [String]).map { $0 as CFArray } }
            if name == "AXSheets" { return [] as CFArray }
            return nil
        })
    defer { driverFlushInputDiagnosticsForFixture() }
    do {
        let target = try DriverKeyboardTarget.sample(42, windowID: "7", budget: 1, root: root as CFString, access: access)
        return ["role": DriverAXComparison.role(target.chain.first?.role),
                "responder": target.responder.map { $0 as! String } ?? "", "readValue": readValue,
                "windowNumberPresent": false, "windowNumberChecked": hasWindowNumber]
    } catch var fault as DriverFault {
        fault.disposition["fixtureReadValue"] = readValue
        throw fault
    }
}
runtime.register(method: "ping") { _, _ in ["protocol": driverProtocol, "apiVersion": driverAPIVersion,
    "build": driverBuild, "platform": "darwin", "methods": runtime.methods] }
var previous = 0
while let line = readLine() {
    let request = try DriverRequest(DriverJSON.decode(Data(line.utf8)), nonce: runtime.nonce, previous: previous)
    previous = request.id
    DriverRefusalDiagnostics.begin(request.id, "pressKey")
    let output: DriverObject
    do { output = runtime.replyEnvelope(request, result: try runtime.handle(request)) }
    catch let fault as DriverFault { output = runtime.replyEnvelope(request, error: fault) }
    catch { output = runtime.replyEnvelope(request, error: DriverFault("DRIVER_INTERNAL")) }
    DriverRefusalDiagnostics.end()
    print(String(data: try JSONSerialization.data(withJSONObject: output), encoding: .utf8)!); fflush(stdout)
}
