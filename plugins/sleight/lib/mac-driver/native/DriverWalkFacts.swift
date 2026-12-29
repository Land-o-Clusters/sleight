import Foundation
import ApplicationServices

// gwalk1b (geng2 item 4): what a window's walk keeps between reads. Every row's two attribute batches (role, subrole,
// hidden, children, frame, labels, values and states) are read fresh on every walk, so a moved, removed or renamed row
// and a new sheet always show. Only two slow facts per web-page row carry over: its secondary actions and whether
// AXSelected is settable (a Firefox row spends three AX calls on its actions). An entry serves a row only while the
// row's fresh role, subrole and state fingerprint equal those at the live fetch, no AX notification has named the element
// since then, and the read that fetched them live began at most 12 s earlier. Only a walk after one that printed a web
// page uses them, so native windows start no observer.

// The read observer's names (DriverSettleObserver with includeScroll).
let driverWalkNotifications = ["AXValueChanged", "AXChildrenChanged", "AXFocusedUIElementChanged", "AXFocusedWindowChanged",
    "AXWindowCreated", "AXUIElementDestroyed", "AXSheetCreated", "AXMenuOpened", "AXMenuClosed",
    "AXLayoutChanged", "AXMoved", "AXResized", "AXElementBusyChanged", "AXTitleChanged", "AXScrollPositionChanged"]

struct DriverWalkFingerprint: Equatable {
    let role: String
    let subrole: String
    let state: [String: String]
    let url: String?
    init(role: String, subrole: String, attributes: DriverObject) {
        self.role = role; self.subrole = subrole
        state = driverCoordinateIdentity(attributes, attributes: [kAXEnabledAttribute, kAXSelectedAttribute, "AXExpanded"])
        // A live AXURL is a CFURL, which driverCoordinateIdentity reads as "unsupported" (review 1, finding 1).
        let link = attributes[kAXURLAttribute]
        url = (link as? URL)?.absoluteString ?? link.map { "\($0)" }
    }
}

// The elements AX notifications named since the last take. The callback only records the element: no AX reads.
final class DriverWalkWatch {
    static let limit = 4096
    private let lock = NSLock()
    private var named = Set<DriverSettleNodeKey>()
    private var flooded = false
    private let stop: () -> Void
    // True once every notification already delivered to this watch's run loop has been recorded.
    let flush: () -> Bool
    init(flush: @escaping () -> Bool = { true }, stop: @escaping () -> Void = {}) { self.flush = flush; self.stop = stop }
    deinit { stop() }
    func receive(_ node: DriverNode) {
        lock.lock(); defer { lock.unlock() }
        if named.count >= Self.limit { flooded = true } else { named.insert(DriverSettleNodeKey(node: node)) }
    }
    // A failed flush counts as a flood: the caller keeps nothing.
    func take() -> (named: Set<DriverSettleNodeKey>, flooded: Bool) {
        let flushed = flush()
        lock.lock(); defer { lock.unlock() }
        let taken = (named, flooded || !flushed)
        named = []; flooded = false
        return taken
    }
    func named(_ key: DriverSettleNodeKey) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return flooded || named.contains(key)
    }

    private static let queue = DispatchQueue(label: "sleight.walk-observer")
    // The main run loop handles the observer's source. A block queued behind what it has already received runs within
    // 20 ms, or the read keeps nothing.
    private static func mainFlush() -> Bool {
        guard !Thread.isMainThread else { return false }
        let done = DispatchSemaphore(value: 0)
        DispatchQueue.main.async { done.signal() }
        return done.wait(timeout: .now() + 0.02) == .success
    }
    // A live window's watch: one AXObserver on the app element, which reports every element of the app, and on the
    // window root. It counts only when every name registered on the app element before the deadline. Registration and
    // removal run off the main thread; the main run loop owns only the source, as for DriverReadObservation.
    static func start(_ bound: DriverBoundWindow, deadline: Double) -> DriverWalkWatch? {
        guard let root = bound.root.ax, let pid = bound.root.pid() else { return nil }
        let ready = DispatchSemaphore(value: 0), lock = NSLock()
        var expired = false, made: DriverWalkWatch?
        queue.async {
            let watch = create(root: root, pid: pid, deadline: deadline)
            lock.lock()
            if expired || ProcessInfo.processInfo.systemUptime >= deadline { lock.unlock(); return }
            made = watch
            lock.unlock()
            ready.signal()
        }
        let left = max(0, deadline - ProcessInfo.processInfo.systemUptime)
        _ = ready.wait(timeout: .now() + left)
        lock.lock(); defer { lock.unlock() }
        expired = true
        return made
    }
    private final class Sink {
        weak var watch: DriverWalkWatch?
    }
    private static func create(root: AXUIElement, pid: pid_t, deadline: Double) -> DriverWalkWatch? {
        let sink = Sink()
        var value: AXObserver?
        guard AXObserverCreate(pid, { _, element, _, context in
            guard let context = context else { return }
            Unmanaged<Sink>.fromOpaque(context).takeUnretainedValue().watch?.receive(DriverNode(element))
        }, &value) == .success, let observer = value else { return nil }
        let app = AXUIElementCreateApplication(pid)
        var registered = [(AXUIElement, CFString)](), onApp = 0
        func remove() { for (element, name) in registered { AXObserverRemoveNotification(observer, element, name) } }
        for (index, element) in [app, root].enumerated() {
            for name in driverWalkNotifications {
                let remaining = deadline - ProcessInfo.processInfo.systemUptime
                guard remaining > 0 else { remove(); return nil }
                AXUIElementSetMessagingTimeout(element, Float(min(0.01, remaining)))
                if AXObserverAddNotification(observer, element, name as CFString, Unmanaged.passUnretained(sink).toOpaque()) == .success {
                    registered.append((element, name as CFString))
                    if index == 0 { onApp += 1 }
                }
            }
        }
        guard onApp == driverWalkNotifications.count, ProcessInfo.processInfo.systemUptime < deadline else { remove(); return nil }
        let source = AXObserverGetRunLoopSource(observer)
        DispatchQueue.main.async { CFRunLoopAddSource(CFRunLoopGetMain(), source, .defaultMode) }
        let watch = DriverWalkWatch(flush: mainFlush, stop: {
            DispatchQueue.main.async {
                CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .defaultMode)
                queue.async { for (element, name) in registered { AXObserverRemoveNotification(observer, element, name) }; _ = sink }
            }
        })
        sink.watch = watch
        return watch
    }
}

