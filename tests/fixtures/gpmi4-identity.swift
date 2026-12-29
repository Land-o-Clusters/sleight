var gpmi4Walks = 0
var gpmi4SlowWalk = 0.0
var gpmi4SlowMatch = 0.0
var gpmi4SlowStrict = 0.0
var gpmi4FineName = "apfs"
func gpmi4Validity(_ code: SecStaticCode, _ flags: SecCSFlags, _ requirement: SecRequirement?) -> OSStatus {
    if gpmi4SlowStrict > 0 { Thread.sleep(forTimeInterval: gpmi4SlowStrict) }
    return SecStaticCodeCheckValidity(code, flags, requirement)
}
extension DriverAppIdentity {
    static func gpmi4Reset() { cacheLock.lock(); stampCache.removeAll(); diskCache.removeAll(); cacheLock.unlock() }
    // Record one descendant on another device, as a volume mounted over it would.
    static func gpmi4ForgeDevice(_ url: URL) -> Bool {
        let url = url.standardizedFileURL.resolvingSymlinksInPath()
        cacheLock.lock(); defer { cacheLock.unlock() }
        guard let cached = stampCache[url.path], cached.entries.count > 2 else { return false }
        var entries = cached.entries, info = stat()
        let target = entries[entries.count - 1]
        guard !target.relative.isEmpty, lstat(url.path + "/" + target.relative, &info) == 0 else { return false }
        info.st_dev = info.st_dev &+ 1
        entries[entries.count - 1] = StampEntry(target.relative, info)
        stampCache[url.path] = StampCache(root: cached.root, entries: entries, stamp: cached.stamp, seconds: cached.seconds)
        return true
    }
}
func gpmi4Outcome(_ body: () throws -> Void) -> String {
    do { try body(); return "ok" }
    catch let fault as DriverFault { return fault.code + (fault.unhealthy ? ":unhealthy" : "") }
    catch { return "other" }
}
func gpmi4Timed(_ body: () throws -> Void) -> (String, Double) {
    let began = ProcessInfo.processInfo.systemUptime
    let outcome = gpmi4Outcome(body)
    return (outcome, (ProcessInfo.processInfo.systemUptime - began) * 1000)
}
func gpmi4IdentityMain() {
    let args = CommandLine.arguments, app = URL(fileURLWithPath: args[2]), other = URL(fileURLWithPath: args[3])
    var result: DriverObject = [:]
    func disk(_ url: URL) -> String { gpmi4Outcome { _ = try DriverAppIdentity.disk(url) } }
    let checks = { DriverAppIdentity.staticCheckCount }, records = { DriverAppIdentity.stampRecordCount }
    switch args[1] {
    case "constants":
        result = ["cap": driverMaxBudgetMs, "total": DriverIdentityBudget.total, "margin": DriverIdentityBudget.replyMargin,
                  "launchWait": DriverIdentityBudget.launchWait, "strict": DriverIdentityBudget.strict, "walk": DriverIdentityBudget.walk]
    case "running":
        guard let expected = try? DriverAppIdentity.disk(app) else { _exit(2) }
        func code(_ url: URL) -> SecStaticCode? {
            var value: SecStaticCode?
            return SecStaticCodeCreateWithPath(url as CFURL, [], &value) == errSecSuccess ? value : nil
        }
        var flags = [Int]()
        let same = gpmi4Outcome {
            let measured = try DriverAppIdentity.runningIdentity({ flags.append(Int($0.rawValue)); return code(app) },
                expected: expected, executable: expected.executablePath)
            guard measured == expected else { throw DriverFault("IDENTITY_CHANGED") }
        }
        let liveOther = gpmi4Outcome { _ = try DriverAppIdentity.runningIdentity({ $0.isEmpty ? code(other) : code(app) },
            expected: expected, executable: expected.executablePath) }
        let allOther = gpmi4Outcome { _ = try DriverAppIdentity.runningIdentity({ $0.isEmpty ? code(app) : code(other) },
            expected: expected, executable: expected.executablePath) }
        result = ["same": same, "liveOther": liveOther, "allOther": allOther, "flags": flags,
                  "allArchitectures": Int(kSecCSUseAllArchitectures)]
    case "cap":
        DriverAppIdentity.stampRecordLimit = 1_000_000
        _ = disk(app); let a = records(); DriverAppIdentity.gpmi4Reset()
        _ = disk(other); let b = records(); DriverAppIdentity.gpmi4Reset()
        // One bundle above the limit validates, keeps no records and reuses its verdict.
        DriverAppIdentity.stampRecordLimit = a - 1
        var walks = gpmi4Walks, before = checks()
        let overFirst = disk(app), overSecond = disk(app)
        let over: DriverObject = ["first": overFirst, "second": overSecond, "records": records(),
                                  "walks": gpmi4Walks - walks, "checks": checks() - before]
        DriverAppIdentity.gpmi4Reset()
        // Two bundles that do not fit together: the second evicts the first.
        DriverAppIdentity.stampRecordLimit = a + b - 1
        _ = disk(app); let afterA = records()
        _ = disk(other); let afterB = records()
        walks = gpmi4Walks; before = checks()
        let again = disk(app)
        result = ["a": a, "b": b, "limit": a + b - 1, "over": over, "afterA": afterA, "afterB": afterB, "again": again,
                  "rewalks": gpmi4Walks - walks, "rechecks": checks() - before, "afterAgain": records()]
    case "walk":
        DriverIdentityBudget.walk = 0.05; gpmi4SlowWalk = 0.02
        let before = checks()
        let (slow, ms) = gpmi4Timed { _ = try DriverAppIdentity.disk(app) }
        let slowChecks = checks() - before
        DriverIdentityBudget.walk = 0.3; gpmi4SlowWalk = 0
        let warm = disk(app)
        gpmi4SlowMatch = 0.05
        let walks = gpmi4Walks, cachedBefore = checks()
        let cached = disk(app)
        result = ["slow": slow, "milliseconds": ms, "slowChecks": slowChecks, "warm": warm, "cached": cached,
                  "fallbackWalks": gpmi4Walks - walks, "cachedChecks": checks() - cachedBefore]
    case "entries":
        DriverAppIdentity.walkEntryLimit = 3
        let before = checks()
        result = ["outcome": disk(app), "checks": checks() - before]
    case "device":
        let first = disk(app)
        let forged = DriverAppIdentity.gpmi4ForgeDevice(app)
        var walks = gpmi4Walks; let before = checks()
        let second = disk(app)
        let rewalks = gpmi4Walks - walks
        walks = gpmi4Walks
        let third = disk(app)
        result = ["first": first, "forged": forged, "second": second, "rewalks": rewalks,
                  "checks": checks() - before, "thirdWalks": gpmi4Walks - walks, "third": third]
    case "entry-change":
        let first = disk(app)
        let extra = app.appendingPathComponent("Contents/Helpers/gpmi4-extra")
        var walks = gpmi4Walks, before = checks()
        guard FileManager.default.createFile(atPath: extra.path, contents: Data("x".utf8)) else { _exit(2) }
        let added = disk(app)
        let addWalks = gpmi4Walks - walks, addChecks = checks() - before
        walks = gpmi4Walks; before = checks()
        guard (try? FileManager.default.removeItem(at: extra)) != nil else { _exit(2) }
        let removed = disk(app)
        result = ["first": first, "added": added, "addWalks": addWalks, "addChecks": addChecks,
                  "removed": removed, "removeWalks": gpmi4Walks - walks, "removeChecks": checks() - before]
    case "coarse":
        gpmi4FineName = "gpmi4-coarse"
        let walks = gpmi4Walks, before = checks()
        let first = disk(app), second = disk(app)
        result = ["first": first, "second": second, "records": records(), "walks": gpmi4Walks - walks, "checks": checks() - before]
    case "budget":
        // A one-second request cap: the shared identity deadline is 0.8 s.
        driverMaxBudgetMs = 1000; DriverIdentityBudget.replyMargin = 0.2; gpmi4SlowStrict = 4
        let (cold, coldMs) = gpmi4Timed { _ = try DriverAppIdentity.disk(app) }
        // The expired check is still running and is now older than any request.
        let (wedged, wedgedMs) = gpmi4Timed { _ = try DriverAppIdentity.disk(other) }
        result = ["total": DriverIdentityBudget.total, "cold": cold, "coldMs": coldMs, "wedged": wedged, "wedgedMs": wedgedMs]
    case "wait":
        DriverIdentityBudget.strict = 0.1; gpmi4SlowStrict = 0.5
        let (expired, expiredMs) = gpmi4Timed { _ = try DriverAppIdentity.disk(app) }
        DriverIdentityBudget.strict = 3; gpmi4SlowStrict = 0
        let (waited, waitedMs) = gpmi4Timed { _ = try DriverAppIdentity.disk(app) }
        result = ["expired": expired, "expiredMs": expiredMs, "waited": waited, "waitedMs": waitedMs]
    default: _exit(2)
    }
    FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: result))
}
