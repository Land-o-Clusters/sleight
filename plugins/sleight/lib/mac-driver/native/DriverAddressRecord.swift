import Foundation
import ApplicationServices
import CryptoKit

// A private diagnostic probe has its own clock and never borrows an input
// request's AX receipt, attribute cache, or admission checks.
private struct DriverAddressAX {
    static let notSampled: Int32 = 1
    static let badBatch: Int32 = 2
    static let windowLimit = 64
    static let completionNodeLimit = 48
    let deadline: Double
    let fixture: Bool

    struct Value {
        var ax: Int32 = DriverAddressAX.notSampled
        var value: Any? = nil
    }

    private static let completionTextRoles: Set<String> = ["AXRow", "AXCell", "AXGroup", "AXUnknown", "AXStaticText"]

    static func unprotectedSubrole(_ sample: Value) -> Bool {
        if [AXError.noValue.rawValue, AXError.attributeUnsupported.rawValue].contains(sample.ax) { return true }
        guard sample.ax == 0, let subrole = sample.value as? String else { return false }
        return subrole != "AXSecureTextField" && subrole != "AXProtectedContent"
    }

    func values(_ node: DriverNode, _ names: [String]) -> [String: Value] {
        let remaining = deadline - ProcessInfo.processInfo.systemUptime
        guard remaining > 0 else { return [:] }
        func entries(_ data: [Value]) -> [String: Value] {
            Dictionary(uniqueKeysWithValues: zip(names, data))
        }
        if let fake = node.fake, fixture {
            return entries(names.map { name in
                var raw = fake[name]
                if raw == nil, name == kAXChildrenAttribute, let children = fake["children"] as? [DriverObject] {
                    raw = children.indices.map { node.path + "/\($0)" }
                }
                if let ax = driverInteger((raw as? DriverObject)?["axError"]).flatMap(Int32.init(exactly:)) {
                    return Value(ax: ax)
                }
                if name == kAXPositionAttribute || name == kAXSizeAttribute, let frame = driverRect(fake["frame"]) {
                    return Value(ax: 0, value: name == kAXPositionAttribute ? frame.origin as Any : frame.size as Any)
                }
                return raw.map { Value(ax: 0, value: $0) } ?? Value(ax: AXError.noValue.rawValue)
            })
        }
        guard let ax = node.ax else { return [:] }
        // A per-IPC cap also prevents the last batch from using the whole
        // action deadline when a provider stops answering.
        AXUIElementSetMessagingTimeout(ax, Float(min(0.008, remaining)))
        var result: CFArray?
        let status = AXUIElementCopyMultipleAttributeValues(ax, names as CFArray, [], &result)
        guard status == .success, let array = result as? [Any], array.count == names.count else {
            return entries(names.map { _ in Value(ax: status == .success ? Self.badBatch : status.rawValue) })
        }
        return entries(array.map { raw in
            if CFGetTypeID(raw as CFTypeRef) == AXValueGetTypeID(), AXValueGetType(raw as! AXValue) == .axError {
                var code = AXError.success
                return Value(ax: AXValueGetValue(raw as! AXValue, .axError, &code) ? code.rawValue : Self.badBatch)
            }
            return Value(ax: 0, value: raw is NSNull ? nil : raw)
        })
    }

    func element(_ value: Any?) -> CFTypeRef? {
        guard let raw = value else { return nil }
        let ref = raw as CFTypeRef
        return CFGetTypeID(ref) == (fixture ? CFStringGetTypeID() : AXUIElementGetTypeID()) ? ref : nil
    }

    func references(_ value: Value, comparedTo target: DriverNode?) -> DriverObject {
        let shape: Int, count: Int, examined: Int, matches: Int
        let reference = target.map(DriverBrowserKeys.reference)
        if let single = element(value.value) {
            shape = 1; count = 1; examined = 1
            matches = reference.map { CFEqual($0, single) ? 1 : 0 } ?? 0
        } else if let array = value.value as? [Any] {
            shape = 2; count = array.count
            let prefix = array.prefix(Self.windowLimit).compactMap(element)
            examined = prefix.count
            matches = reference.map { expected in prefix.filter { CFEqual(expected, $0) }.count } ?? 0
        } else {
            shape = value.value == nil ? 0 : 3; count = 0; examined = 0; matches = 0
        }
        return ["ax": value.ax, "shape": shape, "count": count, "examined": examined, "matches": matches]
    }

