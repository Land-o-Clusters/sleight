import AppKit
import ApplicationServices
import Security
import CryptoKit

// Every identity phase of one request shares one deadline, derived from the
// request's own budget (at most driverMaxBudgetMs, the client's cap). The
// helper's watchdog exits at the request deadline, so identity work stops
// replyMargin before it and answers IDENTITY_UNVERIFIED instead. The walk and
// strict caps below only bound a single phase; the shared deadline bounds
// their sum.
enum DriverIdentityBudget {
    static let replyMargin: Double = 2
    // After identity, a background launch keeps the ordinary five-second
    // request budget for open() and its first window.
    static let launchWait: Double = 5
    static let walk: Double = 6
    // Xcode: 166,836 entries; strict checks measured up to 12.58 s
    // (2026-11-09). Twenty seconds leaves 7.42 s over that measured maximum.
    static let strict: Double = 20
    static var total: Double { Double(driverMaxBudgetMs) / 1000 - replyMargin }
    private static let key = "sleight.identity-deadline"
    static var now: Double { ProcessInfo.processInfo.systemUptime }
    // Outside a request scope (fixtures), one identity call gets the total.
    static var deadline: Double { Thread.current.threadDictionary[key] as? Double ?? now + total }
    // Nested scopes can only shorten the deadline.
    static func within<T>(_ end: Double, _ body: () throws -> T) rethrows -> T {
        let thread = Thread.current, previous = thread.threadDictionary[key]
        thread.threadDictionary[key] = min(end, deadline)
        defer { thread.threadDictionary[key] = previous }
        return try body()
    }
}

// Security has no cancellation API for a nested validation. Bound the caller
// and allow just one in-flight operation per worker. An expired result is
// discarded, never published to the identity cache. A stuck operation cannot
// create a growing queue of checks on subsequent requests.
private final class DriverIdentityWork {
    private let lock = NSLock()
    private let idle = DispatchSemaphore(value: 1)
    private var began: Double?
    // No request outlives driverMaxBudgetMs, so a check older than that has
    // no waiter left and is wedged.
    static var wedged: Double { Double(driverMaxBudgetMs) / 1000 }
    func run(timeout: Double, _ work: @escaping () -> OSStatus) throws -> OSStatus {
        // No time left: refuse without starting work that nobody would wait for.
        guard timeout > 0 else { throw DriverFault("IDENTITY_UNVERIFIED", site: .appLaunchIdentityUnverified) }
        let end = DriverIdentityBudget.now + timeout
        // An expired check can still be running. Wait for it within this
        // check's own budget instead of refusing at once.
        guard idle.wait(timeout: .now() + max(0, end - DriverIdentityBudget.now)) == .success else {
            lock.lock(); let age = began.map { DriverIdentityBudget.now - $0 } ?? 0; lock.unlock()
            // Only a helper restart ends a wedged Security call.
            throw DriverFault("IDENTITY_UNVERIFIED", unhealthy: age > Self.wedged, site: .appLaunchIdentityUnverified2)
        }
        lock.lock(); began = DriverIdentityBudget.now; lock.unlock()
        let completion = DispatchSemaphore(value: 0), result = DriverIdentityStatus()
        // Match the ordinary driver request queue's default QoS. Utility QoS
        // made Xcode exceed 16 s while the same check measured 11.5 to 12.6 s.
        DispatchQueue.global().async { [self] in
            result.store(work())
            lock.lock(); began = nil; lock.unlock()
            idle.signal(); completion.signal()
        }
        guard completion.wait(timeout: .now() + max(0, end - DriverIdentityBudget.now)) == .success else {
            throw DriverFault("IDENTITY_UNVERIFIED", site: .appLaunchIdentityUnverified3) // strict deadline
        }
        return result.get()
    }
}
private final class DriverIdentityStatus {
    private let lock = NSLock()
    private var value: OSStatus = errSecInternalComponent
    func store(_ next: OSStatus) { lock.lock(); value = next; lock.unlock() }
    func get() -> OSStatus { lock.lock(); defer { lock.unlock() }; return value }
}

