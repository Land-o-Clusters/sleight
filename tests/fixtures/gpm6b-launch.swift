// Pure providers only. This entry point creates no NSApplication or window.
func launchSelftest() {
    var rows: [DriverObject] = []
    func record(_ name: String, _ ok: Bool) { rows.append(["name": name, "ok": ok]) }
    let identity = try! DriverAppIdentity(["bundleId": "org.test.Editor", "path": "/fixture/Editor.app",
        "executablePath": "/fixture/Editor.app/Contents/MacOS/Editor", "codeIdentifier": "org.test.Editor",
        "teamIdentifier": "FIXTURE123", "cdHash": String(repeating: "a", count: 40)])
    let focus = DriverFocusSnapshot(pid: 800, processStart: "1.1", window: "window-one" as NSString)
    let person = DriverCore(fixture: [:]).person
    func request(_ params: DriverObject = [:]) -> DriverRequest {
        try! DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": "test", "id": 1,
            "method": "typeText", "params": params, "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000], nonce: "test", previous: 0)
    }
    let identityRefusals = ["replaced", "elsewhere", "bundle", "signer", "cdhash", "executable"]
    for scenario in ["quiet", "replaced", "elsewhere", "bundle", "signer", "cdhash", "executable", "self-activation", "window", "space-return", "target-switch-return", "pid-reuse", "late-activation", "unavailable"] {
        var opened = 0, samples = 0, posts = 0, late = false, diskReads = 0
        let providers = DriverAppLaunchProviders(disk: { _ in
            diskReads += 1
            var fields = identity.object
            if scenario == "replaced" { fields["cdHash"] = String(repeating: "b", count: 40) }
            return try DriverAppIdentity(fields)
        }, running: { _, _ in
            var fields = identity.object
            if scenario == "elsewhere" { fields["path"] = "/elsewhere/Editor.app"; fields["executablePath"] = "/elsewhere/Editor.app/Contents/MacOS/Editor" }
            if scenario == "bundle" { fields["bundleId"] = "org.test.Other" }
            if scenario == "signer" { fields["teamIdentifier"] = "OTHERTEAM1" }
            if scenario == "cdhash" { fields["cdHash"] = String(repeating: "b", count: 40) }
            if scenario == "executable" { fields["executablePath"] = "/fixture/Editor.app/Contents/MacOS/Other" }
            return try DriverAppIdentity(fields)
        }, snapshot: { _ in
            samples += 1
            if scenario == "unavailable" { throw DriverFault("KEY_FOCUS_UNAVAILABLE") }
            return DriverLaunchSnapshot(focus: DriverFocusSnapshot(
                pid: opened > 0 && (scenario == "self-activation" || late) ? 50 : focus.pid, processStart: focus.processStart,
                window: opened > 0 && scenario == "window" ? "window-two" as NSString : focus.window),
                revision: opened > 0 && scenario == "space-return" ? 2 : 0,
                activations: opened > 0 && scenario == "target-switch-return" ? [50: 1] : [:])
        }, start: { _ in scenario == "pid-reuse" && samples > 1 ? "2.2" : "1.1" },
        launchApp: { url, _ in opened += 1; record("exact path " + scenario, url.path == identity.path); return (50, nil) })
        let service = DriverAppLaunch(providers)
        do {
            _ = try service.launch(identity, request: request())
            late = scenario == "late-activation"
            let input = request()
            input.startGatePersonHistory(person.startRequestHistory(parentToken: nil))
            input.launchAdmission = { try service.check(input) }
            try input.admitInput(); posts += 1
            // D157 strip (strip1a): the launch focus guard is gone, so a launch that moved focus, changed Space or
            // reused a pid no longer blocks input. Only a launch whose identity does not match the approved app refuses.
            record(scenario, !identityRefusals.contains(scenario) && opened == 1 && posts == 1 && diskReads == 1)
        } catch {
            record(scenario, identityRefusals.contains(scenario) && posts == 0 && (scenario != "replaced" || opened == 0))
        }
    }
    // The two merged parameters must compose: background transport stays the
    // default, and its launch callback must still refuse before the body.
    do {
        var activations = 0, posts = 0, checks = 0, clock = 0.0
        let providers = DriverFocusProviders(heldModifiers: { 0 },
            snapshot: { _ in focus }, belief: { _, _ in false },
            makeEvent: { _ in { _ in activations += 1 } }, now: { clock }, pause: { clock += $0 },
            restore: { _, _, _ in false }, frontmost: { focus }, personInputSince: { _ in false })
        let belief = DriverFocusBelief(providers: providers, trace: { _ in })
        do {
            _ = try belief.run(pid: 50, check: {}, identity: {}, remaining: { 5 },
                body: { _, _ in posts += 1; return [:] })
            record("merged background default", activations == 0 && posts == 1)
        } catch { record("merged background default", false) }
        posts = 0
        do {
            _ = try belief.run(pid: 50, check: {}, identity: {}, launchCheck: {
                checks += 1; throw DriverLaunchObserver.focusFault()
            }, remaining: { 5 }, body: { _, _ in posts += 1; return [:] })
            record("merged background launch guard", false)
        } catch { record("merged background launch guard", checks > 0 && activations == 0 && posts == 0) }
    }
    // The launch guard owns restoration after late activation. The keyboard
    // belief cleanup must not make a second attempt after that guard latches.
    for launchRestored in [true, false] {
        var front = focus, believed = false, restores = 0, launchRestores = 0, posts = 0, clock = 0.0
        let providers = DriverFocusProviders(heldModifiers: { 0 },
            snapshot: { _ in front }, belief: { _, _ in believed },
            makeEvent: { active in { _ in
                believed = active
                if active { front = DriverFocusSnapshot(pid: 50, processStart: "2.2", window: nil) }
            } }, now: { clock }, pause: { clock += $0 },
            restore: { _, _, _ in restores += 1; return true }, frontmost: { front }, personInputSince: { _ in false })
        let belief = DriverFocusBelief(providers: providers, trace: { _ in })
        do {
            _ = try belief.run(pid: 50, background: false, check: {}, identity: {}, launchCheck: {
                if front.pid == 50 {
                    if launchRestores == 0 { launchRestores += 1; if launchRestored { front = focus } }
                    throw DriverLaunchObserver.focusFault(restored: launchRestored)
                }
            }, remaining: { 5 }, body: { _, _ in posts += 1; return [:] })
            record("self-activation in keyboard belief refused", false)
        } catch let error as DriverFocusFault {
            // strip1a removed the guard between activation and the body, so the body runs once before the final launch
            // check refuses. Production's launchCheck (request.launchAdmission, DriverAppLaunch.check) now checks only
            // the process identity, so a launch focus fault like this one no longer occurs there (D157).
            record("self-activation in keyboard belief refused", error.focusChanged && error.focusRestored == launchRestored)
        } catch { record("self-activation in keyboard belief refused", false) }
        record("launch guard restores once and keyboard cleanup never repeats it", launchRestores == 1 && restores == 0 && front.pid == (launchRestored ? focus.pid : 50))
    }
    // Approval scope changes only at the trusted turn boundary.
    var bad = false
    let scoped = DriverAppLaunch(DriverAppLaunchProviders(disk: { _ in identity }, running: { _, _ in identity },
        snapshot: { _ in DriverLaunchSnapshot(focus: focus, revision: 0, activations: bad ? [50: 1] : [:]) }, start: { _ in "1.1" }, launchApp: { _, _ in (50, nil) }))
    try! scoped.beginScope(String(repeating: "a", count: 32)); _ = try! scoped.launch(identity, request: request())
    bad = true
    // strip1a deleted the launch activation guard, so a later activation no longer refuses within the scope.
    try! scoped.beginScope(String(repeating: "a", count: 32))
    try! scoped.beginScope(String(repeating: "b", count: 32))
    do { try scoped.check(request()); record("new turn clears guard", true) } catch { record("new turn clears guard", false) }
    // Exercise the production per-process cache with fixture validators.
    do {
        var start = "1.1", full = 0, dynamic = 0
        let validation = DriverRunningValidation(start: { _ in start }, inspect: { _, identity, validateBundle in
            dynamic += 1; if validateBundle { full += 1 }; return identity
        })
        let first = ProcessInfo.processInfo.systemUptime
        _ = try validation.running(50, identity)
        let firstMs = (ProcessInfo.processInfo.systemUptime - first) * 1000
        let began = ProcessInfo.processInfo.systemUptime
        for _ in 0..<1000 { _ = try validation.running(50, identity) }
        let cachedMs = (ProcessInfo.processInfo.systemUptime - began) * 1000 / 1000
        record("one full validation for 1001 guards", full == 1 && dynamic == 1001)
        rows.append(["name": "validation fixture cost", "ok": true, "firstMs": firstMs, "cachedMeanMs": cachedMs, "guards": 1001])
        start = "2.2"; _ = try validation.running(50, identity)
        record("process start invalidates signature cache", full == 2 && dynamic == 1002)
    } catch { record("validation cache fixture", false) }
    let bytes = try! JSONSerialization.data(withJSONObject: rows, options: [.sortedKeys])
    FileHandle.standardOutput.write(bytes); _exit(rows.allSatisfy { $0["ok"] as? Bool == true } ? 0 : 1)
}