    func completionNodes(_ value: Value, fixtureNodes: [String: DriverNode]) -> (nodes: [DriverNode], complete: Bool) {
        guard value.ax == 0, let array = value.value as? [Any] else {
            return ([], [AXError.noValue.rawValue, AXError.attributeUnsupported.rawValue].contains(value.ax))
        }
        let nodes = array.prefix(Self.completionNodeLimit).compactMap { raw -> DriverNode? in
            if fixture { return (raw as? String).flatMap { fixtureNodes[$0] } }
            guard let ref = element(raw) else { return nil }
            return DriverNode(ref as! AXUIElement)
        }
        return (nodes, nodes.count == array.count)
    }

    func walkCompletion(_ roots: [DriverNode], names: [String], readText: Bool = false,
                        fixtureNodes: [String: DriverNode], remaining: inout Int,
                        visit: (DriverNode, [String: Value], Int, DriverNode?) -> Void) -> Bool {
        var queue = roots.map { (node: $0, depth: 0, row: nil as DriverNode?) }
        var seen = Set<DriverSettleNodeKey>(), complete = true
        var index = 0
        let attributes = [kAXRoleAttribute, kAXChildrenAttribute] + (readText ? [kAXSubroleAttribute] : names)
        while index < queue.count {
            let entry = queue[index]
            index += 1
            guard seen.insert(DriverSettleNodeKey(node: entry.node)).inserted else { continue }
            guard remaining > 0, ProcessInfo.processInfo.systemUptime < deadline else { return false }
            remaining -= 1
            var attrs = values(entry.node, attributes)
            guard let role = attrs[kAXRoleAttribute]?.value as? String else { complete = false; continue }
            if readText {
                // Only the completion row's display nodes can contribute text.
                // A protected or unproved node also excludes its descendants.
                guard Self.completionTextRoles.contains(role),
                      Self.unprotectedSubrole(attrs[kAXSubroleAttribute] ?? .init()) else { complete = false; continue }
                attrs.merge(values(entry.node, names)) { _, sample in sample }
            }
            let row = role == kAXRowRole ? entry.node : entry.row
            visit(entry.node, attrs, entry.depth, row)
            let children = completionNodes(attrs[kAXChildrenAttribute] ?? .init(), fixtureNodes: fixtureNodes)
            let space = max(0, remaining - (queue.count - index))
            if !children.complete || children.nodes.count > space { complete = false }
            if entry.depth < 8 {
                queue.append(contentsOf: children.nodes.prefix(space).map { (node: $0, depth: entry.depth + 1, row: row) })
            } else if !children.nodes.isEmpty {
                complete = false
            }
        }
        return complete
    }

    func frame(_ p: Value, _ s: Value) -> CGRect? {
        var origin = CGPoint.zero, size = CGSize.zero
        if fixture, let point = p.value as? CGPoint, let dimensions = s.value as? CGSize {
            origin = point; size = dimensions
        } else {
            guard let point = p.value, let dimensions = s.value,
                  CFGetTypeID(point as CFTypeRef) == AXValueGetTypeID(),
                  CFGetTypeID(dimensions as CFTypeRef) == AXValueGetTypeID(),
                  AXValueGetValue(point as! AXValue, .cgPoint, &origin),
                  AXValueGetValue(dimensions as! AXValue, .cgSize, &size) else { return nil }
        }
        guard [origin.x, origin.y, size.width, size.height].allSatisfy({ $0.isFinite && abs($0) <= 1e9 }),
              size.width >= 0, size.height >= 0 else { return nil }
        return CGRect(origin: origin, size: size)
    }
}

struct DriverAddressReturn {
    fileprivate let call: Int
    fileprivate let read: Int
    fileprivate let root: DriverNode
    fileprivate let start: String
    fileprivate let window: Int
    fileprivate let pid: Int
    fileprivate let value: Data?
    fileprivate let sequence: UInt64
    fileprivate var posted = 0.0
    fileprivate var recordRead = false
}