final class DriverWalkStore {
    struct Entry {
        let fingerprint: DriverWalkFingerprint
        let actions: [(label: String, action: String)]?
        let selectable: Bool?
        // When the facts were read live. A served entry keeps its first time.
        let fetched: Double
    }
    final class Window {
        let root: DriverNode
        let processStart: String
        var uncertified = false, web = false
        var watch: DriverWalkWatch?
        var attempts = 0
        var entries = [DriverSettleNodeKey: Entry]()
        var used = 0.0
        init(root: DriverNode, processStart: String) { self.root = root; self.processStart = processStart }
    }
    static let windowLimit = 4, entryLimit = 10_000, attemptLimit = 3
    // maxAge: gobs2's longest complete 9-input survey cell took 11.12 s of tool time (load 6.5 to 7.2), so a cell's reads
    // share kept facts and a change the app doesn't announce shows within about one cell.
    static let maxAge = 12.0, idle = 120.0
    private var windows = [String: Window]()
    // Test seams: a fixture window's watch (nil starts a live AXObserver, which a fixture root never gets) and the clock.
    var observe: ((DriverBoundWindow) -> DriverWalkWatch?)?
    var now: () -> Double = { ProcessInfo.processInfo.systemUptime }

    private func window(_ id: String, _ bound: DriverBoundWindow) -> Window? {
        guard let start = bound.window["processStart"] as? String else { return nil }
        let at = now()
        // Other windows idle for 120 s drop their entries and observer when a window is read. The window being read
        // keeps its own (its entries still expire at 12 s and its names at the flood bound).
        windows = windows.filter { $0.key == id || at - $0.value.used <= Self.idle }
        if let known = windows[id], known.root.same(bound.root), known.processStart == start { known.used = at; return known }
        if windows[id] == nil, windows.count >= Self.windowLimit, let oldest = windows.min(by: { $0.value.used < $1.value.used })?.key {
            windows.removeValue(forKey: oldest)
        }
        let made = Window(root: bound.root, processStart: start)
        made.used = at
        windows[id] = made
        return made
    }
    // Whether this window's last completed walk, on the same root and process, printed a web document, a document root or
    // a canvas. The reuse digest stops at each of those (DriverSettleTree.read), so it can't complete.
    func uncertified(_ id: String, _ bound: DriverBoundWindow) -> Bool {
        guard let known = windows[id], known.root.same(bound.root),
              known.processStart == bound.window["processStart"] as? String else { return false }
        return known.uncertified
    }
    func noteUncertified(_ id: String, _ bound: DriverBoundWindow, _ value: Bool, web: Bool) {
        // Only a window the reuse proof or the kept facts care about takes one of the 4 places (review 2).
        guard value || web || windows[id] != nil, let window = window(id, bound) else { return }
        window.uncertified = value; window.web = web
    }
    func begin(_ id: String, _ bound: DriverBoundWindow, deadline: Double) -> DriverWalkRead? {
        // Only web-page rows are served, so only a window whose last walk printed a web page gets an observer.
        guard windows[id]?.web == true, let window = window(id, bound), window.web else { return nil }
        if window.watch == nil && window.attempts < Self.attemptLimit {
            window.attempts += 1
            window.watch = observe.map { $0(bound) } ?? DriverWalkWatch.start(bound, deadline: deadline)
        }
        guard let watch = window.watch else { window.entries = [:]; return nil }
        let (named, flooded) = watch.take()
        let before = window.entries.count, at = now()
        if flooded { window.entries = [:] }
        else { window.entries = window.entries.filter { !named.contains($0.key) && at - $0.value.fetched <= Self.maxAge } }
        return DriverWalkRead(window: window, watch: watch, notified: before - window.entries.count, now: now)
    }
}

