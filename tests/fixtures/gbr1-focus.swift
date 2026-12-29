// Recorded role graph, with explicitly injected focus/error controls. Every
// provider is inert; the production sampler has no system AX or input access.
let fixture = try DriverJSON.decode(Data(readLine()!.utf8))
let nodes = fixture["nodes"] as! [String: DriverObject]
let address = fixture["address"] as! String, web = fixture["web"] as! String
let button = nodes.first { $0.value["role"] as? String == "AXButton" }!.key
let runtime = DriverRuntime(core: DriverCore(fixture: [:]), nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!)
runtime.register(method: "fixtureFocus") { request, _ in
    let mode = (request.params["args"] as! [String])[0]
    var copies = 0
    let access = DriverTextAccess(application: { _ in "app" as CFString },
        isElement: { CFGetTypeID($0) == CFStringGetTypeID() }, pid: { _ in 42 },
        copy: { node, name, _ in
            copies += 1
            let path = node as! String
            if name == kAXFocusedWindowAttribute { return "7" as CFString }
            if name == "AXWindowNumber" { return nil } // Not in this recording.
            if name == kAXFocusedUIElementAttribute {
                if mode == "budget" {
                    throw driverKeyboardResponderFault("KEY_FOCUS_UNAVAILABLE", "budget", "target-budget")
                }
                let fail = mode == "app-error" ? "app" : mode == "window-error" ? "7" : mode == "web-error" ? web : ""
                if path == fail || mode == "two-web-error" && path == "second-web" {
                    var fault = DriverFault("AX_UNAVAILABLE"); fault.axError = -25204
                    fault.axAttribute = DriverRefusalDiagnostics.attribute(name); throw fault
                }
                if mode == "native", path == "app" || path == "7" { return address as CFString }
                if mode == "native-button", path == "app" || path == "7" { return button as CFString }
                if ["web-button", "two-web-error"].contains(mode), path == web { return button as CFString }
                return nil
            }
            if name == kAXRoleAttribute && path == "second-web" { return "AXWebArea" as CFString }
            if name == kAXRoleAttribute { return (nodes[path]?["role"] as? String).map { $0 as CFString } }
            if name == kAXSubroleAttribute { return (nodes[path]?["subrole"] as? String).map { $0 as CFString } }
            if name == kAXParentAttribute { return (nodes[path]?["parent"] as? String).map { $0 as CFString } }
            if name == kAXChildrenAttribute && path == "7" && mode == "two-web-error" { return ["second-web", web] as CFArray }
            if name == kAXChildrenAttribute { return (nodes[path]?["children"] as? [String]).map { $0 as CFArray } }
            if name == "AXSheets" { return [] as CFArray }
            return nil
        })
    defer { driverFlushInputDiagnosticsForFixture() }
    let target = try DriverKeyboardTarget.sample(42, windowID: "7", budget: 1, root: "7" as CFString, access: access)
    return ["role": DriverAXComparison.role(target.chain.first?.role), "copies": copies]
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