final class DriverAddressRecording {
    // Wire rows use these fixed relation positions in both directions.
    private static let links = [kAXParentAttribute, kAXTitleUIElementAttribute, kAXLinkedUIElementsAttribute,
        kAXChildrenAttribute, "AXOwns", "AXShowsMenu", "AXServesAsTitleForUIElements",
        kAXWindowAttribute, kAXTopLevelUIElementAttribute, kAXFocusedUIElementAttribute]
    private static let metadata = [kAXRoleAttribute, kAXSubroleAttribute, "AXModal", kAXPositionAttribute, kAXSizeAttribute]
    private static let completionText = [kAXValueAttribute, kAXURLAttribute, kAXTitleAttribute, kAXDescriptionAttribute,
        kAXHelpAttribute, kAXDocumentAttribute, "AXValueDescription"]
    private static let roles = Set(driverRoles.keys).union(driverSubroles.keys)
        .union(["AXApplication", "AXDrawer", "AXStandardWindow", "AXUnknown"])
    private let openOutput: (() -> FileHandle?)?
    private var output: FileHandle?
    private var opened = false
    // Request-queue state. The writer below only sees pre-encoded categories
    // and numbers. No field value, URL, hash, or AX handle reaches that queue.
    private var pending: DriverAddressReturn?
    func awaitsPage(role: String) -> Bool {
        pending != nil && ["AXWebArea", "AXHTMLContent"].contains(role)
    }

    init(openOutput: (() -> FileHandle?)?) { self.openOutput = openOutput }

    static func digest(_ value: Any?) -> Data? {
        guard let text = (value as? URL)?.absoluteString ?? value as? String,
              !text.isEmpty, text.utf8.count <= 16_384 else { return nil }
        return Data(SHA256.hash(data: Data(text.utf8)))
    }

    static func pageDigest(role: String, attributes: DriverObject) -> Data? {
        guard ["AXWebArea", "AXHTMLContent"].contains(role) else { return nil }
        return digest(attributes[kAXURLAttribute] ?? attributes[kAXDocumentAttribute])
    }

    private func emit(_ record: DriverObject, via enqueue: (@escaping () -> Void) -> Void) {
        enqueue {
            if !self.opened {
                self.opened = true
                self.output = self.openOutput?()
            }
            guard let output = self.output,
                  var data = try? JSONSerialization.data(withJSONObject: record, options: .sortedKeys) else { return }
            data.append(10)
            try? output.write(contentsOf: data)
        }
    }

    static func addressField(_ map: DriverReadMap?, bundle: String) -> DriverElement? {
        guard let map = map else { return nil }
        let safari = ["com.apple.safari", "com.apple.safaritechnologypreview"].contains(bundle)
        let named = map.elements.values.filter { row in
            guard !row.secure, ["AXTextField", "AXComboBox"].contains(row.role),
                  row.subrole != "AXSearchField" else { return false }
            if safari { return row.identifier == "WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD" }
            let label = row.label.lowercased()
            return row.identifier == "urlbar-input" || ["address and search bar", "address bar", "search or enter address",
                "search or enter web address"].contains(label) ||
                label.hasPrefix("search with ") && label.hasSuffix(" or enter address")
        }
        guard !named.isEmpty else { return nil }
        let index = Dictionary(map.elements.values.map { (DriverSettleNodeKey(node: $0.node), $0) },
            uniquingKeysWith: { first, _ in first })
        let matching = named.filter { row in
            var parent = row.parent, toolbar = false
            for _ in 0..<32 {
                guard let node = parent else { return false }
                if node.same(map.root) { return toolbar }
                guard let ancestor = index[DriverSettleNodeKey(node: node)],
                      !["AXWebArea", "AXHTMLContent"].contains(ancestor.role) else { return false }
                toolbar = toolbar || ancestor.role == "AXToolbar"
                parent = ancestor.parent
            }
            return false
        }
        return matching.count == 1 ? matching.first : nil
    }

    static let browserBundleIDs: Set<String> = [
        "com.apple.safari", "com.apple.safaritechnologypreview", "org.mozilla.firefox",
        "org.mozilla.firefoxdeveloperedition", "org.mozilla.nightly", "com.google.chrome", "com.google.chrome.beta",
        "com.google.chrome.dev", "com.google.chrome.canary", "org.chromium.chromium", "com.microsoft.edgemac",
        "com.brave.browser", "company.thebrowser.browser", "com.vivaldi.vivaldi", "com.operasoftware.opera",
        "com.kagi.kagimacos", "app.zen-browser.zen", "com.duckduckgo.macos.browser", "com.openai.atlas",
        "net.imput.helium",
    ]
    private static func bundle(_ bound: DriverBoundWindow) -> String? {
        guard let id = (bound.window["bundleId"] as? String)?.lowercased(), browserBundleIDs.contains(id) else { return nil }
        return id
    }

