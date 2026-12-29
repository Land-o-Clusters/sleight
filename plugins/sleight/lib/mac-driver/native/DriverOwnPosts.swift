import Foundation
import CoreGraphics

// Only the posting process can add entries. Source pid or source state alone
// never confers ownership. Consuming an entry prevents a replayed nonce match.
final class DriverOwnPosts {
    static let shared = DriverOwnPosts()
    private struct Entry { let type: UInt32; let nonce: Int64; let at: Double; let target: Int32; var used = false }
    private let lock = NSLock()
    private var entries: [Entry] = []
    private var posts: [Int32: (Double) -> Void] = [:]
    private let pid: Int64
    private let now: () -> Double
    init(pid: Int64 = Int64(getpid()), now: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime }) {
        self.pid = pid; self.now = now
    }
    private func recordLocked(type: UInt32, target: Int32, at: Double) -> Int64 {
        entries.removeAll { at < $0.at || at - $0.at >= 0.250 }
        var nonce = Int64.random(in: 1...Int64.max)
        while entries.contains(where: { $0.nonce == nonce }) { nonce = Int64.random(in: 1...Int64.max) }
        entries.append(Entry(type: type, nonce: nonce, at: at, target: target))
        if entries.count > 4096 { entries.removeFirst() }
        return nonce
    }
    @discardableResult func record(type: UInt32, target: Int32) -> Int64 {
        lock.lock()
        let at = now(), nonce = recordLocked(type: type, target: target, at: at), observe = posts[target]
        lock.unlock(); observe?(at)
        return nonce
    }
    func observe(_ pid: Int32, _ post: ((Double) -> Void)?) { lock.lock(); posts[pid] = post; lock.unlock() }
    func stamp(_ event: CGEvent, target: Int32) {
        // Prepared events can predate a person pause. Give the actual post a
        // fresh event time, shared exactly with the ledger's time window.
        lock.lock()
        event.timestamp = CGEventTimestamp(now() * 1_000_000_000)
        let at = Double(event.timestamp) / 1_000_000_000
        let nonce = recordLocked(type: event.type.rawValue, target: target, at: at), observe = posts[target]
        event.setIntegerValueField(.eventSourceUserData, value: nonce)
        lock.unlock(); observe?(at)
    }
    func consume(type: UInt32, sourcePID: Int64, nonce: Int64?, at: Double) -> Bool {
        guard sourcePID == pid, at.isFinite, let nonce = nonce, nonce != 0 else { return false }
        lock.lock(); defer { lock.unlock() }
        let current = now()
        guard let index = entries.firstIndex(where: {
            !$0.used && $0.type == type && current >= $0.at && current - $0.at < 0.250 &&
            at >= $0.at && at - $0.at < 0.250 &&
            $0.nonce == nonce
        }) else { return false }
        entries[index].used = true; return true
    }
    func causedActivation(_ target: Int32) -> Bool {
        lock.lock(); defer { lock.unlock() }
        let at = now()
        return entries.contains { $0.target == target && [UInt32(0), 13].contains($0.type) && at >= $0.at && at - $0.at < 0.250 }
    }
}

