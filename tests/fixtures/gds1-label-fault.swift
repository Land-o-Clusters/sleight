// Inert providers only. These transport controls do not describe a live window.
let config = try! DriverJSON.decode(CommandLine.arguments.count > 1
    ? Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])) : Data(readLine()!.utf8))
let nonce = String(repeating: "a", count: 64)
func gdsRequest(_ method: String = "setValue", _ params: DriverObject = [:]) throws -> DriverRequest {
    try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": 1,
        "method": method, "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 30000], nonce: nonce, previous: 0)
}
var output: DriverObject = [:], reads = [String](), sends = [String](), pauses = 0
let mode = config["mode"] as? String ?? "semantic"
DriverRefusalDiagnostics.begin(1, mode == "keyboard" ? "typeText" : "setValue")
do {
    if mode == "batch" {
        let node = config["live"] as? Bool == true ? DriverNode(AXUIElementCreateApplication(1)) :
            DriverNode(fake: config["field"] as! DriverObject, path: "field")
        output["attributes"] = try node.attributes(config["names"] as! [String], request: gdsRequest(), strict: true,
            optionalErrors: Set(config["optional"] as? [String] ?? []))
    } else if mode == "keyboard" {
        let field = config["field"] as! DriverObject
        let root = "root" as CFString, target = "field" as CFString
        let copy: (CFTypeRef, String) throws -> CFTypeRef? = { node, name in
            if !CFEqual(node, target) {
                if name == kAXFocusedUIElementAttribute { return target }
                if name == kAXRoleAttribute { return "AXWindow" as CFString }
                if name == "AXWindowNumber" { return NSNumber(value: 7) }
                return nil
            }
            reads.append(name)
            if name == kAXParentAttribute { return root }
            if name == kAXEnabledAttribute { return kCFBooleanTrue }
            if name == kAXValueAttribute { return "plain" as CFString }
            if let raw = (field[name] as? DriverObject)?["axError"] as? Int {
                if [-25205, -25212].contains(raw) { return nil }
                var fault = DriverFault("AX_UNAVAILABLE"); fault.axError = Int32(raw); throw fault
            }
            return field[name].map { $0 as CFTypeRef }
        }
        // D157 (strip2 F5): the keyboard target reads no names, so namesOnly has nothing left to read.
        if config["namesOnly"] as? Bool == true {
            _ = target
        } else {
            let access = DriverTextAccess(application: { _ in root }, isElement: { _ in true }, pid: { _ in 42 },
                copy: { node, name, _ in try copy(node, name) })
            _ = try DriverKeyboard.sampleTextSnapshot(42, "7", 1, false, root: root, access: access)
        }
        sends.append("typeText")
    } else if mode == "sampler" {
        let root = DriverNode(fake: ["key": "root", "AXRole": "AXWindow"], path: "root")
        var field = config["field"] as! DriverObject
        field["AXParent"] = root.fake!
        if let sample = driverFocusedSecureField(root: root, focused: DriverNode(fake: field, path: "field"), request: try gdsRequest()) {
            output["secure"] = sample.secure as Any? ?? NSNull(); output["role"] = sample.role
        } else { output["unavailable"] = true }
    } else if mode == "caught" {
        do { throw DriverFault("AX_UNAVAILABLE") } catch {}
    } else {
        let fixture = config["fixture"] as! DriverObject
        let core = DriverCore(fixture: fixture)
        var nodes = [String: DriverNode](), records = [String: DriverObject](), parents = [String: DriverNode]()
        func collect(_ node: DriverNode, _ parent: DriverNode? = nil) {
            nodes[node.path] = node; records[node.path] = node.fake!
            parents[node.path] = parent
            for (i, child) in (node.fake!["children"] as? [DriverObject] ?? []).enumerated() {
                collect(DriverNode(fake: child, path: node.path + "/\(i)"), node)
            }
        }
        collect(DriverNode(fake: (fixture["trees"] as! DriverObject)["7"] as! DriverObject, path: "7"))
        let binding: DriverObject = ["windowId": "7", "processStart": "start"]
        let tree = try core.readTree(binding, request: gdsRequest("getAXState", binding))
        if let patch = config["actionField"] as? DriverObject { records["7/0/0"]!.merge(patch) { _, new in new } }
        if let patch = config["actionParent"] as? DriverObject { records["7/0"]!.merge(patch) { _, new in new } }
        var access = DriverSemanticAccess.system
        access.attributes = { node, names, request in
            reads.append(names.joined(separator: ","))
            return try DriverSemanticAccess.system.attributes(DriverNode(fake: records[node.path]!, path: node.path), names, request)
        }
        access.parent = { node, request in
            _ = try DriverNode(fake: records[node.path]!, path: node.path).attributes([kAXParentAttribute], request: request, strict: true)
            return parents[node.path]
        }
        access.fixtureWrite = { node, name, value, _ in sends.append(name); records[node.path]![name] = value }
        access.isSettable = { _, _, _ in true }
        access.focused = { _, _ in nodes["7/0/0"] }
        let semantic = DriverSemantic(access: access, beforeInput: { _, _ in }, pause: { _ in pauses += 1 })
        func coordinateCheck(_ request: DriverRequest) throws {
            func linked(_ path: String) -> DriverObject {
                var raw = records[path]!; raw["pid"] = 42
                if let parent = parents[path] { raw[kAXParentAttribute] = linked(parent.path) }
                return raw
            }
            let hit = DriverNode(fake: linked("7/0/0"), path: "7/0/0")
            let geometry = DriverPointerGeometry(bounds: CGRect(x: 0, y: 0, width: 100, height: 100), pixelWidth: 100, pixelHeight: 100)
            let context = try DriverPointer.context(request: request, core: core, geometry: geometry, checkPerson: {}, hitTest: { _ in hit })
            try context.checkCoordinate?(CGPoint(x: 10, y: 10), {})
        }
        if mode == "rpc" {
            let runtime = DriverRuntime(core: core, nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!, clipboardCount: { 0 })
            for method in config["coreMethods"] as! [String] {
                runtime.register(method: method) { request, core in
                    if ["ping", "health"].contains(request.method) {
                        return ["protocol": driverProtocol, "apiVersion": driverAPIVersion, "build": driverBuild, "methods": runtime.methods]
                    }
                    if request.method == "getAXState" { return try core.readTree(request.params, request: request) }
                    throw DriverFault("ACTION_UNSUPPORTED")
                }
            }
            runtime.register(method: "fixtureCoordinateCheck") { incoming, _ in
                let request = DriverRequest(copying: incoming, method: config["method"] as? String ?? "drag", params: incoming.params)
                do { try coordinateCheck(request); return ["coordinateAccepted": true] }
                catch let fault as DriverPointerFault { throw driverInputFault(fault.json, origin: fault.refusalOrigin) }
            }
            semantic.register(in: runtime)
            runtime.serve(); exit(0)
        }
        var params = binding; params["readId"] = tree["readId"]; params["args"] = config["args"]!
        let request = try gdsRequest(config["method"] as! String, params)
        if config["coordinate"] as? Bool == true {
            try coordinateCheck(request)
            output["coordinateAccepted"] = true
        } else if request.method == "click" {
            let context = try DriverPointer.context(request: request, core: core, geometry: nil, checkPerson: {})
            _ = try context.resolveElement(2)
            sends.append("click")
        }
        else {
            request.startGatePersonHistory(core.person.startRequestHistory(parentToken: request.personToken as? String))
            output["result"] = try semantic.handle(request, core: core)
        }
    }
    output["ok"] = true
} catch let fault as DriverPointerFault {
    output["ok"] = false; output["code"] = fault.code; output["message"] = fault.message
} catch let fault as DriverFault {
    output["ok"] = false; output["code"] = fault.code; output["message"] = fault.message
    output["ax"] = fault.axError as Any? ?? NSNull(); output["attribute"] = fault.axAttribute
} catch { output["ok"] = false; output["code"] = "UNEXPECTED" }
DriverRefusalDiagnostics.end()
driverFlushInputDiagnosticsForFixture()
output["reads"] = reads; output["sends"] = sends; output["pauses"] = pauses
print(String(data: try! JSONSerialization.data(withJSONObject: output), encoding: .utf8)!)
