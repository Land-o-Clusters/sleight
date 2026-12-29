import Foundation
import CoreGraphics
import IOKit.pwr_mgt
import Carbon

// Constructing these providers is inert. Tests replace the OS closures.
struct DriverSessionProviders {
    var dictionary: () -> [String: Any]?
    var acquireSleep: () throws -> UInt32
    var releaseSleep: (UInt32) -> Int32
    // Fixture callers that omit the new provider stay inert. Production uses
    // .system, which binds the public Carbon call below.
    var secureInput: () -> Bool = { false }
    // The executable path of a process. Fixtures give each pid its own app.
    var processPath: (Int32) -> String? = { "/fixture/\($0).app/Contents/MacOS/fixture" }

    static var system: DriverSessionProviders {
        DriverSessionProviders(
            dictionary: { CGSessionCopyCurrentDictionary() as? [String: Any] },
            acquireSleep: {
                var id = IOPMAssertionID(0)
                let status = IOPMAssertionCreateWithName(
                    kIOPMAssertionTypePreventUserIdleSystemSleep as CFString,
                    IOPMAssertionLevel(kIOPMAssertionLevelOn),
                    "sleight driver request" as CFString, &id)
                guard status == kIOReturnSuccess else {
                    throw DriverFault("DRIVER_INTERNAL", "System sleep assertion could not be acquired.", unhealthy: true, site: .sessionSystem)
                }
                return id
            },
            releaseSleep: { IOPMAssertionRelease($0) },
            secureInput: { IsSecureEventInputEnabled() }, processPath: { driverProcessPath($0) })
    }
}

struct DriverSessionSample {
    let onConsole: Bool?
    let loginDone: Bool?
    let sessionLocked: Bool?
    let secureInput: Bool

    var available: Bool {
        onConsole != nil && loginDone != nil && sessionLocked != nil
    }

    // Unknown values remain null in health; they never masquerade as unlocked.
    var health: [String: Any] {
        ["onConsole": onConsole.map { $0 as Any } ?? NSNull(),
         "loginDone": loginDone.map { $0 as Any } ?? NSNull(),
         "sessionLocked": sessionLocked.map { $0 as Any } ?? NSNull(),
         "secureInput": secureInput]
    }
}

// Hammerspoon documents screen lock/unlock event names (MIT),
// https://www.hammerspoon.org/docs/hs.caffeinate.watcher.html#screensDidLock
// and #screensDidUnlock. The notification strings below need the sitting log's
// confirmation. Behavior only; no Hammerspoon code is used here.
struct DriverLockEvents {
    var observe: (@escaping (Bool) -> Void) -> (() -> Void)

    static var inert: DriverLockEvents { DriverLockEvents(observe: { _ in {} }) }
    static var system: DriverLockEvents {
        DriverLockEvents(observe: { changed in
            let center = DistributedNotificationCenter.default()
            let locked = center.addObserver(forName: Notification.Name("com.apple.screenIsLocked"),
                                            object: nil, queue: nil) { _ in changed(true) }
            let unlocked = center.addObserver(forName: Notification.Name("com.apple.screenIsUnlocked"),
                                              object: nil, queue: nil) { _ in changed(false) }
            return { center.removeObserver(locked); center.removeObserver(unlocked) }
        })
    }
}

// Notification callbacks and the request worker may run on different threads.
// No desktop call runs while this mutex is held.
final class DriverLockState {
    private let mutex = NSLock()
    private var cached = false
    private var held = false
    private var firstUnlocked: Double?
    private var revision: UInt64 = 0
    private var generation: UInt64 = 0

    // Diagnostic notification flag. Admission uses held and generation, which
    // notifications also update and only fresh dictionary samples can clear.
    var cachedFlag: Bool { mutex.lock(); defer { mutex.unlock() }; return cached }
    var sampleRevision: UInt64 { mutex.lock(); defer { mutex.unlock() }; return revision }
    var lockGeneration: UInt64 { mutex.lock(); defer { mutex.unlock() }; return generation }

    func notified(_ locked: Bool) {
        mutex.lock(); defer { mutex.unlock() }
        cached = locked; held = true; firstUnlocked = nil; revision &+= 1
        if locked { generation &+= 1 }
    }