func identitySelftest() {
    do {
        let identity = try DriverAppIdentity.disk(URL(fileURLWithPath: CommandLine.arguments[2]))
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: identity.object)); _exit(0)
    } catch let error as DriverFault {
        FileHandle.standardOutput.write(Data(error.code.utf8)); _exit(1)
    } catch { _exit(2) }
}

func identityCacheSelftest() {
    do {
        let url = URL(fileURLWithPath: CommandLine.arguments[2])
        var times = [Double](), checks = [Int](), identity: DriverAppIdentity?
        for _ in 0..<3 {
            let began = ProcessInfo.processInfo.systemUptime
            identity = try DriverAppIdentity.disk(url)
            times.append((ProcessInfo.processInfo.systemUptime - began) * 1000)
            checks.append(DriverAppIdentity.staticCheckCount)
        }
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject:
            ["identity": identity!.object, "milliseconds": times, "checks": checks])); _exit(0)
    } catch let error as DriverFault {
        FileHandle.standardOutput.write(Data(error.code.utf8)); _exit(1)
    } catch { _exit(2) }
}

func identityTamperSelftest() {
    do {
        let url = URL(fileURLWithPath: CommandLine.arguments[2])
        _ = try DriverAppIdentity.disk(url)
        let target = url.appendingPathComponent("Contents/Helpers/Nested.app/Contents/Info.plist")
        let bytes = try Data(contentsOf: target)
        defer { try? bytes.write(to: target) }
        var before = stat(), after = stat()
        guard lstat(target.path, &before) == 0 else { _exit(2) }
        let changed = Data(String(data: bytes, encoding: .utf8)!
            .replacingOccurrences(of: "org.test.Nested", with: "org.test.Poison").utf8)
        guard changed != bytes, changed.count == bytes.count else { _exit(2) }
        try changed.write(to: target)
        var times = [before.st_atimespec, before.st_mtimespec]
        guard utimensat(AT_FDCWD, target.path, &times, 0) == 0,
              lstat(target.path, &after) == 0 else { _exit(2) }
        let checks = DriverAppIdentity.staticCheckCount
        var refused = false
        do { _ = try DriverAppIdentity.disk(url) } catch { refused = true }
        try bytes.write(to: target)
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject:
            ["refused": refused, "rechecked": DriverAppIdentity.staticCheckCount > checks,
             "sameSize": before.st_size == after.st_size, "sameInode": before.st_ino == after.st_ino,
             "mtimePreserved": before.st_mtimespec.tv_sec == after.st_mtimespec.tv_sec &&
                 before.st_mtimespec.tv_nsec == after.st_mtimespec.tv_nsec])); _exit(0)
    } catch { _exit(2) }
}