// Approval binds the executable's signature as well as its enclosing bundle.
// Display names and Launch Services results never substitute for these facts.
struct DriverAppIdentity: Equatable {
    let bundleId: String
    let path: String
    let executablePath: String
    let codeIdentifier: String
    let teamIdentifier: String
    let cdHash: String
    let signingAuthority: String?
    let fileIdentity: [String: String]
    var object: DriverObject {
        var value = ["bundleId": bundleId, "path": path, "executablePath": executablePath,
                     "codeIdentifier": codeIdentifier, "teamIdentifier": teamIdentifier, "cdHash": cdHash].merging(fileIdentity) { _, new in new }
        if let authority = signingAuthority { value["signingAuthority"] = authority }
        return value
    }
    init(_ value: Any?) throws {
        guard let value = value as? [String: String],
              Set(value.keys).subtracting(Self.fileKeys).subtracting(["signingAuthority"]) == ["bundleId", "path", "executablePath", "codeIdentifier", "teamIdentifier", "cdHash"],
              value["signingAuthority"].map({ ["apple", "app-store", "developer-id", "ad-hoc", "unsigned", "untrusted"].contains($0) }) ?? true,
              Self.fileKeys.intersection(value.keys).isEmpty || Self.fileKeys.isSubset(of: Set(value.keys)),
              value.values.allSatisfy({ $0.utf8.count <= 4096 && !$0.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) }),
              let bundle = value["bundleId"], !bundle.isEmpty, let path = value["path"], path.hasPrefix("/"), path.hasSuffix(".app"),
              let executable = value["executablePath"], executable.hasPrefix(path + "/Contents/MacOS/"),
              let identifier = value["codeIdentifier"], !identifier.isEmpty,
              let team = value["teamIdentifier"], let hash = value["cdHash"],
              [40, 64].contains(hash.count), hash.allSatisfy({ "0123456789abcdef".contains($0) }) else { throw DriverFault("IDENTITY_UNVERIFIED", site: .appLaunchIdentityUnverified4) }
        bundleId = bundle; self.path = path; executablePath = executable
        codeIdentifier = identifier; teamIdentifier = team; cdHash = hash
        signingAuthority = value["signingAuthority"]
        fileIdentity = value.filter { Self.fileKeys.contains($0.key) }
        guard fileIdentity.values.allSatisfy({ UInt64($0) != nil }) else { throw DriverFault("IDENTITY_UNVERIFIED", site: .appLaunchIdentityUnverified5) }
    }
    static let fileKeys: Set<String> = ["bundleDevice", "bundleInode", "executableDevice", "executableInode"]
    static func files(_ path: String, _ executable: String) throws -> [String: String] {
        var directory = stat(), binary = stat()
        guard lstat(path, &directory) == 0, directory.st_mode & S_IFMT == S_IFDIR,
              lstat(executable, &binary) == 0, binary.st_mode & S_IFMT == S_IFREG else {
            throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=native-identity", site: .appLaunchIdentityChanged)
        }
        return ["bundleDevice": String(directory.st_dev), "bundleInode": String(directory.st_ino),
                "executableDevice": String(binary.st_dev), "executableInode": String(binary.st_ino)]
    }
    func verifyFiles() throws {
        guard fileIdentity.count == 4, try Self.files(path, executablePath) == fileIdentity else {
            throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=native-identity", site: .appLaunchIdentityChanged2)
        }
    }
    func launchURL() throws -> NSURL {
        try verifyFiles()
        var error: Unmanaged<CFError>?
        // NSURL's Swift overlay converts file references into path URLs. Keep
        // the Core Foundation object across the Objective-C call below.
        guard let value = CFURLCreateFileReferenceURL(nil, URL(fileURLWithPath: path) as CFURL, &error) else {
            _ = error?.takeRetainedValue()
            throw DriverFault("IDENTITY_UNVERIFIED", site: .appLaunchIdentityUnverified6)
        }
        let native = value.takeRetainedValue()
        let reference = unsafeBitCast(native, to: NSURL.self)
        // A file-reference URL follows the approved inode across renames.
        guard let resolved = reference.filePathURL,
              try Self.files(resolved.path, executablePath) == fileIdentity else {
            throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=native-identity", site: .appLaunchIdentityChanged3)
        }
        return reference
    }
    // Every descendant contributes its inode, size and nanosecond change times.
    // A resource or nested-code edit must invalidate a cached strict check even
    // when the bundle and main executable keep their inodes and mtimes.
    private static let cacheLock = NSLock()
    private static var diskCache: [String: (String, DriverAppIdentity)] = [:]
    private static var diskChecks = 0
    private struct StampEntry {
        let relative: String
        let device: Int32
        let inode: UInt64
        let seconds: Int
        let nanos: Int
        init(_ relative: String, _ info: stat) {
            self.relative = relative; device = info.st_dev; inode = info.st_ino
            seconds = info.st_ctimespec.tv_sec; nanos = info.st_ctimespec.tv_nsec
        }
        func matches(_ root: String) -> Bool {
            var info = stat()
            let path = relative.isEmpty ? root : root + "/" + relative
            return lstat(path, &info) == 0 && info.st_dev == device && info.st_ino == inode &&
                info.st_ctimespec.tv_sec == seconds && info.st_ctimespec.tv_nsec == nanos
        }
    }
    private struct StampCache {
        let root: String
        let entries: [StampEntry]
        let stamp: String
        let seconds: Double // the full walk that recorded these entries
    }
    private static var stampCache: [String: StampCache] = [:]
    private static let strictWork = DriverIdentityWork()
    // At most this many retained metadata records across all bundles. Xcode
    // (166,836) fits; larger trees still validate but are walked on every call.
    static let stampRecordLimit = 250000
    // Largest installed bundle, Xcode, had 166,836 entries and walks of 2.61,
    // 3.56, 2.82 s. Two million entries is 12x that census; the walk deadline
    // also limits hostile or deep trees.
    static let walkEntryLimit = 2000000
    static var staticCheckCount: Int { cacheLock.lock(); defer { cacheLock.unlock() }; return diskChecks }
    static var stampRecordCount: Int {
        cacheLock.lock(); defer { cacheLock.unlock() }
        return stampCache.values.reduce(0) { $0 + $1.entries.count }
    }
    // HFS+, FAT/exFAT, NFS and SMB can report change times one or two seconds
    // coarse, so a rewrite inside the recorded tick could keep every compared
    // field. Only APFS, with nanosecond change times, retains records. Other
    // volumes keep the full walk on every call, as before the stamp cache.
    private static func fineChangeTimes(_ path: String) -> Bool {
        var info = statfs()
        guard statfs(path, &info) == 0 else { return false }
        let name = withUnsafeBytes(of: &info.f_fstypename) { String(decoding: $0.prefix(while: { $0 != 0 }), as: UTF8.self) }
        return name == "apfs"
    }
    private static func rootIdentity(_ url: URL) throws -> String {
        var keys = [String]()
        for path in [url.path, url.appendingPathComponent("Contents").path] {
            var info = stat()
            guard lstat(path, &info) == 0, info.st_mode & S_IFMT == S_IFDIR else { throw DriverFault("IDENTITY_UNVERIFIED", site: .appLaunchIdentityUnverified7) }
            keys.append("\(info.st_dev):\(info.st_ino):\(info.st_ctimespec.tv_sec):\(info.st_ctimespec.tv_nsec)")
        }
        return keys.joined(separator: "/")
    }
    static func bundleStamp(_ url: URL) throws -> String {
        var hash = SHA256(), count = 0, device: Int32?, oneDevice = true
        var entries = [StampEntry]()
        let root = try rootIdentity(url)
        let began = DriverIdentityBudget.now
        let deadline = min(began + DriverIdentityBudget.walk, DriverIdentityBudget.deadline)
        func visit(_ path: String) throws {
            count += 1
            guard count <= walkEntryLimit, DriverIdentityBudget.now < deadline else { throw DriverFault("IDENTITY_UNVERIFIED", site: .appLaunchIdentityUnverified8) }
            var info = stat()
            guard lstat(path, &info) == 0 else { throw DriverFault("IDENTITY_UNVERIFIED", site: .appLaunchIdentityUnverified9) }
            if device == nil { device = info.st_dev } else if info.st_dev != device { oneDevice = false }
            // Keep the census bounded separately from the accepted walk size.
            if entries.count < stampRecordLimit { entries.append(StampEntry(String(path.dropFirst(url.path.count + (path == url.path ? 0 : 1))), info)) }
            let metadata = "\(path)\0\(info.st_dev):\(info.st_ino):\(info.st_mode):\(info.st_size):\(info.st_mtimespec.tv_sec):\(info.st_mtimespec.tv_nsec):\(info.st_ctimespec.tv_sec):\(info.st_ctimespec.tv_nsec)\n"
            hash.update(data: Data(metadata.utf8))
            if info.st_mode & S_IFMT == S_IFDIR {
                for name in try FileManager.default.contentsOfDirectory(atPath: path).sorted() {
                    try visit((path as NSString).appendingPathComponent(name))
                }
            } else if info.st_mode & S_IFMT == S_IFLNK {
                hash.update(data: Data(try FileManager.default.destinationOfSymbolicLink(atPath: path).utf8))
            } else if info.st_mode & S_IFMT != S_IFREG { throw DriverFault("IDENTITY_UNVERIFIED", site: .appLaunchIdentityUnverified10) }
        }
        try visit(url.path)
        let stamp = hash.finalize().map { String(format: "%02x", $0) }.joined()
        guard try rootIdentity(url) == root else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=native-identity", site: .appLaunchIdentityChanged4) }
        // A mount inside the bundle could be a coarse-time volume too.
        let cacheable = count <= stampRecordLimit && oneDevice && fineChangeTimes(url.path)
        cacheLock.lock()
        // Eviction drops stamp records only. diskCache verdicts stay keyed by
        // the full stamp, which the next walk recomputes.
        stampCache.removeValue(forKey: url.path)
        if cacheable {
            if stampCache.values.reduce(0, { $0 + $1.entries.count }) + count > stampRecordLimit { stampCache.removeAll() }
            stampCache[url.path] = StampCache(root: root, entries: entries, stamp: stamp, seconds: DriverIdentityBudget.now - began)
        }
        cacheLock.unlock()
        return stamp
    }
    private static func cachedBundleStamp(_ url: URL) throws -> String {
        let root = try rootIdentity(url)
        cacheLock.lock(); let cached = stampCache[url.path]; cacheLock.unlock()
        let deadline = min(DriverIdentityBudget.now + DriverIdentityBudget.walk, DriverIdentityBudget.deadline)
        // Root/Contents identity is the cache key, but neither ctime covers a
        // descendant write. Check the recorded census before reusing its hash.
        // Directory ctime also catches additions, removals and renamed entries.
        if let cached = cached, cached.root == root,
           cached.entries.allSatisfy({ DriverIdentityBudget.now < deadline && $0.matches(url.path) }),
           try rootIdentity(url) == root { return cached.stamp }
        return try bundleStamp(url)
    }
    // Fix one deadline for all phases even outside a request scope.
    static func disk(_ url: URL) throws -> DriverAppIdentity {
        try DriverIdentityBudget.within(DriverIdentityBudget.deadline) { try diskIdentity(url) }
    }
    private static func diskIdentity(_ url: URL) throws -> DriverAppIdentity {
        let url = url.standardizedFileURL.resolvingSymlinksInPath()
        let stamp = try cachedBundleStamp(url)
        cacheLock.lock(); let cached = diskCache[url.path]; cacheLock.unlock()
        if let cached = cached, cached.0 == stamp { try cached.1.verifyFiles(); return cached.1 }
        // Read the plist afresh. Bundle caches can outlive an app replacement.
        guard url.pathExtension == "app",
              let data = try? Data(contentsOf: url.appendingPathComponent("Contents/Info.plist")), data.count <= 1024 * 1024,
              let plist = try? PropertyListSerialization.propertyList(from: data, format: nil) as? DriverObject,
              let id = plist["CFBundleIdentifier"] as? String, !id.isEmpty,
              let executable = plist["CFBundleExecutable"] as? String, !executable.isEmpty,
              !executable.contains("/"), executable != ".", executable != ".." else { throw DriverFault("IDENTITY_UNVERIFIED", site: .appLaunchIdentityUnverified11) }
        let binary = url.appendingPathComponent("Contents/MacOS/" + executable)
        guard binary.resolvingSymlinksInPath().path == binary.path else { throw DriverFault("IDENTITY_UNVERIFIED", site: .appLaunchIdentityUnverified12) }
        let files = try Self.files(url.path, binary.path)
        var code: SecStaticCode?
        let created = SecStaticCodeCreateWithPath(url as CFURL, [], &code)
        // The post-check walk below shares the deadline. Reserve twice the
        // recorded walk, or a whole walk when nothing was recorded.
        cacheLock.lock(); diskChecks += 1
        let reserve = stampCache[url.path].map { min(DriverIdentityBudget.walk, 2 * $0.seconds) } ?? DriverIdentityBudget.walk
        cacheLock.unlock()
        let strictTimeout = min(DriverIdentityBudget.strict, DriverIdentityBudget.deadline - DriverIdentityBudget.now - reserve)
        let status = try created == errSecSuccess && code != nil
            ? strictWork.run(timeout: strictTimeout) {
                SecStaticCodeCheckValidity(code!, SecCSFlags(rawValue: kSecCSStrictValidate | kSecCSCheckAllArchitectures | kSecCSCheckNestedCode), nil)
            } : created
        if status == errSecCSUnsigned {
            let handle = try FileHandle(forReadingFrom: binary)
            defer { try? handle.close() }
            var hash = SHA256()
            while let bytes = try handle.read(upToCount: 65536), !bytes.isEmpty { hash.update(data: bytes) }
            guard try Self.files(url.path, binary.path) == files else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=native-identity", site: .appLaunchIdentityChanged5) }
            return try DriverAppIdentity(["bundleId": id, "path": url.path, "executablePath": binary.path,
                "codeIdentifier": id, "teamIdentifier": "", "signingAuthority": "unsigned",
                "cdHash": hash.finalize().map { String(format: "%02x", $0) }.joined()].merging(files) { _, new in new })
        }
        guard status == errSecSuccess, let code = code else {
            throw DriverFault("IDENTITY_UNVERIFIED", site: .appLaunchIdentityUnverified13)
        }
        var info: CFDictionary?
        guard SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
              let fields = info as? DriverObject, let hash = fields[kSecCodeInfoUnique as String] as? Data,
              let identifier = fields[kSecCodeInfoIdentifier as String] as? String else { throw DriverFault("IDENTITY_UNVERIFIED", site: .appLaunchIdentityUnverified14) }
        guard try Self.files(url.path, binary.path) == files else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=native-identity", site: .appLaunchIdentityChanged6) }
        let identity = try DriverAppIdentity(["bundleId": id, "path": url.path, "executablePath": binary.path,
            "codeIdentifier": identifier, "teamIdentifier": fields[kSecCodeInfoTeamIdentifier as String] as? String ?? "",
            "signingAuthority": signingAuthority(code, fields),
            "cdHash": hash.map { String(format: "%02x", $0) }.joined()].merging(files) { _, new in new })
        guard try bundleStamp(url) == stamp else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=native-identity", site: .appLaunchIdentityChanged7) }
        cacheLock.lock()
        if diskCache.count >= 128 { diskCache.removeAll() }
        diskCache[url.path] = (stamp, identity)
        cacheLock.unlock()
        return identity
    }
    static func signingAuthority(_ code: SecStaticCode, _ fields: DriverObject) -> String {
        let flags = (fields[kSecCodeInfoFlags as String] as? NSNumber)?.uint32Value ?? 0
        // kSecCodeSignatureAdhoc from Security/CSCommon.h is not imported by Swift.
        if flags & 0x0002 != 0 { return "ad-hoc" }
        func matches(_ text: String) -> Bool {
            var requirement: SecRequirement?
            return SecRequirementCreateWithString(text as CFString, [], &requirement) == errSecSuccess &&
                SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSBasicValidateOnly), requirement) == errSecSuccess
        }
        if matches("anchor apple") { return "apple" }
        if matches("anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.9] exists") { return "app-store" }
        if matches("anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists") { return "developer-id" }
        return "untrusted"
    }
    static func runningSignerMatches(_ code: SecStaticCode, _ fields: DriverObject, _ expected: DriverAppIdentity) -> Bool {
        return fields[kSecCodeInfoIdentifier as String] as? String == expected.codeIdentifier &&
            (fields[kSecCodeInfoTeamIdentifier as String] as? String ?? "") == expected.teamIdentifier &&
            signingAuthority(code, fields) == expected.signingAuthority
    }
    // `copy` returns the validated running code's static code for the given
    // flags. Default flags select the process architecture (Finder can run
    // arm64e). Bind that live slice's identifier, team and signing authority
    // first, then compare the whole universal bundle against disk()'s default
    // architecture. running() has no other source for its identity.
    static func runningIdentity(_ copy: (SecCSFlags) -> SecStaticCode?, expected: DriverAppIdentity, executable: String) throws -> DriverAppIdentity {
        var info: CFDictionary?
        guard let liveCode = copy([]),
              SecCodeCopySigningInformation(liveCode, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
              let liveFields = info as? DriverObject,
              runningSignerMatches(liveCode, liveFields, expected),
              let staticCode = copy(SecCSFlags(rawValue: kSecCSUseAllArchitectures)),
              SecCodeCopySigningInformation(staticCode, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
              let fields = info as? DriverObject, let hash = fields[kSecCodeInfoUnique as String] as? Data else { throw DriverFault("IDENTITY_UNVERIFIED", site: .appLaunchIdentityUnverified15) }
        var measured = ["bundleId": expected.bundleId, "path": expected.path,
            "executablePath": executable, "codeIdentifier": fields[kSecCodeInfoIdentifier as String] as? String ?? "",
            "teamIdentifier": fields[kSecCodeInfoTeamIdentifier as String] as? String ?? "",
            "cdHash": hash.map { String(format: "%02x", $0) }.joined()].merging(try Self.files(expected.path, executable)) { _, new in new }
        if let authority = expected.signingAuthority { measured["signingAuthority"] = authority }
        let identity = try DriverAppIdentity(measured)
        guard identity == expected else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=native-identity", site: .appLaunchIdentityChanged8) }
        return identity
    }
    // macOS's lookup by pid can find nothing for a millisecond or two after a launch, also right after it found the app
    // (2026-12-25, 3 of 10 opens). Look again while the process lives. A fact that can be read and is wrong fails at once.
    // A renderer check holds only a bundle ID. Any app object answers it at once, also one with no bundle ID.
    static func listed(_ pid: Int32, as expected: DriverAppIdentity? = nil, bundle: String = "", before end: Double) -> Bool {
        while true {
            let app = NSRunningApplication(processIdentifier: pid)
            if expected == nil, let app { return app.bundleIdentifier == bundle }
            var facts = [(app?.bundleIdentifier, expected?.bundleId ?? bundle)]
            if let expected { facts += [(app?.bundleURL?.standardizedFileURL.resolvingSymlinksInPath().path, expected.path),
                (app?.executableURL?.standardizedFileURL.resolvingSymlinksInPath().path, expected.executablePath)] }
            if app?.isTerminated == false, facts.allSatisfy({ $0.0 == $0.1 }) { return true }
            guard facts.allSatisfy({ $0.0 == nil || $0.0 == $0.1 }), driverStart(pid) != nil,
                  DriverIdentityBudget.now < end else { return false }
            Thread.sleep(forTimeInterval: 0.001)
        }
    }
    static func running(_ pid: Int32, expected: DriverAppIdentity, validateBundle: Bool = true) throws -> DriverAppIdentity {
        guard listed(pid, as: expected, before: DriverIdentityBudget.deadline) else {
            throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=native-identity", site: .appLaunchIdentityChanged9)
        }
        var buffer = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
        guard proc_pidpath(pid, &buffer, UInt32(buffer.count)) > 0 else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=native-identity", site: .appLaunchIdentityChanged10) }
        let executable = URL(fileURLWithPath: String(cString: buffer)).standardizedFileURL.resolvingSymlinksInPath().path
        guard executable == expected.executablePath else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=native-identity", site: .appLaunchIdentityChanged11) }
        if expected.signingAuthority == "unsigned" {
            let identity = try disk(URL(fileURLWithPath: expected.path))
            guard identity == expected else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=native-identity", site: .appLaunchIdentityChanged12) }
            return identity
        }
        var code: SecCode?
        guard SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributePid as String: pid] as CFDictionary, [], &code) == errSecSuccess,
              let code = code, SecCodeCheckValidity(code, [], nil) == errSecSuccess else { throw DriverFault("IDENTITY_UNVERIFIED", site: .appLaunchIdentityUnverified16) }
        let identity = try runningIdentity({ flags in
            var staticCode: SecStaticCode?
            return SecCodeCopyStaticCode(code, flags, &staticCode) == errSecSuccess ? staticCode : nil
        }, expected: expected, executable: executable)
        if validateBundle, try disk(URL(fileURLWithPath: expected.path)) != expected { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=native-identity", site: .appLaunchIdentityChanged13) }
        return identity
    }
}