    func sampled(_ raw: Bool?, active: Bool, at time: Double, revision before: UInt64) {
        mutex.lock(); defer { mutex.unlock() }
        if raw == true {
            if !held { generation &+= 1 }
            held = true; firstUnlocked = nil
        } else if raw == false && active && before == revision {
            if held {
                if let first = firstUnlocked, time >= first + 0.1 {
                    held = false; firstUnlocked = nil
                } else if firstUnlocked == nil { firstUnlocked = time }
            }
        } else { firstUnlocked = nil }
        // A dictionary sample can discover a missed lock or unlock notification.
        // A notification cannot clear a lock without a fresh unlocked pair.
    }

    func unlockDelay(at time: Double) -> Double? {
        mutex.lock(); defer { mutex.unlock() }
        guard held, let first = firstUnlocked else { return nil }
        return min(0.1, max(0, first + 0.1 - time))
    }

    func check(since start: UInt64, allowLocked: Bool) throws {
        mutex.lock(); defer { mutex.unlock() }
        if !allowLocked && (held || generation != start) { throw DriverFault("SCREEN_LOCKED", site: .sessionScreenLocked) }
    }
}

final class DriverSession {
    private let providers: DriverSessionProviders
    private let lockState = DriverLockState()
    private let now: () -> Double
    private let sleep: (Double) -> Void
    private var stopLockEvents: (() -> Void)?
    convenience init() { self.init(providers: .system, lockEvents: .system) }
    init(providers: DriverSessionProviders, lockEvents: DriverLockEvents = .inert,
         now: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime },
         sleep: @escaping (Double) -> Void = { Thread.sleep(forTimeInterval: $0) }) {
        self.providers = providers; self.now = now; self.sleep = sleep
        stopLockEvents = lockEvents.observe { [weak self] locked in self?.lockState.notified(locked) }
    }
    deinit { stopLockEvents?() }
    var cachedLockFlag: Bool { lockState.cachedFlag }

    private func flag(_ value: Any?) -> Bool? {
        guard let number = value as? NSNumber,
              CFGetTypeID(number) == CFBooleanGetTypeID() || CFGetTypeID(number) == CFNumberGetTypeID(),
              number.doubleValue == 0 || number.doubleValue == 1 else { return nil }
        return number.boolValue
    }

    func sample() -> DriverSessionSample {
        let revision = lockState.sampleRevision
        let dictionary = providers.dictionary()
        let onConsole = flag(dictionary?["kCGSSessionOnConsoleKey"])
        let loginDone = flag(dictionary?["kCGSessionLoginDoneKey"])
        // macOS can omit this key when unlocked. Only a readable session with
        // valid console/login flags gives absence that meaning.
        var locked: Bool?
        if let value = dictionary?["CGSSessionScreenIsLocked"] { locked = flag(value) }
        else { locked = onConsole != nil && loginDone != nil ? false : nil }
        lockState.sampled(locked, active: onConsole == true && loginDone == true,
                          at: now(), revision: revision)
        return DriverSessionSample(onConsole: onConsole, loginDone: loginDone, sessionLocked: locked,
                                   secureInput: providers.secureInput())
    }

    // RT6 calls this immediately before input. Reads and captures use the same
    // guard. allowLocked is a validated request value, never an environment read.
    @discardableResult
    func checkBeforeDesktop(allowLocked: Bool = false) throws -> DriverSessionSample {
        let started = now()
        var state = sample()
        if !allowLocked, state.available, state.onConsole == true, state.loginDone == true,
           state.sessionLocked == false, let delay = lockState.unlockDelay(at: now()) {
            // One wait only. Notifications or an early wake cannot start another
            // wait in this call. Oversleep refuses before any desktop work.
            guard now() + delay <= started + 0.15 else { throw DriverFault("SCREEN_LOCKED", site: .sessionScreenLocked2) }
            if delay > 0 { sleep(delay) }
            guard now() <= started + 0.15 else { throw DriverFault("SCREEN_LOCKED", site: .sessionScreenLocked3) }
            state = sample()
            guard now() <= started + 0.15 else { throw DriverFault("SCREEN_LOCKED", site: .sessionScreenLocked4) }
        }
        try lockState.check(since: lockState.lockGeneration, allowLocked: allowLocked)
        if state.sessionLocked == true && !allowLocked { throw DriverFault("SCREEN_LOCKED", site: .sessionScreenLocked5) }
        guard state.available, state.onConsole == true, state.loginDone == true else {
            throw DriverFault("DRIVER_INTERNAL", "An active console session could not be verified.", unhealthy: true, site: .sessionAn)
        }
        return state
    }

    // The generation catches even a lock followed by a confirmed unlock during
    // this request. Checkpoints stop further work; completion discards its result.
    func withDesktopRequest<T>(allowLocked: Bool = false,
                              _ body: (@escaping () throws -> Void) throws -> T) throws -> T {
        try withPhasedDesktopRequest(allowLocked: allowLocked) { check, _ in try body(check) }
    }

    // GLF3: `lock` is the per-call check inside a sampled phase. It reads no
    // session dictionary, HID idle or secure-input state, only the lock state
    // that notifications update, so a notified lock still stops the next call.
    // `check` samples everything and runs at every phase edge.
    func withPhasedDesktopRequest<T>(allowLocked: Bool = false,
                                     _ body: (@escaping () throws -> Void, @escaping () throws -> Void) throws -> T) throws -> T {
        let generation = lockState.lockGeneration
        try checkBeforeDesktop(allowLocked: allowLocked)
        let check = { [self] in
            let state = sample()
            try lockState.check(since: generation, allowLocked: allowLocked)
            guard state.available, state.onConsole == true, state.loginDone == true else {
                throw DriverFault("DRIVER_INTERNAL", "An active console session could not be verified.", unhealthy: true, site: .sessionAn2)
            }
        }
        let lock = { [self] in try lockState.check(since: generation, allowLocked: allowLocked) }
        do {
            try check()
            let value = try body(check, lock)
            try check()
            return value
        } catch {
            // Input handlers may already know delivery and cleanup details.
            // Preserve those when a concurrent lock becomes the ending reason.
            do { try check() } catch let locked as DriverFault where locked.code == "SCREEN_LOCKED" {
                var fault = locked
                if let original = error as? DriverFault {
                    fault = DriverFault("SCREEN_LOCKED", unhealthy: original.unhealthy, site: .sessionScreenLocked6)
                    fault.disposition = original.disposition
                }
                throw fault
            } catch { /* Preserve the handler fault when no lock was observed. */ }
            throw error
        }
    }

    // RT2 wraps admitted handler execution, including its final deadline check.
    // Each scope owns its assertion, so nesting cannot release an outer request.
    // No display assertion, activity declaration, wake or unlock operation exists.
    func withRequestPower<T>(_ body: () throws -> T) throws -> T {
        let id = try providers.acquireSleep()
        let result: Result<T, Error>
        do { result = .success(try body()) } catch { result = .failure(error) }
        guard providers.releaseSleep(id) == kIOReturnSuccess else {
            // Retire the helper if cleanup cannot be proved. Process exit also
            // releases assertions if RT2's watchdog terminates a blocked handler.
            throw DriverFault("DRIVER_INTERNAL", "System sleep assertion could not be released.", unhealthy: true, site: .sessionSystem2)
        }
        return try result.get()
    }
}

