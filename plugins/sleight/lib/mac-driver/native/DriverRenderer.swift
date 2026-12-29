import AppKit
import ApplicationServices

// Same-user undo data cannot prove who wrote the current attribute value.
struct DriverRendererProcess: Hashable {
    let pid: Int
    let processStart: String
    let bundleID: String
}

struct DriverRendererRestoreRecord: Codable, Equatable {
    let pid: Int
    let processStart: String
    let bundleID: String
    let attribute: String
    let original: Bool
    var recoveryReason: String? = nil
    enum CodingKeys: String, CodingKey { case pid, processStart, bundleID = "bundleId", attribute, original, recoveryReason }
    var process: DriverRendererProcess { DriverRendererProcess(pid: pid, processStart: processStart, bundleID: bundleID) }
    var filename: String { "renderer-\(pid)-\(processStart)-\(attribute).json" }
}

struct DriverRendererAssistiveProviders {
    // Only this read's own enable can be undone. Known running sources veto
    // that cleanup; unknown sources do not establish another writer.
    // Display preferences (Reduce Motion, Increase Contrast and the rest) don't set these attributes, so they
    // don't veto (sleight-arch, 2026-11-01): a veto there only denied undo to users with those settings.
    static let sources = ["voiceOver", "switchControl", "voiceControl", "fullKeyboardAccess", "knownTool"]
    let state: (String) throws -> Bool?

    func permitsCleanup() -> Bool {
        let states = Self.sources.map { try? state($0) }
        return !states.contains { $0 == true }
    }

    static let live = Self(state: { source in
        switch source {
        case "voiceOver": return NSWorkspace.shared.isVoiceOverEnabled
        case "switchControl": return NSWorkspace.shared.isSwitchControlEnabled
        case "knownTool":
            // Names are an incomplete conservative veto, never evidence that
            // assistive tools are absent or a basis for permitting cleanup.
            let names: Set<String> = ["VoiceOver", "Switch Control", "Voice Control", "Full Keyboard Access",
                                      "KeyStrokes", "SwitchXS", "Proloquo", "VisioVoice", "DwellClick", "Dragon"]
            let apps = NSWorkspace.shared.runningApplications
            for app in apps {
                if let name = app.localizedName, names.contains(name) { return true }
            }
            return false
        case "voiceControl", "fullKeyboardAccess":
            // No public global status query was found for these features.
            // NSApplication.isFullKeyboardAccessEnabled is keyboard navigation,
            // explicitly not the separate Accessibility Full Keyboard Access.
            // A missing NSWorkspace app is not proof a system service is off.
            return nil
        default: return nil
        }
    })
}

struct DriverRendererRecoveryReport {
    var restored = 0, retained = 0, skipped = 0, quarantined = 0, pruned = 0, failed = 0
    var reasonSaveFailed = 0
    var complete = false
    var remaining = [DriverObject]()
    var dropped = [DriverObject]()
    var exitCode: Int32 { complete && failed == 0 ? 0 : 1 }
    var object: DriverObject {
        var result: DriverObject = ["restored": restored, "retained": retained, "skipped": skipped, "quarantined": quarantined,
            "pruned": pruned, "failed": failed, "complete": complete, "remaining": remaining]
        if !dropped.isEmpty { result["dropped"] = dropped }
        if reasonSaveFailed > 0 { result["reasonSaveFailed"] = reasonSaveFailed }
        return result
    }
    mutating func retain(_ record: DriverRendererRestoreRecord, reason: String) {
        remaining.append(["pid": record.pid, "processStart": record.processStart, "bundleId": record.bundleID,
                          "attribute": record.attribute, "reason": reason])
    }
}

private enum DriverRendererRecordIO: Error { case unavailable, missing }

enum DriverRendererProcessState {
    case running(String), gone, unavailable

    static func inspect(_ pid: Int) -> Self {
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        errno = 0
        let result = proc_pidinfo(pid_t(pid), PROC_PIDTBSDINFO, 0, &info, size)
        if result == size && info.pbi_start_tvsec > 0 {
            return .running("\(info.pbi_start_tvsec).\(info.pbi_start_tvusec)")
        }
        return result <= 0 && errno == ESRCH ? .gone : .unavailable
    }
}

final class DriverRendererRestoreStore {
    private let directory: Int32
    private let lock: Int32
    let writable: Bool
    private let now: () -> Double
    private let processState: (Int) -> DriverRendererProcessState
    private(set) var recoveryReport = DriverRendererRecoveryReport()
    private var pending = Set<DriverRendererProcess>()
    private var scanned = false

    // Account metadata, not HOME or a tool parameter, selects the supervisor path.
    static func runtimeStateDirectory() throws -> String {
        guard let account = getpwuid(getuid()), let home = account.pointee.pw_dir else {
            throw DriverFault("INVALID_PARAMS", "Runtime account directory unavailable.", site: .rendererRuntime)
        }
        return String(cString: home) + "/Library/Application Support/sleight/runtime"
    }

