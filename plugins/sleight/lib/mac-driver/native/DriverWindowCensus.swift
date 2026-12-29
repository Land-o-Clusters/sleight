import AppKit
import ApplicationServices
import Foundation

// A status of 1 means the call/slot supplied no raw status. Zero is AX success.
final class DriverAXStatusSample {
    var batch: Int32 = 1
    private var slots: [String: Int32] = [:]
    subscript(_ name: String) -> Int32 { slots[name] ?? 1 }

    func valueOrAbsence(_ name: String) -> Bool {
        let status = self[name]
        return status == 0 || status == AXError.noValue.rawValue || status == AXError.attributeUnsupported.rawValue
    }

    func fixture(_ name: String, value: Any?) {
        batch = 0
        slots[name] = (value as? DriverObject)?["axError"].flatMap(driverInteger).flatMap(Int32.init(exactly:))
            ?? (value == nil ? AXError.noValue.rawValue : 0)
    }
    func observe(_ name: String, value: Any) {
        var status = AXError.success
        if CFGetTypeID(value as CFTypeRef) == AXValueGetTypeID() {
            let ax = value as! AXValue
            if AXValueGetType(ax) == .axError, !AXValueGetValue(ax, .axError, &status) {
                slots[name] = 1
                return
            }
        }
        slots[name] = status.rawValue
    }
}

func driverCopyWindowAX(_ ax: AXUIElement, _ names: [String], _ sample: DriverAXStatusSample?,
                        _ values: inout CFArray?) -> AXError {
    let result = AXUIElementCopyMultipleAttributeValues(ax, names as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &values)
    sample?.batch = result.rawValue
    return result
}
func driverWindowOwner(_ ax: AXUIElement, _ pid: inout pid_t, sample: DriverWindowCensus.Entry?) -> pid_t? {
    let status = AXUIElementGetPid(ax, &pid)
    let owner = status == .success ? pid : nil
    sample?.sawOwner(owner, status: status.rawValue)
    return owner
}
func driverFixtureWindowOwner(_ fixture: DriverObject, sample: DriverWindowCensus.Entry?) -> pid_t? {
    let owner = driverInteger(fixture["pid"]).map(pid_t.init)
    sample?.sawOwner(owner, status: owner == nil ? AXError.noValue.rawValue : 0)
    return owner
}

struct DriverWindowTitleFacts {
    let matches: Bool, documentMatches: Bool, hasDocument: Bool
}
func driverWindowTitleFacts(_ metadata: DriverObject, cgTitle: String, compare: Bool = true) -> DriverWindowTitleFacts {
    let document = URL(string: driverClean(metadata[kAXDocumentAttribute]))
    let name = document?.isFileURL == true ? document?.lastPathComponent : nil
    return DriverWindowTitleFacts(matches: compare && driverClean(metadata[kAXTitleAttribute]) == cgTitle,
        documentMatches: compare && !cgTitle.isEmpty && name == cgTitle, hasDocument: name?.isEmpty == false)
}

// The guard supplies the routes and AX statuses it actually used. A bounded
// recording worker fills the skipped observations at a separately dated time.
// Its observations cannot feed candidate selection or replace a guard result.
final class DriverWindowCensus {
    private static let limit = 32
    let windows = DriverAXStatusSample()
    // Private off-desktop binding trace, with no app text. Reference 1...5:
    // AXWindows, focused, main, focused element's window, direct child.
    // Corroboration 1...4: number, document, bounds, bounds and title.
    var listed = -1, reference = 0, corroboration = 0
    var total = -1
    var site = 0
    private var entries: [Entry] = []
    private var exact = 0, fallback = 0, outcome = 0
    private let call: Int, operation: Int, windowId: UInt32, pid: pid_t
    private let bounds: CGRect, cgTitle: String, processStart: String
    private let onScreen: Bool?, hidden: Bool?, retained: DriverNode?, postObservation: (Int, Double)?
    private let latestProbeStart: Double
    private let afterMs: Int
    private let fixtureStarts: [DriverObject]?
    private var starts = [pid_t: Int]()
    private let began = ProcessInfo.processInfo.systemUptime

