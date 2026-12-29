// The gate's proof of a completed launch, against a scripted app: facts arrive at the times the script names. No app, no desktop.
let identity = try DriverAppIdentity(["bundleId": "org.test.Editor", "path": "/fixture/Editor.app",
    "executablePath": "/fixture/Editor.app/Contents/MacOS/Editor", "codeIdentifier": "org.test.Editor",
    "teamIdentifier": "FIXTURE123", "cdHash": String(repeating: "a", count: 40)])
let core = DriverCore(fixture: ["apps": [], "windows": []])
var rows = DriverObject()
func run(_ name: String, pid: Double = 0, start: Double = 0, bundle: Double = 0, as id: String = "org.test.Editor",
         ended: Double = .infinity, error: Error? = nil, app: Bool = true, budgetMs: Int = 5000) throws {
    let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": "n", "id": 1, "method": "resolveApp",
        "params": [:], "deadline": Int(Date().timeIntervalSince1970 * 1000) + budgetMs], nonce: "n", previous: 0)
    let began = ProcessInfo.processInfo.systemUptime
    ScriptedLaunch.now = { (ProcessInfo.processInfo.systemUptime - began) * 1000 }
    ScriptedLaunch.pidAt = pid; ScriptedLaunch.startAt = start; ScriptedLaunch.bundleAt = bundle
    ScriptedLaunch.bundle = id; ScriptedLaunch.endedAt = ended
    let result = DriverLaunchResult(); result.set(app ? ScriptedLaunch() : nil, error)
    scriptedTrace = nil; ScriptedLaunch.looks = 0
    var row: DriverObject
    do {
        let process = try core.proveGateWorkspaceCompletion(result, identity: identity, request: request)
        row = ["pid": process.map { Int($0.pid) } ?? 0, "start": process?.start ?? ""]
    } catch let fault as DriverFault { row = ["code": fault.code] }
    row["ms"] = ScriptedLaunch.now(); row["looks"] = ScriptedLaunch.looks
    if let trace = scriptedTrace { row["trace"] = trace }
    rows[name] = row
}
try run("ready")
try run("late pid", pid: 60)
try run("late start", start: 60)
try run("late bundle", bundle: 60)
try run("late all", pid: 20, start: 40, bundle: 60)
try run("another app", as: "org.test.Other")
try run("another app, late", bundle: 60, as: "org.test.Other")
try run("another app, no start time", start: .infinity, as: "org.test.Other")
try run("never", bundle: .infinity, budgetMs: 500)
try run("quit", bundle: .infinity, ended: 40)
try run("refused by macOS", error: NSError(domain: "fixture", code: 7))
try run("no app", app: false)
print(String(decoding: try JSONSerialization.data(withJSONObject: rows), as: UTF8.self))
