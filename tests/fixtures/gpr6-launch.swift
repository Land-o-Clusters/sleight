let nonce = String(repeating: "a", count: 64)
let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": 1,
    "method": "resolveApp", "params": ["processStart": "100.25"], "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000], nonce: nonce, previous: 0)
func replayLaunch(_ scenario: String) throws -> String {
    let identity = try DriverAppIdentity(["bundleId": "org.test.Editor", "path": "/fixture/Editor.app",
        "executablePath": "/fixture/Editor.app/Contents/MacOS/Editor", "codeIdentifier": "org.test.Editor",
        "teamIdentifier": "FIXTURE123", "cdHash": String(repeating: "a", count: 40)])
    var start = "100.25"
    let service = DriverAppLaunch(DriverAppLaunchProviders(disk: { _ in identity }, running: { _, _ in identity },
        snapshot: { _ in fatalError("launch must not read focus") }, start: { _ in start },
        launchApp: { _, _ in (50, "100.25") }))
    if scenario == "stop" { request.stopCheck = { throw DriverFault("USER_STOPPED") } }
    do {
        let pid = try service.launch(identity, request: request)
        if scenario == "reuse" { start = "999.1" }
        try service.checkKeyPost(request)
        return String(pid)
    } catch let fault as DriverFault { return fault.code }
}
print(String(decoding: try JSONEncoder().encode(["normal", "reuse", "stop"].map(replayLaunch)), as: UTF8.self))