    init(request: DriverRequest, windowId: UInt32, pid: pid_t, processStart: String,
         bounds: CGRect, title: String, hidden: Bool?, onScreen: Bool?, retained: DriverNode?,
         post: (Int, Double)?, fixture: DriverObject?) {
        call = request.id; self.windowId = windowId; self.pid = pid; self.processStart = processStart
        self.bounds = bounds; cgTitle = title; self.hidden = hidden; self.onScreen = onScreen
        self.retained = retained; postObservation = post
        latestProbeStart = request.deadline - (request.stopCheck == nil ? 0.25 : 0.1)
        afterMs = post.map { Self.ms(since: $0.1) } ?? -1
        fixtureStarts = fixture.map { $0["apps"] as? [DriverObject] ?? [] }
        operation = DriverRefusalDiagnostics.operation ?? 0
    }
    func entry(_ node: DriverNode) -> Entry? {
        guard entries.count < Self.limit else { return nil }
        let row = Entry(node, census: self)
        entries.append(row)
        return row
    }
    func seenOwner(_ row: Entry?, owner: pid_t?) {
        guard let row = row, let owner = owner else { return }
        if let known = starts[owner] { row.process = known; return }
        let actual: String?
        if let apps = fixtureStarts {
            actual = apps.first { driverInteger($0["pid"]) == Int(owner) }?["processStart"] as? String
        } else { actual = driverStart(owner) }
        let match = Self.bit(actual.map { $0 == processStart })
        starts[owner] = match
        row.process = match
    }
    func finishSelection(_ outcome: Int, _ exact: Int, _ fallback: Int) {
        self.outcome = outcome; self.exact = exact; self.fallback = fallback
    }

    private static func bit(_ value: Bool?) -> Int { value.map { $0 ? 1 : 0 } ?? -1 }
    private static func ms(since start: Double) -> Int {
        Int(min(600_000, max(0, (ProcessInfo.processInfo.systemUptime - start) * 1000)))
    }

    final class Entry {
        fileprivate let node: DriverNode
        let metadata = DriverAXStatusSample(), frame = DriverAXStatusSample()
        var route = 0
        fileprivate var process = -1
        fileprivate var boundsRead = false
        fileprivate var metadataRead = false
        var bounds: Bool?
        fileprivate var owner: pid_t?, pidStatus: Int32 = 1
        fileprivate var number: Bool?, title: Bool?, document: Bool?
        fileprivate let retainedRoot: Bool?, afterMs: Int
        fileprivate init(_ node: DriverNode, census: DriverWindowCensus) {
            self.node = node
            retainedRoot = census.retained.map { node.same($0) }
            afterMs = census.postObservation.map { DriverWindowCensus.ms(since: $0.1) } ?? -1
        }
        func sawOwner(_ pid: pid_t?, status: Int32) { owner = pid; pidStatus = status }
        func sawBounds(_ matches: Bool?) { boundsRead = true; bounds = matches }
        func sawMetadata(number: Int?, windowId: String?, title: DriverWindowTitleFacts) {
            metadataRead = true
            self.number = number.map { String($0) == windowId }
            self.title = title.matches
            document = title.documentMatches
        }
    }