@objc final class FileReferenceSink: NSObject {
    var reference: NSURL?
    var inactive = false
    @objc(openApplicationAtURL:configuration:completionHandler:)
    func accept(_ url: NSURL, configuration: NSWorkspace.OpenConfiguration,
                completion: @escaping (NSRunningApplication?, NSError?) -> Void) {
        reference = url; inactive = !configuration.activates && !configuration.addsToRecentItems
        completion(nil, nil)
    }
}
func fileIdentitySelftest() {
    do {
        let path = CommandLine.arguments[2]
        let approved = try DriverAppIdentity.disk(URL(fileURLWithPath: path))
        let reference = try approved.launchURL()
        let sink = FileReferenceSink(), config = NSWorkspace.OpenConfiguration()
        config.activates = false; config.addsToRecentItems = false
        let selector = #selector(NSWorkspace.openApplication(at:configuration:completionHandler:))
        let open = unsafeBitCast(sink.method(for: selector)!, to: DriverWorkspaceOpen.self)
        var completions = 0
        open(unsafeBitCast(sink, to: NSWorkspace.self), selector, reference, config) { _, _ in completions += 1 }
        let moved = path + ".retained"
        try FileManager.default.moveItem(atPath: path, toPath: moved)
        try FileManager.default.copyItem(atPath: moved, toPath: path)
        // Reconstruct to avoid Foundation's cached path resolution.
        let resolved = reference.absoluteString.flatMap { NSURL(string: $0)?.filePathURL }
        let followsOriginal = resolved.map { url in
            (try? DriverAppIdentity.files(url.path, moved + "/Contents/MacOS/Fixture")) == approved.fileIdentity
        } ?? false
        var replacementRefused = false
        do { try approved.verifyFiles() } catch { replacementRefused = true }
        let replacement = try DriverAppIdentity.disk(URL(fileURLWithPath: path))
        let result: DriverObject = ["followsOriginal": followsOriginal, "replacementRefused": replacementRefused,
            "sameCodeDifferentFile": replacement.cdHash == approved.cdHash && replacement.fileIdentity != approved.fileIdentity,
            "abiReferencePreserved": sink.reference === reference, "inactiveConfiguration": sink.inactive, "completions": completions]
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result)); _exit(0)
    } catch { FileHandle.standardError.write(Data(String(describing: error).utf8)); _exit(1) }
}