    private static func destinationLike(_ text: String) -> Bool {
        guard !text.contains(where: \.isWhitespace) else { return false }
        if let url = URLComponents(string: text), let host = url.host, !host.isEmpty {
            return ["http", "https"].contains(url.scheme?.lowercased() ?? "")
        }
        // Safari can display a destination with the scheme omitted.
        guard let url = URLComponents(string: "https://" + text), url.user == nil, url.password == nil,
              let host = url.host, host.contains("."), let last = host.split(separator: ".").last else { return false }
        return last.contains(where: \.isLetter)
    }

    private static func completionRow(_ row: DriverNode, ax: DriverAddressAX, fixtureNodes: [String: DriverNode],
                                      field: String?, remaining: inout Int) -> DriverObject {
        var nodes = [DriverObject](), readable = false, isRow = false, textComplete = true
        var exact = Set<Bool>(), trimmed = Set<Bool>()
        func withoutTrailingSlash(_ text: String) -> String.UTF8View.SubSequence {
            text.utf8.dropLast(text.utf8.last == 47 ? 1 : 0)
        }
        let complete = ax.walkCompletion([row], names: completionText, readText: true,
                                        fixtureNodes: fixtureNodes, remaining: &remaining) {
            _, attrs, depth, _ in
            if depth == 0 { isRow = attrs[kAXRoleAttribute]?.value as? String == kAXRowRole }
            guard isRow else { return }
            var textAX = [String: Int32]()
            for name in completionText {
                let sample = attrs[name] ?? .init()
                if sample.ax != 0 {
                    textAX[name] = sample.ax
                    if ![AXError.noValue.rawValue, AXError.attributeUnsupported.rawValue].contains(sample.ax) {
                        textComplete = false
                    }
                    continue
                }
                let value = sample.value
                guard let text = (value as? URL)?.absoluteString ?? value as? String ?? (value as? NSAttributedString)?.string,
                      !text.isEmpty else { continue }
                textAX[name] = sample.ax
                guard text.utf8.count <= 16_384 else { textComplete = false; continue }
                guard destinationLike(text) else { continue }
                readable = true
                if let field = field {
                    exact.insert(text.utf8.elementsEqual(field.utf8))
                    trimmed.insert(withoutTrailingSlash(text).elementsEqual(withoutTrailingSlash(field)))
                }
            }
            nodes.append(["depth": depth, "textAX": textAX])
        }
        func unanimous(_ values: Set<Bool>) -> Any {
            guard values.count == 1, let value = values.first else { return NSNull() }
            return value
        }
        return ["nodes": nodes, "textComplete": complete && isRow && textComplete, "destinationReadable": readable,
            "equalsField": unanimous(exact), "equalsFieldIgnoringTrailingSlash": unanimous(trimmed)]
    }

    private static func sampleCompletion(_ table: DriverNode, map: DriverReadMap, ax: DriverAddressAX,
                                         field: String?) -> DriverObject? {
        let attrs = ax.values(table, [kAXRoleAttribute, kAXIdentifierAttribute, kAXSelectedRowsAttribute,
                                     kAXRowsAttribute, kAXChildrenAttribute])
        guard attrs[kAXRoleAttribute]?.value as? String == kAXTableRole,
              attrs[kAXIdentifierAttribute]?.value as? String == "CompletionListTableView" else { return nil }
        let fixtureNodes = ax.fixture ? Dictionary(map.elements.values.map { ($0.node.path, $0.node) },
            uniquingKeysWith: { first, _ in first }) : [:]
        let selectedValue = attrs[kAXSelectedRowsAttribute] ?? .init()
        let selected = ax.completionNodes(selectedValue, fixtureNodes: fixtureNodes)
        var remaining = DriverAddressAX.completionNodeLimit
        var selectionComplete = selected.complete
        var selectedRows = [DriverNode](), seen = Set<DriverSettleNodeKey>()
        func add(_ row: DriverNode) {
            if seen.insert(DriverSettleNodeKey(node: row)).inserted { selectedRows.append(row) }
        }
        if !selected.nodes.isEmpty {
            selected.nodes.forEach(add)
        } else {
            // Safari's captured TopHit marks the cell selected while the row
            // has no AXSelected. Walk the live table when AXSelectedRows is empty.
            let rows = ax.completionNodes(attrs[kAXRowsAttribute] ?? .init(), fixtureNodes: fixtureNodes)
            let roots = rows.nodes.isEmpty
                ? ax.completionNodes(attrs[kAXChildrenAttribute] ?? .init(), fixtureNodes: fixtureNodes) : rows
            var found = Set<DriverSettleNodeKey>(), known = Set<DriverSettleNodeKey>()
            let complete = ax.walkCompletion(roots.nodes, names: [kAXSelectedAttribute], fixtureNodes: fixtureNodes,
                                             remaining: &remaining) { _, attrs, _, row in
                guard let row = row, let role = attrs[kAXRoleAttribute]?.value as? String,
                      [kAXRowRole, kAXCellRole].contains(role) else { return }
                let key = DriverSettleNodeKey(node: row)
                found.insert(key)
                if let selected = driverBoolean(attrs[kAXSelectedAttribute]?.value) {
                    known.insert(key)
                    if selected { add(row) }
                }
            }
            selectionComplete = roots.complete && complete && found == known
        }
        let rows = selectedRows.map { completionRow($0, ax: ax, fixtureNodes: fixtureNodes, field: field, remaining: &remaining) }
        return ["selectedRowsAX": selectedValue.ax, "selectedCount": selectedRows.count,
            "selectionComplete": selectionComplete, "rows": rows]
    }