// The Swift URL overlay resolves file references into paths. Use this exact
// Objective-C entry point so NSWorkspace receives the approved file reference.
// NSWorkspace keeps the completion block and calls it after returning, so the block must be @escaping: a
// non-escaping block trapped in swift_isEscapingClosureAtFileLocation on every real launch (probe, 2026-12-08).
// L2 (ggconvD): the launch through this entry point now belongs to the gate.
typealias DriverWorkspaceOpen = @convention(c) (NSWorkspace, Selector, NSURL, NSWorkspace.OpenConfiguration, @escaping @convention(block) (NSRunningApplication?, NSError?) -> Void) -> Void

// The first running validation checks the whole signed bundle. Later guards
// still check process start, executable path and dynamic code validity.
final class DriverRunningValidation {
    private var checked: [Int32: (String, DriverAppIdentity)] = [:]
    let start: (Int32) -> String?
    let inspect: (Int32, DriverAppIdentity, Bool) throws -> DriverAppIdentity
    init(start: @escaping (Int32) -> String? = driverStart,
         inspect: @escaping (Int32, DriverAppIdentity, Bool) throws -> DriverAppIdentity = {
             try DriverAppIdentity.running($0, expected: $1, validateBundle: $2)
         }) { self.start = start; self.inspect = inspect }
    func running(_ pid: Int32, _ expected: DriverAppIdentity) throws -> DriverAppIdentity {
        guard let began = start(pid) else { throw DriverFault("IDENTITY_UNVERIFIED", site: .appLaunchIdentityUnverified17) }
        let cached = checked[pid].map { $0.0 == began && $0.1 == expected } ?? false
        do {
            let measured = try inspect(pid, expected, !cached)
            guard measured == expected, start(pid) == began else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=native-identity", site: .appLaunchIdentityChanged14) }
            if checked.count > 128 { checked.removeAll() }
            checked[pid] = (began, expected)
            return measured
        } catch { checked.removeValue(forKey: pid); throw error }
    }
}

