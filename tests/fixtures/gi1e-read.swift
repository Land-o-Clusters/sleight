// gwalk1 (0d5def702), adapted to offer a real reuse proof before the second
// sibling changes. All injected answers are confined to the fixture provider.
final class ReadTrace {
    var scenario = ""
    var currentCompleted = false
    var protectedQueries = 0
    var rootSamples = [String]()
    var closingFrame = false
    var identities = 0
    var effects = 0

    func start(_ name: String) {
        scenario = name
        currentCompleted = false
        protectedQueries = 0
        rootSamples = []
        closingFrame = false
        identities = 0
        effects = 0
    }

    func owner(_ node: DriverObject) -> DriverObject {
        guard currentCompleted, node["key"] as? String == "next", scenario == "foreign" else { return node }
        var changed = node
        changed["pid"] = 43
        return changed
    }

    func attributes(_ node: DriverObject, names: [String], request: DriverRequest) throws -> DriverObject {
        let key = node["key"] as? String
        let content = names.contains { !["AXRole", "AXSubrole", "AXHidden", "AXChildren", "AXPosition", "AXSize"].contains($0) }
        var answer = node
        if key == "root" {
            closingFrame = request.axReceipt.part == "digest" && names.contains("AXRole") && !names.contains("AXHidden")
        }
        if key == "root", closingFrame {
            rootSamples.append(names.joined(separator: ","))
            switch scenario {
            case "role-absent": answer.removeValue(forKey: "AXRole")
            case "role-failed": answer["AXRole"] = ["axError": Int(AXError.cannotComplete.rawValue)]
            case "role-drift": answer["AXRole"] = "AXDialog"
            case "transport": throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable4)
            default: break
            }
        }
        if key == "current", content, !currentCompleted {
            currentCompleted = true
            if scenario == "cancel" { request.cancelInput() }
        }
        guard currentCompleted else { return answer }
        if scenario == "secure", content, key == "next" || key == "protected-descendant" { protectedQueries += 1 }
        guard key == "next" else { return answer }
        switch scenario {
        case "secure": answer["AXSubrole"] = "AXSecureTextField"
        case "sheet": answer["AXRole"] = "AXSheet"
        case "stall": throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable4)
        case "failed": answer["AXChildren"] = ["axError": Int(AXError.cannotComplete.rawValue)]
        case "heading": answer["AXHeadingLevel"] = 3
        default: break
        }
        return answer
    }
}

let trace = ReadTrace()
let bounds: DriverObject = ["x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0]
func row(_ key: String, _ role: String, _ title: String, _ children: [DriverObject] = []) -> DriverObject {
    var node: DriverObject = ["key": key, "pid": 42, "AXRole": role, "AXTitle": title, "frame": bounds]
    if !children.isEmpty { node["children"] = children }
    return node
}
func parent(_ scenario: String, replaced: Bool = false) -> DriverObject {
    let child = row(replaced ? "replacement" : "protected-descendant", "AXTextField", "Protected payload")
    var next = row("next", scenario == "heading" ? "AXHeading" : "AXGroup", "Next sibling", [child])
    if scenario == "incomplete" { next["frame"] = ["x": 0.0] }
    let group = row("group", scenario == "heading" ? "AXWebArea" : "AXGroup", "Group",
                    [row("current", "AXButton", "Current sibling"), next])
    return row("root", "AXWindow", "Trace fixture", [group])
}
let binding: DriverObject = ["windowId": "7", "processStart": "1.2"]
let window: DriverObject = ["windowId": "7", "processStart": "1.2", "pid": 42, "app": "Trace fixture",
    "bundleId": "test.recorded", "title": "Trace fixture", "onScreen": true, "hidden": false, "layer": 0, "bounds": bounds]
func makeRequest(_ params: DriverObject, _ method: String = "getAXState") throws -> DriverRequest {
    let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": "fixture", "id": 1,
        "method": method, "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000],
        nonce: "fixture", previous: 0)
    request.stopCheck = {
        if trace.scenario == "stop" && trace.currentCompleted { throw DriverFault("USER_STOPPED", site: .protocolUserStopped) }
    }
    return request
}
func outcome(_ body: () throws -> DriverObject) throws -> DriverObject {
    do { return try body() }
    catch let fault as DriverFault { return ["fault": fault.code, "site": fault.diagnosticSite] }
}

func read(_ core: DriverCore, _ params: DriverObject) throws -> DriverObject {
    let request = try makeRequest(params)
    let providers = DriverRendererProviders(identity: { trace.identities += 1 }, processIdentity: { trace.identities += 1 },
        read: { _ in nil }, settable: { _ in false }, write: { _, _ in trace.effects += 1 },
        remaining: { 4 }, wait: { _ in trace.effects += 1 })
    var reused = false
    let result = try outcome {
        let reply = try core.readRendererTree(params, request: request, lease: nil, providers: providers)
        reused = reply["reused"] as? Bool == true
        var visible = reply.filter { ["text", "document", "truncated", "incompleteSubtrees", "renderer", "attributeFaults"].contains($0.key) }
        let map = core.maps["7"]!
        visible["rows"] = map.elements.keys.sorted().map { number -> DriverObject in
            let item = map.elements[number]!
            return ["number": number, "key": item.node.fake!["key"]!, "path": item.node.path, "parent": item.parent?.path ?? "",
                    "frame": String(describing: item.frame), "role": item.role, "subrole": item.subrole, "secure": item.secure]
        }
        return visible
    }
    let bytes = try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys])
    return ["canonical": String(decoding: bytes, as: UTF8.self), "reused": reused, "rootSamples": trace.rootSamples,
            "calls": request.axReceipt.object["axCalls"]!, "protected": trace.protectedQueries, "identities": trace.identities,
            "effects": trace.effects, "proof": core.maps["7"]?.reuse != nil]
}

for name in ["stable", "secure", "sheet", "foreign", "stall", "stop", "cancel", "replacement", "failed",
             "incomplete", "heading", "role-absent", "role-failed", "role-drift", "transport", "frame-drift", "frame-failed"] {
    let trees = NSMutableDictionary(dictionary: ["7": parent(name == "heading" ? name : "stable")])
    func core() -> DriverCore {
        let instance = DriverCore(fixture: ["windows": [window], "trees": trees], personProviders: .fixture)
        instance.observeRead = { _ in DriverReadObservation(sample: { 0 }) }
        return instance
    }
    let offered = core()
    var params = binding
    params["reuseIfUnchanged"] = 0
    trace.start("")
    let seed = try read(offered, params)
    let current = parent(name, replaced: name == "replacement")
    trees["7"] = current
    params["reuseIfUnchanged"] = offered.nextRead
    trace.start(name)
    let candidate = try read(offered, params)
    trace.start(name)
    let cold = try read(core(), binding)
    trace.start(name)
    let request = try makeRequest(binding, "settle")
    let settle = try outcome {
        let digest = try DriverSettleTree.read(DriverNode(fake: current, path: "7"), request: request,
            includeScroll: false, watchForSheets: true, actionDeadline: ProcessInfo.processInfo.systemUptime + 1)
        return ["sheet": digest.hasSheet, "complete": digest.complete, "faulted": digest.faulted]
    }
    let record: DriverObject = ["name": name, "seed": seed, "cold": cold, "candidate": candidate, "settle": settle,
        "settleCalls": request.axReceipt.object["axCalls"]!, "settleProtected": trace.protectedQueries]
    print(String(decoding: try JSONSerialization.data(withJSONObject: record), as: UTF8.self))
}