// Target-scoped monotonic touch epochs. The epoch advances only on person
// evidence in a target's scope (or unknown scope). Touches retain only pid,
// timestamp and epoch, never event payload or positions.
final class DriverPersonTouches {
    static let shared = DriverPersonTouches()
    private let lock = NSLock()
    private var value: UInt64 = 0
    private var times: [Int: Double] = [:]
    private var targets: [Int: Double] = [:]
    private var hardwareEpochs: [Int: UInt64] = [:]
    private var strictEpochs: [Int: UInt64] = [:]
    // A pid Glide has bound for input or reads. Other apps never move the epoch.
    func target(_ pid: Int, at: Double = ProcessInfo.processInfo.systemUptime) {
        guard pid > 0 else { return }
        lock.lock(); defer { lock.unlock() }
        targets[pid] = at
        if targets.count > 64, let oldest = targets.min(by: { $0.value < $1.value })?.key { targets.removeValue(forKey: oldest) }
    }
    func touch(_ pid: Int?, at: Double, hardware: Bool = false, strict: Bool = false) {
        lock.lock(); defer { lock.unlock() }
        let key = pid ?? 0
        if key <= 0 || targets[key] != nil {
            value &+= 1
            if hardware { hardwareEpochs[key] = value }
            if strict { strictEpochs[key] = value }
        }
        times[key] = max(times[key] ?? 0, at)
        if times.count > 256 {
            times = [key: at]
            hardwareEpochs = hardwareEpochs.filter { times[$0.key] != nil }
            strictEpochs = strictEpochs.filter { times[$0.key] != nil }
        }
    }
    var epoch: UInt64 { lock.lock(); defer { lock.unlock() }; return value }
    var latest: Double { lock.withLock { times.values.max() ?? -Double.infinity } } // at any app, ours or not
    func hardwareSince(_ epoch: UInt64, pid: Int) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return max(hardwareEpochs[pid] ?? 0, hardwareEpochs[0] ?? 0) > epoch
    }
    func strictSince(_ epoch: UInt64, pid: Int) -> Bool {
        lock.withLock { max(strictEpochs[pid] ?? 0, strictEpochs[0] ?? 0) > epoch }
    }
    func last(_ pid: Int) -> Double {
        lock.lock(); defer { lock.unlock() }
        return max(times[pid] ?? -Double.infinity, times[0] ?? -Double.infinity)
    }
    func since(_ at: Double) -> Bool {
        lock.lock(); defer { lock.unlock() }; return times.values.contains { $0 >= at }
    }
}

// The only site that posts through the HID event tap (the real-cursor menu-bar
// click) registers each post by type. Pid posts leave the onset counters alone
// (M1, 0 of 140 rounds), so they register nothing here.
final class DriverHIDPosts {
    static let shared = DriverHIDPosts()
    struct Entry { let id: UInt64; let type: UInt32; let at: Double }
    private let lock = NSLock()
    private var entries: [Entry] = []
    private var next: UInt64 = 0
    private var buttons = 0
    let now: () -> Double
    init(now: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime }) { self.now = now }
    func register(type: UInt32) {
        lock.lock(); defer { lock.unlock() }
        let at = now()
        entries.removeAll { at < $0.at || at - $0.at >= 1 }
        next &+= 1; entries.append(Entry(id: next, type: type, at: at))
        if entries.count > 256 { entries.removeFirst() }
    }
    // A held button between Glide's own HID down and up is not a person, nor
    // for 100 ms after the up while the HID state catches up.
    private var releasedAt = -Double.infinity
    func beginButton() { lock.lock(); buttons += 1; lock.unlock() }
    func endButton() { lock.lock(); buttons = max(0, buttons - 1); releasedAt = now(); lock.unlock() }
    var buttonInFlight: Bool {
        lock.lock(); defer { lock.unlock() }
        let at = now()
        return buttons > 0 || at >= releasedAt && at - releasedAt < 0.100
    }
    func recent(_ type: UInt32, at: Double) -> [Entry] {
        lock.lock(); defer { lock.unlock() }
        return entries.filter { $0.type == type && at >= $0.at && at - $0.at < 0.250 }
    }
    // An age that dates the last event of this type to one of Glide's own posts.
    func explains(_ type: UInt32, eventAt: Double) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return entries.contains { $0.type == type && abs($0.at - eventAt) <= 0.050 }
    }
}

// Each sampler excuses at most one advance per registered post of that type,
// for 250 ms after the post. A second advance inside that window is a person.
struct DriverHIDAllowance {
    private var used = Set<UInt64>()
    mutating func excess(_ type: UInt32, delta: UInt64, at: Double, posts: DriverHIDPosts = .shared) -> UInt64 {
        guard delta > 0 else { return 0 }
        let available = posts.recent(type, at: at).filter { !used.contains($0.id) }
        let taken = min(delta, UInt64(available.count))
        for entry in available.prefix(Int(taken)) { used.insert(entry.id) }
        if used.count > 512 { used = Set(used.sorted().suffix(256)) }
        return delta - taken
    }
    func peek(_ type: UInt32, delta: UInt64, at: Double, posts: DriverHIDPosts = .shared) -> UInt64 {
        guard delta > 0 else { return 0 }
        let available = posts.recent(type, at: at).filter { !used.contains($0.id) }.count
        return delta - min(delta, UInt64(available))
    }
}