struct DriverLaunchSnapshot {
    let focus: DriverFocusSnapshot
    let revision: UInt64
    var activations: [Int32: UInt64] = [:]
    var spaceRevision: UInt64 = 0
    var onActiveSpace = true
    var app: String? = nil
    var onlyWindow: Int? = nil
    func same(_ other: DriverLaunchSnapshot) -> Bool { revision == other.revision && focus.same(other.focus) }
}

// A notification catches a switch and return between the two AX samples too.
// Space notifications include a switch and return between samples.
final class DriverLaunchObserver {
    static let shared = DriverLaunchObserver()
    private let lock = NSLock()
    private var revision: UInt64 = 0
    private var activations: [Int32: UInt64] = [:]
    private var spaceRevision: UInt64 = 0
    private var tokens: [NSObjectProtocol] = []
    init() {
        let center = NSWorkspace.shared.notificationCenter
        tokens.append(center.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: nil) { [weak self] notification in
            guard let self = self,
                  let app = notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else { return }
            self.lock.lock(); self.revision &+= 1
            self.activations[app.processIdentifier] = self.revision; self.lock.unlock()
        })
        tokens.append(center.addObserver(forName: NSWorkspace.activeSpaceDidChangeNotification, object: nil, queue: nil) { [weak self] _ in
            guard let self = self else { return }
            self.lock.lock(); self.spaceRevision &+= 1; self.lock.unlock()
        })
    }
    deinit { for token in tokens { NSWorkspace.shared.notificationCenter.removeObserver(token) } }
    func revisions() -> (activation: UInt64, space: UInt64) {
        lock.withLock { (revision, spaceRevision) }
    }
    func revisions(afterActivating pid: pid_t) -> (activation: UInt64, space: UInt64, owner: UInt64?) {
        lock.withLock { (revision, spaceRevision, activations[pid]) }
    }
    static func focusedWindow(_ pid: Int32, _ budget: Double) throws -> CFTypeRef? {
        guard budget.isFinite, budget > 0 else { throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=launch-budget", site: .appLaunchKeyFocusUnavailable) }
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, Float(DriverFocusProviders.messagingBudget(budget)))
        var window: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &window) == .success,
              let window = window, CFGetTypeID(window) == AXUIElementGetTypeID() else { return nil }
        return window
    }
    static func windows(_ pid: Int32) -> [AppWindow]? {
        DriverInventory.appWindows(pid: Int(pid), includeOffScreen: true, levels: [0])
    }
    static func onActiveSpace(_ windows: [AppWindow]?) -> Bool {
        guard let windows, !windows.isEmpty else { return false }
        return windows.allSatisfy(\.onScreen)
    }
    static func onlyWindow(_ windows: [AppWindow]?) -> Int? {
        guard let windows, windows.count == 1, windows[0].onScreen, let id = windows[0].id, id > 0 else { return nil }
        return id
    }
    func sample(_ budget: Double) throws -> DriverLaunchSnapshot {
        try sample(budget, includeWindow: true)
    }
    func sample(_ budget: Double, includeWindow: Bool) throws -> DriverLaunchSnapshot {
        let until = ProcessInfo.processInfo.systemUptime + min(0.2, budget)
        // One notification may land in the middle of an AX/CG sample. Retry
        // once before deciding, and before the launch guard's attempt latch.
        for _ in 0..<2 {
            let left = until - ProcessInfo.processInfo.systemUptime
            guard left > 0 else { break }
            lock.lock(); let initial = revision, initialSpace = spaceRevision; lock.unlock()
            let owner = try DriverFocusProviders.frontmost()
            let window: CFTypeRef? = includeWindow ? (try? Self.focusedWindow(owner.pid, left)) : nil
            let focus = DriverFocusSnapshot(pid: owner.pid, processStart: owner.processStart, window: window)
            let windows = Self.windows(focus.pid)
            let app = NSRunningApplication(processIdentifier: focus.pid)
            lock.lock(); let current = revision, activated = activations, space = spaceRevision; lock.unlock()
            if initial == current, initialSpace == space, ProcessInfo.processInfo.systemUptime < until {
                return DriverLaunchSnapshot(focus: focus, revision: current, activations: activated,
                    spaceRevision: space, onActiveSpace: Self.onActiveSpace(windows), app: app?.localizedName,
                    onlyWindow: Self.onlyWindow(windows))
            }
        }
        throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=launch-sample", site: .appLaunchKeyFocusUnavailable2)
    }
    static func windowMatches(_ before: DriverLaunchSnapshot, _ budget: Double) -> Bool {
        let windows = Self.windows(before.focus.pid)
        guard Self.onActiveSpace(windows) else { return false }
        if let window = before.focus.window {
            guard let current = try? Self.focusedWindow(before.focus.pid, budget) else { return false }
            return CFEqual(window, current)
        }
        // Without AX identity, only the same sole on-Space window is safe.
        return before.onlyWindow != nil && before.onlyWindow == Self.onlyWindow(windows)
    }
    static func focusFault(restored: Bool = false) -> DriverFault {
        var fault = DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=launch-focus", site: .appLaunchKeyFocusUnavailable3)
        fault.disposition = ["focusChanged": true, "focusRestored": restored]
        return fault
    }
}