    func record() -> DriverObject {
        let until = min(latestProbeStart, began + 0.050)
        var counts = [Int](repeating: 0, count: 10)
        let rows = entries.map { row -> DriverObject in
            let samePID = row.owner.map { $0 == pid }
            let probe = Self.extra(row, before: until, began: began)
            let laterTitle = driverWindowTitleFacts(probe.data, cgTitle: cgTitle)
            let laterNumber = driverInteger(probe.data["AXWindowNumber"]).map { $0 == Int(windowId) }
            let laterBounds = Self.probedFrame(probe.data, fake: row.node.fake).map { driverSameBounds($0, bounds) }
            let standard = (probe.data[kAXRoleAttribute] as? String).flatMap { role -> Bool? in
                if role != kAXWindowRole { return false }
                return (probe.data[kAXSubroleAttribute] as? String).map { $0 == kAXStandardWindowSubrole }
            }
            let observed = [samePID, nil, row.number, row.bounds, row.title, row.document, row.retainedRoot, nil, nil,
                samePID == true ? hidden : nil]
            let later: [Bool?] = [nil, nil, row.metadataRead ? nil : laterNumber, row.boundsRead ? nil : laterBounds,
                row.metadataRead || probe.status[kAXTitleAttribute] != 0 ? nil : laterTitle.matches,
                row.metadataRead || probe.status[kAXDocumentAttribute] != 0 ? nil : laterTitle.documentMatches,
                nil, standard, driverBoolean(probe.data[kAXMinimizedAttribute]), nil]
            var probeMask = 0
            var predicates = zip(observed, later).enumerated().map { i, pair in
                if pair.0 == nil, pair.1 != nil { probeMask |= 1 << i }
                return Self.bit(pair.0 ?? pair.1)
            }
            predicates[1] = row.process
            for (i, value) in predicates.enumerated() where value == 1 { counts[i] += 1 }
            let ax = [row.pidStatus, row.metadata.batch, row.metadata["AXWindowNumber"],
                row.metadata[kAXTitleAttribute], row.metadata[kAXDocumentAttribute], row.metadata[kAXMainAttribute],
                row.frame.batch, row.frame[kAXPositionAttribute], row.frame[kAXSizeAttribute]]
            return ["route": row.route, "afterMs": row.afterMs, "probeMs": probe.age, "predicates": predicates,
                "probeMask": probeMask, "ax": ax, "probeAX": [probe.status.batch] + probe.names.map { probe.status[$0] }]
        }
        var record: DriverObject = ["event": "ax-window-census", "version": 1, "call": call, "operation": operation, "windowId": Int(windowId),
            "postCall": postObservation?.0 ?? 0, "afterMs": afterMs,
            "onScreen": Self.bit(onScreen), "windowsAX": [windows.batch, windows[kAXWindowsAttribute]],
            "total": total, "exact": exact, "fallback": fallback, "outcome": outcome, "site": site,
            "counts": counts, "rows": rows]
        if listed >= 0 { record["desktop"] = [listed, reference, corroboration, cgTitle.isEmpty ? 0 : 1] }
        return record
    }

    private static func extra(_ row: Entry, before deadline: Double, began: Double)
        -> (data: DriverObject, status: DriverAXStatusSample, names: [String], age: Int) {
        let names = ["AXWindowNumber", kAXTitleAttribute, kAXDocumentAttribute, kAXPositionAttribute, kAXSizeAttribute,
                     kAXRoleAttribute, kAXSubroleAttribute, kAXMinimizedAttribute]
        let status = DriverAXStatusSample()
        if let fake = row.node.fake {
            for name in names { status.fixture(name, value: fake[name]) }
            let data = fake.filter { names.contains($0.key) && status[$0.key] == 0 }
            return (data, status, names, ms(since: began))
        }
        // A live node is eligible only after the guard set its normal bounded
        // AX timeout. The worker never changes that timeout or reads an app anew.
        guard row.metadata.batch != 1, ProcessInfo.processInfo.systemUptime < deadline,
              let ax = row.node.ax else { return ([:], status, names, -1) }
        let age = ms(since: began)
        var values: CFArray?
        let result = driverCopyWindowAX(ax, names, status, &values)
        guard result == .success, let slots = values as? [Any], slots.count == names.count else {
            return ([:], status, names, age)
        }
        var data: DriverObject = [:]
        for (name, value) in zip(names, slots) {
            status.observe(name, value: value)
            if status[name] == 0 { data[name] = value }
        }
        return (data, status, names, age)
    }

    private static func probedFrame(_ data: DriverObject, fake: DriverObject?) -> CGRect? {
        if let fake = fake { return driverRect(fake["frame"]) }
        guard let p = data[kAXPositionAttribute], let s = data[kAXSizeAttribute],
              CFGetTypeID(p as CFTypeRef) == AXValueGetTypeID(), CFGetTypeID(s as CFTypeRef) == AXValueGetTypeID() else { return nil }
        var point = CGPoint.zero, size = CGSize.zero
        guard AXValueGetValue(p as! AXValue, .cgPoint, &point), AXValueGetValue(s as! AXValue, .cgSize, &size),
              [point.x, point.y, size.width, size.height].allSatisfy({ $0.isFinite }), size.width >= 0, size.height >= 0 else { return nil }
        return CGRect(origin: point, size: size)
    }
}
