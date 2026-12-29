// The running check and the second step of an open, against scripted lookups by pid. The process is this test's own. No app, no desktop.
let identity = try DriverAppIdentity(["bundleId": "org.test.Editor", "path": "/fixture/Editor.app",
    "executablePath": "/fixture/Editor.app/Contents/MacOS/Editor", "codeIdentifier": "org.test.Editor",
    "teamIdentifier": "FIXTURE123", "cdHash": String(repeating: "a", count: 40)])
let note = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("openrace2-\(getpid()).txt")
try Data("note".utf8).write(to: note)
var rows = DriverObject()
func run(_ name: String, _ looks: [String], pid: Int32 = getpid(), seconds: Double = 2) {
    func script() { ScriptedApp.script = looks; ScriptedApp.looks = 0 }
    let began = ProcessInfo.processInfo.systemUptime
    script()
    var row: DriverObject
    do {
        _ = try DriverIdentityBudget.within(began + seconds) { try DriverAppIdentity.running(pid, expected: identity) }
        row = ["running": "same"]
    } catch let fault as DriverFault { row = ["running": fault.code] } catch { row = ["running": "\(error)"] }
    row["ms"] = (ProcessInfo.processInfo.systemUptime - began) * 1000; row["looks"] = ScriptedApp.looks
    script()
    do {
        let parameters: DriverObject = ["args": ["open-file-window.js", ["op": "open", "appId": identity.bundleId, "path": note.path,
            "boundProcess": ["pid": Int(pid), "processStart": driverStart(pid) ?? "none"]] as DriverObject] as [Any]]
        let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": "n", "id": 1, "method": "localTool",
            "params": parameters, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 10000], nonce: "n", previous: 0)
        let proof = try DriverCore(fixture: ["apps": [], "windows": []]).prepareGateLaunch(DiskIdentity(identity), document: note, purpose: .openDocument,
            parameters: parameters, request: request, before: ProcessInfo.processInfo.systemUptime + seconds)
        row["second"] = proof?.boundProcess.map { $0.pid == pid } ?? false
    } catch { row["second"] = "\(error)" }
    rows[name] = row
}
run("ready", ["ok"])
run("gone for two looks", ["gone", "gone", "ok"])
run("no bundle ID yet", ["no bundle", "ok"])
run("no bundle path yet", ["no path", "ok"])
run("no program path yet", ["no program", "ok"])
run("reads as ended while it lives", ["ended", "ok"])
run("another bundle ID", ["other bundle", "ok"])
run("another bundle path", ["other path", "ok"])
run("another program path", ["other program", "ok"])
run("gone, then another program path", ["gone", "other program", "ok"])
run("another program path, no bundle ID yet", ["other program, no bundle", "ok"])
run("a process that ended", ["gone"], pid: 99_999_999)
run("never", ["gone"], seconds: 0.2)
try FileManager.default.removeItem(at: note)
print(String(decoding: try JSONSerialization.data(withJSONObject: rows), as: UTF8.self))
