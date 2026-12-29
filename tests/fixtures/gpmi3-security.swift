// This harness is appended only to a privately compiled self-test binary.
// Production never launches a fixture or selects a self-test through its wire.
extension DriverAppIdentity {
    static func gpmi3ResetMeasurements() {
        cacheLock.lock(); stampCache.removeAll(); diskCache.removeAll(); cacheLock.unlock()
    }
}
func gpmi3ProofMain() {
    var stage = "start"
    var phaseStart = ProcessInfo.processInfo.systemUptime
    do {
        let args = CommandLine.arguments
        if args[1] == "measure" {
            let url = URL(fileURLWithPath: args[2])
            var walks = [Double](), checks = [Double](), statuses = [Int32]()
            for index in 0..<3 {
                var began = ProcessInfo.processInfo.systemUptime
                stage = "stamp \(index + 1)"; phaseStart = began
                _ = try DriverAppIdentity.bundleStamp(url)
                walks.append((ProcessInfo.processInfo.systemUptime - began) * 1000)
                FileHandle.standardError.write(Data("stamp ms=\(walks.last!)\n".utf8))
                var code: SecStaticCode?
                guard SecStaticCodeCreateWithPath(url as CFURL, [], &code) == errSecSuccess, let code = code else { throw DriverFault("IDENTITY_UNVERIFIED") }
                began = ProcessInfo.processInfo.systemUptime
                stage = "strict \(index + 1)"; phaseStart = began
                let complete = DispatchSemaphore(value: 0), result = DriverIdentityStatus()
                DispatchQueue.global().async {
                    result.set(SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate | kSecCSCheckAllArchitectures | kSecCSCheckNestedCode), nil))
                    complete.signal()
                }
                complete.wait()
                statuses.append(result.get())
                checks.append((ProcessInfo.processInfo.systemUptime - began) * 1000)
                FileHandle.standardError.write(Data("strict ms=\(checks.last!) status=\(statuses.last!)\n".utf8))
            }
            DriverAppIdentity.gpmi3ResetMeasurements()
            var diskTimes = [Double](), counts = [Int]()
            for index in 0..<3 {
                let began = ProcessInfo.processInfo.systemUptime
                stage = "disk \(index + 1)"; phaseStart = began
                _ = try DriverAppIdentity.disk(url)
                diskTimes.append((ProcessInfo.processInfo.systemUptime - began) * 1000)
                counts.append(DriverAppIdentity.staticCheckCount)
            }
            let value: DriverObject = ["bundle": url.path, "stampMilliseconds": walks, "strictMilliseconds": checks,
                "statuses": statuses, "diskMilliseconds": diskTimes, "fullChecks": counts]
            FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: value)); return
        }
        guard args[1] == "live-proof" else { throw DriverFault("INVALID_PARAMS") }
        let finder = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.finder")
        guard finder.count == 1, let finderURL = finder[0].bundleURL else { throw DriverFault("APP_NOT_FOUND") }
        stage = "Finder disk"
        let expected = try DriverAppIdentity.disk(finderURL)
        stage = "Finder running"
        FileHandle.standardError.write(Data("Finder expected=\(expected.object) appURL=\(finder[0].bundleURL?.path ?? "") executable=\(finder[0].executableURL?.path ?? "")\n".utf8))
        let positive = try DriverAppIdentity.running(finder[0].processIdentifier, expected: expected) == expected
        let appURL = URL(fileURLWithPath: args[2]), replacement = URL(fileURLWithPath: args[3])
        let config = NSWorkspace.OpenConfiguration()
        config.activates = false; config.hides = true; config.addsToRecentItems = false
        var fixture: NSRunningApplication?, launchError: Error?, completed = false
        NSWorkspace.shared.openApplication(at: appURL, configuration: config) { app, error in
            fixture = app; launchError = error; completed = true
        }
        let launchEnd = ProcessInfo.processInfo.systemUptime + 10
        while !completed && ProcessInfo.processInfo.systemUptime < launchEnd { RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.01)) }
        guard completed else {
            FileHandle.standardError.write(Data("fixture launch completion unproved\n".utf8)); _exit(3)
        }
        guard let fixture = fixture else { throw DriverFault("LAUNCH_FAILED") }
        // Cleanup owns exactly the application returned by this launch.
        defer {
            _ = fixture.terminate()
            let end = ProcessInfo.processInfo.systemUptime + 10
            while !fixture.isTerminated && ProcessInfo.processInfo.systemUptime < end { RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.01)) }
            if !fixture.isTerminated { FileHandle.standardError.write(Data("fixture termination unproved\n".utf8)); _exit(3) }
        }
        guard launchError == nil else { throw DriverFault("LAUNCH_FAILED") }
        stage = "fixture disk"
        let original = try DriverAppIdentity.disk(appURL)
        stage = "fixture original running"
        FileHandle.standardError.write(Data("Fixture expected=\(original.object) appURL=\(fixture.bundleURL?.path ?? "") executable=\(fixture.executableURL?.path ?? "")\n".utf8))
        let originalPass = try DriverAppIdentity.running(fixture.processIdentifier, expected: original) == original
        var changedSigner = original.object as! [String: String]
        changedSigner["signingAuthority"] = "apple"
        var signerRefused = false
        do { _ = try DriverAppIdentity.running(fixture.processIdentifier, expected: DriverAppIdentity(changedSigner)) }
        catch { signerRefused = true }
        let executable = URL(fileURLWithPath: original.executablePath)
        let staged = executable.appendingPathExtension("replacement")
        try FileManager.default.copyItem(at: replacement, to: staged)
        guard rename(staged.path, executable.path) == 0 else { throw DriverFault("IDENTITY_CHANGED") }
        let seal = appURL.appendingPathComponent("Contents/_CodeSignature/CodeResources")
        let replacementSeal = replacement.deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("_CodeSignature/CodeResources")
        try Data(contentsOf: replacementSeal).write(to: seal)
        stage = "fixture replacement disk"
        let replaced = try DriverAppIdentity.disk(appURL)
        var replacementPass = false, refusal = ""
        do { replacementPass = try DriverAppIdentity.running(fixture.processIdentifier, expected: replaced) == replaced }
        catch let error as DriverFault { refusal = error.code }
        let result: DriverObject = ["finderPID": finder[0].processIdentifier, "finderPass": positive,
            "fixturePID": fixture.processIdentifier, "originalPass": originalPass,
            "differentHash": original.cdHash != replaced.cdHash, "replacementPass": replacementPass, "refusal": refusal,
            "signerRefused": signerRefused]
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result))
        guard positive, originalPass, signerRefused, original.cdHash != replaced.cdHash, !replacementPass else { throw DriverFault("IDENTITY_UNVERIFIED") }
    } catch { FileHandle.standardError.write(Data("stage=\(stage) ms=\((ProcessInfo.processInfo.systemUptime - phaseStart) * 1000) \(error)".utf8)); _exit(1) }
}
