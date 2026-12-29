// Stdin-only formatter harness. No driverMain, AppKit run loop or desktop provider.
let nonce = ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!
let cases = try DriverJSON.decode(Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
let runtime = DriverRuntime(core: DriverCore(fixture: [:]), nonce: nonce)
runtime.register(method: "ping") { _, _ in
    ["protocol": driverProtocol, "apiVersion": driverAPIVersion, "platform": "darwin",
     "build": driverBuild, "methods": runtime.methods]
}
runtime.register(method: "getAXState") { request, _ in
    var fixture = cases[request.params["windowId"] as! String] as! DriverObject
    fixture["session"] = ["kCGSSessionOnConsoleKey": true,
        "kCGSessionLoginDoneKey": true, "CGSSessionScreenIsLocked": false]
    let core = DriverCore(fixture: fixture)
    let params: DriverObject = ["windowId": "7", "processStart": "1.2"]
    return try core.readTree(params, request: DriverRequest(copying: request, method: "getAXState", params: params))
}
runtime.serve()