struct DriverLaunchRestoration {
    let before: DriverLaunchSnapshot
    let current: DriverLaunchSnapshot
    let pid: Int32
    let processStart: String
    let started: Double
}

struct DriverAppLaunchProviders {
    var disk: (URL) throws -> DriverAppIdentity
    var running: (Int32, DriverAppIdentity) throws -> DriverAppIdentity
    var snapshot: (Double) throws -> DriverLaunchSnapshot
    var start: (Int32) -> String?
    // The launched process, with its start when the launch's own completion names it.
    var launchApp: (DriverAppIdentity, DriverRequest) throws -> (pid: Int32, start: String?)
    var now: () -> Double = { ProcessInfo.processInfo.systemUptime }
    var personInputSince: (Double) -> Bool = { _ in true }
    var restore: (DriverLaunchRestoration, Double) throws -> Bool = { _, _ in false }
    var keySnapshot: ((Double) throws -> DriverLaunchSnapshot)? = nil
    // Injected providers can replay D45 without issuing a Workspace call.
    var openDocument: ((DriverAppIdentity, URL, DriverRequest) throws -> Int32)? = nil
    // True only for the system providers: their launch goes through the gate,
    // and D105's restricted ticket owns the one restoration. Injected test
    // providers restore themselves through `restore`.
    var gated = false
    static var system: DriverAppLaunchProviders {
        let observer = DriverLaunchObserver.shared, validation = DriverRunningValidation()
        return DriverAppLaunchProviders(disk: DriverAppIdentity.disk, running: validation.running,
            snapshot: { try observer.sample($0) }, start: driverStart, launchApp: { identity, request in
                // L2 (P8, D105): base checks first (D83), then the gate's acquisition
                // stage. The gate opens the file reference URL itself, without
                // activation or a recent-items entry, and its completion names the
                // exact new process, which the guard records.
                try request.check(); try identity.verifyFiles()
                let ticket = try DriverGate.admit(request)
                _ = try DriverGate.post(.launch(DiskIdentity(identity)), ticket)
                guard let process = DriverGate.takeLaunchProcess(ticket) else { throw DriverFault("LAUNCH_FAILED", site: .appLaunchLaunchFailed2) }
                return (process.pid, process.start)
            }, personInputSince: DriverFocusProviders.scopedTouchSince,
            keySnapshot: { try observer.sample($0, includeWindow: false) }, gated: true)
    }
}

