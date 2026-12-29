// App-specific diagnostic only. Runtime menu input keeps its ordinary registrar.
// This entry never registers capture, renders UI, or opens a document.
if CommandLine.arguments.dropFirst() == ["--dump"] {
    print("{\"screenCapture\":false,\"treeFields\":[\"role\",\"label\"]}")
    fflush(stdout)
    _exit(0)
}
guard CommandLine.arguments.count == 1,
      let nonce = ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"], nonce.count == 64 else { _exit(64) }
let core = DriverCore(), runtime = DriverRuntime(core: core, nonce: nonce)
var originalWindows = [DriverNode]()
runtime.register(method: "ping") { _, _ in
    ["protocol": driverProtocol, "apiVersion": driverAPIVersion, "build": driverBuild, "platform": "darwin", "methods": runtime.methods]
}
runtime.register(method: "resolveApp") { request, core in
    try core.inventory.resolve(request.params["selector"]!, launch: false, request: request)
}
runtime.register(method: "verifyWindowIdentity") { request, core in
    ["window": try core.boundWindow(request.params, request: request).window]
}
runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
runtime.register(method: "tableProbeWindows") { request, core in
    try request.keys(["windowId", "processStart", "baseline"])
    let bound = try core.boundWindow(request.params, request: request)
    guard bound.window["bundleId"] as? String == "com.apple.TextEdit",
          let pid = driverInteger(bound.window["pid"]), let start = bound.window["processStart"] as? String else {
        throw DriverFault("IDENTITY_CHANGED")
    }
    try core.inventory.checkProcess(Int32(pid), start: start)
    let app = DriverNode(AXUIElementCreateApplication(Int32(pid)))
    let attrs = try app.attributes([kAXWindowsAttribute], request: request, strict: true)
    guard let windows = attrs[kAXWindowsAttribute] as? [AXUIElement] else { throw DriverFault("AX_UNAVAILABLE") }
    let nodes = windows.map { DriverNode($0) }
    let windowRows: [DriverObject] = try nodes.map { node in
        let row = try node.attributes([kAXRoleAttribute, kAXTitleAttribute], request: request, strict: true)
        return ["role": row[kAXRoleAttribute] as? String ?? "", "label": row[kAXTitleAttribute] as? String ?? ""]
    }
    if driverBoolean(request.params["baseline"]) == true {
        originalWindows = nodes; return ["windows": windowRows, "windowCount": nodes.count]
    }
    let fresh = nodes.filter { node in !originalWindows.contains { $0.same(node) } }
    var count = 0
    func tree(_ node: DriverNode, depth: Int) throws -> DriverObject {
        try request.check()
        guard count < 1000, depth <= 20, node.pid() == Int32(pid) else { throw DriverFault("AX_UNAVAILABLE") }
        count += 1
        let role = try node.attributes([kAXRoleAttribute], request: request, strict: true)[kAXRoleAttribute] as? String ?? ""
        // Never fetch text values or traverse a document text container.
        if ["AXTextArea", "AXWebArea", "AXLayoutArea", "AXSecureTextField"].contains(role) { return ["role": role, "label": ""] }
        let labels = try node.attributes([kAXTitleAttribute, kAXDescriptionAttribute], request: request, strict: true)
        let label = [labels[kAXTitleAttribute], labels[kAXDescriptionAttribute]].compactMap { $0 as? String }.first { !$0.isEmpty } ?? ""
        let (children, truncated) = try node.children(request, limit: 1000 - count)
        guard !truncated else { throw DriverFault("AX_UNAVAILABLE") }
        return ["role": role, "label": label, "children": try children.map { try tree($0, depth: depth + 1) }]
    }
    var trees = [DriverObject]()
    for node in fresh {
        // A second document is not a Table panel and must not be traversed.
        let doc = try node.attributes([kAXDocumentAttribute], request: request)[kAXDocumentAttribute] as? String ?? ""
        guard doc.isEmpty else { throw DriverFault("ACTION_UNSUPPORTED") }
        trees.append(try tree(node, depth: 0))
    }
    try core.inventory.checkProcess(Int32(pid), start: start)
    return ["windows": windowRows, "windowCount": nodes.count, "newWindows": fresh.count, "trees": trees]
}
runtime.registerSettleAndPerson()
runtime.registerRuntimeInputs()
DispatchQueue.global().async { runtime.serve() }
RunLoop.main.run()