    static func startup(processState: @escaping (Int) -> DriverRendererProcessState = DriverRendererProcessState.inspect,
                        now: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime }) throws -> DriverRendererRestoreStore {
        let path = try runtimeStateDirectory()
        let directory = try openDirectory(path, create: true)
        close(directory)
        let store = try DriverRendererRestoreStore(stateDirectory: path, processState: processState, now: now)
        // Startup only inventories and prunes. Records never authorize AX access.
        try store.recover()
        return store
    }

    private static func openDirectory(_ path: String, create: Bool = false) throws -> Int32 {
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        guard path.hasPrefix("/"), parts.count > 1,
              !parts.dropFirst().contains(where: { $0.isEmpty || $0 == "." || $0 == ".." || $0.contains("\0") }) else {
            throw DriverFault("INVALID_PARAMS", "State directory must be an absolute resolved path.", site: .rendererState)
        }
        var fd = open("/", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { throw DriverFault("INVALID_PARAMS", "Cannot open state directory root.", site: .rendererCannot) }
        for part in parts.dropFirst() {
            if create {
                let created = mkdirat(fd, String(part), 0o700)
                guard created == 0 || errno == EEXIST else {
                    close(fd); throw DriverFault("AX_UNAVAILABLE", "Cannot create renderer recovery state directory.", site: .rendererCannot2)
                }
                if created == 0 && fsync(fd) != 0 {
                    close(fd); throw DriverFault("AX_UNAVAILABLE", "Cannot sync renderer recovery state parent.", site: .rendererCannot3)
                }
            }
            let child = openat(fd, String(part), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
            close(fd)
            guard child >= 0 else { throw DriverFault("INVALID_PARAMS", "State directory has a symlink or inaccessible component.", site: .rendererState2) }
            fd = child
        }
        return fd
    }

    private static func secureDirectory(_ fd: Int32, repair: Bool = false) throws {
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFDIR, info.st_uid == getuid() else {
            throw DriverFault("INVALID_PARAMS", "State directory must belong to the current user.", site: .rendererState3)
        }
        // Only the runtime's own state path can receive this repair.
        if repair && info.st_mode & 0o7777 == 0o755 {
            guard fchmod(fd, 0o700) == 0, fstat(fd, &info) == 0 else {
                throw DriverFault("INVALID_PARAMS", "Cannot make state directory mode 0700.", site: .rendererCannot4)
            }
        }
        guard info.st_mode & 0o7777 == 0o700 else {
            throw DriverFault("INVALID_PARAMS", "State directory must have mode 0700.", site: .rendererState4)
        }
    }

    init(stateDirectory: String,
         processState: @escaping (Int) -> DriverRendererProcessState = DriverRendererProcessState.inspect,
         now: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime }) throws {
        let parent = try Self.openDirectory(stateDirectory)
        defer { close(parent) }
        try Self.secureDirectory(parent, repair: stateDirectory == (try Self.runtimeStateDirectory()))
        let created = mkdirat(parent, "renderer-restore", 0o700)
        guard created == 0 || errno == EEXIST else { throw DriverFault("INVALID_PARAMS", "Cannot create restore directory.", site: .rendererCannot5) }
        let fd = openat(parent, "renderer-restore", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { throw DriverFault("INVALID_PARAMS", "Restore directory has a symlink or inaccessible component.", site: .rendererRestore) }
        var lockFD: Int32 = -1
        do {
            try Self.secureDirectory(fd)
            lockFD = openat(fd, ".lock", O_RDWR | O_CREAT | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC, 0o600)
            var info = stat()
            guard lockFD >= 0, fstat(lockFD, &info) == 0, info.st_uid == getuid(),
                  info.st_mode & S_IFMT == S_IFREG, info.st_mode & 0o7777 == 0o600, info.st_nlink == 1 else {
                throw DriverFault("INVALID_PARAMS", "Unsafe renderer restore lock.", site: .rendererUnsafe)
            }
            // A competing session disables mutation here, not the whole helper.
            let until = ProcessInfo.processInfo.systemUptime + 0.1
            var owns = false
            while true {
                if flock(lockFD, LOCK_EX | LOCK_NB) == 0 { owns = true; break }
                guard errno == EWOULDBLOCK else { throw DriverFault("INVALID_PARAMS", "Cannot lock renderer restore directory.", site: .rendererCannot6) }
                if ProcessInfo.processInfo.systemUptime >= until { break }
                Thread.sleep(forTimeInterval: 0.01)
            }
            guard fsync(parent) == 0 else { throw DriverFault("INVALID_PARAMS", "Cannot sync state directory.", site: .rendererCannot7) }
            directory = fd; lock = lockFD; writable = owns; self.now = now
            self.processState = processState
        } catch { if lockFD >= 0 { close(lockFD) }; close(fd); throw error }
    }

    deinit { close(lock); close(directory) }

    private func validate(_ record: DriverRendererRestoreRecord) throws {
        guard record.pid > 0, record.pid <= Int(Int32.max),
              record.processStart.range(of: "\\A[0-9]+[.][0-9]+\\z", options: .regularExpression) != nil,
              record.processStart.utf8.count <= 64,
              record.bundleID.range(of: "\\A[A-Za-z0-9._+-]{1,255}\\z", options: .regularExpression) != nil,
              DriverRenderer.attributes.contains(record.attribute), !record.original else { throw DriverFault("INVALID_PARAMS", site: .rendererInvalidParams) }
        if let reason = record.recoveryReason, !Self.retentionReasons.contains(reason) { throw DriverFault("INVALID_PARAMS", site: .rendererInvalidParams2) }
    }

    static let retentionReasons: Set<String> = ["assistive-technology-running", "value-changed-since", "identity-changed",
        "lease-unavailable", "recovery-disabled"]

    func allowsActivation(_ process: DriverRendererProcess) -> Bool {
        let record = DriverRendererRestoreRecord(pid: process.pid, processStart: process.processStart, bundleID: process.bundleID,
                                                attribute: DriverRenderer.attributes[0], original: false)
        // This must precede the parent's armRestore callback, including on a read
        // whose unmodified tree is otherwise valid.
        guard (try? validate(record)) != nil else { return false }
        return writable && scanned && !pending.contains(process)
    }

    func arm(process: DriverRendererProcess, attribute: String) throws {
        guard allowsActivation(process) else { throw DriverFault("AX_UNAVAILABLE", site: .rendererAxUnavailable) }
        let record = DriverRendererRestoreRecord(pid: process.pid, processStart: process.processStart, bundleID: process.bundleID,
                                                attribute: attribute, original: false)
        try validate(record)
        var info = stat()
        guard fstatat(directory, record.filename, &info, AT_SYMLINK_NOFOLLOW) != 0, errno == ENOENT else {
            throw DriverFault("AX_UNAVAILABLE", site: .rendererAxUnavailable2)
        }
        try save(record)
    }

    private var scanDirty = false
    private var scanning = false

    private func save(_ record: DriverRendererRestoreRecord) throws {
        let temporary = ".pending-" + UUID().uuidString
        let fd = openat(directory, temporary, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw DriverFault("DRIVER_INTERNAL", unhealthy: true, site: .rendererDriverInternal) }
        defer { close(fd); unlinkat(directory, temporary, 0) }
        let data = try JSONEncoder().encode(record)
        let written = data.withUnsafeBytes { Darwin.write(fd, $0.baseAddress, $0.count) }
        guard written == data.count, fsync(fd) == 0,
              renameat(directory, temporary, directory, record.filename) == 0 else {
            throw DriverFault("DRIVER_INTERNAL", unhealthy: true, site: .rendererDriverInternal2)
        }
        if scanning { scanDirty = true }
        else if fsync(directory) != 0 { throw DriverFault("DRIVER_INTERNAL", unhealthy: true, site: .rendererDriverInternal3) }
    }

    func keep(process: DriverRendererProcess, attribute: String, reason: String) throws {
        let record = try load(DriverRendererRestoreRecord(pid: process.pid, processStart: process.processStart,
            bundleID: process.bundleID, attribute: attribute, original: false).filename)
        retain(record, reason: reason)
    }

    private func retain(_ record: DriverRendererRestoreRecord, reason: String) {
        pending.insert(record.process)
        recoveryReport.retain(record, reason: reason)
        if Self.retentionReasons.contains(reason) {
            recoveryReport.retained += 1
            guard record.recoveryReason != reason else { return }
            var saved = record; saved.recoveryReason = reason
            // A failed diagnostic update never authorizes AX, removes undo or
            // turns a deliberately retained leftover into an unsafe lease end.
            do { try save(saved) } catch { recoveryReport.reasonSaveFailed += 1 }
        } else { recoveryReport.failed += 1 }
    }

    func confirm(process: DriverRendererProcess, attribute: String) throws {
        guard writable else { throw DriverFault("AX_UNAVAILABLE", site: .rendererAxUnavailable3) }
        let record = DriverRendererRestoreRecord(pid: process.pid, processStart: process.processStart, bundleID: process.bundleID,
                                                attribute: attribute, original: false)
        try validate(record)
        guard unlinkat(directory, record.filename, 0) == 0, fsync(directory) == 0 else {
            throw DriverFault("DRIVER_INTERNAL", unhealthy: true, site: .rendererDriverInternal4)
        }
    }

    private func recordIOFailure(_ code: Int32) -> Error {
        if [EMFILE, ENFILE, EINTR, EAGAIN].contains(code) { return DriverRendererRecordIO.unavailable }
        return DriverFault("INVALID_PARAMS", site: .rendererInvalidParams3)
    }

    private func load(_ name: String) throws -> DriverRendererRestoreRecord {
        let fd = openat(directory, name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        guard fd >= 0 else {
            if errno == ENOENT { throw DriverRendererRecordIO.missing }
            throw recordIOFailure(errno)
        }
        defer { close(fd) }
        var info = stat()
        guard fstat(fd, &info) == 0 else { throw recordIOFailure(errno) }
        guard info.st_mode & S_IFMT == S_IFREG, info.st_uid == getuid(),
              info.st_mode & 0o7777 == 0o600, info.st_nlink == 1, info.st_size > 0, info.st_size <= 1024 else {
            throw DriverFault("INVALID_PARAMS", site: .rendererInvalidParams4)
        }
        var bytes = [UInt8](repeating: 0, count: 1025)
        let size = Darwin.read(fd, &bytes, bytes.count)
        guard size >= 0 else { throw recordIOFailure(errno) }
        guard size == info.st_size, size <= 1024 else { throw DriverFault("INVALID_PARAMS", site: .rendererInvalidParams5) }
        let data = Data(bytes.prefix(size))
        var object = try DriverJSON.decode(data)
        // Read RTW2B's spelling once, but all new records and reports use bundleId.
        if object["bundleId"] == nil, let legacy = object.removeValue(forKey: "bundleID") { object["bundleId"] = legacy }
        let required: Set<String> = ["pid", "processStart", "bundleId", "attribute", "original"]
        guard Set(object.keys) == required || Set(object.keys) == required.union(["recoveryReason"]) else { throw DriverFault("INVALID_PARAMS", site: .rendererInvalidParams6) }
        if object["recoveryReason"] != nil, !(object["recoveryReason"] is String) { throw DriverFault("INVALID_PARAMS", site: .rendererInvalidParams7) }
        let record = try JSONDecoder().decode(DriverRendererRestoreRecord.self,
            from: JSONSerialization.data(withJSONObject: object))
        try validate(record)
        guard record.filename == name else { throw DriverFault("INVALID_PARAMS", site: .rendererInvalidParams8) }
        return record
    }

    // Use an fd-relative enumeration even if an ancestor is renamed after init.
    // Records only inventory leftovers. This scan has no AX providers or writes.
    @discardableResult func recover(leasedProcess: DriverRendererProcess? = nil, onlyProcess: DriverRendererProcess? = nil, deadline: Double? = nil,
                                    check: () throws -> Void = {}) throws -> Int {
        scanned = false
        recoveryReport = DriverRendererRecoveryReport()
        pending.removeAll()
        try check()
        guard writable else { return 0 } // No AX, rename, deletion or activation under someone else's lock.
        let end = min(deadline ?? now() + 0.75, now() + 0.75)
        let scanFD = openat(directory, ".", O_RDONLY | O_DIRECTORY | O_CLOEXEC)
        guard scanFD >= 0, let stream = fdopendir(scanFD) else {
            if scanFD >= 0 { close(scanFD) }; recoveryReport.failed += 1; return 0
        }
        scanning = true; scanDirty = false
        defer {
            closedir(stream)
            scanning = false
            // Include successful mutations before timeout or cancellation.
            if scanDirty && fsync(directory) != 0 {
                recoveryReport.failed += 1; recoveryReport.complete = false; scanned = false
            }
        }
        let consumed = 0
        var scanFailed = false
        while true {
            try check()
            guard now() < end else { recoveryReport.failed += 1; return consumed }
            errno = 0
            guard let entry = readdir(stream) else {
                if errno != 0 { recoveryReport.failed += 1; scanFailed = true }
                break
            }
            let nameCapacity = Int(entry.pointee.d_namlen) + 1
            let name = withUnsafePointer(to: &entry.pointee.d_name) {
                $0.withMemoryRebound(to: CChar.self, capacity: nameCapacity) { String(cString: $0) }
            }
            guard name.hasPrefix("renderer-") else { continue }
            // Filename identity bounds lease-end I/O before open/fstat/read.
            if let process = onlyProcess {
                let names = DriverRenderer.attributes.map {
                    "renderer-\(process.pid)-\(process.processStart)-\($0).json"
                }
                guard names.contains(name) else { continue }
            }
            let record: DriverRendererRestoreRecord
            do { record = try load(name) }
            catch DriverRendererRecordIO.missing { recoveryReport.skipped += 1; continue }
            catch DriverRendererRecordIO.unavailable {
                // Resource pressure and interrupted I/O do not invalidate undo.
                recoveryReport.failed += 1; scanFailed = true; continue
            }
            catch {
                try check()
                guard now() < end else { recoveryReport.failed += 1; return consumed }
                // Keep the exact bad entry (including links and directories) for diagnosis.
                if renameat(directory, name, directory, ".quarantine-" + UUID().uuidString) == 0 {
                    recoveryReport.quarantined += 1
                    scanDirty = true
                } else { recoveryReport.failed += 1; scanFailed = true }
                continue
            }
            let state = processState(record.pid)
            try check()
            guard now() < end else { recoveryReport.failed += 1; recoveryReport.retain(record, reason: "deadline"); return consumed }
            switch state {
            case .running(let start) where start == record.processStart:
                break
            case .gone, .running:
                // Exit or a different kernel start means the attribute went
                // with the old process. Pruning never reads or writes AX.
                if unlinkat(directory, name, 0) == 0 {
                    recoveryReport.pruned += 1
                    scanDirty = true
                } else {
                    recoveryReport.retain(record, reason: "remove-failed")
                    recoveryReport.failed += 1; scanFailed = true
                }
                continue
            case .unavailable:
                recoveryReport.retain(record, reason: "process-unavailable")
                recoveryReport.failed += 1; scanFailed = true; continue
            }
            try check()
            guard now() < end else { recoveryReport.failed += 1; return consumed }
            if let leased = leasedProcess, record.pid == leased.pid, record.processStart == leased.processStart {
                // A conflicting bundle at the same kernel identity also blocks activation.
                pending.insert(leased)
            }
            retain(record, reason: record.recoveryReason ?? "recovery-disabled")
        }
        scanned = !scanFailed
        recoveryReport.complete = !scanFailed
        return consumed
    }
}

// The parent constructs this only after approval and acquisition of the window
// lease. The parent renews it at send. A crash or parent death leaves records
// for inventory and pruning; the next helper never writes AX from a record.
struct DriverRendererLease {
    let pid: Int
    let processStart: String
    let bundleID: String
    let check: () throws -> Void
    var restoreStore: DriverRendererRestoreStore? = nil
    let armRestore: (String) throws -> Void
    let confirmRestored: (String) throws -> Void

    var process: DriverRendererProcess { DriverRendererProcess(pid: pid, processStart: processStart, bundleID: bundleID) }

}

struct DriverRendererSnapshot {
    let nodes: Int
    let hasField: Bool
    let truncated: Bool
    let depthLimited: Bool
    var webRenderer: Bool = false
    var hasPageControl = false
    var thin: Bool { nodes > 0 && nodes <= 20 && !hasField && !hasPageControl && !truncated && !depthLimited }
    // The walk went through and the window's page isn't in it (DriverTree). `truncated` here means any other cut.
    var lacksPage: Bool = false
    var verdict: DriverObject { ["web": webRenderer, "thin": thin, "complete": !truncated && !depthLimited && !lacksPage] }
}

// chromium2: Chrome, Helium, Edge, Brave, Arc and Electron build their pages' accessibility only after a client asks the
// application for its role (accessibilityRole in chrome_browser_application_mac.mm). Until then a read shows the app's own
// buttons and no page, however often it is repeated (2026-12-24: 9 of 9 reads on 3 fresh starts of Chrome 159). The page
// then comes from its own process a moment later. A tab that was hidden can lose its page and get it back when shown, so
// the wait belongs to every read that lacks one, not only to the first.
struct DriverPageProviders {
    let ask: () -> Void
    // Returns when the page is there or the seconds are over. false: it didn't wait, so the tree in hand is still fresh.
    let wait: (Double) throws -> Bool
}

enum DriverPage {
    static let cap = 2.0
    // Left for the walk that follows the wait and for the reply. An ordinary read has 5 s in all.
    static let walkReserve = 2.5
    static let missing = "page-missing"
    // `subrole` as the walk's strict query read it (driverWindowPolicy). nil is unknown and counts as an ordinary window. Only
    // a subrole that names something else, a dialog or a panel, has no page to miss.
    static func lacks(shown: Bool, cut: Bool, subrole: String?) -> Bool {
        !shown && !cut && (subrole == nil || subrole == kAXStandardWindowSubrole)
    }
    // Every build of Gecko ships its engine as this one library.
    static func shipsGecko(_ app: URL) -> Bool {
        FileManager.default.fileExists(atPath: app.appendingPathComponent("Contents/MacOS/XUL").path)
    }
    // Every build of Chromium ships its ICU data inside its framework, whatever the app and the framework are called.
    static func shipsChromium(_ app: URL, ifUnreadable: Bool = false) -> Bool {
        let folder = app.appendingPathComponent("Contents/Frameworks")
        let names: [String]
        do { names = try FileManager.default.contentsOfDirectory(atPath: folder.path) }
        catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            return ifUnreadable && !FileManager.default.fileExists(atPath: folder.deletingLastPathComponent().path)
        } catch { return ifUnreadable }
        return names.contains { $0.hasSuffix(".framework") &&
            FileManager.default.fileExists(atPath: folder.appendingPathComponent($0 + "/Resources/icudtl.dat").path) }
    }
}

struct DriverRendererProviders {
    // The helper checks its request and parent binding, plus process identity.
    // These AX calls must each have their own bounded messaging timeout.
    let identity: () throws -> Void
    let processIdentity: () throws -> Void
    let read: (String) throws -> Bool?
    let settable: (String) throws -> Bool
    let write: (String, Bool) throws -> Void
    let remaining: () -> Double
    let wait: (Double) throws -> Void
    var processMatches: (() throws -> Bool)? = nil
    var assistive: DriverRendererAssistiveProviders = .live
    // nil unless the process ships Chromium.
    var page: DriverPageProviders? = nil
}

enum DriverRenderer {
    static let attributes = ["AXManualAccessibility", "AXEnhancedUserInterface"]
    // Two attributes, each with a 250 ms write and readback, plus reply time.
    static let cleanupReserve = 1.25

    static func read<T>(lease: DriverRendererLease?, providers: DriverRendererProviders,
                        note: (String) -> Void = { _ in },
                        changed: (String) -> Void = { _ in },
                        inspect: (T) -> DriverRendererSnapshot, walk: (Double) throws -> T) throws -> T {
        func check() throws {
            if let lease = lease {
                guard lease.pid > 0, !lease.processStart.isEmpty, !lease.bundleID.isEmpty else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=renderer-lease", site: .rendererIdentityChanged) }
                try lease.check()
            }
            try providers.identity()
        }
        // Inventory crash leftovers before this helper can produce new mutations.
        try check()
        try lease?.restoreStore?.recover(leasedProcess: lease?.process,
            deadline: ProcessInfo.processInfo.systemUptime + max(0, min(0.75, providers.remaining())), check: check)
        try check()
        providers.page?.ask()
        var first = try walk(0)
        try check()
        // After any wait the window is walked again, so a page that never came doesn't leave a tree from before the wait.
        if let page = providers.page, inspect(first).lacksPage,
           try page.wait(max(0, min(DriverPage.cap, providers.remaining() - DriverPage.walkReserve))) {
            try check()
            first = try walk(0)
            try check()
        }
        guard inspect(first).thin else { return first }
        try check()
        var result = try walk(0) // Both attributes remain untouched on the plain retry.
        try check()
        guard inspect(result).thin else { return result }
        guard let lease = lease, let store = lease.restoreStore, store.allowsActivation(lease.process) else {
            note("activation-recovery-unavailable"); return result
        }
        var armed = [String](), attempted = Set<String>(), failure: Error?
        do {
            for name in attributes {
                guard inspect(result).thin else { break }
                if name == attributes[1] && !inspect(result).webRenderer { continue }
                try check()
                let original: Bool?, settable: Bool
                do {
                    original = try providers.read(name)
                    try check()
                    settable = original == false ? try providers.settable(name) : false
                } catch let fault as DriverFault where fault.code == "AX_UNAVAILABLE" && attempted.isEmpty {
                    try check(); note("activation-probe-failed"); return result
                }
                guard original == false, settable else { continue }
                try check()
                // Include the walk as well as write/readback, wait and cleanup.
                guard providers.remaining() >= 2 + cleanupReserve + 0.5 + 1 else {
                    note("activation-budget-skipped"); continue
                }
                try lease.armRestore(name)
                try store.arm(process: lease.process, attribute: name)
                armed.append(name)
                try check()
                guard providers.remaining() >= 2 + cleanupReserve + 0.5 + 1 else { throw DriverFault("DEADLINE_EXCEEDED", site: .rendererDeadlineExceeded) }
                attempted.insert(name)
                try providers.write(name, true)
                try check()
                if try providers.read(name) == true {
                    changed(name)
                    guard providers.remaining() >= 2 + cleanupReserve + 1 else { throw DriverFault("DEADLINE_EXCEEDED", site: .rendererDeadlineExceeded2) }
                    try providers.wait(2)
                }
                try check()
                guard providers.remaining() > cleanupReserve else { throw DriverFault("DEADLINE_EXCEEDED", site: .rendererDeadlineExceeded3) }
                result = try walk(cleanupReserve)
                try check()
            }
            try check()
        } catch { failure = error }

        var cleanupFailed = false
        var cleaned = [String]()
        for name in armed.reversed() {
            var stage = 1 // identity or explicit retention
            func keep(_ reason: String) throws {
                stage = 2
                try store.keep(process: lease.process, attribute: name, reason: reason)
                note("activation-cleanup-retained:" + reason)
            }
            do {
                // An armed record alone never grants permission to write AX.
                guard attempted.contains(name) else { cleaned.append(name); continue }
                // The request callback checks deadline, parent and window binding.
                do { try check() }
                catch { try keep("lease-unavailable"); continue }
                if let matches = providers.processMatches, try !matches() {
                    try keep("identity-changed"); continue
                }
                try providers.processIdentity()
                stage = 3
                let current = try providers.read(name)
                // A rejected or ignored enable may leave the original false.
                // Forget that record without issuing an unnecessary undo write.
                if current == false { cleaned.append(name); continue }
                guard current == true else {
                    try keep("value-changed-since"); continue
                }
                guard providers.assistive.permitsCleanup() else {
                    try keep("assistive-technology-running"); continue
                }
                // Recheck authorization and process after the value and assistive probes.
                stage = 4
                do { try check() }
                catch { try keep("lease-unavailable"); continue }
                if let matches = providers.processMatches, try !matches() {
                    try keep("identity-changed"); continue
                }
                try providers.processIdentity()
                stage = 5
                try providers.write(name, false)
                stage = 6
                if let matches = providers.processMatches, try !matches() { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=renderer-process", site: .rendererIdentityChanged2) }
                try providers.processIdentity()
                guard try providers.read(name) == false else { throw DriverFault("AX_UNAVAILABLE", site: .rendererAxUnavailable4) }
                cleaned.append(name)
            } catch {
                cleanupFailed = true
                DriverRefusalDiagnostics.rendererCleanup(name, stage: stage, failure: failure, cleanup: error, web: inspect(result).webRenderer)
            }
        }
        // Confirm only attributes this read actually restored. Policy retention
        // leaves its record intact and is separate from an AX or I/O failure.
        if !cleanupFailed {
            for name in cleaned {
                do {
                    try lease.confirmRestored(name)
                    try store.confirm(process: lease.process, attribute: name)
                } catch {
                    cleanupFailed = true
                    DriverRefusalDiagnostics.rendererCleanup(name, stage: 7, failure: failure, cleanup: error, web: inspect(result).webRenderer)
                }
            }
        }
        if cleanupFailed { throw DriverFault("DRIVER_INTERNAL", unhealthy: true, site: .rendererDriverInternal5) }
        if let failure = failure { throw failure }
        if inspect(result).thin { note("tree-still-thin") }
        return result
    }
}

extension DriverCore {
    func rendererSnapshot(_ result: DriverObject, params: DriverObject) -> DriverRendererSnapshot {
        guard let id = params["windowId"] as? String, let read = driverInteger(result["readId"]),
              let map = maps[id], map.id == read else {
            return DriverRendererSnapshot(nodes: 0, hasField: false, truncated: true, depthLimited: false)
        }
        // A large menu bar must not disguise a thin renderer window.
        let nodes = map.elements.values.filter { $0.root.same(map.root) }
        let fields: Set<String> = ["AXTextField", "AXTextArea", "AXComboBox", "AXSecureTextField", "AXSearchField"]
        return DriverRendererSnapshot(nodes: nodes.count, hasField: nodes.contains { fields.contains($0.role) || $0.secure },
            truncated: map.truncated && !map.lacksPage, depthLimited: (driverInteger(params["depth"]) ?? 64) < 64,
            webRenderer: nodes.contains { ["AXWebArea", "AXHTMLContent"].contains($0.role) },
            hasPageControl: map.hasPageControl,
            lacksPage: map.lacksPage)
    }
    // RT8 calls this from its leased read path. Raw readTree stays unchanged.
    // Providers are internal dependencies, never caller-controlled tool params.
    func readRendererTree(_ params: DriverObject, request: DriverRequest, lease: DriverRendererLease?,
                          providers injected: DriverRendererProviders? = nil, admission: DriverRequest? = nil) throws -> DriverObject {
        var evictedRead: DriverReadMap?
        if params["reuseIfUnchanged"] == nil, let id = params["windowId"] as? String {
            evictedRead = maps.removeValue(forKey: id)
        }
        try request.check()
        try session.checkBeforeDesktop(allowLocked: request.allowLocked)
        let bound = try boundWindow(params, request: request)
        guard let pid = driverInteger(bound.window["pid"]), let start = bound.window["processStart"] as? String,
              let id = bound.window["windowId"] as? String else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=renderer-window", site: .rendererIdentityChanged3) }
        if let lease = lease {
            guard lease.pid == pid, lease.processStart == start,
                  lease.bundleID == bound.window["bundleId"] as? String else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=renderer-lease", site: .rendererIdentityChanged4) }
        }
        let authorization = lease.map { original in
            DriverRendererLease(pid: original.pid, processStart: original.processStart, bundleID: original.bundleID, check: {
                try request.check(); try original.check()
            }, restoreStore: original.restoreStore, armRestore: original.armRestore, confirmRestored: original.confirmRestored)
        }
        let providers = injected ?? rendererProviders(bound, request: request, lease: authorization, admission: admission ?? request)
        // Even an injected AX provider cannot bypass the adapter's binding check.
        let checked = DriverRendererProviders(identity: {
            _ = try self.inventory.recheck(bound.window)
            try providers.identity()
        }, processIdentity: providers.processIdentity, read: providers.read, settable: providers.settable, write: providers.write,
            remaining: { min(request.remaining, providers.remaining()) }, wait: providers.wait, processMatches: providers.processMatches,
            assistive: providers.assistive, page: providers.page)
        do {
            var notes = [String](), changed = false
            func snapshot(_ result: DriverObject) -> DriverRendererSnapshot {
                self.rendererSnapshot(result, params: params)
            }
            var result: DriverObject = try DriverRenderer.read(lease: authorization, providers: checked, note: { notes.append($0) },
                changed: { _ in changed = true }, inspect: snapshot, walk: { reserve in
                try request.check()
                try lease?.check()
                let retry = reserve > 0 ? DriverRequest(copying: request, method: request.operation,
                    params: params, reserving: reserve) : request
                // The earlier deadline covers binding and final checks as well
                // as the walk, including the AX per-call timeout slices.
                try retry.check()
                return try self.readTree(params, request: retry, lineageFrom: evictedRead)
            })
            if !notes.isEmpty { result["rendererNotes"] = notes }
            result["rendererAttributeChanged"] = changed
            // Observation only, derived from the final retained window map.
            // A missing web role is not proof that an app is native.
            let final = snapshot(result)
            result["renderer"] = final.verdict
            if final.webRenderer && !final.depthLimited { pagelessWindows.removeValue(forKey: id) }
            return result
        } catch {
            maps.removeValue(forKey: id)
            throw error
        }
    }

    // One stat per framework, once per process: 0.9 ms on average over the 112 apps on this Mac (2026-12-24).
    private func isChromium(pid: pid_t, start: String) -> Bool {
        let key = "\(pid) \(start)"
        if let known = chromiumProcesses[key] { return known }
        guard let url = NSRunningApplication(processIdentifier: pid)?.bundleURL else { return false }
        let answer = DriverPage.shipsChromium(url)
        chromiumProcesses[key] = answer
        return answer
    }
    // Chromium and Gecko put an Accessibility text write into the field it names, whatever has the focus.
    func fillsUnfocused(_ window: DriverObject) -> Bool {
        guard let pid = driverInteger(window["pid"]).flatMap({ pid_t(exactly: $0) }), let start = window["processStart"] as? String else { return false }
        return isChromium(pid: pid, start: start) || NSRunningApplication(processIdentifier: pid)?.bundleURL.map(DriverPage.shipsGecko) == true
    }
    private func pageProviders(_ bound: DriverBoundWindow, app: AXUIElement, request: DriverRequest, lease: DriverRendererLease?) -> DriverPageProviders? {
        guard let pid = driverInteger(bound.window["pid"]).flatMap({ pid_t(exactly: $0) }), let start = bound.window["processStart"] as? String,
              let id = bound.window["windowId"] as? String, isChromium(pid: pid, start: start) else { return nil }
        let now = { ProcessInfo.processInfo.systemUptime }
        return DriverPageProviders(ask: {
            // The question is the switch. The answer is always the same, so nothing reads it.
            AXUIElementSetMessagingTimeout(app, 0.25)
            var role: CFTypeRef?
            AXUIElementCopyAttributeValue(app, kAXRoleAttribute as CFString, &role)
        }, wait: { seconds in
            // One wait per window: a window that has no page (Chrome's Task Manager) doesn't cost every read 2 s.
            if let prior = self.pagelessWindows[id], prior.same(bound.root) { return false }
            guard seconds > 0 else { return false }
            // Chromium announces a page that has arrived only to a focused window (ShouldFireLoadCompleteNotification), and
            // Glide reads in the background. So look, which takes a few reads of the window's own controls each time.
            let end = now() + seconds
            while now() < end {
                if try DriverRendererHold.shows("AXWebArea", in: bound.root, pid: pid, before: end, depth: 32, nodes: 2048, siblings: 1024,
                                                check: request.checkStop) == true { return true }
                try lease?.check()
                try request.pause(max(0, min(0.05, end - now())))
            }
            self.pagelessWindows[id] = bound.root
            return true
        })
    }

    // `admission` is the authenticated request the gate scopes (its `args` lease
    // envelope intact); `request` may be the copy without `args` the tree read uses.
    private func rendererProviders(_ bound: DriverBoundWindow, request: DriverRequest, lease: DriverRendererLease?,
                                   admission: DriverRequest) -> DriverRendererProviders {
        // Fixture mode must never accidentally create an AX handle for a real PID.
        let app = inventory.fixture == nil ? AXUIElementCreateApplication(pid_t(driverInteger(bound.window["pid"])!)) : nil
        func timeout() { if let app = app { AXUIElementSetMessagingTimeout(app, 0.25) } }
        let processIdentity = { () throws -> Void in
            if let app = app {
                var pid: pid_t = 0
                guard AXUIElementGetPid(app, &pid) == .success,
                      Int(pid) == driverInteger(bound.window["pid"]),
                      driverStart(pid) == bound.window["processStart"] as? String,
                      DriverAppIdentity.listed(pid, bundle: bound.window["bundleId"] as? String ?? "", before: DriverIdentityBudget.now + request.remaining) else {
                    throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=renderer-process", site: .rendererIdentityChanged5)
                }
            }
        }
        return DriverRendererProviders(identity: processIdentity, processIdentity: processIdentity, read: { name in
            guard let app = app else { return nil }
            timeout(); var value: CFTypeRef?
            let status = AXUIElementCopyAttributeValue(app, name as CFString, &value)
            if status == .attributeUnsupported || status == .noValue { return nil }
            guard status == .success else { var fault = DriverFault("AX_UNAVAILABLE", site: .rendererAxUnavailable5); fault.axAttribute = DriverRefusalDiagnostics.attribute(name); fault.axError = status.rawValue; throw fault }
            return driverBoolean(value)
        }, settable: { name in
            guard let app = app else { return false }
            timeout(); var value = DarwinBoolean(false)
            let status = AXUIElementIsAttributeSettable(app, name as CFString, &value)
            if status == .attributeUnsupported { return false }
            guard status == .success else { var fault = DriverFault("AX_UNAVAILABLE", site: .rendererAxUnavailable6); fault.axAttribute = DriverRefusalDiagnostics.attribute(name); fault.axError = status.rawValue; throw fault }
            return value.boolValue
        }, write: { name, value in
            guard app != nil else { throw DriverFault("AX_UNAVAILABLE", site: .rendererAxUnavailable7) }
            // L3 (P6): DriverRenderer.read has already checked the lease, the
            // assistive state, the current value and the process (D83). The gate
            // writes one closed attribute on this process's application element,
            // and restores only an attribute this read's ticket enabled.
            guard let attribute = DriverGateRendererAttribute(rawValue: name) else {
                throw DriverFault("AX_UNAVAILABLE", site: .rendererGateAttributeUnknown)
            }
            timeout()
            try processIdentity()
            // Review 5, Astra 7: admit the original request; the gate compares its
            // parameters with the authenticated ones, including the lease envelope.
            let ticket = try DriverGate.admit(admission)
            do { _ = try DriverGate.post(.rendererMode(value, attribute: attribute), ticket) }
            catch let failed as DriverFault where driverGateOSWriteFailed(failed) {
                var fault = DriverFault("AX_UNAVAILABLE", site: .rendererAxUnavailable8); fault.axAttribute = DriverRefusalDiagnostics.attribute(name); throw fault
            }
        }, remaining: { request.remaining }, wait: { duration in
            let end = ProcessInfo.processInfo.systemUptime + duration
            while ProcessInfo.processInfo.systemUptime < end {
                try request.check(); try lease?.check()
                guard request.remaining > DriverRenderer.cleanupReserve else { throw DriverFault("DEADLINE_EXCEEDED", site: .rendererDeadlineExceeded4) }
                Thread.sleep(forTimeInterval: max(0, min(0.025, end - ProcessInfo.processInfo.systemUptime)))
            }
        }, processMatches: {
            guard self.inventory.fixture == nil else { return true }
            let pid = pid_t(driverInteger(bound.window["pid"])!)
            return driverStart(pid) == bound.window["processStart"] as? String &&
                DriverAppIdentity.listed(pid, bundle: bound.window["bundleId"] as? String ?? "", before: DriverIdentityBudget.now + request.remaining)
        }, page: app.flatMap { pageProviders(bound, app: $0, request: request, lease: lease) })
    }
}

// One service per authenticated helper. Tokens identify parent-held leases;
// durable files only inventory leftovers and never substitute for authority.
final class DriverRendererService {
    let store: DriverRendererRestoreStore?
    private let parent = getppid()
    private var leases: [String: DriverRendererWireLease] = [:]
    private let providers: ((DriverBoundWindow, DriverRequest) -> DriverRendererProviders)?

    init(store: DriverRendererRestoreStore?,
         providers: ((DriverBoundWindow, DriverRequest) -> DriverRendererProviders)? = nil) {
        self.store = store; self.providers = providers
    }

    fileprivate func prepareRead(_ request: DriverRequest, core: DriverCore) throws -> (DriverRequest, DriverRendererLease?, DriverBoundWindow?) {
        let combined = request.operation == "getAXStateAndScreenshot"
        var optional: Set<String> = ["depth", "budgetMs", "args", "reuseIfUnchanged", "menuRequests"]
        if combined { optional.formUnion(["format", "scale"]) }
        else { optional.formUnion(["bindWitness", "incrementalFrom", "launchReread", "menuReadId", "navigationProbeMs", "addressFocusProbe", "arrivalProbe"]) }
        try request.keys(["windowId", "processStart"], optional: optional)
        let enabled = request.params["args"] != nil
        guard !enabled || request.params["addressFocusProbe"] == nil else { throw request.invalidParams("params") }
        guard request.params["launchReread"] == nil || driverBoolean(request.params["launchReread"]) != nil else { throw request.invalidParams("launchReread") }
        var params = request.params
        params.removeValue(forKey: "args")
        let clean = DriverRequest(copying: request, method: request.operation, params: params)
        var lease: DriverRendererLease?
        var bound: DriverBoundWindow?
        if enabled {
            let envelope = try DriverRendererWireLease.envelope(request.params, read: true)
            let wire = try DriverRendererWireLease(envelope["lease"])
            let window = try core.boundWindow(params, request: clean)
            func check() throws {
                try clean.check()
                guard self.parent > 1, getppid() == self.parent else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=renderer-parent", site: .rendererIdentityChanged6) }
                let current = try core.inventory.recheck(window.window)
                guard driverInteger(current["pid"]) == wire.pid,
                      current["processStart"] as? String == wire.processStart,
                      current["bundleId"] as? String == wire.bundleID else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=renderer-window", site: .rendererIdentityChanged7) }
                if core.inventory.fixture == nil {
                    guard driverStart(pid_t(wire.pid)) == wire.processStart,
                          DriverAppIdentity.listed(pid_t(wire.pid), bundle: wire.bundleID, before: DriverIdentityBudget.now + clean.remaining) else {
                        throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=renderer-process", site: .rendererIdentityChanged8)
                    }
                }
            }
            try check()
            if let prior = leases[wire.token], prior != wire { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=renderer-token", site: .rendererIdentityChanged9) }
            leases[wire.token] = wire
            // The hold already armed this lease's undo. A nested activation scan would classify that live record
            // as a crash leftover and block the next hold even after this one confirmed its restore.
            lease = DriverRendererLease(pid: wire.pid, processStart: wire.processStart, bundleID: wire.bundleID,
                check: check, restoreStore: holds[wire.token] == nil ? store : nil,
                armRestore: { _ in try check() }, confirmRestored: { _ in })
            bound = window
        }
        return (clean, lease, bound)
    }

    func read(_ request: DriverRequest, core: DriverCore, capture: DriverCaptureService? = nil) throws -> DriverObject {
        let (clean, lease, bound) = try prepareRead(request, core: core)
        let params = clean.params, combined = request.operation == "getAXStateAndScreenshot"
        let injectedProviders: DriverRendererProviders?
        if let bound = bound { injectedProviders = providers?(bound, clean) } else { injectedProviders = nil }
        let tree: () throws -> DriverObject = {
            if lease != nil {
                let first = try core.readRendererTree(params, request: clean, lease: lease,
                    providers: injectedProviders, admission: request)
                if combined { return first }
                return try core.readColdLaunchTree(params, request: clean, initial: first,
                    beforeRetry: { try lease?.check() })
            }
            var result = try combined ? core.readTree(params, request: clean) : core.readColdLaunchTree(params, request: clean)
            result["renderer"] = core.rendererSnapshot(result, params: params).verdict
            return result
        }
        do {
            if let capture = capture {
                return try capture.read(request: clean, combined: true,
                    bind: { try core.boundWindow(params, request: clean).window }, tree: tree)
            }
            return try tree()
        } catch {
            if let id = params["windowId"] as? String { core.maps.removeValue(forKey: id) }
            throw error
        }
    }

    // gopen5 (sleight-arch ruling 1): Firefox's open holds enhanced UI from before Cmd+T through Return. The begin
    // arms the restore record, posts the enable through the gate and confirms it only by effect: the window's tab group
    // appears within 2 s. The end posts the restore and confirms it only by effect: the chrome drops back within 0.5 s.
    // Anything else keeps the restore record, and the reply says the restore is unconfirmed.
    private var holds: [String: (window: DriverBoundWindow?, process: DriverRendererProcess, began: Double)] = [:]

    func hold(_ request: DriverRequest, core: DriverCore) throws -> DriverObject {
        try request.keys(["windowId", "processStart", "args"])
        let hold = try DriverRendererHold.envelope(request.params)
        let wire = hold.lease, name = DriverRendererHold.attribute.rawValue
        guard parent > 1, getppid() == parent else {
            throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=renderer-parent", site: .rendererHoldParentChanged)
        }
        if let prior = leases[wire.token], prior != wire {
            throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=renderer-token", site: .rendererHoldTokenChanged)
        }
        let process = DriverRendererProcess(pid: wire.pid, processStart: wire.processStart, bundleID: wire.bundleID)
        var params = request.params
        params.removeValue(forKey: "args")
        let clean = DriverRequest(copying: request, method: request.operation, params: params)
        func chrome(_ window: DriverBoundWindow?, within seconds: Double, visible: Bool) -> Bool {
            guard let window else { return false }
            let end = ProcessInfo.processInfo.systemUptime + seconds
            repeat {
                if DriverRendererHold.chromeVisible(window.root, pid: pid_t(wire.pid), before: end) == visible { return true }
                Thread.sleep(forTimeInterval: 0.05)
            } while ProcessInfo.processInfo.systemUptime < end
            return false
        }
        // The restore write goes through the gate's hold for this lease. Confirmed only when the chrome was seen and then
        // drops back within 0.5 s; otherwise the restore record stays and the reply says the restore is unconfirmed.
        func restore(_ window: DriverBoundWindow?, began: Double, sawChrome: Bool) -> DriverObject {
            var reply: DriverObject = ["held": false, "attempted": true, "holdMs": (ProcessInfo.processInfo.systemUptime - began) * 1000]
            func unconfirmed(_ reason: String) -> DriverObject {
                try? store?.keep(process: process, attribute: name, reason: reason)
                reply["restored"] = false; reply["reason"] = reason
                return reply
            }
            do {
                let ticket = try DriverGate.admit(request)
                _ = try DriverGate.post(.rendererMode(false, attribute: DriverRendererHold.attribute), ticket)
            } catch {
                // A process that ended took its attribute with it (gopen5 r2, Sonnet B5).
                if !DriverGate.rendererHeld(wire.token), driverStart(pid_t(wire.pid)) != wire.processStart {
                    holds.removeValue(forKey: wire.token)
                    try? store?.confirm(process: process, attribute: name)
                    reply["restored"] = true; reply["reason"] = "process-ended"
                    return reply
                }
                return unconfirmed("restore-refused")
            }
            holds.removeValue(forKey: wire.token)
            guard sawChrome else { return unconfirmed("enable-unconfirmed") }
            guard chrome(window, within: 0.5, visible: false) else { return unconfirmed("restore-unconfirmed") }
            do { try store?.confirm(process: process, attribute: name) } catch { return unconfirmed("record-unconfirmed") }
            reply["restored"] = true
            return reply
        }
        switch hold.phase {
        case .end:
            guard DriverGate.rendererHeld(wire.token) else {
                holds.removeValue(forKey: wire.token)
                // No held attribute in this helper. A record left by an earlier attempt still says the restore is open.
                if let store, (try? store.keep(process: process, attribute: name, reason: "no-hold")) != nil {
                    return ["held": false, "attempted": false, "restored": false, "reason": "record-retained"]
                }
                return ["held": false, "attempted": false, "restored": true, "reason": "no-hold"]
            }
            let held = holds[wire.token]
            let window = held?.window ?? (try? core.boundWindow(params, request: clean))
            return restore(window, began: held?.began ?? ProcessInfo.processInfo.systemUptime, sawChrome: held?.window != nil)
        case .begin:
            guard holds[wire.token] == nil, !DriverGate.rendererHeld(wire.token) else {
                throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=renderer-token", site: .rendererHoldAlreadyHeld)
            }
            let window = try core.boundWindow(params, request: clean)
            guard window.window["bundleId"] as? String == DriverRendererHold.bundle, wire.bundleID == DriverRendererHold.bundle,
                  driverInteger(window.window["pid"]) == wire.pid, window.window["processStart"] as? String == wire.processStart else {
                throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=renderer-window", site: .rendererHoldIdentityChanged)
            }
            leases[wire.token] = wire
            let began = ProcessInfo.processInfo.systemUptime
            // Only a readable bare window gets a hold. Chrome another client turned on is never turned off by this one,
            // and an unreadable baseline cannot tell the two apart.
            switch DriverRendererHold.chromeVisible(window.root, pid: pid_t(wire.pid), before: began + 0.25) {
            case true?: return ["held": false, "attempted": false, "reason": "chrome-visible"]
            case nil: return ["held": false, "attempted": false, "reason": "chrome-unreadable"]
            case false?: break
            }
            guard let store, store.allowsActivation(process) else {
                return ["held": false, "attempted": false, "reason": "activation-unavailable"]
            }
            try store.arm(process: process, attribute: name)
            // The service's record precedes the write, so a refusal after it still leaves the end able to restore.
            holds[wire.token] = (window: nil, process: process, began: began)
            do {
                let ticket = try DriverGate.admit(request)
                _ = try DriverGate.post(.rendererMode(true, attribute: DriverRendererHold.attribute), ticket)
            } catch {
                if !DriverGate.rendererHeld(wire.token) {
                    // The gate holds nothing, so nothing was written. Its unused record goes, as the read path's does,
                    // so it never blocks a later activation (gopen5 r2, Sonnet).
                    holds.removeValue(forKey: wire.token)
                    try? store.confirm(process: process, attribute: name)
                }
                throw error
            }
            guard chrome(window, within: 2, visible: true) else {
                var reply = restore(window, began: began, sawChrome: false)
                reply["held"] = false
                return reply
            }
            holds[wire.token] = (window: window, process: process, began: began)
            return ["held": true, "attempted": true, "enableMs": (ProcessInfo.processInfo.systemUptime - began) * 1000]
        }
    }

    func restore(_ request: DriverRequest) throws -> DriverObject {
        try request.keys(["args"])
        let wire = try DriverRendererWireLease(DriverRendererWireLease.envelope(request.params, read: false)["lease"])
        if let prior = leases[wire.token], prior != wire { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=renderer-token", site: .rendererIdentityChanged10) }
        guard let store = store, store.writable else {
            // Neither case can arm a write in this service, so there is no undo to await.
            leases.removeValue(forKey: wire.token)
            return ["restored": true, "retained": 0, "token": wire.token, "recovery": ["available": false]]
        }
        let process = DriverRendererProcess(pid: wire.pid, processStart: wire.processStart, bundleID: wire.bundleID)
        // Ordinary in-read cleanup undoes this helper's own writes. Leftover
        // records retained by policy are separate from failed restoration and
        // cannot make the parent's lease ending unsafe.
        try store.recover(leasedProcess: process, onlyProcess: process,
            deadline: ProcessInfo.processInfo.systemUptime + min(0.75, request.remaining), check: { try request.check() })
        let restored = store.recoveryReport.complete && store.recoveryReport.failed == 0
        if restored { leases.removeValue(forKey: wire.token) }
        return ["restored": restored, "retained": store.recoveryReport.retained,
                "token": wire.token, "recovery": store.recoveryReport.object]
    }
}

extension DriverRuntime {
    func registerRenderer(service injected: DriverRendererService? = nil, captureBackend: DriverCaptureBackend? = nil,
                          startup: (() throws -> DriverRendererRestoreStore)? = nil) {
        // Fixture startup cannot create or inspect the owner's runtime bank.
        var store: DriverRendererRestoreStore?
        if injected == nil && (core.inventory.fixture == nil || startup != nil) {
            do { store = try startup?() ?? DriverRendererRestoreStore.startup() }
            catch { fputs("sleight: renderer recovery state unavailable; activation disabled.\n", stderr) }
        }
        let service = injected ?? DriverRendererService(store: store)
        checkCaptureLease = { request, core in _ = try service.prepareRead(request, core: core) }
        register(method: "health") { request, core in
            try request.keys([])
            var result = core.health(); result["methods"] = self.methods
            result["rendererRecovery"] = service.store?.recoveryReport.object ?? ["available": false]
            return result
        }
        if let report = store?.recoveryReport, report.retained > 0 || report.failed > 0 || !report.complete || !report.dropped.isEmpty {
            if let data = try? JSONSerialization.data(withJSONObject: report.object, options: [.sortedKeys]),
               let text = String(data: data, encoding: .utf8) { fputs("sleight: renderer recovery: \(text)\n", stderr) }
        }
        let capture = DriverCaptureService(backend: captureBackend ?? DriverWindowCaptureBackend())
        register(method: "getAXState") { request, core in try service.read(request, core: core) }
        register(method: "getAXStateAndScreenshot") { request, core in
            if core.inventory.fixture != nil && captureBackend == nil { throw DriverFault("SCREEN_RECORDING_REQUIRED", site: .rendererScreenRecordingRequired) }
            return try service.read(request, core: core, capture: capture)
        }
        register(method: "rendererRestore") { request, _ in try service.restore(request) }
        register(method: "rendererHold") { request, core in try service.hold(request, core: core) }
    }
}

extension DriverRendererHold {
    // The window shows a tab group within a bounded walk: Firefox's chrome is exposed to AX. nil means unreadable,
    // which confirms neither side. Its own AX timeouts, so a cleanup after Stop can still sample the effect.
    static func chromeVisible(_ root: DriverNode, pid: pid_t, before deadline: Double) -> Bool? {
        if let fake = root.fake { return fakeTabGroup(fake, depth: 0) }
        return shows("AXTabGroup", in: root, pid: pid, before: deadline, depth: 7, nodes: 192, siblings: 64, check: {})
    }
    // Whether an element with this role is in the window, above any page's own content.
    static func shows(_ wanted: String, in root: DriverNode, pid: pid_t, before deadline: Double, depth: Int, nodes: Int, siblings: Int,
                      check: () throws -> Void) rethrows -> Bool? {
        guard let ax = root.ax else { return nil }
        var pending: [(node: AXUIElement, depth: Int)] = [(ax, 0)], seen = 0
        while let next = pending.popLast() {
            let left = deadline - ProcessInfo.processInfo.systemUptime
            guard left > 0, seen < nodes else { return nil }
            try check()
            seen += 1
            AXUIElementSetMessagingTimeout(next.node, Float(min(0.05, left)))
            var owner: pid_t = 0, role: CFTypeRef?, children: CFTypeRef?
            guard AXUIElementGetPid(next.node, &owner) == .success, owner == pid,
                  AXUIElementCopyAttributeValue(next.node, kAXRoleAttribute as CFString, &role) == .success else { return nil }
            let name = role as? String
            if name == wanted { return true }
            guard next.depth < depth, name != "AXWebArea" else { continue }
            let status = AXUIElementCopyAttributeValue(next.node, kAXChildrenAttribute as CFString, &children)
            if status == .noValue || status == .attributeUnsupported { continue }
            // A truncated child list cannot show the group is absent (gopen5 r2, Astra).
            guard status == .success, let list = children as? [AXUIElement], list.count <= siblings else { return nil }
            pending.append(contentsOf: list.map { ($0, next.depth + 1) })
        }
        return false
    }
    private static func fakeTabGroup(_ node: DriverObject, depth: Int) -> Bool {
        if node["AXRole"] as? String == "AXTabGroup" { return true }
        guard depth < 7 else { return false }
        return (node["children"] as? [DriverObject] ?? []).contains { fakeTabGroup($0, depth: depth + 1) }
    }
}

// Internal inventory-only mode, with no desktop loop or AX access. Normal
// helper startup also inventories records. No termination supervisor is installed.
func driverRestoreRendererMain() {
    guard CommandLine.arguments.dropFirst().first == "--restore-renderer" else { return }
    do {
        guard CommandLine.arguments.count == 3,
              CommandLine.arguments[2] == (try DriverRendererRestoreStore.runtimeStateDirectory()) else {
            throw DriverFault("INVALID_PARAMS", "Recovery requires the runtime's own state directory.", site: .rendererRecovery)
        }
        let store = try DriverRendererRestoreStore(stateDirectory: CommandLine.arguments[2])
        try store.recover()
        print(String(data: try JSONSerialization.data(withJSONObject: store.recoveryReport.object,
                                                    options: [.sortedKeys]), encoding: .utf8)!)
        exit(store.recoveryReport.exitCode)
    } catch let fault as DriverFault {
        let result: DriverObject = ["error": fault.code, "message": fault.message, "unhealthy": fault.unhealthy]
        print(String(data: try! JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]), encoding: .utf8)!)
        exit(1)
    } catch {
        print("{\"error\":\"INVALID_PARAMS\",\"unhealthy\":false}")
        exit(1)
    }
}