    func openCensus(_ roots: [DriverNode]?, bound: DriverBoundWindow, core: DriverCore, request: DriverRequest) {
        guard let marker = request.context?["addressRecorder"] as? String,
              ["open-start", "open-write"].contains(marker), let bundle = Self.bundle(bound),
              let id = bound.window["windowId"] as? String, let pid = driverInteger(bound.window["pid"]),
              let enqueue = driverReservePrivateDiagnostic() else { return }
        let map = core.maps[id].flatMap { $0.root.same(bound.root) ? $0 : nil }
        let field = Self.addressField(map, bundle: bundle)
        let result = sample(stage: marker == "open-write" ? 1 : 0, bundle: bundle, bound: bound, pid: pid, map: map, field: field,
                            roots: roots, reuseCensus: true, core: core, request: request)
        emit(result.row, via: enqueue)
    }

    func beforeReturn(_ key: DriverKeyboardEvent, receiver: CFTypeRef?, bound: DriverBoundWindow,
                      core: DriverCore, request: DriverRequest, record: Bool) -> DriverAddressReturn? {
        guard request.operation == "pressKey", request.context?["addressRecorder"] as? String != "intent-key",
              !request.menuCommandPress, key.type == "keyDown", key.flags == 0, [36, 76].contains(key.keyCode),
              let receiver = receiver, let bundle = Self.bundle(bound),
              let id = bound.window["windowId"] as? String, let window = Int(id),
              let pid = driverInteger(bound.window["pid"]), let map = core.maps[id], map.root.same(bound.root),
              let field = Self.addressField(map, bundle: bundle), CFEqual(receiver, DriverBrowserKeys.reference(field.node)) else { return nil }
        let enqueue = record ? driverReservePrivateDiagnostic() : nil
        let result = sample(stage: 2, bundle: bundle, bound: bound, pid: pid, map: map, field: field,
                            roots: nil, reuseCensus: false, core: core, request: request, record: enqueue != nil)
        if let enqueue = enqueue { emit(result.row, via: enqueue) }
        guard result.value != nil || enqueue != nil else { return nil }
        return DriverAddressReturn(call: request.id, read: map.id, root: bound.root, start: map.processStart,
            window: window, pid: pid, value: result.value, sequence: result.sequence, recordRead: enqueue != nil)
    }

    func clearBeforeInput() { pending = nil }

    func didPost(_ pre: DriverAddressReturn?) {
        guard var pre = pre else { return }
        pre.posted = ProcessInfo.processInfo.systemUptime
        pending = pre
    }