// gsaf2 (D45): a document a stopped app launches with passes the open_file tool's own document checks.
func driverCheckOpenDocument(_ path: String, appID: String) throws {
    if DriverLocalTools.documentRefusal(path, appID: appID) != nil { throw DriverFault("INVALID_PARAMS", site: .appLaunchDocumentRefused) }
}

// Only the authenticated parent's resolveApp can supply an approved identity.
// Per-turn scope is parent-generated, and js_reset does not rotate it.
final class DriverAppLaunch {
    let providers: DriverAppLaunchProviders
    private var scope: String?
    private var starts: [Int32: String] = [:]
    func takeReport() -> [DriverObject] { [] }
    init(_ providers: DriverAppLaunchProviders) { self.providers = providers }
    func beginScope(_ value: Any?) throws {
        guard let value = value else { return }
        guard let text = value as? String, text.count == 32, text.allSatisfy({ "0123456789abcdef".contains($0) }) else { throw DriverFault("INVALID_PARAMS", site: .appLaunchInvalidParams) }
        if scope != text { starts.removeAll(); scope = text }
    }
    func launch(_ approved: DriverAppIdentity, request: DriverRequest) throws -> Int32 {
        try launch(approved, document: nil, request: request)
    }
    func launch(_ approved: DriverAppIdentity, document: URL?, request: DriverRequest) throws -> Int32 {
        try request.check()
        if let document { try driverCheckOpenDocument(document.path, appID: approved.bundleId) }
        guard try providers.disk(URL(fileURLWithPath: approved.path)) == approved else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=native-identity", site: .appLaunchIdentityChanged15) }
        try request.check()
        let launched: (pid: Int32, start: String?)
        if let document, !providers.gated {
            guard let openDocument = providers.openDocument else { throw DriverFault("LAUNCH_FAILED", site: .appLaunchDocumentProviderMissing) }
            launched = (try openDocument(approved, document, request), nil)
        } else {
            launched = try providers.launchApp(approved, request)
        }
        let pid = launched.pid
        guard let start = providers.start(pid), launched.start.map({ $0 == start }) ?? true else { throw DriverFault("IDENTITY_UNVERIFIED", site: .appLaunchIdentityUnverified18) }
        guard try providers.running(pid, approved) == approved, providers.start(pid) == start else {
            throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=native-identity", site: .appLaunchIdentityChanged16)
        }
        starts[pid] = start
        return pid
    }

    func check(_ request: DriverRequest) throws {
        try request.check()
        if let start = request.params["processStart"] as? String, let pid = starts.first(where: { $0.value == start })?.key {
            guard providers.start(pid) == start else {
                throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=native-identity", site: .appLaunchIdentityChanged17)
            }
        }
    }
    func checkTicketed(_ request: DriverRequest) throws { try check(request) }
    func checkKeyPost(_ request: DriverRequest) throws { try check(request) }
}
