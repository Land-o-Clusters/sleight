let fixture = try DriverJSON.decode(Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
var person = DriverPersonProviders.fixture
var sequence: UInt64 = 0
person.inputSequence = { sequence }
let core = DriverCore(fixture: fixture, personProviders: person)
if driverBoolean(fixture["pressed"]) == true {
    let window = (fixture["windows"] as! [DriverObject])[0]
    let press = DriverRequest(copying: DriverRequest(observing: window), method: "click", params: window)
    core.inputSent(press, ["delivery": "sent-unverified", "safariPopupPressed": true, "window": window])
    if driverBoolean(fixture["notSent"]) == true { core.inputSent(press, ["delivery": "not-sent"]) }
}
if driverBoolean(fixture["touched"]) == true { sequence += 1 }
var samples = 0
var reads = 0
var bindingSkipped = false
core.keyboardTargetSnapshot = { _, _, _, _ in
    samples += 1
    // The real focus query can outlast the watchdog despite its AX timeout.
    if driverBoolean(fixture["blockFocus"]) == true && reads <= 1 { DispatchSemaphore(value: 0).wait() }
    throw DriverFault("AX_UNAVAILABLE")
}
let runtime = DriverRuntime(core: core, nonce: ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"]!)
runtime.registerSettleAndPerson()
core.liveObserver = { _, signal in DriverReadObservation(sample: { signal.sample().revision }, stop: {}) }
runtime.register(method: "resolveApp") { request, core in
    try core.policyWindows(["windows": fixture["windows"]!], request: request)
}
runtime.register(method: "ping") { _, _ in
    ["protocol": driverProtocol, "apiVersion": driverAPIVersion, "build": driverBuild, "platform": "darwin", "methods": runtime.methods]
}
runtime.register(method: "getAXState") { request, core in
    reads += 1
    if let method = fixture["outer"] as? String {
        // DriverInputRegistrar binds with the outer request, then dispatches a
        // leased getAXState copy that retains the caller's input state.
        var params = request.params
        params["args"] = [["renderer": true]]
        let original = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": runtime.nonce,
            "id": request.id, "method": method, "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000],
            nonce: runtime.nonce, previous: 0)
        let window = (fixture["windows"] as! [DriverObject])[0]
        let policy = try core.windowPolicy(window, root: DriverNode(fake: [:], path: "7"), request: original)
        bindingSkipped = policy["focusedSecureField"] as? String == "unavailable"
        let walk = DriverRequest(copying: original, method: fixture["nested"] as? String ?? "getAXState", params: request.params)
        return try core.readTree(request.params, request: walk)
    }
    return try core.readTree(request.params, request: request)
}
runtime.register(method: "fixtureState") { _, _ in ["samples": samples, "bindingSkipped": bindingSkipped] }
runtime.serve()