    func afterReturn(_ map: DriverReadMap, window: DriverObject, request: Int) -> Bool {
        guard var pre = pending else { return false }
        let age = (ProcessInfo.processInfo.systemUptime - pre.posted) * 1000
        if age > 15_000 { pending = nil; return false }
        guard map.id > pre.read, window["windowId"] as? String == String(pre.window) else { return false }
        let same = map.root.same(pre.root) && map.processStart == pre.start && driverInteger(window["pid"]) == pre.pid
        let areas = map.elements.values.filter { ["AXWebArea", "AXHTMLContent"].contains($0.role) && $0.root.same(map.root) }
        let depth = areas.map(\.depth).min()
        let shallow = areas.filter { $0.depth == depth }
        let page = same && shallow.count == 1 ? shallow.first?.recording?.pageURL : nil
        let equal = page.flatMap { page in pre.value.map { $0 == page } }
        let personStable = map.personSequence.map { $0 == pre.sequence }
        let complete = !map.truncated && map.subtreesComplete
        if pre.recordRead, let enqueue = driverReservePrivateDiagnostic() {
            var row: DriverObject = ["version": 1, "stage": 3, "call": pre.call, "read": pre.read, "afterCall": request,
                "afterRead": map.id, "pid": pre.pid, "window": pre.window, "elapsedMs": age, "sameBinding": same,
                "pagePresent": page != nil, "personStable": personStable as Any? ?? NSNull(), "completeRead": complete]
            row["equalsField"] = equal
            emit(row, via: enqueue)
        }
        // Keep the recorder's first published read. The notice needs the
        // first complete read of that binding, with no intervening input.
        pre.recordRead = false
        pending = same && personStable == true && !complete && pre.value != nil ? pre : nil
        return same && personStable == true && complete && equal == false
    }

    static func reportResult(_ result: DriverObject, method: String) -> DriverObject {
        guard result["addressReturnMismatch"] as? Bool == true,
              !["getApp", "getAXState", "getAXStateAndScreenshot"].contains(method) else { return result }
        var result = result
        if method == "pressKey", result["personPaused"] as? Bool != true, result["personTookOver"] as? Bool != true,
           ["sent-verified", "sent-unverified"].contains(result["delivery"] as? String ?? "") {
            result["delivery"] = "sent-unverified"
        } else {
            result.removeValue(forKey: "addressReturnMismatch")
        }
        return result
    }

