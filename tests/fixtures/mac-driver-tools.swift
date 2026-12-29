// Stdin fixtures only. This entry point never calls driverMain or creates an app.
enum NSPasteboard {
    struct Board { var changeCount: Int { fatalError("real board adapter forbidden") } }
    static var general: Board { Board() }
}
if CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "--wire" {
    var fixture = try DriverJSON.decode(Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2])))
    // Wire fixtures model kernel process evidence from their inventory. Direct
    // local-tool fixtures supply their own sequence to model replacement races.
    var localTools = fixture["localTools"] as? DriverObject ?? [:]
    if localTools["driverIdentities"] == nil { localTools["driverIdentities"] = fixture["windows"] ?? [] }
    fixture["localTools"] = localTools
    var providers = DriverPersonProviders.fixture
    if fixture["witness"] as? Bool == true {
        let witness = DriverInputWitness(providers: DriverWitnessProviders(preflight: { true },
            install: { _ in true }, enabled: { true }, secure: { false }, drain: { true }, now: providers.now))
        providers.witness = witness
        providers.inputSequence = { witness.proof().sequence }
        if fixture["recentTouch"] as? Bool == true {
            var touch: Double?
            providers.pointerOwner = { 42 }
            providers.hidAges = {
                let now = ProcessInfo.processInfo.systemUptime
                if touch == nil { touch = now - 0.05 }
                return [1: now - touch!]
            }
        }
    }
    let wireCore = DriverCore(fixture: fixture, personProviders: providers)
    if fixture["witness"] as? Bool == true { precondition(wireCore.person.hasWitness && wireCore.person.witnessListening) }
    // The list belongs to the same helper. Only the next request sees the replacement.
    if let app = fixture["listedApp"] as? DriverObject {
        let io = DriverLocalIO(DriverRequest(observing: [:]), fixture: ["apps": [app], "spaceInventory": ["apps": [app]]])
        io.witnessListening = wireCore.person.witnessListening
        let result = try wireCore.localTools.run("menubar.js", ["caller": "notifications", "op": "notifications"], io)
        precondition((result["banners"] as? [DriverObject])?.count == 1)
    }
    // gshown1: an observed read walks strictly (fingerprinting), as most live reads do.
    if fixture["observe"] as? Bool == true { wireCore.observeRead = { _ in DriverReadObservation(sample: { 0 }) } }
    let runtime = DriverRuntime(core: wireCore, nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"] ?? String(repeating: "a", count: 64), clipboardCount: { 10 })
    runtime.registerLocalTools(readOnly: false)
    runtime.register(method: "verifyWindowIdentity") { request, core in
        try request.keys(["windowId", "processStart"])
        return ["window": try core.boundWindow(request.params, request: request).window]
    }
    runtime.register(method: "health") { request, core in try request.keys([]); return core.health() }
    // gshown1: a read of the bound window, for the attribute-fault tests.
    runtime.register(method: "getAXState") { request, core in
        try request.keys(["windowId", "processStart"], optional: ["reuseIfUnchanged"])
        return try core.readTree(request.params, request: request)
    }
    // gshown1: the app window census a read carries, for the census tests.
    runtime.register(method: "appWindowCensus") { request, core in
        try request.keys(["windowId", "processStart"], optional: ["args"])
        let walked = ((request.params["args"] as? [Any])?.first as? String).map { DriverNode(fake: ["key": $0], path: request.params["windowId"] as? String ?? "") }
        return ["census": core.appWindowCensus(try core.inventory.bound(request.params), root: walked, request: request) as Any? ?? NSNull()]
    }
    // gshown1 (round 4): the generation a read reports for a given walked root (args[0]: the fixture root's key).
    runtime.register(method: "rootGenerationOf") { request, core in
        try request.keys(["windowId", "processStart", "args"])
        let walked = DriverNode(fake: ["key": (request.params["args"] as? [Any])?.first as? String ?? ""], path: request.params["windowId"] as? String ?? "")
        return ["generation": core.rootGeneration(request.params, root: walked) ?? -1]
    }
    runtime.register(method: "personState") { request, core in
        try request.keys(["windowId", "processStart"])
        return try core.person.state(window: core.inventory.bound(request.params))
    }
    runtime.register(method: "ping") { request, _ in
        try request.keys([])
        return ["protocol": driverProtocol, "apiVersion": driverAPIVersion, "build": driverBuild,
            "platform": "darwin", "healthy": true, "methods": runtime.methods]
    }
    DispatchQueue.global().async { runtime.serve() }
    RunLoop.main.run()
}
let tools = DriverLocalTools()
while let line = readLine() {
    do {
        let row = try DriverJSON.decode(Data(line.utf8))
        let script = row["script"] as! String, args = row["args"] as? DriverObject ?? [:]
        let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": String(repeating: "a", count: 64),
            "id": 1, "method": "localTool", "params": ["args": [script, args]],
            "deadline": Int(Date().timeIntervalSince1970 * 1000 + 30000)], nonce: String(repeating: "a", count: 64), previous: 0)
        // Nonoptional fixture ensures every native provider stays unreachable.
        var io: DriverLocalIO?
        func runRow(_ io: DriverLocalIO) throws -> DriverObject {
            if script == "real-click" {
                try io.realClick(DriverLocalNode(fake: ["pid": io.fixture?["clickPID"] ?? 0, "AXPosition": [100.0, 20.0], "AXSize": [30.0, 10.0]], io: io), args: args); return ["ok": true]
            } else if script == "matching-apps" {
                return ["count": io.matches(args["selector"] as? String ?? "", insensitive: true).count]
            }
            return try tools.run(script, args, io)
        }
        var result: DriverObject
        do {
            // Match the production request startup and preserve the row's inert IO and event recorder.
            let runtime = DriverRuntime(core: DriverCore(fixture: [:]), nonce: String(repeating: "a", count: 64), clipboardCount: { 10 })
            runtime.register(method: "localTool") { request, _ in
                let made = DriverLocalIO(DriverRequest(copying: request, method: request.operation, params: request.params, reserving: 0.25),
                    fixture: row["fixture"] as? DriverObject ?? [:])
                io = made
                return try runRow(made)
            }
            result = try runtime.handle(request)
        } catch {
            // Expose the same script error boundary as registerLocalTools.
            if let error = error as? LocalToolError {
                result = localToolFailure(error)
                if result["accessibility"] as? Bool == false { result.removeValue(forKey: "accessibility") }
            }
            else { result = ["ok": false, "error": (error as? DriverFault)?.message ?? String(describing: error)] }
        }
        let record: DriverObject = ["result": result, "events": io?.events ?? [], "elapsed": io?.elapsed ?? 0]
        print(localJSON(record))
    } catch { print("{\"result\":{\"ok\":false,\"error\":\"invalid fixture\"}}") }
}
