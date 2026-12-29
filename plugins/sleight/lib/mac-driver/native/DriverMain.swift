import Foundation

// Each input lane supplies an inert extension method and adds its registrar here
// at integration. No static initializer reaches the desktop.
let driverRegistrars: [(DriverRuntime) -> Void] = [{ $0.registerCapture() }, { $0.registerSettleAndPerson() }, { $0.registerRenderer() },
    { $0.registerRuntimeInputs() }]

func driverMain() {
    let args = Array(CommandLine.arguments.dropFirst())
    // Reserved lines keep the D16 refusal-site coordinates below stable.





    driverRestoreRendererMain()
    var fixture: DriverObject?
    #if SLEIGHT_DRIVER_FIXTURES
    if args.count == 2 && args[0] == "--fixture" {
        guard let data = try? Data(contentsOf: URL(fileURLWithPath: args[1])), data.count <= driverLineLimit,
              let object = try? DriverJSON.decode(data) else { _exit(64) }
        fixture = object
    } else if !args.isEmpty { _exit(64) }
    #else
    if !args.isEmpty { _exit(64) }
    #endif
    guard let nonce = ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"], nonce.count == 64,
          nonce.allSatisfy({ "0123456789abcdef".contains($0) }) else { _exit(64) }
    let core = DriverCore(fixture: fixture), runtime = DriverRuntime(core: core, nonce: nonce)
    // Old records are recovery assets only. Inventory cannot acquire a board.
    let retainedClipboardRecords = fixture == nil ? (try? DriverLegacyClipboardInventory.system.scan()) : nil
    driverSemanticAdapter = DriverSemantic.startup(fixture: fixture)
    runtime.onEOF = { driverSemanticAdapter?.shutdown() }
    runtime.register(method: "ping") { request, _ in
        try request.keys([])
        return ["protocol": driverProtocol, "apiVersion": driverAPIVersion, "build": driverBuild,
                "platform": "darwin", "healthy": true, "methods": runtime.methods, "liveObservation": true, "personStart": true]
    }
    runtime.register(method: "health") { request, core in
        try request.keys([]); var result = core.health(); result["methods"] = runtime.methods
        if let count = retainedClipboardRecords { result["retainedClipboardRecords"] = count }
        return result
    }
    runtime.register(method: "takeLaunchReport") { request, core in
        try request.keys([])
        return ["launches": core.inventory.takeLaunchReport()]
    }
    runtime.register(method: "driverProcessChain") { request, _ in
        try request.keys(["pid"])
        guard let pid = driverInteger(request.params["pid"]), pid > 1, pid <= Int(Int32.max) else {
            throw DriverFault("INVALID_PARAMS", site: .mainInvalidParams)
        }
        let chain = try driverHostProcessChain(Int32(pid), check: { try request.check() })
        let rows: Any = chain.map { chain in chain.map { row -> DriverObject in
            ["pid": Int(row.pid), "ppid": Int(row.ppid), "uid": Int(row.uid), "path": row.path,
             "startBefore": row.startBefore, "startAfter": row.startAfter]
        } } as Any? ?? NSNull()
        return ["chain": rows]
    }
    for method in ["getState", "listApps", "listWindows"] {
        runtime.register(method: method) { request, core in
            try request.keys([])
            var state = core.inventory.state()
            // Only the parent listing checks every app. Keep ordinary inventory reads cheap.
            if method == "getState", let apps = state["apps"] as? [DriverObject] {
                state["apps"] = apps.map { app -> DriverObject in
                    var row = app
                    row["process"] = core.inventory.processFacts(app)
                    return row
                }
            }
            return method == "getState" ? state : method == "listApps" ? ["apps": state["apps"] ?? []] : ["windows": state["windows"] ?? []]
        }
    }
    runtime.register(method: "resolveApp") { request, core in
        try request.keys(["selector"], optional: ["launch", "approvedIdentity", "launchScope", "inspectLaunch", "inspectGrant", "openDocument", "appsOnly"])
        guard request.params["launch"] == nil || driverBoolean(request.params["launch"]) != nil else { throw DriverFault("INVALID_PARAMS", site: .mainInvalidParams2) }
        guard request.params["inspectLaunch"] == nil || driverBoolean(request.params["inspectLaunch"]) != nil else { throw DriverFault("INVALID_PARAMS", site: .mainInvalidParams3) }
        guard request.params["inspectGrant"] == nil || driverBoolean(request.params["inspectGrant"]) != nil else { throw DriverFault("INVALID_PARAMS", site: .mainInvalidParams4) }
        if let raw = request.params["appsOnly"] {
            guard driverBoolean(raw) == true, request.params["selector"] is String,
                  driverBoolean(request.params["launch"]) != true else { throw request.invalidParams("appsOnly") }
        }
        let launch = driverBoolean(request.params["launch"]) ?? false
        if driverBoolean(request.params["inspectGrant"]) == true && (launch || driverBoolean(request.params["inspectLaunch"]) != true) { throw DriverFault("INVALID_PARAMS", site: .mainInvalidParams5) }
        // gsaf2 (D45): an approved launch may carry the one document open_file opens, as open -g -b <app> <file>.
        let document: URL?
        if let raw = request.params["openDocument"] {
            guard launch, request.params["approvedIdentity"] != nil, let path = raw as? String, path.hasPrefix("/"),
                  path.utf8.count <= 4096 else { throw DriverFault("INVALID_PARAMS", site: .mainInvalidParamsOpenDocument) }
            document = URL(fileURLWithPath: path)
        } else { document = nil }
        func resolve() throws -> DriverObject {
            let resolved = try core.inventory.resolve(request.params["selector"]!, launch: launch,
                approvedIdentity: request.params["approvedIdentity"], document: document, request: request)
            // Astra-2 4: resolveApp(launch:false) is a read, and so is a launch
            // request that found the app running. Both observe a prior launch's
            // guard and never restore; only the request whose effect launched may.
            try core.inventory.checkBackgroundLaunch(request, ticketed: launch && request.gatePersonHistory?.effectWasStarted == true)
            var reply = try core.policyWindows(resolved, request: request)
            if request.params["launchScope"] != nil, let app = resolved["app"] as? DriverObject {
                reply["process"] = core.inventory.processFacts(app)
            }
            return reply
        }
        if launch {
            return try core.session.withDesktopRequest { check in
                try request.withSessionCheck(check, resolve)
            }
        }
        return try resolve()
    }
    runtime.register(method: "getApp") { request, core in
        try request.keys(["selector"], optional: ["launch"])
        guard request.params["launch"] == nil || driverBoolean(request.params["launch"]) != nil else { throw DriverFault("INVALID_PARAMS", site: .mainInvalidParams6) }
        let resolved = try core.inventory.resolve(request.params["selector"]!, launch: driverBoolean(request.params["launch"]) ?? true, request: request)
        var selected: DriverBoundWindow?
        let window = try core.inventory.firstWindow(resolved, request: request) { window in
            let binding: DriverObject = ["windowId": window["windowId"]!, "processStart": window["processStart"]!]
            let bound = try core.boundWindow(binding, request: request, known: window)
            let attrs = try bound.root.attributes([kAXRoleAttribute, kAXSubroleAttribute], request: request)
            guard attrs[kAXRoleAttribute] as? String == "AXWindow",
                  ["", "AXStandardWindow"].contains(attrs[kAXSubroleAttribute] as? String ?? "") else { return false }
            selected = bound; return true
        }
        return try core.readDocumentTree(["windowId": window["windowId"]!, "processStart": window["processStart"]!], request: request, known: selected)
    }
    runtime.register(method: "getAXState") { request, core in
        try request.keys(["windowId", "processStart"], optional: ["depth", "budgetMs", "reuseIfUnchanged", "menuRequests", "bindWitness", "incrementalFrom", "menuReadId", "navigationProbeMs", "addressFocusProbe", "arrivalProbe"])
        return try core.readDocumentTree(request.params, request: request)
    }
    runtime.register(method: "verifyWindowIdentity") { request, core in
        try request.keys(["windowId", "processStart"], optional: ["args", "navigationProbeMs", "ownClose", "pages"])
        if let args = request.params["args"] as? [DriverObject], args.count == 1, request.params["navigationProbeMs"] == nil {
            return try core.verifyClosure(request.params, expected: args[0], request: request)
        }
        guard request.params["args"] == nil, request.params["ownClose"] == nil else { throw DriverFault("INVALID_PARAMS", site: .mainInvalidParams7) }
        let bound = try core.boundWindow(request.params, request: request), window = bound.window
        var reply: DriverObject = ["window": window]
        if driverBoolean(request.params["pages"]) == true, let pages = core.pages(bound, request: request) { reply["pages"] = pages }
        if let process = core.inventory.processFacts(window) { reply["process"] = process }
        return reply
    }
    runtime.register(method: "appModals") { request, core in
        try request.keys(["windowId", "processStart"], optional: ["readId", "ownTab", "addressSurface", "openEnvelope"])
        if let raw = request.params["openEnvelope"] {
            guard request.params["ownTab"] == nil, request.params["addressSurface"] == nil, let command = raw as? DriverObject,
                  let phase = command["phase"] as? String else { throw request.invalidParams("params") }
            let keys = Set(command.keys)
            guard command["locationToken"] == nil || command["locationToken"] is String,
                phase == "start" && ["phase", "verb", "field", "url"].allSatisfy(keys.contains) && keys.isSubset(of: ["phase", "verb", "field", "url", "checkoutURL", "locationToken"]) ||
                phase == "publish" && keys.isSubset(of: ["phase", "verb", "token", "landingVeto", "locationToken"]) &&
                    (command["token"] == nil || command["token"] is String) &&
                    (command["landingVeto"] == nil || driverBoolean(command["landingVeto"]) == true) else {
                throw request.invalidParams("params")
            }
            return try DriverGate.openEnvelope(request, core: core, command: command)
        }
        // gtab1 (D40): Glide's own Cmd+T envelope. gsfo1 (D38): Safari's completion list proved against readId.
        if let raw = request.params["ownTab"] {
            guard request.params["readId"] == nil, let witness = raw as? DriverObject else { throw request.invalidParams("params") }
            return try core.ownTabEnvelope(request.params, witness: witness, request: request)
        }
        // gsaf1 (Q6): the favorites-dropdown proof is asked by name, against the read the parent names.
        if let surface = request.params["addressSurface"] {
            guard surface as? String == "favorites", let readID = driverInteger(request.params["readId"]) else { throw request.invalidParams("params") }
            return try core.appModals(request.params, request: request, safariCompletionReadID: readID, safariFavorites: true)
        }
        return try core.appModals(request.params, request: request, safariCompletionReadID: driverInteger(request.params["readId"]))
    }
    runtime.register(method: "resolveElement") { request, core in
        try request.keys(["windowId", "processStart", "readId", "target"])
        let element = try core.resolveElement(request.params, request: request)
        let frame = try element.node.frame(request)
        return ["window": try core.boundWindow(request.params, request: request).window, "readId": request.params["readId"]!,
                "element": ["number": element.number, "role": driverRoleName(element.role),
                            "frame": ["x": frame.minX, "y": frame.minY, "width": frame.width, "height": frame.height]]]
    }
    runtime.install(driverRegistrars)
    DispatchQueue.global().async { runtime.serve() }
    RunLoop.main.run()
}

driverMain()