// One walk's use of its window's entries. serve() runs at each web-page row before its actions and selectable state are
// fetched; commit() rebuilds the entries from this walk's rows once the walk has finished.
final class DriverWalkRead {
    let window: DriverWalkStore.Window
    let watch: DriverWalkWatch
    private let now: () -> Double, started: Double
    private(set) var hits = 0, misses = 0, notified: Int
    private var rows = [(DriverSettleNodeKey, DriverWalkFingerprint)]()
    private var served = [DriverSettleNodeKey: Double]()
    init(window: DriverWalkStore.Window, watch: DriverWalkWatch, notified: Int, now: @escaping () -> Double) {
        self.window = window; self.watch = watch; self.notified = notified; self.now = now; started = now()
    }
    func serve(_ node: DriverNode, _ fingerprint: DriverWalkFingerprint, cache: DriverAXCache) {
        let key = DriverSettleNodeKey(node: node)
        rows.append((key, fingerprint))
        guard let entry = window.entries[key] else { misses += 1; return }
        guard entry.fingerprint == fingerprint, !watch.named(key) else {
            window.entries.removeValue(forKey: key); misses += 1; return
        }
        if let actions = entry.actions { cache.actions[key] = actions }
        if let selectable = entry.selectable { cache.settable[key, default: [:]][kAXSelectedAttribute] = selectable }
        served[key] = entry.fetched
        hits += 1
    }
    // The per-read cache holds only clean answers: live ones from this walk and the entries served above, which keep
    // their first fetch time. A live fetch counts from this read's start. A row an AX notification named during the walk
    // is not kept.
    func commit(_ cache: DriverAXCache) {
        let (named, flooded) = watch.take()
        notified += named.count
        guard !flooded else { window.entries = [:]; return }
        var next = [DriverSettleNodeKey: DriverWalkStore.Entry]()
        for (key, fingerprint) in rows where !named.contains(key) && next.count < DriverWalkStore.entryLimit {
            let actions = cache.actions[key], selectable = cache.settable[key]?[kAXSelectedAttribute]
            guard actions != nil || selectable != nil else { continue }
            next[key] = DriverWalkStore.Entry(fingerprint: fingerprint, actions: actions, selectable: selectable, fetched: served[key] ?? started)
        }
        window.entries = next
    }
}

extension DriverSettleTree {
    // The same tree with the completeness mark a separate walk gives a repeated proxy.
    func markedIncomplete() -> DriverSettleTree {
        DriverSettleTree(digest: digest, busyElements: busyElements, complete: false, limited: limited, faulted: faulted,
            axChanged: axChanged, hasSheet: hasSheet, hasWebArea: hasWebArea, webDocument: webDocument, webAreaNode: webAreaNode,
            webAreaURLAbsent: webAreaURLAbsent, pageLoading: pageLoading, reuseNodes: reuseNodes, personNodes: personNodes,
            diagnosticNodeCount: diagnosticNodeCount, hasPopover: hasPopover, webContentNodes: webContentNodes)
    }
}
