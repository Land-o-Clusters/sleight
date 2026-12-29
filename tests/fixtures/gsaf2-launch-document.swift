// gsaf2 (D45): DriverAppLaunch with a document. Pure providers only; nothing is launched or opened.
// argv: --selftest-document <dir>, where <dir> holds note.txt, run.sh, exec.txt (mode 755), a folder sub/, and the
// sleight settings copy settings/note.txt the test made under its own temporary Library path.
func gsaf2DocumentSelftest(_ dir: String) {
    var rows: [DriverObject] = []
    func record(_ name: String, _ ok: Bool, _ detail: String = "") { rows.append(["name": name, "ok": ok, "detail": detail]) }
    let identity = try! DriverAppIdentity(["bundleId": "org.test.Editor", "path": "/fixture/Editor.app",
        "executablePath": "/fixture/Editor.app/Contents/MacOS/Editor", "codeIdentifier": "org.test.Editor",
        "teamIdentifier": "FIXTURE123", "cdHash": String(repeating: "a", count: 40)])
    func request() -> DriverRequest {
        try! DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": "test", "id": 1,
            "method": "resolveApp", "params": [:], "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000], nonce: "test", previous: 0)
    }
    func service(activates: Bool = false, provider: Bool = true,
                 _ calls: @escaping (String) -> Void) -> DriverAppLaunch {
        var opened = false
        var providers = DriverAppLaunchProviders(disk: { _ in identity }, running: { _, _ in identity }, snapshot: { _ in
            DriverLaunchSnapshot(focus: DriverFocusSnapshot(pid: opened && activates ? 50 : 800, processStart: opened && activates ? "1.1" : "9.9",
                window: "window-one" as NSString), revision: 0)
        }, start: { _ in "1.1" }, launchApp: { approved, _ in opened = true; calls("app " + approved.path); return (50, nil) })
        if provider {
            providers.openDocument = { approved, document, _ in opened = true; calls("document " + approved.path + " " + document.path); return 50 }
        }
        return DriverAppLaunch(providers)
    }
    // The launch with open_file's document goes to the document provider, once, with the approved identity.
    var calls: [String] = []
    do {
        let pid = try service { calls.append($0) }.launch(identity, document: URL(fileURLWithPath: dir + "/note.txt"), request: request())
        record("document launch", pid == 50 && calls == ["document /fixture/Editor.app " + dir + "/note.txt"], calls.joined(separator: "|"))
    } catch { record("document launch", false, "\(error)") }
    // Without a document the ordinary launch is unchanged.
    calls = []
    do {
        _ = try service { calls.append($0) }.launch(identity, request: request())
        record("app launch", calls == ["app /fixture/Editor.app"], calls.joined(separator: "|"))
    } catch { record("app launch", false, "\(error)") }
    // Documents the open_file tool refuses are refused before any launch.
    for (name, path) in [("script", dir + "/run.sh"), ("executable", dir + "/exec.txt"), ("folder", dir + "/sub"),
                         ("missing", dir + "/none.txt"), ("settings", dir + "/Library/Application Support/sleight/note.txt")] {
        calls = []
        do {
            _ = try service { calls.append($0) }.launch(identity, document: URL(fileURLWithPath: path), request: request())
            record("refused " + name, false, calls.joined(separator: "|"))
        } catch let fault as DriverFault { record("refused " + name, fault.code == "INVALID_PARAMS" && calls.isEmpty, fault.code) }
        catch { record("refused " + name, false, "\(error)") }
    }
    // An app that runs what it opens is refused with any document.
    calls = []
    let terminal = try! DriverAppIdentity(["bundleId": "com.apple.Terminal", "path": "/fixture/Editor.app",
        "executablePath": "/fixture/Editor.app/Contents/MacOS/Editor", "codeIdentifier": "com.apple.Terminal",
        "teamIdentifier": "FIXTURE123", "cdHash": String(repeating: "a", count: 40)])
    do {
        _ = try service { calls.append($0) }.launch(terminal, document: URL(fileURLWithPath: dir + "/note.txt"), request: request())
        record("refused launcher app", false, calls.joined(separator: "|"))
    } catch let fault as DriverFault { record("refused launcher app", fault.code == "INVALID_PARAMS" && calls.isEmpty, fault.code) }
    catch { record("refused launcher app", false, "\(error)") }
    // No document provider: nothing opens.
    calls = []
    do {
        _ = try service(provider: false) { calls.append($0) }.launch(identity, document: URL(fileURLWithPath: dir + "/note.txt"), request: request())
        record("no provider refused", false, calls.joined(separator: "|"))
    } catch let fault as DriverFault { record("no provider refused", fault.code == "LAUNCH_FAILED" && calls.isEmpty, fault.code) }
    catch { record("no provider refused", false, "\(error)") }
    print(String(data: try! JSONSerialization.data(withJSONObject: rows), encoding: .utf8)!)
}
