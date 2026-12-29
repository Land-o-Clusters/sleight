var gpmi3Walks = 0
var gpmi3Slow = false
func gpmi3SlowValidity(_ code: SecStaticCode, _ flags: SecCSFlags, _ requirement: SecRequirement?) -> OSStatus {
    if gpmi3Slow { Thread.sleep(forTimeInterval: 0.4) }
    return SecStaticCodeCheckValidity(code, flags, requirement)
}
func gpmi3IdentityMain() {
    do {
        let args = CommandLine.arguments, url = URL(fileURLWithPath: CommandLine.arguments[2])
        if args[1] == "tamper" { identityTamperSelftest(); return }
        if args[1] == "cache" {
            var checks = [Int]()
            for _ in 0..<3 { _ = try DriverAppIdentity.disk(url); checks.append(DriverAppIdentity.staticCheckCount) }
            FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: ["walks": gpmi3Walks, "checks": checks])); return
        }
        if args[1] == "root" {
            _ = try DriverAppIdentity.disk(url)
            let walks = gpmi3Walks
            var info = stat(); guard lstat(url.path, &info) == 0 else { _exit(2) }
            guard chmod(url.path, info.st_mode ^ 0o010) == 0 else { _exit(2) }
            defer { _ = chmod(url.path, info.st_mode) }
            _ = try DriverAppIdentity.disk(url)
            FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: ["rechecked": gpmi3Walks > walks])); return
        }
        if args[1] == "signer" {
            let identity = try DriverAppIdentity.disk(url)
            var code: SecStaticCode?, info: CFDictionary?
            guard SecStaticCodeCreateWithPath(url as CFURL, [], &code) == errSecSuccess, let code = code,
                  SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
                  let fields = info as? DriverObject else { _exit(2) }
            var result = ["same": DriverAppIdentity.runningSignerMatches(code, fields, identity)]
            for (name, key, value) in [("authority", "signingAuthority", "apple"),
                                        ("team", "teamIdentifier", "OTHERTEAM1"),
                                        ("identifier", "codeIdentifier", "org.test.Other")] {
                var changed = identity.object as! [String: String]; changed[key] = value
                result[name] = DriverAppIdentity.runningSignerMatches(code, fields, try DriverAppIdentity(changed))
            }
            FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result)); return
        }
        gpmi3Slow = true
        var refused = false, code = "", busyRefused = false
        let began = ProcessInfo.processInfo.systemUptime
        do { _ = try DriverAppIdentity.disk(url) }
        catch let error as DriverFault { refused = true; code = error.code }
        let ms = (ProcessInfo.processInfo.systemUptime - began) * 1000
        do { _ = try DriverAppIdentity.disk(url) } catch let fault as DriverFault { busyRefused = fault.code == "IDENTITY_UNVERIFIED" && !fault.unhealthy }
        Thread.sleep(forTimeInterval: 0.5)
        gpmi3Slow = false
        let checks = DriverAppIdentity.staticCheckCount
        _ = try DriverAppIdentity.disk(url)
        let result: DriverObject = ["refused": refused, "code": code, "milliseconds": ms,
            "busyRefused": busyRefused, "lateRechecked": DriverAppIdentity.staticCheckCount > checks]
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result))
    } catch { FileHandle.standardError.write(Data(String(describing: error).utf8)); _exit(1) }
}