    private func sample(stage: Int, bundle: String, bound: DriverBoundWindow, pid: Int, map: DriverReadMap?, field: DriverElement?,
                        roots: [DriverNode]?, reuseCensus: Bool, core: DriverCore,
                        request: DriverRequest, record: Bool = true) -> (row: DriverObject, value: Data?, sequence: UInt64) {
        let began = ProcessInfo.processInfo.systemUptime
        // Leave time for the existing action checks and never wait on output.
        let cap = min(stage == 2 ? 0.025 : 0.06, max(0, request.remaining - 0.025))
        let sequence = core.person.inputSequence()
        let fixture = core.inventory.fixture
        let ax = DriverAddressAX(deadline: began + cap, fixture: fixture != nil)
        let app = fixture == nil ? DriverNode(AXUIElementCreateApplication(pid_t(pid))) : nil
        let appNames = [kAXWindowsAttribute, kAXFocusedUIElementAttribute, kAXFocusedWindowAttribute]
        let focusNames = Array(appNames.dropFirst())
        func appSample(_ names: [String]) -> [String: DriverAddressAX.Value] {
            if let app = app { return ax.values(app, names) }
            var fake: DriverObject = [:]
            fake[kAXWindowsAttribute] = fixture?["axWindows"]
            fake[kAXFocusedUIElementAttribute] = field?.focused == true ? field?.node.path : nil
            fake[kAXFocusedWindowAttribute] = bound.root.path
            return ax.values(DriverNode(fake: fake, path: "fixture-app"), names)
        }
        func windows(_ sample: DriverAddressAX.Value) -> [DriverNode]? {
            if fixture != nil {
                guard let rows = sample.value as? [DriverObject], let id = bound.window["windowId"] as? String else { return nil }
                return rows.prefix(DriverAddressAX.windowLimit).enumerated().map { DriverNode(fake: $0.element, path: id + "/candidate/\($0.offset)") }
            }
            guard let rows = sample.value as? [AXUIElement] else { return nil }
            return rows.prefix(DriverAddressAX.windowLimit).map(DriverNode.init)
        }
        func identity(_ sample: DriverAddressAX.Value?, to target: DriverNode?) -> Int {
            guard let target = target, let ref = ax.element(sample?.value) else { return -1 }
            return CFEqual(ref, DriverBrowserKeys.reference(target)) ? 1 : 0
        }
        func fieldValue(_ attrs: [String: DriverAddressAX.Value], using probe: DriverAddressAX) -> DriverAddressAX.Value {
            let subrole = attrs[kAXSubroleAttribute] ?? .init()
            guard let field = field, let role = attrs[kAXRoleAttribute]?.value as? String,
                  ["AXTextField", "AXComboBox"].contains(role), DriverAddressAX.unprotectedSubrole(subrole) else { return .init() }
            return probe.values(field.node, [kAXValueAttribute])[kAXValueAttribute] ?? .init()
        }
        func focused(_ sample: [String: DriverAddressAX.Value]) -> Bool {
            identity(sample[kAXFocusedUIElementAttribute], to: field?.node) == 1 &&
                identity(sample[kAXFocusedWindowAttribute], to: bound.root) == 1
        }
        if !record {
            guard let field = field, focused(appSample(focusNames)) else { return ([:], nil, sequence) }
            let value = fieldValue(ax.values(field.node, [kAXRoleAttribute, kAXSubroleAttribute]), using: ax)
            let stable = focused(appSample(focusNames)) && core.person.inputSequence() == sequence
            return ([:], stable ? Self.digest(value.value) : nil, sequence)
        }
        func flag(_ value: Bool?) -> Any { value.map { $0 as Any } ?? NSNull() }
        func role(_ value: DriverAddressAX.Value) -> String {
            guard let role = value.value as? String, !role.isEmpty else { return "absent" }
            return Self.roles.contains(role) ? role : "other"
        }
        func elapsed() -> Double { (ProcessInfo.processInfo.systemUptime - began) * 1000 }
        func info(_ attrs: [String: DriverAddressAX.Value]) -> (row: DriverObject, frame: CGRect?) {
            let r = attrs[kAXRoleAttribute] ?? .init(), s = attrs[kAXSubroleAttribute] ?? .init()
            let m = attrs["AXModal"] ?? .init(), p = attrs[kAXPositionAttribute] ?? .init(), z = attrs[kAXSizeAttribute] ?? .init()
            let frame = ax.frame(p, z)
            return (["role": role(r), "roleAX": r.ax, "subrole": role(s), "subroleAX": s.ax,
                "modal": ["ax": m.ax, "present": m.value != nil, "value": flag(driverBoolean(m.value))],
                "positionAX": p.ax, "sizeAX": z.ax,
                "frame": frame.map { [$0.minX, $0.minY, $0.width, $0.height] } as Any? ?? NSNull()], frame)
        }

        let start = appSample(reuseCensus ? focusNames : appNames)
        let windowsValue = start[kAXWindowsAttribute] ?? .init()
        let list = reuseCensus ? roots : windows(windowsValue)
        let listCount = reuseCensus ? roots?.count : (windowsValue.value as? [Any])?.count
        let fieldAttrs = field.map { ax.values($0.node, Self.metadata + Self.links + [kAXFocusedAttribute]) } ?? [:]
        let fieldInfo = info(fieldAttrs)
        var fieldRow = fieldInfo.row
        fieldRow["focusedAX"] = fieldAttrs[kAXFocusedAttribute]?.ax ?? DriverAddressAX.notSampled
        fieldRow["number"] = field?.number ?? -1
        let completion = map?.elements.values.filter { $0.identifier == "CompletionListTableView" && $0.role == "AXTable" } ?? []
        var tableAncestors = [DriverNode]()
        if completion.count == 1, let table = completion.first, let map = map {
            var parent = table.parent
            for _ in 0..<8 {
                guard let node = parent else { break }
                tableAncestors.append(node)
                if node.same(map.root) { break }
                parent = map.elements.values.first(where: { $0.node.same(node) })?.parent
            }
        }
        let samePID = (list ?? []).prefix(DriverAddressAX.windowLimit).enumerated().filter { $0.element.pid() == pid_t(pid) }
        // Read every candidate's metadata and direct relations in one AX batch.
        // Frame geometry and exact object edges come from the same sample.
        let rows: [DriverObject] = samePID.map { ordinal, candidate in
            let at = elapsed()
            let attrs = ax.values(candidate, Self.metadata + Self.links)
            let (metadata, frame) = info(attrs)
            var row = metadata
            row["ordinal"] = ordinal
            row["root"] = candidate.same(bound.root)
            row["ms"] = at
            row["sampled"] = !attrs.isEmpty
            row["relations"] = Self.links.map { ax.references(attrs[$0] ?? .init(), comparedTo: field?.node) }
            row["reverse"] = Self.links.map { ax.references(fieldAttrs[$0] ?? .init(), comparedTo: candidate) }
            if let frame = frame, let anchor = fieldInfo.frame {
                row["gap"] = frame.minY - anchor.maxY
                row["overlap"] = max(0, min(frame.maxX, anchor.maxX) - max(frame.minX, anchor.minX))
            }
            if completion.count == 1, let table = completion.first {
                row["tableMatch"] = candidate.same(table.node)
                row["childTable"] = ax.references(attrs[kAXChildrenAttribute] ?? .init(), comparedTo: table.node)
                row["tableAncestorDepth"] = tableAncestors.firstIndex(where: { candidate.same($0) }).map { $0 + 1 } ?? -1
            }
            return row
        }
        let table = stage != 0 && ["com.apple.safari", "com.apple.safaritechnologypreview"].contains(bundle) &&
            completion.count == 1 && rows.contains { row in
                driverBoolean(row["root"]) == false && (driverBoolean(row["tableMatch"]) == true ||
                    driverInteger((row["childTable"] as? DriverObject)?["matches"]) == 1)
            } ? completion.first : nil
        let focusMatch = identity(start[kAXFocusedUIElementAttribute], to: field?.node)
        let windowMatch = identity(start[kAXFocusedWindowAttribute], to: bound.root)
        let completionAX = DriverAddressAX(deadline: ax.deadline - 0.008, fixture: ax.fixture)
        // Read the field value near the sample, only after the live role
        // and subrole still describe a non-secure address field.
        let value = stage == 2 || table != nil && focused(start)
            ? fieldValue(fieldAttrs, using: stage == 2 ? ax : completionAX) : .init()
        fieldRow["valueAX"] = value.ax
        var completionSample: DriverObject?
        if let table = table, let map = map {
            let text = (value.value as? URL)?.absoluteString ?? value.value as? String
            let comparable = text.flatMap { !$0.isEmpty && $0.utf8.count <= 16_384 ? $0 : nil }
            completionSample = Self.sampleCompletion(table.node, map: map, ax: completionAX,
                field: focusMatch == 1 && windowMatch == 1 ? comparable : nil)
        }
        let end = appSample(appNames)
        let after = windows(end[kAXWindowsAttribute] ?? .init())
        let endCount = (end[kAXWindowsAttribute]?.value as? [Any])?.count
        let stableList: Bool? = list.flatMap { first in after.map { second in
            listCount == endCount && first.count == second.count && zip(first, second).allSatisfy { $0.0.same($0.1) }
        } }
        let endFocusMatch = identity(end[kAXFocusedUIElementAttribute], to: field?.node)
        let endWindowMatch = identity(end[kAXFocusedWindowAttribute], to: bound.root)
        let personStable = core.person.inputSequence() == sequence
        let fieldDigest = focused(start) && endFocusMatch == 1 && endWindowMatch == 1 && personStable ? Self.digest(value.value) : nil
        var row: DriverObject = ["version": 1, "stage": stage, "call": request.id, "read": map?.id ?? 0,
            "pid": pid, "window": (bound.window["windowId"] as? String).flatMap(Int.init) ?? 0,
            "samePIDCount": rows.count, "examinedCount": min(list?.count ?? 0, DriverAddressAX.windowLimit),
            "elapsedMs": elapsed(), "listCount": listCount ?? -1, "windowsAX": reuseCensus && list != nil ? 0 : windowsValue.ax,
            "endWindowsAX": end[kAXWindowsAttribute]?.ax ?? DriverAddressAX.notSampled,
            "windowMatch": windowMatch, "endWindowMatch": endWindowMatch,
            "focusMatch": focusMatch, "endFocusMatch": endFocusMatch,
            "focusAX": start[kAXFocusedUIElementAttribute]?.ax ?? DriverAddressAX.notSampled,
            "endFocusAX": end[kAXFocusedUIElementAttribute]?.ax ?? DriverAddressAX.notSampled,
            "listStable": flag(stableList), "personStable": personStable, "field": fieldRow, "windows": rows]
        if let completionSample = completionSample { row["completion"] = completionSample }
        return (row, fieldDigest, sequence)
    }
}

extension DriverRecord {
    func beforeAddressReturn(_ key: DriverKeyboardEvent, receiver: CFTypeRef?, bound: DriverBoundWindow,
                             core: DriverCore, request: DriverRequest) -> DriverAddressReturn? {
        address.beforeReturn(key, receiver: receiver, bound: bound, core: core, request: request, record: enabled)
    }
}

extension DriverCore {
    func recordAddressCensus(_ roots: [DriverNode]?, bound: DriverBoundWindow, request: DriverRequest) {
        guard request.context?["addressRecorder"] != nil, DriverRecord.shared.enabled else { return }
        DriverRecord.shared.address.openCensus(roots, bound: bound, core: self, request: request)
    }
}