extension DriverSession {
    // The process holding secure event input, from the session dictionary's
    // kCGSSessionSecureInputPID. Nil when the key is absent or malformed.
    static func secureInputOwner(_ dictionary: [String: Any]?) -> Int32? {
        guard let number = dictionary?["kCGSSessionSecureInputPID"] as? NSNumber,
              CFGetTypeID(number) == CFNumberGetTypeID(), let pid = Int32(exactly: number.doubleValue), pid > 0 else { return nil }
        return pid
    }
    // strip2 F1 (D157 protection 5): secure event input is system-wide. Keys
    // refuse only when the approved app holds it, which is when its own secure
    // field has focus. A helper inside the app's own bundle (Chromium and
    // Electron renderers) counts as the app. Another app's secure input (a
    // password field elsewhere, Secure Keyboard Entry, a password manager)
    // refuses nothing. An owner the session does not name, a target not yet
    // known, or a path that cannot be read still refuses keys.
    func secureInputHeld(by pid: Int32?) -> Bool {
        guard providers.secureInput() else { return false }
        guard let pid, let owner = Self.secureInputOwner(providers.dictionary()) else { return true }
        if owner == pid { return true }
        guard let ownerPath = providers.processPath(owner), let targetPath = providers.processPath(pid) else { return true }
        guard let bundle = Self.appBundle(targetPath) else { return false }
        return ownerPath.hasPrefix(bundle)
    }
    // The outermost .app directory of an executable path, with its slash.
    static func appBundle(_ path: String) -> String? {
        guard let range = path.range(of: ".app/") else { return nil }
        return String(path[..<range.upperBound])
    }
}
