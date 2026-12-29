import AppKit
import ApplicationServices
import CryptoKit
import Carbon

// gshown1: counts a read's attribute faults. A class, not a closure parameter: DriverRowEditor passes onAttributeError as
// an unlabeled trailing closure, and a second closure parameter would take it (SE-0286 backward scan).
final class DriverFaultCount { var count = 0 }
// gshown1: an attribute read error that is a fault, as opposed to an attribute the element doesn't have.
func driverAttributeFault(_ code: Int32) -> Bool {
    code != AXError.attributeUnsupported.rawValue && code != AXError.noValue.rawValue
}
func driverClean(_ value: Any?, treeValue: Bool = false, onCut: (() -> Void)? = nil) -> String {
    let text: String
    if let string = value as? String { text = string }
    else if let number = value as? NSNumber { text = number.stringValue }
    else if let url = value as? URL { text = url.absoluteString }
    else { return "" }
    var output = String.UnicodeScalarView(), units = 0
    let escapes: [UInt32: String] = treeValue ? [10: "\\n", 13: "\\r", 9: "\\t", 92: "\\\\"] : [:]
    for scalar in text.unicodeScalars {
        let escaped = escapes[scalar.value]
        let control = scalar.value != 0x200e && scalar.value != 0x200f &&
            (CharacterSet.controlCharacters.contains(scalar) || CharacterSet.illegalCharacters.contains(scalar) || scalar.value == 0x2028 || scalar.value == 0x2029)
        let size = escaped?.utf16.count ?? (treeValue && control ? 1 : scalar.value > 0xffff ? 2 : 1)
        if units + size > 16_384 { onCut?(); break }; units += size
        // Keep the directional marks in recorded numeric values. Other provider
        // controls cannot add rows, and truncation never splits a surrogate pair.
        if let escaped = escaped { output.append(contentsOf: escaped.unicodeScalars) }
        else if control { output.append(" ") }
        else { output.append(scalar) }
    }
    return String(output)
}
final class DriverNode {
    let ax: AXUIElement?
    let fake: DriverObject?
    let path: String
    var recordedActionNames: [String]?
    var popupRawActions: DriverSafariPopupActionCensus?
    init(_ ax: AXUIElement) { self.ax = ax; fake = nil; path = "" }
    init(fake: DriverObject, path: String) { self.fake = fake; self.path = path; ax = nil }
    func timeout(_ request: DriverRequest, before deadline: Double? = nil) throws {
        try request.check()
        let now = ProcessInfo.processInfo.systemUptime
        let remaining = min(request.deadline, request.walkDeadline ?? .infinity, deadline ?? .infinity) - now
        guard remaining > 0 else { throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable) }
        // A button can act and still answer its AXPress later than a 50 ms lookup: a sheet's, or Safari's Back after 101 ms.
        // Keep the gate and request deadlines, even on this one messaging target.
        let press = deadline != nil && request.pressTarget === self
        let cap = press ? 0.25 : deadline != nil ? 0.05 : request.stopCheck == nil ? 0.25 : 0.1
        if let ax = ax { AXUIElementSetMessagingTimeout(ax, Float(min(cap, remaining))) }
    }
    func attributes(_ names: [String], request: DriverRequest, strict: Bool = false,
                    optionalErrors: Set<String> = [], sample: DriverAXStatusSample? = nil, before deadline: Double? = nil,
                    onAttributeError: ((String, Int32) -> Void)? = nil, faults: DriverFaultCount? = nil) throws -> DriverObject {
        try timeout(request, before: deadline)
        let began = ProcessInfo.processInfo.systemUptime
        defer { request.axReceipt.record(since: began) }
        // A subrole fault can hide AXSecureTextField. Only a multiline role in this batch makes it optional.
        func permitsFailure(_ name: String, role: Any?, code: Int32) -> Bool {
            // onAttributeError keeps c2f672c87's contract: every error code of a strict batch (DriverRowEditor reads
            // noValue from it). gshown1's fault count is faults: only real faults (review round 2, Sonnet 1), strict or not.
            onAttributeError?(name, code)
            if driverAttributeFault(code) { faults?.count += 1 }
            guard optionalErrors.contains(name) else { return false }
            if name == kAXDescriptionAttribute {
                return driverOptionalDescriptionError(name, role: role, code: code)
            }
            return name != kAXSubroleAttribute || role as? String == "AXTextArea"
        }
        if let fake = fake {
            // Only --fixture reaches this provider. Simulate an IPC that ignores
            // its slice so the process watchdog can be tested without an app.
            if let delay = driverInteger(fake["delayMs"]), delay > 0 && delay <= 30_000 { Thread.sleep(forTimeInterval: Double(delay) / 1000) }
            if let forbidden = fake["forbidReads"] as? [String], names.contains(where: forbidden.contains) { throw DriverFault("DRIVER_INTERNAL", unhealthy: true, site: .treeDriverInternal) }
            var result = fake.filter { names.contains($0.key) }
            // A live batch that names AXChildren returns the list itself. Mark
            // it so fixture call counts match: no second children fetch follows.
            // A fake without "children" stays absent, like a live noValue leaf.
            if names.contains(kAXChildrenAttribute) && result[kAXChildrenAttribute] == nil,
               let children = fake["children"] as? [DriverObject] {
                result[kAXChildrenAttribute] = children
            }
            for name in names { sample?.fixture(name, value: result[name])
                if let failure = (result[name] as? DriverObject)?["axError"] as? Int {
                    if strict && !permitsFailure(name, role: result[kAXRoleAttribute], code: Int32(failure)) &&
                        ![AXError.attributeUnsupported.rawValue, AXError.noValue.rawValue].contains(Int32(failure)) {
                        var fault = DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable2); fault.axAttribute = DriverRefusalDiagnostics.attribute(name); fault.axError = Int32(failure); throw fault
                    }
                    if !strict && driverAttributeFault(Int32(failure)) { faults?.count += 1 }
                    result.removeValue(forKey: name)
                }
            }
            return result
        }
        guard let ax = ax else { throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable3) }
        var values: CFArray?
        let status = driverCopyWindowAX(ax, names, sample, &values)
        guard status == .success, let array = values as? [Any], array.count == names.count else {
            if status == .invalidUIElement { throw DriverFault("STALE_ELEMENT", site: .treeStaleElement) }
            var fault = DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable4); fault.axError = status.rawValue; throw fault
        }
        var result: DriverObject = [:]
        let role = names.firstIndex(of: kAXRoleAttribute).map { array[$0] }
        for (name, value) in zip(names, array) { sample?.observe(name, value: value)
            if CFGetTypeID(value as CFTypeRef) != AXValueGetTypeID() { result[name] = value; continue }
            let wrapped = value as! AXValue
            if AXValueGetType(wrapped) != .axError { result[name] = value }
            else if strict {
                var failure = AXError.success
                guard AXValueGetValue(wrapped, .axError, &failure) else { throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable5) }
                if !permitsFailure(name, role: role, code: failure.rawValue) && failure != .attributeUnsupported && failure != .noValue {
                    var fault = DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable6); fault.axAttribute = DriverRefusalDiagnostics.attribute(name); fault.axError = failure.rawValue; throw fault
                }
            } else {
                // gshown1 (review round 1, Astra 6): a non-strict walk drops a faulted attribute; the caller can count it.
                var failure = AXError.success
                if AXValueGetValue(wrapped, .axError, &failure), driverAttributeFault(failure.rawValue) { faults?.count += 1 }
            }
        }
        return result
    }
    func children(_ request: DriverRequest, limit: Int, cached: Any? = nil) throws -> ([DriverNode], Bool) {
        if let fake = fake {
            // A live provider makes one AXChildren call here; count it the same.
            if cached == nil { request.axReceipt.record(since: ProcessInfo.processInfo.systemUptime) }
            let children = fake["children"] as? [DriverObject] ?? []
            return (children.prefix(limit).enumerated().map { DriverNode(fake: $0.element, path: path + "/\($0.offset)") }, children.count > limit)
        }
        let raw = try cached ?? attributes([kAXChildrenAttribute], request: request)[kAXChildrenAttribute]
        let children = raw as? [AXUIElement] ?? []
        return (children.prefix(limit).map(DriverNode.init), children.count > limit)
    }

    // A definitive empty slot belongs to the same sampling event as the other
    // structure attributes. Transport faults still use the existing retry.
    func sampledChildren(_ attributes: DriverObject, status: DriverAXStatusSample) -> Any? {
        let slot = status[kAXChildrenAttribute]
        if slot == AXError.noValue.rawValue || slot == AXError.attributeUnsupported.rawValue {
            return [AXUIElement]()
        }
        guard let value = attributes[kAXChildrenAttribute],
              value is [AXUIElement] || (fake != nil && value is [DriverObject]) else { return nil }
        return value
    }
    func settable(_ attribute: String, request: DriverRequest, strict: Bool = false, before deadline: Double? = nil) throws -> Bool {
        let key = DriverSettleNodeKey(node: self)
        let cache = deadline == nil ? request.axCache : nil
        if let cache, let known = cache.settable[key]?[attribute] { cache.hits += 1; return known }
        let answer: Bool, clean: Bool
        if let fake = fake {
            request.axReceipt.record(since: ProcessInfo.processInfo.systemUptime)
            answer = fake[attribute == kAXSelectedAttribute ? "selectable" : "settable"] as? Bool ?? false; clean = true
        } else {
            try timeout(request, before: deadline); var value = DarwinBoolean(false)
            let began = ProcessInfo.processInfo.systemUptime
            let status = AXUIElementIsAttributeSettable(ax!, attribute as CFString, &value)
            request.axReceipt.record(since: began)
            clean = status == .success || status == .attributeUnsupported
            if strict && !clean { var fault = DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable7); fault.axError = status.rawValue; throw fault }
            answer = status == .success && value.boolValue
        }
        if clean, let cache { cache.settable[key, default: [:]][attribute] = answer }
        return answer
    }
    func secondaryActions(_ request: DriverRequest, strict: Bool = false, capturePopupActions: Bool = false,
                          before deadline: Double? = nil) throws -> [(label: String, action: String)] {
        let key = DriverSettleNodeKey(node: self)
        let cache = deadline == nil ? request.axCache : nil
        if let cache, let known = cache.actions[key] { cache.hits += 1; popupRawActions = nil; return known }
        let names: [String]
        var clean = true
        if let fake = fake {
            request.axReceipt.record(since: ProcessInfo.processInfo.systemUptime)
            names = fake["actions"] as? [String] ?? []; if capturePopupActions { popupRawActions = .classify(names) }
        } else {
            try timeout(request, before: deadline); var values: CFArray?
            let began = ProcessInfo.processInfo.systemUptime
            let status = AXUIElementCopyActionNames(ax!, &values)
            request.axReceipt.record(since: began)
            if status != .success && status != .attributeUnsupported { clean = false }
            if strict && !clean { var fault = DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable8); fault.axError = status.rawValue; throw fault }
            names = values as? [String] ?? []; if capturePopupActions { popupRawActions = .classify(status: status, values: values) }
        }
        if DriverRecord.shared.enabled { recordedActionNames = clean ? names : nil }
        var result = [(label: String, action: String)](), seen = Set<String>(), duplicates = Set<String>()
        for name in names where name != "AXPress" {
            var description: String?
            if let fake = fake {
                request.axReceipt.record(since: ProcessInfo.processInfo.systemUptime)
                description = (fake["actionDescriptions"] as? [String: String])?[name]
            } else {
                try timeout(request, before: deadline); var value: CFString?
                let began = ProcessInfo.processInfo.systemUptime
                let status = AXUIElementCopyActionDescription(ax!, name as CFString, &value)
                request.axReceipt.record(since: began)
                if status != .success && status != .attributeUnsupported && status != .noValue { clean = false }
                if strict && status != .success && status != .attributeUnsupported && status != .noValue { var fault = DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable9); fault.axError = status.rawValue; throw fault }
                if status == .success { description = value as String? }
            }
            // gwalk1b: the name's words only when the app gives no description (two regex passes per action).
            let printed: String
            if let description = description, !description.isEmpty { printed = driverClean(description) }
            else {
                let fallback = name.hasPrefix("AX") ? String(name.dropFirst(2)) : name
                printed = driverClean(fallback.replacingOccurrences(of: "([a-z0-9])([A-Z])", with: "$1 $2", options: .regularExpression)
                    .replacingOccurrences(of: "([A-Z])([A-Z][a-z])", with: "$1 $2", options: .regularExpression))
            }
            guard !printed.isEmpty else { continue }
            if !seen.insert(printed).inserted { duplicates.insert(printed) } else { result.append((printed, name)) }
        }
        let answer = result.filter { !duplicates.contains($0.label) }
        if clean, let cache { cache.actions[key] = answer }
        return answer
    }
    func frame(_ request: DriverRequest, cached: DriverObject? = nil, sample: DriverAXStatusSample? = nil,
               before deadline: Double? = nil) throws -> CGRect {
        if let frame = fake?["frame"] as? DriverObject {
            // A live provider reads position and size here unless a batch did.
            if cached == nil { request.axReceipt.record(since: ProcessInfo.processInfo.systemUptime) }
            guard let x = frame["x"] as? Double, let y = frame["y"] as? Double,
                  let width = frame["width"] as? Double, let height = frame["height"] as? Double,
                  [x, y, width, height].allSatisfy({ $0.isFinite }), width >= 0, height >= 0 else { throw DriverFault("STALE_ELEMENT", site: .treeStaleElement2) }
            return CGRect(x: x, y: y, width: width, height: height)
        }
        let values = try cached ?? attributes([kAXPositionAttribute, kAXSizeAttribute], request: request, sample: sample, before: deadline)
        guard let p = values[kAXPositionAttribute], let s = values[kAXSizeAttribute],
              CFGetTypeID(p as CFTypeRef) == AXValueGetTypeID(), CFGetTypeID(s as CFTypeRef) == AXValueGetTypeID() else { throw DriverFault("STALE_ELEMENT", site: .treeStaleElement3) }
        var point = CGPoint.zero, size = CGSize.zero
        guard AXValueGetValue(p as! AXValue, .cgPoint, &point), AXValueGetValue(s as! AXValue, .cgSize, &size),
              [point.x, point.y, size.width, size.height].allSatisfy({ $0.isFinite }), size.width >= 0, size.height >= 0 else { throw DriverFault("STALE_ELEMENT", site: .treeStaleElement4) }
        return CGRect(origin: point, size: size)
    }
    // Sample the closing role and geometry together, always after the digest.
    // A missing or failed slot leaves this read without a reuse proof.
    fileprivate func reuseRootSample(_ request: DriverRequest) throws -> (role: String, frame: CGRect)? {
        let values = try attributes([kAXRoleAttribute, kAXPositionAttribute, kAXSizeAttribute], request: request)
        try request.check()
        guard let role = values[kAXRoleAttribute] as? String else { return nil }
        return (role, try frame(request, cached: values))
    }
    func pid(sample: DriverWindowCensus.Entry? = nil) -> pid_t? {
        if let fake = fake { return driverFixtureWindowOwner(fake, sample: sample) }
        guard let ax = ax else { return nil }; var pid: pid_t = 0
        return driverWindowOwner(ax, &pid, sample: sample)
    }
    func same(_ other: DriverNode) -> Bool {
        if let ax = ax, let otherAX = other.ax { return CFEqual(ax, otherAX) }
        return fake != nil && other.fake != nil && path == other.path &&
            (fake?["key"] as? String) == (other.fake?["key"] as? String)
    }
    func belongs(to root: DriverNode, pid: Int, request: DriverRequest, before deadline: Double? = nil) throws -> Bool {
        if fake != nil { return self.pid().map { $0 == pid_t(pid) } ?? true }
        var current = self
        for _ in 0..<66 {
            guard current.pid() == pid_t(pid) else { return false }
            if current.same(root) { return true }
            let attrs = try current.attributes([kAXParentAttribute], request: request, before: deadline)
            guard let value = attrs[kAXParentAttribute], CFGetTypeID(value as CFTypeRef) == AXUIElementGetTypeID() else { return false }
            current = DriverNode(value as! AXUIElement)
        }
        return false
    }
}

struct DriverLastInput {
    let window: String, pid: Int, app: String?
    var existed: [DriverNode]?
    let began = ProcessInfo.processInfo.systemUptime
    var sent = false
}
struct DriverBoundWindow {
    var window: DriverObject
    let root: DriverNode
    let menu: DriverNode?
}

struct DriverElement {
    var number: Int
    let node: DriverNode
    let role: String
    let identifier: String
    let label: String
    let secure: Bool
    let root: DriverNode
    let secondary: [String: String]
    var frame: CGRect? = nil
    var depth = 0
    var coordinateIdentity: [String: String] = [:]
    var focused = false
    var parent: DriverNode? = nil
    var menuIdentity: [String: String] = [:]
    var expanded = false
    var surface: (node: DriverNode, menu: Bool)? = nil
    var collapsedSubmenuItems: Int? = nil
    var subrole: String = ""
    var scrollValueBytes: Range<Int>? = nil
    var valueSettable = false
    var recording: DriverRecordNode? = nil
    var popupRawActions: DriverSafariPopupActionCensus? = nil
}
let driverCoordinateAttributes = [kAXTitleAttribute, kAXDescriptionAttribute, kAXIdentifierAttribute,
    kAXValueAttribute, kAXEnabledAttribute, kAXSelectedAttribute, kAXFocusedAttribute, "AXExpanded"]
func driverCoordinateIdentity(_ attrs: DriverObject, attributes: [String] = driverCoordinateAttributes) -> [String: String] {
    // Fingerprint the full attributes, including type and absence. Printed
    // truncation or control-character cleaning cannot hide identity drift.
    Dictionary(uniqueKeysWithValues: attributes.map { key in
        let value: String
        if let text = attrs[key] as? String {
            value = text.utf8.count <= 1_048_576 ? "s:" + Data(SHA256.hash(data: Data(text.utf8))).base64EncodedString() : "unsupported"
        }
        // AXURL and AXDocument arrive as URL objects; the read prints their text (driverClean).
        else if let url = attrs[key] as? URL {
            let text = url.absoluteString
            value = text.utf8.count <= 1_048_576 ? "u:" + Data(SHA256.hash(data: Data(text.utf8))).base64EncodedString() : "unsupported"
        }
        else if let number = attrs[key] as? NSNumber {
            value = (CFGetTypeID(number) == CFBooleanGetTypeID() ? "b:" : "n:") + number.stringValue
        } else if attrs[key] == nil { value = "missing" }
        else { value = "unsupported" }
        return (key, value)
    })
}
let driverMenuAttributes = driverCoordinateAttributes + [kAXHelpAttribute, kAXURLAttribute, kAXDocumentAttribute,
    "AXPlaceholderValue", "AXSelectedText", "AXDetails"]

struct DriverReadAlias {
    let node: DriverNode
    let first: DriverNode
    let second: DriverNode
}

func driverRepeatScope(_ role: String, _ subrole: String) -> Bool {
    ["AXWebArea", "AXHTMLContent", "AXSheet", "AXDialog", "AXMenu"].contains(role) ||
        ["AXDialog", "AXSystemDialog"].contains(subrole)
}

func driverRepeatListerRole(_ role: String) -> Bool {
    role == "AXColumn" || role == "AXGroup"
}

// Shared only by copies of one action. Keep the WindowServer reads off the
// input-state lock, which cancellation and the effect gate also use.
final class DriverSpaceMembership {
    typealias Query = (UInt32) throws -> (Any, Any)?
    private let lock = NSLock()
    private var sample: (target: (UInt32, Int, String, UInt64), allowed: Bool)?

    func permits(_ number: UInt32, pid: Int, start: String, revision: UInt64, inventory: DriverInventory) -> Bool {
        lock.withLock {
            let target = (number, pid, start, revision)
            if let sample { return sample.target == target && sample.allowed }
            let allowed = Self.inactive(number, query: Self.query(inventory))
            sample = (target, allowed)
            return allowed
        }
    }

    private static func query(_ inventory: DriverInventory) -> Query? {
        #if SLEIGHT_DRIVER_FIXTURES
        guard let fixture = inventory.fixture, driverBoolean(fixture["missingSpaceSymbol"]) != true else { return nil }
        return { number in
            if driverBoolean(fixture["spaceQueryThrows"]) == true { throw CocoaError(.fileReadUnknown) }
            guard let held = (fixture["windowSpaces"] as? DriverObject)?[String(number)],
                  let managed = fixture["managedDisplaySpaces"] else { return nil }
            return (held, managed)
        }
        #else
        return systemQuery()
        #endif
    }

    private static func inactive(_ number: UInt32, query: Query?) -> Bool {
        guard let query, let (held, managed) = try? query(number),
              let ids = held as? [Any], !ids.isEmpty,
              let displays = managed as? [DriverObject], !displays.isEmpty else { return false }
        var active = Set<Int>(), known = Set<Int>()
        for display in displays {
            guard let current = display["Current Space"] as? DriverObject,
                  let id = driverInteger(current["ManagedSpaceID"]), id > 0,
                  let spaces = display["Spaces"] as? [DriverObject] else { return false }
            var local = Set<Int>()
            for space in spaces {
                guard let member = driverInteger(space["ManagedSpaceID"]), member > 0 else { return false }
                local.insert(member)
            }
            guard local.contains(id) else { return false }
            active.insert(id)
            known.formUnion(local)
        }
        // An active or unrecognized ID anywhere in the result defeats the proof.
        return ids.allSatisfy {
            guard let id = driverInteger($0) else { return false }
            return known.contains(id) && !active.contains(id)
        }
    }
}

// All windows use addresses from first contact. Keep AX objects in the helper,
// bound retention and never recycle a number when a map or a key expires.
struct DriverRowAddresses {
    var ids = [DriverSettleNodeKey: Int]()
    mutating func vector(_ map: DriverReadMap, _ next: inout Int) -> [Int] {
        var result = [Int](repeating: 0, count: (map.elements.keys.max() ?? -1) + 1)
        for (index, element) in map.elements {
            let key = DriverSettleNodeKey(node: element.node)
            if ids[key] == nil { next += 1; ids[key] = next }
            result[index] = ids[key]!
        }
        return result
    }
}

struct DriverReadMap {
    var addresses = DriverRowAddresses()
    let id: Int
    let processStart: String
    let root: DriverNode
    let elements: [Int: DriverElement]
    var actionWindow: DriverBoundWindow? = nil
    var desktopRevision: UInt64?
    var desktopDocument: [String: String]?
    var text: String? = nil
    var truncated = true
    var lacksPage = false
    var hasPageControl = false
    var windowIDs: Set<String> = []
    var settleTree: DriverSettleTree? = nil
    var reuse: DriverReadReuse? = nil
    var geometry: DriverGeometryRead? = nil
    var menuCache: DriverMenuCache? = nil
    var menuDisclosure: DriverMenuDisclosure? = nil
    var binding: DriverBindingCapture? = nil
    // GLF1C: this read printed rows reused from the previous read.
    var seeded = false
    var personSequence: UInt64? = nil
    var textInputEpoch: (person: UInt64, tap: UInt64?)? = nil
    var repeatAliases = [DriverReadAlias]()
    var subtreesComplete = false
    var inputLineage: DriverGateReadLineage? = nil
    func coordinateMatches(_ other: DriverReadMap) -> Bool {
        !truncated && !other.truncated && root.same(other.root) && text == other.text &&
        processStart == other.processStart && elements.count == other.elements.count &&
        elements.allSatisfy { number, element in
            guard let next = other.elements[number], let frame = element.frame else { return false }
            return element.node.same(next.node) && element.role == next.role && frame == next.frame &&
                element.depth == next.depth && element.secure == next.secure && element.coordinateIdentity == next.coordinateIdentity
        }
    }
}

extension DriverReadMap {
    // Resolve in the retained map only. The route and the gate each reprove
    // the resolved object's live identity before using it.
    func retainedElement(_ target: Any?) throws -> DriverElement {
        let candidates: [DriverElement]
        if let number = driverInteger(target), number >= 0 { candidates = elements[number].map { [$0] } ?? [] }
        else if let selector = target as? DriverObject, selector.count == 1 {
            if let identifier = selector["id"] as? String, !identifier.isEmpty { candidates = elements.values.filter { $0.identifier == identifier } }
            else if let label = selector["label"] as? String, !label.isEmpty { candidates = elements.values.filter { $0.label == label } }
            else if driverBoolean(selector["focused"]) == true { candidates = elements.values.filter { $0.focused } }
            else { throw DriverFault("INVALID_PARAMS", site: .treeInvalidParams2) }
        } else { throw DriverFault("INVALID_PARAMS", site: .treeInvalidParams3) }
        guard candidates.count <= 1 else { throw DriverFault("AMBIGUOUS_ELEMENT", site: .treeAmbiguousElement) }
        guard let element = candidates.first else { throw DriverFault("STALE_ELEMENT", site: .treeStaleElement7) }
        return element
    }
}

let driverRoles = ["AXWindow": "standard window", "AXButton": "button", "AXStaticText": "text",
    "AXTextField": "text field", "AXSecureTextField": "secure text field", "AXTextArea": "text entry area",
    "AXComboBox": "combo box", "AXCheckBox": "checkbox", "AXRadioButton": "radio button",
    "AXGroup": "container", "AXScrollArea": "scroll area", "AXMenu": "menu", "AXMenuBar": "menu bar",
    "AXMenuBarItem": "menu bar item", "AXMenuItem": "menu item", "AXSheet": "sheet", "AXDialog": "dialog",
    "AXPopover": "popover", "AXAlert": "alert", "AXSplitGroup": "split group", "AXToolbar": "toolbar", "AXTabGroup": "tab group",
    "AXTable": "table", "AXRow": "row", "AXColumn": "column", "AXCell": "cell", "AXOutline": "outline",
    "AXImage": "image", "AXLink": "link", "AXWebArea": "web area", "AXSlider": "slider",
    "AXList": "list", "AXLayoutArea": "layout area", "AXLayoutItem": "layout item", "AXHeading": "heading",
    "AXPopUpButton": "pop up button", "AXDisclosureTriangle": "disclosure triangle", "AXValueIndicator": "value indicator", "AXLevelIndicator": "value indicator",
    "AXMenuButton": "menu button", "AXTab": "tab", "AXProgressIndicator": "progress indicator", "AXSwitch": "switch",
    "AXStepper": "stepper", "AXSearchField": "search field", "AXSplitter": "splitter", "AXScrollBar": "scroll bar",
    "AXHTMLContent": "HTML content", "AXToggleButton": "toggle button", "AXBrowser": "browser", "AXRuler": "ruler",
    "AXRulerMarker": "ruler marker", "AXColorWell": "color well", "AXHandle": "handle", "AXGrid": "grid", "AXSeparator": "separator",
    "AXIncrementArrow": "increment arrow button", "AXDecrementArrow": "decrement arrow button",
    "AXIncrementPage": "increment page button", "AXDecrementPage": "decrement page button"]
let driverSubroles = ["AXCloseButton": "close button", "AXZoomButton": "zoom button", "AXMinimizeButton": "minimize button",
    "AXFullScreenButton": "full screen button", "AXSearchField": "search field", "AXSecureTextField": "secure text field",
    "AXToggleButton": "toggle button", "AXSwitch": "switch", "AXTabButton": "tab", "AXDialog": "dialog",
    "AXSystemDialog": "dialog", "AXFloatingWindow": "floating window", "AXSystemFloatingWindow": "floating window"]
func driverRoleName(_ role: String, _ subrole: String = "") -> String { driverSubroles[subrole] ?? driverRoles[role] ?? "container" }
let driverRoleVocabulary = Set(driverRoles.values).union(driverSubroles.values)
let driverRoleExtensions = Dictionary(uniqueKeysWithValues: driverRoleVocabulary.map { role in
    (role, driverRoleVocabulary.filter { $0.hasPrefix(role + " ") }.map { String($0.dropFirst(role.count + 1)) })
})
func driverRolePrefix(_ role: String, states: [String], label: String) -> String {
    if !states.isEmpty { return role + " (" + states.joined(separator: ", ") + ")" }
    // An empty state group separates a role from a label that could otherwise
    // extend it (menu + "bar x") or masquerade as its state flags.
    let collision = label.hasPrefix("(") || (driverRoleExtensions[role] ?? []).contains { suffix in
        label == suffix || label.hasPrefix(suffix + " ") || label.hasPrefix(suffix + ",")
    }
    return role + (collision ? " ()" : "")
}

// Bounds built in this process hold CGFloat, and bounds parsed from a request hold NSNumber. A boxed CGFloat
// never casts to Double, so every live CG window failed identity with IDENTITY_UNVERIFIED (2026-11-06).
func driverCoordinate(_ value: Any?) -> Double? {
    if let number = value as? NSNumber {
        guard CFGetTypeID(number) != CFBooleanGetTypeID(), number.doubleValue.isFinite else { return nil }
        return number.doubleValue
    }
    if let float = value as? CGFloat, float.isFinite { return Double(float) }
    return nil
}
func driverRect(_ object: Any?) -> CGRect? {
    guard let b = object as? DriverObject, let x = driverCoordinate(b["x"]), let y = driverCoordinate(b["y"]),
          let w = driverCoordinate(b["width"]), let h = driverCoordinate(b["height"]) else { return nil }
    return CGRect(x: x, y: y, width: w, height: h)
}
func driverSameBounds(_ a: CGRect, _ b: CGRect) -> Bool {
    abs(a.minX - b.minX) < 1 && abs(a.minY - b.minY) < 1 && abs(a.width - b.width) < 1 && abs(a.height - b.height) < 1
}
// id2: every edge within 8 points. Round 5's open and close zoom frames were 2 points or less off on each edge
// (154,74,652,420 against 152,73,656,422); a cascaded second document sits about 20 points away.
func driverNearBounds(_ a: CGRect, _ b: CGRect) -> Bool {
    abs(a.minX - b.minX) <= 8 && abs(a.minY - b.minY) <= 8 && abs(a.maxX - b.maxX) <= 8 && abs(a.maxY - b.maxY) <= 8
}

// A plain child cannot override secure ancestry. Unreadable or incomplete focus
// evidence stays unknown. Values are sampled only after the ancestry is plain,
// only to recognize masking, and never returned as policy metadata.
func driverFocusedSecureField(root: DriverNode, focused: DriverNode, request: DriverRequest,
                              parent readParent: ((DriverNode, DriverRequest) throws -> DriverNode?)? = nil) -> (secure: Bool?, role: String)? {
    var reachedRoot = false, fieldRole = ""
    do {
        var node = focused, seen = [DriverNode]()
        for depth in 0..<66 {
            if node.ax != nil || readParent != nil, node.pid() != root.pid() { return nil }
            guard !seen.contains(where: { $0.same(node) }) else { return nil }
            seen.append(node)
            let attrs = try node.attributes([kAXRoleAttribute, kAXSubroleAttribute], request: request, strict: true)
            if depth == 0 { fieldRole = attrs[kAXRoleAttribute] as? String ?? "" }
            if attrs[kAXSubroleAttribute] as? String == "AXSecureTextField" { return (true, fieldRole) }
            guard let role = attrs[kAXRoleAttribute] as? String, !role.isEmpty else { return nil }
            if depth == 0 { fieldRole = role }
            if role == "AXSecureTextField" || attrs[kAXSubroleAttribute] as? String == "AXSecureTextField" { return (true, fieldRole) }
            if node.same(root) || node.fake?["key"] as? String != nil && node.fake?["key"] as? String == root.fake?["key"] as? String {
                reachedRoot = true; break
            }
            // A supplied parent provider also owns the missing-parent case.
            if let readParent = readParent {
                guard let next = try readParent(node, request) else { return nil }
                node = next
            } else if let next = try driverSecureFieldParent(node, focused: focused, request: request) {
                node = next
            } else { return nil }
        }
        guard reachedRoot else { return nil }
        guard ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"].contains(fieldRole) else { return (false, fieldRole) }
        // Multiline documents can be large. Masked input is a single-line case.
        if fieldRole == "AXTextArea" { return (false, fieldRole) }
        let value = (try focused.attributes([kAXValueAttribute], request: request, strict: true)[kAXValueAttribute] as? String ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if !value.isEmpty && value.unicodeScalars.allSatisfy({ "•●*·".unicodeScalars.contains($0) }) { return (true, fieldRole) }
        return (false, fieldRole)
    } catch {
        if reachedRoot && ["AXTextField", "AXComboBox", "AXSearchField"].contains(fieldRole) { return (nil, fieldRole) }
        return nil
    }
}

// A closed menu's enabled bits are provisional until AppKit validates it.
func driverMenuBarExpanded(_ attrs: DriverObject, children: [DriverNode], request: DriverRequest) throws -> Bool {
    if driverBoolean(attrs["AXExpanded"]) == true || driverBoolean(attrs[kAXSelectedAttribute]) == true { return true }
    return try children.contains { driverBoolean(try $0.attributes(["AXExpanded"], request: request, strict: true)["AXExpanded"]) == true }
}

// A submenu request must also expose its containing title. Search only menu
// metadata, with the same node bound as the normal menu capture.
func driverMenuRequested(_ attrs: DriverObject, children: [DriverNode], titles: [String], request: DriverRequest) throws -> Bool {
    guard !titles.isEmpty else { return false }
    func matches(_ attrs: DriverObject) -> Bool {
        let title = [driverClean(attrs[kAXTitleAttribute]), driverClean(attrs[kAXDescriptionAttribute])].first(where: { !$0.isEmpty }) ?? ""
        return !title.isEmpty && titles.contains { $0.compare(title, options: [.caseInsensitive, .diacriticInsensitive]) == .orderedSame }
    }
    if matches(attrs) { return true }
    var stack = children, count = 0, seen = Set<DriverSettleNodeKey>()
    while let node = stack.popLast() {
        count += 1
        guard count <= 3000, seen.insert(DriverSettleNodeKey(node: node)).inserted else { throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable10) }
        let roles = try node.attributes([kAXRoleAttribute, kAXSubroleAttribute], request: request, strict: true)
        guard ["AXMenu", "AXMenuItem"].contains(roles[kAXRoleAttribute] as? String ?? ""),
              roles[kAXSubroleAttribute] as? String != "AXSecureTextField" else { continue }
        let labels = try node.attributes([kAXTitleAttribute, kAXDescriptionAttribute, kAXChildrenAttribute], request: request, strict: true)
        if matches(labels) { return true }
        let nested = try node.children(request, limit: 3000 - count, cached: labels[kAXChildrenAttribute] ?? [AXUIElement]())
        guard !nested.1 else { throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable11) }
        stack.append(contentsOf: nested.0)
    }
    return false
}

func driverWindowPolicy(_ window: DriverObject, root: DriverNode, focused: @autoclosure () throws -> DriverNode?,
                        secureInput: Bool, request: DriverRequest) throws -> DriverObject {
    var result = window
    let attrs = try root.attributes([kAXSubroleAttribute, kAXIdentifierAttribute], request: request, strict: true)
    result["windowSubrole"] = attrs[kAXSubroleAttribute] as? String
    result["windowIdentifier"] = attrs[kAXIdentifierAttribute] as? String
    result["secureInput"] = secureInput
    result.removeValue(forKey: "focusedSecureField")
    result.removeValue(forKey: "focusedTextInput")
    // No responder or incomplete ancestry carries no field evidence. A reached
    // single-line field whose names/value failed is a separate unsafe sample.
    do {
        if let focused = try focused() {
            if let focus = driverFocusedSecureField(root: root, focused: focused, request: request) {
                guard let secure = focus.secure else {
                    result["focusedSecureField"] = "unknown"
                    return result
                }
                result["focusedSecureField"] = secure
                let role = focus.role
                if !role.isEmpty {
                    result["focusedTextInput"] = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"].contains(role)
                }
            } else { result["focusedSecureField"] = "unavailable" }
        }
    } catch { result["focusedSecureField"] = "unavailable" }
    return result
}

extension DriverCore {
    // A tracking popup can block AXFocusedUIElement well past its messaging timeout.
    // The first read after our press can precede the CG menu window. Later reads
    // need a visible popup, and a person's menu never inherits this press.
    private func popupTracksFocus(_ pid: Int, window: DriverObject, request: DriverRequest) -> Bool {
        guard let press = popupPress, request.standaloneTreeRead, press.pid == pid,
              window["windowId"] as? String == press.window, window["processStart"] as? String == press.start,
              person.inputSequence() == press.sequence else { return false }
        if let read = press.read, read != request.id,
           inventory.pointerWindows(pid, menu: true, all: false)?.isEmpty != false {
            popupPress = nil
            return false
        }
        popupPress?.read = request.id
        return true
    }
    func windowPolicy(_ window: DriverObject, root: DriverNode, request: DriverRequest,
                      sampleFocus: ((DriverNode?) -> Void)? = nil) throws -> DriverObject {
        guard let pid = driverInteger(window["pid"]) else { throw DriverFault("IDENTITY_UNVERIFIED", site: .treeIdentityUnverified) }
        let tracking = popupTracksFocus(pid, window: window, request: request)
        func focused() throws -> DriverNode? {
            if tracking { return nil }
            guard let ax = root.ax else { throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable12) }
            let access = DriverTextAccess.system
            let until = ProcessInfo.processInfo.systemUptime + min(0.1, request.remaining)
            let value = try DriverKeyboardTarget.focusedResponder(Int32(pid), root: ax, access: access, cache: request.keyboardResponderCache) { node, name in
                try request.check()
                let remaining = until - ProcessInfo.processInfo.systemUptime
                guard remaining > 0 else { throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable13) }
                return try access.copy(node, name, min(0.01, remaining))
            }
            let node = value.map { DriverNode($0 as! AXUIElement) }
            sampleFocus?(node)
            return node
        }
        // Recorded windows supply their own facts, including intentionally missing flags.
        var result = inventory.fixture != nil ? window : try driverWindowPolicy(window, root: root, focused: try focused(),
            secureInput: session.secureInputHeld(by: Int32(exactly: pid)), request: request)
        if tracking {
            result["focusedSecureField"] = "unavailable"
            result.removeValue(forKey: "focusedTextInput")
        }
        return result
    }
    func policyWindows(_ payload: DriverObject, request: DriverRequest) throws -> DriverObject {
        var result = payload
        if let windows = payload["windows"] as? [DriverObject] {
            result["windows"] = windows.map { window in
                (try? boundWindow(["windowId": window["windowId"]!, "processStart": window["processStart"]!],
                                  request: request, known: window).window) ?? window
            }
        }
        return result
    }
    // open_file hands the worker a particular document. The first personState
    // already found a live AX root. Match it to the opening read, including
    // the document in case an app recycled the same window for another file.
    private func checkOpenedWindow(_ window: DriverObject, root: DriverNode, request: DriverRequest,
                                   checkFrame: Bool) throws -> CGRect? {
        guard let id = window["windowId"] as? String, let map = maps[id],
              map.id == driverInteger(request.params["readId"]), map.root.same(root),
              let original = map.actionWindow?.window, map.processStart == window["processStart"] as? String,
              driverInteger(original["pid"]) == driverInteger(window["pid"]),
              let row = map.elements[0], row.node.same(root) else {
            throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=window-root", site: .treeOpenedIdentityChanged)
        }
        try requireSameBundle(window, original)
        let keys = [kAXDocumentAttribute, kAXURLAttribute]
        let attrs = try root.attributes(checkFrame ? keys + [kAXPositionAttribute, kAXSizeAttribute] : keys,
                                        request: request, strict: true)
        let document = driverCoordinateIdentity(attrs, attributes: keys)
        guard keys.allSatisfy({ document[$0] == row.menuIdentity[$0] }),
              document.values.contains(where: { $0.hasPrefix("s:") || $0.hasPrefix("u:") }) else {
            throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=document", site: .treeOpenedDocumentChanged)
        }
        guard checkFrame else { return nil }
        guard let frame = row.frame, driverSameBounds(try root.frame(request, cached: attrs), frame) else {
            throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=window-bounds", site: .treeOpenedBoundsChanged)
        }
        return frame
    }

    // A later missing value is unknown. A positive observation from any
    // sample in this binding survives until the next independent read.
    private func mergeVisibility(_ window: inout DriverObject, _ metadata: DriverObject,
                                 previous: DriverObject = [:]) {
        for (key, attribute) in [("minimized", kAXMinimizedAttribute), ("fullScreen", "AXFullScreen")] {
            if driverBoolean(window[key]) == true || driverBoolean(previous[key]) == true {
                window[key] = true
            } else {
                window[key] = driverBoolean(metadata[attribute]) as Any? ?? NSNull()
            }
        }
    }

    // CG visibility alone cannot distinguish another Space from an off-screen
    // window. AX metadata and the app's hidden state refine that observation.
    func windowVisibility(_ window: DriverObject, root: DriverNode, request: DriverRequest,
                          known: DriverObject? = nil) throws -> DriverObject {
        var current = try known ?? (request.operation == "dialogScan" ? window : inventory.recheck(window))
        var before = driverRect(window["bounds"])
        var anchor: CGRect?
        if request.operation == "personState", request.params["readId"] != nil {
            // A matching CG pair may reflect a move or resize since open.
            // Only a disagreement needs the original AX frame as an anchor.
            let second = driverRect(current["bounds"])
            var checkFrame = false
            if let first = before, let second { checkFrame = !driverSameBounds(first, second) }
            let frame = try checkOpenedWindow(window, root: root, request: request, checkFrame: checkFrame)
            // Require two consecutive samples back at that frame.
            if let frame, let first = before, let second, driverNearBounds(first, second),
               driverSameBounds(first, frame) || driverSameBounds(second, frame) {
                anchor = frame
                if !driverSameBounds(second, frame) {
                    try request.check()
                    current = try inventory.recheck(current)
                }
                before = driverRect(current["bounds"])
                try request.check()
                current = try inventory.recheck(current)
            }
        }
        guard let before, let after = driverRect(current["bounds"]), driverSameBounds(before, after),
              anchor.map({ driverSameBounds(before, $0) && driverSameBounds(after, $0) }) ?? true else {
            throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=bounds", site: .treeIdentityChanged)
        }
        let metadata = try root.attributes([kAXMinimizedAttribute, "AXFullScreen"], request: request)
        mergeVisibility(&current, metadata, previous: window)
        current["fullScreenTile"] = driverBoolean(current["fullScreen"]) == true
            ? inventory.fullScreenTile(current) as Any? ?? NSNull() : false
        // A fixture recheck returns raw CG metadata, just as the real query does.
        for key in ["title", "identityVerified", "identityCorroboration"] { current[key] = window[key] }
        return request.operation == "dialogScan" ? current : try windowPolicy(current, root: root, request: request)
    }

    // This binding lives for one keyboard interval. Reuse only the exact AX
    // object bound at its start, with fresh process, CG and AX witnesses at
    // every guard. No running-app census or other windows' AX attributes.
    func keyboardInputWindow(_ bound: DriverBoundWindow, request: DriverRequest, file: String = #filePath, line: Int = #line) throws -> DriverObject {
        return try DriverGuardPhases.measureBoundWindow(file, line) {
        let current = try inventory.recheck(bound.window)
        guard let pid = driverInteger(current["pid"]),
              bound.root.pid() == pid_t(pid) || inventory.fixture != nil && bound.root.pid() == nil else {
            throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=pid", site: .treeIdentityChanged2)
        }
        let roots: [DriverNode]
        if let fixture = inventory.fixture, let id = current["windowId"] as? String {
            if let candidates = fixture["axWindows"] as? [DriverObject] {
                roots = candidates.enumerated().map { DriverNode(fake: $0.element, path: id + "/candidate/\($0.offset)") }
            } else if let tree = (fixture["trees"] as? DriverObject)?[id] as? DriverObject {
                roots = [DriverNode(fake: tree, path: id)]
            } else { roots = [] }
        } else {
            let app = DriverNode(AXUIElementCreateApplication(pid_t(pid)))
            let attributes = try app.attributes([kAXWindowsAttribute], request: request, strict: true)
            roots = (attributes[kAXWindowsAttribute] as? [AXUIElement] ?? []).map(DriverNode.init)
        }
        guard roots.filter({ $0.same(bound.root) }).count == 1 else { throw DriverFault("STALE_ELEMENT", site: .treeStaleElement5) }
        let attrs = try bound.root.attributes(["AXWindowNumber"], request: request, strict: true)
        if let number = driverInteger(attrs["AXWindowNumber"]) {
            guard String(number) == current["windowId"] as? String else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=window-id", site: .treeIdentityChanged3) }
        } else {
            guard let bounds = driverRect(current["bounds"]), driverSameBounds(try bound.root.frame(request), bounds) else {
                throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=bounds", site: .treeIdentityChanged4)
            }
        }
        return try windowVisibility(bound.window, root: bound.root, request: request, known: current)
        }
    }

    // DP1: a strict AX census and WindowServer absence prove closure.
    func closedLastWindow(_ params: DriverObject, expected: DriverObject, request: DriverRequest) throws -> DriverObject {
        let diagnostic = DriverCloseProofDiagnostic(call: request.id)
        defer { diagnostic.emit() }
        try request.check()
        guard let id = expected["windowId"] as? String, id == params["windowId"] as? String,
              let start = expected["processStart"] as? String, start == params["processStart"] as? String,
              let pid = driverInteger(expected["pid"]), pid > 0,
              let bundle = expected["bundleId"] as? String, !bundle.isEmpty else { throw DriverFault("INVALID_PARAMS", site: .treeInvalidParams) }
        let oldDeadline = request.walkDeadline, proofDeadline = ProcessInfo.processInfo.systemUptime + 1.5
        request.walkDeadline = min(oldDeadline ?? proofDeadline, proofDeadline)
        defer { request.walkDeadline = oldDeadline }
        // Ask about the leased pid directly. The ordinary app inventory drops
        // terminated processes and therefore cannot prove a successful Quit.
        var sampleIndex = 0
        func processRunning() throws -> Bool {
            try request.check()
            guard ProcessInfo.processInfo.systemUptime < proofDeadline else { throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable14) }
            if let fixture = inventory.fixture {
                let apps = fixture["apps"] as? [DriverObject] ?? []
                let sample: DriverObject
                if let samples = fixture["closureProcessSamples"] as? [DriverObject], sampleIndex < samples.count {
                    sample = samples[sampleIndex]; sampleIndex += 1
                } else {
                    guard let app = apps.first(where: { driverInteger($0["pid"]) == pid }) else { throw DriverFault("IDENTITY_UNVERIFIED", site: .treeIdentityUnverified2) }
                    sample = ["pid": app["pid"] as Any, "processStart": app["processStart"] as Any,
                              "bundleId": app["id"] as Any, "running": true]
                }
                guard driverInteger(sample["pid"]) == pid, sample["processStart"] as? String == start,
                      sample["bundleId"] as? String == bundle, let running = driverBoolean(sample["running"]) else {
                    throw DriverFault("IDENTITY_UNVERIFIED", site: .treeIdentityUnverified3)
                }
                if !running && apps.contains(where: { $0["id"] as? String == bundle &&
                    (driverInteger($0["pid"]) != pid || $0["processStart"] as? String != start) }) {
                    throw DriverFault("IDENTITY_UNVERIFIED", site: .treeIdentityUnverified4)
                }
                return running
            }
            errno = 0
            let actualStart = driverStart(pid_t(pid)), processError = errno
            let app = NSRunningApplication(processIdentifier: pid_t(pid))
            if let actualStart = actualStart {
                guard actualStart == start, let app = app, app.bundleIdentifier == bundle else { throw DriverFault("IDENTITY_UNVERIFIED", site: .treeIdentityUnverified5) }
                if !app.isTerminated { return true }
            } else {
                // Permission failures and incomplete metadata are not absence.
                guard processError == ESRCH, app == nil || app!.isTerminated && app!.bundleIdentifier == bundle else {
                    throw DriverFault("IDENTITY_UNVERIFIED", site: .treeIdentityUnverified6)
                }
            }
            guard NSRunningApplication.runningApplications(withBundleIdentifier: bundle).allSatisfy({ $0.isTerminated }) else {
                throw DriverFault("IDENTITY_UNVERIFIED", site: .treeIdentityUnverified7)
            }
            return false
        }
        if try !processRunning() {
            Thread.sleep(forTimeInterval: 0.025)
            guard try !processRunning() else { throw DriverFault("IDENTITY_UNVERIFIED", site: .treeIdentityUnverified8) }
            try request.check(); diagnostic.result = 4
            return ["closedLastWindow": true, "appQuit": true, "windowId": id, "pid": pid,
                    "processStart": start, "bundleId": bundle, "match": "native-ax+leased-pid", "windowCount": 0]
        }
        var windowCount: Int, closedWindow = false, cgSample = 0
        let application: DriverNode?
        if let fixture = inventory.fixture {
            guard let roots = fixture["axWindows"] as? [DriverObject] else { throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable15) }
            windowCount = roots.count; application = nil
        } else {
            guard driverStart(pid_t(pid)) == start, AXIsProcessTrusted() else { throw DriverFault("IDENTITY_UNVERIFIED", site: .treeIdentityUnverified9) }
            let root = DriverNode(AXUIElementCreateApplication(pid_t(pid)))
            let attrs = try root.attributes([kAXWindowsAttribute], request: request, strict: true)
            guard let roots = attrs[kAXWindowsAttribute] as? [AXUIElement] else { throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable16) }
            windowCount = roots.count; application = root
        }
        diagnostic.ax = windowCount
        // AXWindows can omit other-Space windows. Empty AX alone is not proof.
        if windowCount == 0 {
            let children: [DriverNode]
            if let fixture = inventory.fixture {
                guard let rows = fixture["closureAXChildren"] as? [DriverObject] else { throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable17) }
                children = rows.enumerated().map { DriverNode(fake: $0.element, path: "closure/\($0.offset)") }
            } else {
                let attrs = try application!.attributes([kAXChildrenAttribute], request: request, strict: true)
                guard let rows = attrs[kAXChildrenAttribute] as? [AXUIElement] else { throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable18) }
                children = rows.map(DriverNode.init)
            }
            var seen = 0
            func countHidden(_ nodes: [DriverNode], depth: Int) throws -> Int {
                guard depth <= 8, seen + nodes.count <= 64,
                      ProcessInfo.processInfo.systemUptime < proofDeadline else { throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable19) }
                seen += nodes.count
                var count = 0
                for node in nodes {
                    let attrs = try node.attributes([kAXRoleAttribute, kAXSubroleAttribute, "AXModal"], request: request, strict: true)
                    guard let role = attrs[kAXRoleAttribute] as? String else { throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable20) }
                    if ["AXWindow", "AXSheet", "AXDialog", "AXPopover", "AXAlert"].contains(role) ||
                        ["AXDialog", "AXSystemDialog"].contains(attrs[kAXSubroleAttribute] as? String ?? "") ||
                        driverBoolean(attrs["AXModal"]) == true { count += 1; continue }
                    if ["AXMenuBar", "AXMenu"].contains(role) { continue }
                    let nested: [DriverNode]
                    if let fake = node.fake {
                        _ = try node.attributes([kAXChildrenAttribute], request: request, strict: true)
                        guard fake["children"] == nil || fake["children"] is [DriverObject] else { throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable21) }
                        nested = (fake["children"] as? [DriverObject] ?? []).enumerated().map {
                            DriverNode(fake: $0.element, path: node.path + "/\($0.offset)")
                        }
                    } else {
                        let children = try node.attributes([kAXChildrenAttribute], request: request, strict: true)
                        guard children[kAXChildrenAttribute] == nil || children[kAXChildrenAttribute] is [AXUIElement] else { throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable22) }
                        nested = (children[kAXChildrenAttribute] as? [AXUIElement] ?? []).map(DriverNode.init)
                    }
                    count += try countHidden(nested, depth: depth + 1)
                }
                return count
            }
            windowCount += try countHidden(children, depth: 0); diagnostic.children = windowCount
            if windowCount == 0 {
                let cg = try closureCGSample(window: Int(id), before: proofDeadline, request: request,
                    fixture: inventory.fixture, index: &cgSample, options: [.optionAll, .excludeDesktopElements])
                let ownedCG = cg.filter { $0.pid == pid && ($0.layer.map((0...23).contains) ?? true) }
                diagnostic.observeCG(cg, owned: ownedCG, bound: Int(id))
                closedWindow = boundWindowAbsent(Int(id), all: cg, owned: ownedCG)
                windowCount += ownedCG.count
            }
        }
        if inventory.fixture == nil {
            guard driverStart(pid_t(pid)) == start,
                  NSRunningApplication(processIdentifier: pid_t(pid))?.bundleIdentifier == bundle else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=native-identity", site: .treeIdentityChanged5) }
        }
        let closedLastWindow = closedWindow && windowCount == 0
        try request.check(); diagnostic.result = closedLastWindow ? 3 : closedWindow ? 2 : 1
        return ["closedLastWindow": closedLastWindow, "closedWindow": closedWindow, "windowId": id, "pid": pid,
                "processStart": start, "bundleId": bundle, "match": "native-ax+leased-pid", "windowCount": windowCount]
    }

    private func desktopRoots(pid: Int, request: DriverRequest) throws -> [(DriverNode, Int)] {
        if let fixture = inventory.fixture {
            return ["axFocusedRoot", "axMainRoot", "axElementWindow", "axChildWindow"].enumerated().compactMap { index, name in
                (fixture[name] as? DriverObject).map { (DriverNode(fake: $0, path: name), index + 2) }
            }
        }
        let app = DriverNode(AXUIElementCreateApplication(pid_t(pid)))
        func node(_ raw: Any?) -> DriverNode? {
            guard let raw, CFGetTypeID(raw as CFTypeRef) == AXUIElementGetTypeID() else { return nil }
            let value = DriverNode(raw as! AXUIElement)
            return value.pid() == pid_t(pid) ? value : nil
        }
        let attrs = try app.attributes([kAXFocusedWindowAttribute, kAXMainWindowAttribute, kAXFocusedUIElementAttribute,
                                        kAXChildrenAttribute], request: request)
        var extra = [(DriverNode, Int)]()
        if let focused = node(attrs[kAXFocusedWindowAttribute]) { extra.append((focused, 2)) }
        if let main = node(attrs[kAXMainWindowAttribute]) { extra.append((main, 3)) }
        if let field = node(attrs[kAXFocusedUIElementAttribute]),
           let values = try? field.attributes([kAXWindowAttribute], request: request),
           let root = node(values[kAXWindowAttribute]) { extra.append((root, 4)) }
        for child in (attrs[kAXChildrenAttribute] as? [AXUIElement] ?? []).prefix(64) {
            let root = DriverNode(child)
            if root.pid() == pid_t(pid),
               (try? root.attributes([kAXRoleAttribute], request: request)[kAXRoleAttribute] as? String) == kAXWindowRole {
                extra.append((root, 5))
            }
        }
        return extra
    }

    private func desktopDocument(_ root: DriverNode, request: DriverRequest) throws -> [String: String] {
        let names = [kAXDocumentAttribute, kAXURLAttribute]
        return driverCoordinateIdentity(try root.attributes(names, request: request, strict: true), attributes: names)
    }

    func desktopIdentityChanged() -> DriverFault {
        DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=window-id", site: .treeDesktopIdentity)
    }

    func desktopRefusal(_ reason: String = "other-desktop") -> DriverFault {
        var fault = DriverFault("ACTION_UNSUPPORTED",
            reason == "other-desktop" ? "Coordinate clicks and drags are unavailable on another desktop." : "ACTION_UNSUPPORTED",
            site: .treeDesktopAction)
        fault.disposition["reason"] = reason
        return fault
    }

    enum DesktopTarget {
        case ordinary(DriverBoundWindow, Intent?)
        case visible([DriverBoundWindow])
        case system  // No document target. The scoped gate still proves the owner.
    }

    private func recheckVisible(_ bound: DriverBoundWindow, request: DriverRequest) throws -> DriverObject {
        let current = try inventory.recheck(bound.window, advanceSnapshots: false)
        if current["dialogHost"] != nil && !dialogHit(bound.root, window: current, request: request) { throw desktopIdentityChanged() }
        return current
    }

    func verifyDesktopInput(_ target: DesktopTarget, request: DriverRequest) throws {
        try request.gateRuntime?.checkDesktop()
        switch target {
        case .ordinary(let bound, let intent):
            try verifyDocumentInput(bound, request: request, intent: intent)
        case .visible(let windows):
            guard !windows.isEmpty else { throw desktopIdentityChanged() }
            for bound in windows {
                guard driverBoolean(bound.window["onScreen"]) == true else { throw desktopRefusal() }
                let current = try recheckVisible(bound, request: request)
                guard driverBoolean(current["onScreen"]) == true else { throw desktopRefusal() }
                if driverBoolean(current["minimized"]) == true { throw desktopRefusal("window-minimized") }
                try requireVisibleAttributes(bound, request: request, across: false)
            }
        case .system: break
        }
        try request.gateRuntime?.checkDesktop()
    }

    private func requireVisibleAttributes(_ bound: DriverBoundWindow, request: DriverRequest, across: Bool) throws {
        let names = across ? [kAXMinimizedAttribute, "AXFullScreen"] : [kAXMinimizedAttribute]
        let attrs = try bound.root.attributes(names, request: request, strict: true)
        if driverBoolean(bound.window["minimized"]) == true || driverBoolean(attrs[kAXMinimizedAttribute]) == true {
            throw desktopRefusal("window-minimized")
        }
        if across && (driverBoolean(bound.window["fullScreen"]) == true || driverBoolean(attrs["AXFullScreen"]) == true) {
            throw desktopRefusal("window-full-screen")
        }
        guard driverBoolean(attrs[kAXMinimizedAttribute]) == false, !across || driverBoolean(attrs["AXFullScreen"]) != nil else {
            throw desktopRefusal()
        }
    }

    // D194. A PID event addresses the app's key window. Never change that
    // window to make a send work. Compare live AX objects, not just numbers.
    private func verifyDocumentInput(_ bound: DriverBoundWindow, request: DriverRequest, intent: Intent?) throws {
        if let id = bound.window["windowId"] as? String, let map = maps[id],
           map.id == driverInteger(request.params["readId"]), let revision = map.desktopRevision,
           revision != gateRestoreRevisions().space { throw desktopRefusal("desktop-changed") }
        guard driverBoolean(bound.window["onScreen"]) != nil else { throw desktopRefusal() }
        if driverBoolean(bound.window["minimized"]) == true { throw desktopRefusal("window-minimized") }
        guard driverBoolean(bound.window["onScreen"]) == false else {
            // Each down rechecks the button after any person wait. Sample
            // the window last: its origin can move while AX answers the hit.
            func changed() -> DriverFault { DriverFault("TARGET_CHANGED", site: .treeNumberedClickTarget) }
            var plannedFrame: CGRect?
            if case let .click(_, _, point, .numbered(node))? = intent, point.surface == nil {
                guard try request.checkPointerButton?(request, node, point.screen) != false else { throw changed() }
                plannedFrame = point.captureFrame
            }
            let current = try recheckVisible(bound, request: request)
            guard driverBoolean(current["onScreen"]) == true else { throw desktopRefusal() }
            if let plannedFrame {
                guard let bounds = driverRect(current["bounds"]), driverSameBounds(bounds, plannedFrame) else { throw changed() }
            }
            return
        }
        if driverBoolean(bound.window["fullScreen"]) == true { throw desktopRefusal("window-full-screen") }
        guard driverBoolean(bound.window["minimized"]) == false, driverBoolean(bound.window["fullScreen"]) == false else { throw desktopRefusal() }
        let args = request.params["args"] as? [Any] ?? []
        let keyboard = ["pressKey", "typeText"].contains(request.operation)
        switch request.operation {
        case "click":
            guard DriverGateInputPolicy.plainLeftClick(args), request.params["coordinateReadId"] == nil,
                  request.params["checkoutURL"] == nil, request.params["selectOption"] == nil,
                  let first = args.first, driverInteger(first) != nil ||
                    (first as? DriverObject)?.keys.contains(where: { ["id", "label", "focused"].contains($0) }) == true
            else { throw desktopRefusal() }
        case "pressKey":
            guard request.params["openLocation"] == nil, try DriverKeyboard.parse("pressKey", args).keys.isEmpty
            else { throw desktopRefusal() }
        case "typeText", "setValue", "selectText", "performSecondaryAction": break
        default: throw desktopRefusal()
        }
        guard let pid = driverInteger(bound.window["pid"]),
              let id = bound.window["windowId"] as? String,
              let map = maps[id], map.id == driverInteger(request.params["readId"]),
              map.actionWindow?.root.same(bound.root) == true,
              let revision = map.desktopRevision else { throw desktopIdentityChanged() }
        guard revision == gateRestoreRevisions().space else { throw desktopRefusal("desktop-changed") }
        let raw = try inventory.bound(request.params)
        try inventory.checkProcess(pid_t(pid), start: raw["processStart"] as? String ?? "")
        try requireSameBundle(raw, bound.window)
        guard driverInteger(raw["pid"]) == pid, driverBoolean(raw["onScreen"]) == false else { throw desktopIdentityChanged() }
        guard raw["windowId"] as? String == id, raw["processStart"] as? String == map.processStart,
              let number = UInt32(id), number > 0 else { throw desktopIdentityChanged() }
        guard driverBoolean(raw["hidden"]) == false,
              request.spaceMembership.permits(number, pid: pid, start: map.processStart, revision: revision, inventory: inventory)
        else { throw desktopRefusal("desktop-unverified") }
        let fresh = try identifyWindow(raw, request: request, retained: bound.root)
        guard driverBoolean(fresh.window["hidden"]) == false else { throw desktopRefusal("desktop-unverified") }
        guard fresh.root.same(bound.root), driverBoolean(fresh.window["onScreen"]) == false,
              driverRect(fresh.window["bounds"]) == driverRect(bound.window["bounds"]),
              try desktopDocument(fresh.root, request: request) == map.desktopDocument else { throw desktopIdentityChanged() }
        if driverBoolean(fresh.window["minimized"]) == true { throw desktopRefusal("window-minimized") }
        if driverBoolean(fresh.window["fullScreen"]) == true { throw desktopRefusal("window-full-screen") }
        try requireVisibleAttributes(fresh, request: request, across: true)
        guard driverBoolean(fresh.window["minimized"]) == false, driverBoolean(fresh.window["fullScreen"]) == false else { throw desktopRefusal() }
        let target = request.operation == "click" ? try map.retainedElement(args.first) : nil
        let menu = target?.role == "AXMenuItem"
        if menu, let target {
            // Window commands and full-screen menu items can change Spaces
            // even when invoked by AXPress. Admit only direct editing leaves.
            guard ["Select All", "Undo", "Redo", "Delete"].contains(target.label),
                  let parent = target.parent,
                  let bar = map.elements.values.first(where: { $0.role == "AXMenu" && $0.node.same(parent) })?.parent,
                  map.elements.values.contains(where: { $0.role == "AXMenuBarItem" && $0.label == "Edit" && $0.node.same(bar) })
            else { throw desktopRefusal() }
        }
        func checkForeground() throws {
            let front: Int?
            if let fixture = inventory.fixture { front = driverInteger(fixture["frontmostPID"]) ?? -1 }
            else { front = gateSelectionForeground().map { Int($0.pid) } }
            guard revision == gateRestoreRevisions().space else { throw desktopRefusal("desktop-changed") }
            guard let front else { throw desktopIdentityChanged() }
            if front == pid { throw desktopRefusal("app-frontmost") }
        }
        if keyboard || menu {
            // Focus on the visible sibling is not recoverable with setValue
            // while the person is using that app. Prefer that explanation.
            try checkForeground()
            guard try probeFocusedIsBound(bound, pid: pid, request: request) else { throw desktopRefusal("focus-not-bound") }
        }
        if let intent {
            switch intent {
            case .key(let key) where keyboard && key.flags == 0: break
            case .text(let chunk) where keyboard && chunk.flags == 0: break
            case .ax(let node, let effect):
                if case .press = effect {
                    let live = try node.attributes([kAXSubroleAttribute], request: request, strict: true)
                    let controls = ["AXFullScreenButton", "AXZoomButton", "AXMinimizeButton"]
                    if controls.contains(live[kAXSubroleAttribute] as? String ?? "") || controls.contains(target?.subrole ?? "") {
                        throw desktopRefusal("desktop-control")
                    }
                }
                switch effect {
                case .press, .setValue, .setSelectedRange, .setSelectedText, .confirm, .cancel: break
                case .secondary(let action) where ["AXIncrement", "AXDecrement", "AXPick"].contains(action): break
                default: throw desktopRefusal()
                }
                let root = menu ? fresh.menu : fresh.root
                guard let root, try node.belongs(to: root, pid: pid, request: request) else { throw desktopIdentityChanged() }
            default: throw desktopRefusal()
            }
        }
        try checkForeground()
        try request.check()
    }

    func requireSameBundle(_ current: DriverObject, _ bound: DriverObject) throws {
        guard current["bundleId"] as? String == bound["bundleId"] as? String else {
            throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=bundle-id", site: .treeIdentityChanged8)
        }
    }

    func boundWindow(_ params: DriverObject, request: DriverRequest, known: DriverObject? = nil, diagnosticRoot: DriverNode? = nil,
                     file: String = #filePath, line: Int = #line) throws -> DriverBoundWindow {
        return try DriverGuardPhases.measureBoundWindow(file, line) {
        if request.isAction, known == nil, !request.observingCompletedClick,
           let id = params["windowId"] as? String, let bound = maps[id]?.actionWindow {
            try checkActionProcess(bound, request: request)
            return bound
        }
        // Non-action reads may require updated window metadata.
        // check still samples the PID, process start, window and geometry.
        if known == nil, !request.observingCompletedClick,
           let id = params["windowId"] as? String, let start = params["processStart"] as? String,
           var cached = request.cachedWindowBinding(self, id: id, start: start) {
            try request.check()
            var current = try inventory.recheck(cached.window)
            try requireSameBundle(current, cached.window)
            for key in ["identityVerified", "identityCorroboration"] { current[key] = cached.window[key] }
            cached.window = current
            return cached
        }
        let window = try known ?? inventory.bound(params)
        do {
            let bound = try identifyForNavigation(window, params: params, request: request, retained: diagnosticRoot)
            noteFirstRoot(bound)
            request.cacheWindowBinding(bound, core: self)
            return bound
        } catch var fault as DriverFault {
            if ["AX_UNAVAILABLE", "IDENTITY_UNVERIFIED", "STALE_ELEMENT"].contains(fault.code),
               fault.disposition["windowBinding"] == nil {
                fault = bindingRefusal(fault, window: window, match: fault.code == "AX_UNAVAILABLE" ? "none" : "rejected")
            }
            if !request.isAction && ["AX_UNAVAILABLE", "IDENTITY_UNVERIFIED", "STALE_ELEMENT", "WINDOW_NOT_FOUND"].contains(fault.code) {
                let advice: String?
                if driverBoolean(window["hidden"]) == true {
                    advice = "sleight: the app is hidden; ask the user to unhide it on this Space before input."
                } else if driverBoolean(window["onScreen"]) == false {
                    advice = "sleight: no verified match on another desktop through AXWindows, AXFocusedWindow, AXMainWindow, the focused element's AXWindow or AXChildren. Ask the user for help."
                } else { advice = nil }
                if let advice = advice {
                    var explained = DriverFault(fault.code, "\(fault.code)\n\(advice)", unhealthy: fault.unhealthy, site: .treeFault)
                    explained.disposition = fault.disposition
                    if driverBoolean(window["onScreen"]) == false && driverBoolean(window["hidden"]) != true {
                        explained.disposition["reason"] = "desktop-unbound"
                    }
                    throw explained
                }
            }
            throw fault
        }
        }
    }

    // gshown1: see DriverCore.firstRoots. Review round 1 (Astra 2): also counts, per key, each bind that found a root
    // other than the last one bound (rootGenerations), which every read reports. Returns true when the key's root was
    // ever replaced.
    @discardableResult
    func noteFirstRoot(_ bound: DriverBoundWindow) -> Bool {
        guard let id = bound.window["windowId"] as? String, let start = bound.window["processStart"] as? String else { return false }
        let key = id + "|" + start
        if let first = firstRoots[key] { if !first.same(bound.root) { replacedRoots.insert(key) } }
        else if firstRoots.count < 4096 { firstRoots[key] = bound.root }
        if let last = lastRoots[key] {
            if !last.same(bound.root) { rootGenerations[key, default: 0] += 1; lastRoots[key] = bound.root }
        } else if lastRoots.count < 4096 { lastRoots[key] = bound.root }
        return replacedRoots.contains(key)
    }
    // The key's root generation, or nil when the helper keeps no record of it (past the cap). Reads send -1 then
    // (review round 2, Sonnet 3), which the parent never takes as equal to any earlier read.
    // Round 4 (Astra round 4 finding 6): given the root a read walked, nil unless the core's last root is that one, so a
    // second bind during the walk can't lend its generation to the walked root.
    func rootGeneration(_ window: DriverObject, root: DriverNode? = nil) -> Int? {
        guard let id = window["windowId"] as? String, let start = window["processStart"] as? String else { return nil }
        let key = id + "|" + start
        guard let last = lastRoots[key] else { return nil }
        if let root = root, !last.same(root) { return nil }
        return rootGenerations[key] ?? 0
    }
    // gsafe26 T2: the app's AX windows by role and subrole, sorted, taken with every read (a reused read takes it fresh).
    // A click's toolbar exceptions (D31, D54) need it unchanged between the shown read and admission, so a popover or
    // panel that opened as a separate window refuses. Any AX error, or more than 64 windows, means unknown (no census).
    func appWindowCensus(_ window: DriverObject, root walked: DriverNode? = nil, request: DriverRequest) -> DriverObject? {
        let nodes: [DriverNode]
        if let fixture = inventory.fixture {
            guard let list = fixture["axAppWindows"] as? [DriverObject] else { return fixture["appWindows"] as? DriverObject }
            nodes = list.enumerated().map { DriverNode(fake: $0.element, path: "app-window/\($0.offset)") }
        } else {
            guard let pid = driverInteger(window["pid"]), pid > 0, pid <= Int(Int32.max) else { return nil }
            let app = DriverNode(AXUIElementCreateApplication(pid_t(pid)))
            guard let attrs = try? app.attributes([kAXWindowsAttribute], request: request, strict: true),
                  let list = attrs[kAXWindowsAttribute] as? [AXUIElement] else { return nil }
            nodes = list.map(DriverNode.init)
        }
        // Review round 4 (Astra round 3 finding 4): bound is true only when the app lists exactly one window and that
        // window is the root this read walked (round 4, Astra round 4 finding 6: the walked root itself, not the core's
        // last bound root, which a second bind can move), so a census of another window can't vouch for the bound one.
        guard var census = driverWindowCensus(nodes, request: request) else { return nil }
        census["bound"] = nodes.count == 1 && walked.map { root in
            if let listed = nodes[0].ax, let bound = root.ax { return CFEqual(listed, bound) }
            guard let listed = nodes[0].fake?["key"] as? String, let bound = root.fake?["key"] as? String else { return false }
            return listed == bound
        } == true
        return census
    }
    // Each window as role/subrole/modality, sorted. Review round 1 (Astra 5): AXModal is part of it, so a sibling
    // turning modal changes the census, and a window without a subrole makes the census unknown (no exception).
    func driverWindowCensus(_ nodes: [DriverNode], request: DriverRequest) -> DriverObject? {
        guard nodes.count <= 64 else { return nil }
        var kinds = [String]()
        for node in nodes {
            guard let attrs = try? node.attributes([kAXRoleAttribute, kAXSubroleAttribute, "AXModal"], request: request, strict: true),
                  let role = attrs[kAXRoleAttribute] as? String, !role.isEmpty,
                  let subrole = attrs[kAXSubroleAttribute] as? String, !subrole.isEmpty else { return nil }
            let modal = driverBoolean(attrs["AXModal"]).map { $0 ? "modal" : "modeless" } ?? "unknown"
            kinds.append(role + "/" + subrole + "/" + modal)
        }
        return ["count": nodes.count, "windows": kinds.sorted()]
    }
    func isFirstRoot(_ windowId: String, _ processStart: String, _ root: AXUIElement?) -> Bool {
        let key = windowId + "|" + processStart
        guard !replacedRoots.contains(key), let first = firstRoots[key]?.ax, let root = root else { return false }
        return CFEqual(first, root)
    }

    private func bindingRefusal(_ fault: DriverFault, window: DriverObject, match: String, step: String? = nil) -> DriverFault {
        guard let id = window["windowId"] as? String, let number = UInt32(id), number > 0,
              let b = driverRect(window["bounds"]), b.width > 0, b.height > 0,
              [b.minX, b.minY, b.width, b.height].allSatisfy({ $0.isFinite && abs($0) <= 1e9 }) else { return fault }
        var explained = fault
        explained.disposition["windowBinding"] = ["windowId": Int(number), "bounds": [b.minX, b.minY, b.width, b.height],
            "onScreen": driverBoolean(window["onScreen"]) as Any? ?? NSNull(), "axMatch": match, "step": step as Any? ?? NSNull()]
        return explained
    }

    // A modal on another Space can fit the host while AX is still publishing the visible one.
    private func dialogHit(_ root: DriverNode, window: DriverObject, request: DriverRequest) -> Bool {
        guard let pid = driverInteger(window["pid"]), let frame = driverRect(window["bounds"]) else { return false }
        let point = CGPoint(x: frame.midX, y: frame.midY)
        if let fixture = inventory.fixture {
            let hit = (fixture["dialogHits"] as? [DriverObject])?.first { driverRect($0["frame"])?.contains(point) == true }
            guard let key = hit?["key"] as? String else { return false }
            return key == root.fake?["key"] as? String
        }
        let app = AXUIElementCreateApplication(pid_t(pid))
        guard (try? DriverNode(app).timeout(request)) != nil else { return false }
        var hit: AXUIElement?
        let status = AXUIElementCopyElementAtPosition(app, Float(point.x), Float(point.y), &hit)
        AXUIElementSetMessagingTimeout(app, 0)
        guard status == .success, let hit else { return false }
        return (try? DriverNode(hit).belongs(to: root, pid: pid, request: request)) == true
    }

    // AXWindowNumber is usually unsupported. Join the unique inner CG frame to one AX object.
    // A window with its own AX entry cannot be the drawing surface for another window.
    private func hostedModal(_ window: DriverObject, host: DriverObject, nodes: [DriverNode], pid: Int, request: DriverRequest) throws -> DriverNode? {
        guard let inner = driverRect(window["bounds"]), let outer = driverRect(host["bounds"]) else { return nil }
        var match: DriverNode?
        for node in nodes where node.pid() == pid_t(pid) {
            let attrs = try node.attributes([kAXPositionAttribute, kAXSizeAttribute, kAXRoleAttribute, kAXSubroleAttribute, "AXModal", "AXWindowNumber"], request: request, strict: true)
            let frame = try node.frame(request, cached: attrs)
            if driverSameBounds(frame, outer) || driverInteger(attrs["AXWindowNumber"]).map(String.init) == host["windowId"] as? String { return nil }
            guard outer.contains(frame), driverIsDialog(attrs),
                  !AppWindow.even(inner, in: outer) || AppWindow.even(frame, in: outer) else { continue }
            guard match == nil, driverSameBounds(frame, inner),
                  driverInteger(attrs["AXWindowNumber"]).map({ String($0) == window["windowId"] as? String }) ?? true else { return nil }
            match = node
        }
        return match
    }

    private func identifyWindowGuard(_ metadata: DriverObject, request: DriverRequest, census: DriverWindowCensus?, clickSample: DriverClickIdentitySample?) throws -> DriverBoundWindow {
        var window = metadata
        guard let pid = driverInteger(window["pid"]) else { throw DriverFault("IDENTITY_UNVERIFIED", "IDENTITY_UNVERIFIED step=pid", site: .treeIdentityUnverified10) }
        var nodes: [DriverNode]
        let menu: DriverNode?
        var across = driverBoolean(window["onScreen"]) == false
        if let fixture = inventory.fixture {
            guard let id = window["windowId"] as? String, let trees = fixture["trees"] as? DriverObject,
                  let tree = trees[id] as? DriverObject else { throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable26) }
            menu = (fixture["menu"] as? DriverObject).map { DriverNode(fake: $0, path: id + "/menu") }
            if let candidates = fixture["axWindows"] as? [DriverObject] {
                let prefix = request.operation == "dialogScan" ? "app/\(pid)" : id
                nodes = candidates.enumerated().map { DriverNode(fake: $0.element, path: prefix + "/candidate/\($0.offset)") }
            } else {
                window["identityVerified"] = true; window["identityCorroboration"] = "fixture"
                var tree = tree
                // Fixture only: change metadata on the same AX object or replace the object by key.
                if let snapshots = fixture["rootSnapshots"] as? [DriverObject], !snapshots.isEmpty {
                    tree.merge(snapshots[min(fixtureRootBinds, snapshots.count - 1)]) { _, new in new }
                    fixtureRootBinds += 1
                } else if let keys = fixture["rootKeys"] as? [String], !keys.isEmpty {
                    tree["key"] = keys[min(fixtureRootBinds, keys.count - 1)]; fixtureRootBinds += 1
                }
                let root = DriverNode(fake: tree, path: id)
                window = try windowVisibility(window, root: root, request: request)
                return DriverBoundWindow(window: window, root: root, menu: menu)
            }
        } else {
            guard AXIsProcessTrusted() else { throw DriverFault("ACCESSIBILITY_REQUIRED", site: .treeAccessibilityRequired) }
            let app = DriverNode(AXUIElementCreateApplication(pid_t(pid)))
            let attrs = try app.attributes([kAXWindowsAttribute, kAXMenuBarAttribute], request: request, sample: census?.windows ?? clickSample?.windows)
            nodes = (attrs[kAXWindowsAttribute] as? [AXUIElement] ?? []).map(DriverNode.init)
            if let value = attrs[kAXMenuBarAttribute], CFGetTypeID(value as CFTypeRef) == AXUIElementGetTypeID() { menu = DriverNode(value as! AXUIElement) }
            else { menu = nil }
        }
        // AXWindows can omit an inactive desktop. These are references from
        // the approved process, not permission to choose its main window.
        var sources = [Int]()
        if across {
            census?.listed = nodes.count
            for (extra, source) in try desktopRoots(pid: pid, request: request) where !nodes.contains(where: { $0.same(extra) }) {
                nodes.append(extra)
                sources.append(source)
            }
        }
        // AXWindows can omit a sheet that its parent lists. Only a proved host can make it visible here.
        if across, let host = window.removeValue(forKey: "dialogCandidate") as? DriverObject ?? inventory.dialogHost(window) {
            var roots = nodes
            for root in nodes where root.pid() == pid_t(pid) {
                for sheet in (try? root.children(request, limit: Int.max).0) ?? [] where sheet.pid() == pid_t(pid) &&
                    !roots.contains(where: { $0.same(sheet) }) {
                    if (try? sheet.attributes([kAXRoleAttribute], request: request)[kAXRoleAttribute] as? String) == "AXSheet" { roots.append(sheet) }
                }
            }
            if let modal = try? hostedModal(window, host: host, nodes: roots, pid: pid, request: request),
               dialogHit(modal, window: window, request: request) {
                nodes = [modal]
                window["dialogHost"] = host
                window["onScreen"] = true
                across = false
            }
        }
        // id2 (D157): binding stays inside the approved app's process and never refuses a window of that process on its
        // identity. An exact AXWindowNumber wins. Without one, the strict pid, bounds and title match comes first, then
        // a near match: a frame within driverNearBounds (TextEdit's open and close zoom, 154,74,652,420 against
        // 152,73,656,422 in round 5) or the same title (a window moved or resized), whatever the CG title says (Safari's
        // CG title is the new page before AX catches up). Several left: the main window, else the front one.
        var exact = [DriverNode](), fallback = [DriverNode](), near = [DriverNode](), documentMatches = Set<DriverSettleNodeKey>()
        var mainWindows = Set<DriverSettleNodeKey>(), foreign = false
        guard let bounds = driverRect(window["bounds"]) else { throw DriverFault("IDENTITY_UNVERIFIED", "IDENTITY_UNVERIFIED step=bounds", site: .treeIdentityUnverified11) }
        census?.total = nodes.count; clickSample?.setWindows(nodes, status: inventory.fixture == nil ? census?.windows : nil)
        let cgTitle = window["title"] as? String ?? ""
        for node in nodes {
            let entry = census?.entry(node)
            let owner = node.pid(sample: entry)
            census?.seenOwner(entry, owner: owner)
            if let owner = owner, owner != pid_t(pid) { entry?.route = 1; foreign = true; continue }
            let status = entry?.metadata ?? clickSample?.metadata; let metadata = try node.attributes(["AXWindowNumber", kAXTitleAttribute, kAXDocumentAttribute, kAXMainAttribute], request: request, sample: status)
            let number = driverInteger(metadata["AXWindowNumber"])
            let title = driverWindowTitleFacts(metadata, cgTitle: cgTitle, compare: number == nil || entry != nil)
            entry?.sawMetadata(number: number, windowId: window["windowId"] as? String, title: title)
            let possibleHelper = driverBoolean(window["onScreen"]) != true && cgTitle.isEmpty &&
                driverBoolean(metadata[kAXMainAttribute]) != true && !title.hasDocument
            if across {
                guard owner == pid_t(pid) else { entry?.route = 2; continue }
                // Ordered-out helper strips also have window numbers. For a blank non-main
                // candidate use app-health.js's document layer and size, or its own AX subrole.
                let needsStandard = possibleHelper && !(driverInteger(window["layer"]) == 0 &&
                    bounds.size.width >= 100 && bounds.size.height >= 100)
                let roles = try node.attributes(needsStandard ? [kAXRoleAttribute, kAXSubroleAttribute] : [kAXRoleAttribute], request: request)
                guard roles[kAXRoleAttribute] as? String == kAXWindowRole,
                      !needsStandard || roles[kAXSubroleAttribute] as? String == "AXStandardWindow" else {
                    entry?.route = 2; continue
                }
            } else if possibleHelper { entry?.route = 2; continue }
            if driverBoolean(metadata[kAXMainAttribute]) == true { mainWindows.insert(DriverSettleNodeKey(node: node)) }
            if let number = number {
                if String(number) == window["windowId"] as? String { exact.append(node); entry?.route = 4 }
                else { entry?.route = 3 }
                continue // A contradictory exposed number names another window.
            }
            let frame = try? node.frame(request, sample: entry?.frame)
            let matches = frame.map { driverSameBounds($0, bounds) }; entry?.sawBounds(matches)
            if matches == true, cgTitle.isEmpty || title.matches || title.documentMatches {
                fallback.append(node); entry?.route = 6
                if !title.matches && title.documentMatches { documentMatches.insert(DriverSettleNodeKey(node: node)) }
            } else {
                entry?.route = 5; clickSample?.failedFallback(node, owner: owner, pid: pid, bounds: matches, cgTitle: cgTitle, attributes: metadata, status: status)
                if frame.map({ driverNearBounds($0, bounds) }) == true || !cgTitle.isEmpty && title.matches || title.documentMatches { near.append(node) }
            }
        }
        clickSample?.eligible = exact.count + fallback.count
        // Input scope: a node whose owner isn't the approved process (or can't be read, live) is never bound.
        let inProcess = { (node: DriverNode) -> Bool in
            let owner = node.pid()
            if owner == pid_t(pid) || owner == nil && self.inventory.fixture != nil { return true }
            foreign = true; return false
        }
        // A title, a near frame or main-window preference cannot disambiguate
        // siblings on different desktops. Require a unique join in both lists.
        if across {
            near.removeAll()
            if exact.count > 1 || exact.isEmpty && !fallback.isEmpty &&
                (fallback.count != 1 || !inventory.uniqueFrame(window, bounds: bounds)) {
                census?.finishSelection(3, exact.count, fallback.count)
                var fault = desktopIdentityChanged()
                fault.disposition["reason"] = "ambiguous-window"
                throw fault
            }
        }
        let tiers = [exact, fallback, near].map { $0.filter(inProcess) }
        guard let tier = tiers.firstIndex(where: { !$0.isEmpty }) else {
            if foreign { census?.finishSelection(2, exact.count, fallback.count)
                throw bindingRefusal(DriverFault("IDENTITY_UNVERIFIED", "IDENTITY_UNVERIFIED step=candidates", site: .treeIdentityUnverified13), window: window, match: "none", step: "candidates")
            }
            // No AX window of the app could be the bound one: it has closed (round 5: TextEdit's close animation, and
            // the closed window's off-screen helper rows). A post-read after sent input reports this as the window closing.
            census?.finishSelection(4, exact.count, fallback.count)
            throw DriverFault("WINDOW_NOT_FOUND", site: .treeWindowNotFound)
        }
        let pool = tiers[tier]
        let chosen = pool.first(where: { mainWindows.contains(DriverSettleNodeKey(node: $0)) }) ?? pool[0]
        let candidates = [chosen]
        census?.finishSelection(1, exact.count, fallback.count)
        let metadata = try candidates[0].attributes([kAXTitleAttribute, kAXMinimizedAttribute], request: request)
        window["title"] = driverClean(metadata[kAXTitleAttribute])
        if driverBoolean(window["minimized"]) != true { window["minimized"] = driverBoolean(metadata[kAXMinimizedAttribute]) as Any? ?? NSNull() }
        window["identityVerified"] = true
        window["identityCorroboration"] = tier == 0 ? "window-number" : tier == 2 ? "pid-near"
            : documentMatches.contains(DriverSettleNodeKey(node: candidates[0])) ? "pid-bounds-ax-document" : (cgTitle.isEmpty ? "pid-bounds" : "pid-bounds-ax-title")
        if across, let census, let index = nodes.firstIndex(where: { $0.same(chosen) }) {
            census.reference = index < census.listed ? 1 : sources[index - census.listed]
            census.corroboration = tier == 0 ? 1 : documentMatches.contains(DriverSettleNodeKey(node: chosen)) ? 2 : cgTitle.isEmpty ? 3 : 4
        }
        window = try windowVisibility(window, root: candidates[0], request: request)
        if let pid = driverInteger(window["pid"]) { DriverPersonTouches.shared.target(pid) }
        return DriverBoundWindow(window: window, root: candidates[0], menu: menu)
    }
    func readTree(_ params: DriverObject, request: DriverRequest, known: DriverBoundWindow? = nil,
                  menuAfter: DriverObject? = nil, lineageFrom evictedRead: DriverReadMap? = nil,
                  stage: ((DriverLiveView) -> Void)? = nil,
                  settling: (end: Double, cut: (DriverSettleTree) -> Void)? = nil,
                  publishObservation: ((DriverReadMap) -> Bool)? = nil, ordinaryRows: Bool = false,
                  cutList: DriverRowSample? = nil) throws -> DriverObject {
        let textInputEpoch = person.textInputEpoch()
        let id = params["windowId"] as? String ?? ""
        // A failed or reused first observation cannot leave an opening credit
        // for a menu that appears in some later read.
        try session.checkBeforeDesktop(allowLocked: request.allowLocked)
        // GLS5 S6: a failed read ends the window's own-sheet record.
        var sheetObserved = false
        defer { if stage == nil { sheets.cancel(window: id); if !sheetObserved { sheets.end(window: id) } } }
        let retained = maps[id]
        let previousMenuTitles = requestedMenuTitles
        if let titles = params["menuRequests"] {
            guard let names = titles as? [String], names.count <= 128, names.allSatisfy({ $0.utf8.count <= 1024 }) else { throw request.invalidParams("menuRequests") }
            requestedMenuTitles = names
        }
        if stage == nil && publishObservation == nil { maps.removeValue(forKey: id) }
        let began = ProcessInfo.processInfo.systemUptime
        let depthLimit = driverInteger(params["depth"]) ?? 64, budget = driverInteger(params["budgetMs"]) ?? 3000
        guard depthLimit >= 0 && depthLimit <= 64,
              params["depth"] == nil || driverInteger(params["depth"]) != nil else { throw request.invalidParams("depth") }
        guard budget >= 1 && budget <= 30000,
              params["budgetMs"] == nil || driverInteger(params["budgetMs"]) != nil else { throw request.invalidParams("budgetMs") }
        guard params["arrivalProbe"] == nil || driverBoolean(params["arrivalProbe"]) == true && params["depth"] != nil else { throw request.invalidParams("arrivalProbe") }
        let reportAddressFocus = params["addressFocusProbe"] != nil
        guard !reportAddressFocus || driverBoolean(params["addressFocusProbe"]) == true && params["reuseIfUnchanged"] == nil
        else { throw request.invalidParams("params") }
        if let raw = params["reuseIfUnchanged"] {
            guard let read = driverInteger(raw), read >= 0 else { throw request.invalidParams("reuseIfUnchanged") }
        }
        if let raw = params["menuReadId"] {
            guard let read = driverInteger(raw), read > 0 else { throw request.invalidParams("menuReadId") }
        }
        // GLF3 receipt parts. Each part begins with a full session sample; a
        // throw anywhere restores the caller's part, which samples per call.
        let outerPart = request.axReceipt.part, outerCache = request.axCache
        defer { request.axReceipt.switchTo(outerPart); request.axCache = outerCache }
        request.axCache = nil
        try request.enterPart("bind")
        // GLF1A: an admission read for a plain press records capture C's witness.
        if let raw = params["bindWitness"] { guard driverBoolean(raw) == true else { throw request.invalidParams("params") } }
        let bindWitness = params["bindWitness"] != nil
        // GLF1C: the parent names the previous plain press's read in this cell.
        if let raw = params["incrementalFrom"] {
            guard bindWitness, menuAfter == nil, let read = driverInteger(raw), read >= 1 else { throw request.invalidParams("params") }
        }
        let bound = try known ?? boundWindow(params, request: request, diagnosticRoot: retained?.root)
        if stage == nil, publishObservation == nil, !bindWitness, !reportAddressFocus,
           let view = live?.take(bound, request: request.id, next: nextRead + 1, person: person.inputSequence()) {
            try request.check()
            var reply = view.result
            reply["ownSheet"] = try installRead(view.map, id: id, window: view.window, target: view.target, request: request)
            sheetObserved = true
            walks.noteUncertified(id, bound, view.uncertified, web: view.web)
            geometry.publish(map: view.map, window: view.window, request: request.id, reused: false)
            recordPublishedRead(view.map, window: view.window, request: request.id, result: &reply)
            reply["appWindows"] = appWindowCensus(view.window, root: bound.root, request: request) as Any? ?? NSNull()
            reply["rootGeneration"] = rootGeneration(view.window, root: bound.root) ?? -1
            return reply
        }
        // Keep the responder/sheet identity of this delivered-read candidate.
        // A later internal admission read must not replace its baseline.
        try request.enterPart("keyboard")
        func keyboardSample() -> DriverKeyboardTarget? {
            guard let pid = driverInteger(bound.window["pid"]), !popupTracksFocus(pid, window: bound.window, request: request) else { return nil }
            return try? keyboardTargetSnapshot?(Int32(pid), id, request.remaining, bound.root.ax)
        }
        let keyboardBeforeStart = ProcessInfo.processInfo.systemUptime
        let keyboardBefore = keyboardSample()
        let keyboardBeforeMs = (ProcessInfo.processInfo.systemUptime - keyboardBeforeStart) * 1000
        let reuseEnabled = params["reuseIfUnchanged"] != nil && params["depth"] == nil && params["budgetMs"] == nil && !bindWitness
        try request.enterPart("bind")
        let witnessBefore = bindWitness ? bindingWitness(bound, request: request) : nil
        var bindingLinks = [DriverSettleNodeKey: DriverBindingLink]()
        // GLF1C (GLF1B option e): every window row's role, label, value and
        // state is fetched fresh. Only two slow classes come from the previous
        // read in this cell, and only when it is the read the parent named, it
        // kept a capture, the window and process are the same, and the witness
        // holds now: secondary-action names of rows that are the same AX object
        // (rule A, below), and the rows of closed menus (rule M, at the menu).
        let seed: DriverBindingCapture? = {
            guard let from = driverInteger(params["incrementalFrom"]), let retained = retained, retained.id == from,
                  let capture = retained.binding, let before = witnessBefore, !retained.truncated,
                  bound.window["processStart"] as? String == retained.processStart, bound.root.same(retained.root),
                  capture.witness.windows == before.windows else { return nil }
            return capture
        }()
        var reusedActions = 0, reusedMenus = false
        try request.enterPart("digest")
        // An explicit read retired the active inspection, but printed its
        // rows. Revalidate that exact map's disclosure during parent admission.
        // The map, process, window root and person sequence must still match.
        let continuation = retained.flatMap { map -> [DriverElement]? in
            guard driverInteger(params["menuReadId"]) == map.id, !map.truncated,
                  map.processStart == bound.window["processStart"] as? String,
                  map.root.same(bound.root), let disclosure = map.menuDisclosure,
                  disclosure.sequence == person.inputSequence() else { return nil }
            return disclosure.numbers.compactMap { map.elements[$0] }
        } ?? []
        let inspection = self.menuInspection.including(continuation, window: bound.window, sequence: person.inputSequence())
        let inspectingMenu = inspection.active(bound.window, sequence: person.inputSequence())
        let reusePersonSequence = person.inputSequence()
        if reuseEnabled, !inspectingMenu, previousMenuTitles == requestedMenuTitles, let retained = retained, let proof = retained.reuse,
           proof.observer.sample() == proof.revision, driverInteger(params["reuseIfUnchanged"]) == retained.id,
           retained.personSequence == reusePersonSequence,
           retained.processStart == bound.window["processStart"] as? String,
           retained.root.same(bound.root), !retained.truncated,
           (proof.result["window"] as? DriverObject)?["app"] as? String == bound.window["app"] as? String,
           driverRect(bound.window["bounds"]) == proof.bounds,
           retained.windowIDs == inventory.observedWindowIDs(bound.window).union([id]) {
            let before = proof.observer.sample()
            let digest = try? DriverSettleTree.read(bound.root, request: request, includeScroll: true, forReuse: true, menu: bound.menu)
            // The closing proof needs a new root and a full window census.
            // A request-local binding only refreshes the bound window's CG row.
            let current = try? boundWindow(params, request: request, known: inventory.bound(params))
            let closing = try? bound.root.reuseRootSample(request)
            let role = closing?.role, frame = closing?.frame
            let after = proof.observer.sample()
            if proof.matches(digest, before: before, after: after), let nodes = digest?.reuseNodes,
               nodes.count == retained.elements.count,
               nodes.enumerated().allSatisfy({ retained.elements[$0.offset]?.node.same($0.element) == true }),
               let current = current,
               current.root.same(retained.root), driverRect(current.window["bounds"]) == proof.bounds,
               (proof.result["window"] as? DriverObject)?["app"] as? String == current.window["app"] as? String,
               role == proof.rootRole, frame == proof.rootFrame,
               retained.windowIDs == inventory.observedWindowIDs(current.window).union([id]),
               person.inputSequence() == reusePersonSequence {
                try request.check()
                try session.checkBeforeDesktop(allowLocked: request.allowLocked)
                maps[id] = retained
                // A reused read samples no keyboard target. It ends a record (fail closed).
                sheets.end(window: id); sheetObserved = true
                var result = proof.result
                result["window"] = current.window; result["reused"] = true
                result["appWindows"] = appWindowCensus(current.window, root: current.root, request: request) as Any? ?? NSNull()
                result["rootGeneration"] = rootGeneration(current.window, root: current.root) ?? -1
                result["elapsedMs"] = (ProcessInfo.processInfo.systemUptime - began) * 1000
                request.axReceipt.switchTo(nil)
                result["receipt"] = request.axReceipt.object
                geometry.publish(map: retained, window: current.window, request: request.id, reused: true)
                return result
            }
        }
        // Establish the proof on both sides of the rendered walk. A digest
        // taken only afterwards could certify text rendered before a mutation.
        let observationDeadline = min(request.deadline, ProcessInfo.processInfo.systemUptime + 0.04)
        // gwalk1b: the reuse digest stops at web content, document roots and canvases (DriverSettleTree.read), so after a
        // walk that printed one the proof can't complete. Skip it: the read walks in full and isn't reused, as it would be anyway.
        let skipProof = reuseEnabled && walks.uncertified(id, bound)
        let observation = !reuseEnabled || skipProof ? DriverReadObservationResult(observer: nil) :
            observeRead.map { DriverReadObservationResult(observer: $0(bound)) } ??
            (retained?.root.same(bound.root) == true && retained?.processStart == bound.window["processStart"] as? String
                ? retained?.reuse.map { DriverReadObservationResult(observer: $0.observer) } : nil) ??
            DriverReadObservation.start(bound, deadline: observationDeadline)
        let observer = observation.observer
        let revision = observer?.sample()
        let initialDigest = observer == nil ? nil : try? DriverSettleTree.read(bound.root, request: request,
            includeScroll: true, forReuse: true, menu: bound.menu)
        let initialFrame = observer == nil ? nil : try? bound.root.frame(request)
        // A witness read is never a reuse proof (reuseEnabled is false), so it
        // stays non-strict: an AX attribute error drops that attribute, as in
        // any plain read, and never truncates the tree.
        let fingerprinting = observer != nil && initialDigest?.complete == true && initialDigest?.faulted == false
        // Review round 4 (Astra round 4 finding 5): the digest stops at web content, so a strict walk never contains
        // any. A web area that appeared after the digest makes the rendered walk not strict either (D70 (1): D54 stays
        // off on web pages until a counted-fault certificate exists).
        var renderedWeb = false, uncertified = false
        // For a read whose reuse proof is being fingerprinted, the cache starts
        // after the initial digest, so a printed row's actions and settable
        // flags are never older than the render walk itself, and the final
        // digest reads live. Other reads may take kept facts (gwalk1b, below).
        if fingerprinting { request.axCache = DriverAXCache() }
        // gwalk1b: a read the parent asked for, that proves no reuse, may take web rows' actions and selectable state from
        // the window's earlier walks (DriverWalkFacts.swift). Internal re-reads, action reads, witness reads and recording
        // reads keep every fact live.
        let walk = fingerprinting || publishObservation != nil || stage != nil || request.isAction || bindWitness || seed != nil ||
            DriverRecord.shared.enabled || DriverRecord.shared.address.awaitsPage(role: "AXWebArea") ? nil :
            walks.begin(id, bound, deadline: min(request.deadline, ProcessInfo.processInfo.systemUptime + 0.04))
        if walk != nil { request.axCache = DriverAXCache() }
        try request.enterPart(nil)
        var renderedHash = SHA256()
        let title = try bound.root.attributes([kAXTitleAttribute], request: request, strict: fingerprinting)
        let freshTitle = driverClean(title[kAXTitleAttribute] ?? bound.window["title"])
        var window = bound.window; window["title"] = freshTitle
        let quoted = String(data: try JSONSerialization.data(withJSONObject: [freshTitle], options: [.fragmentsAllowed]), encoding: .utf8)!
        var text = "Window: \(quoted.dropFirst().dropLast()), App: \(driverClean(window["app"]))."
        var truncated = false, elements = [Int: DriverElement](), seen = [Int: [DriverNode]]()
        // gshown1 (review round 1, Astra 6): attributes the walk could not read on a printed row (an ID or an expanded
        // state can go missing without cutting the subtree). The click's toolbar exceptions need zero in both reads.
        let countFault = DriverFaultCount()
        var truncationReason: String?, truncationCounts = [String: Int]()
        func truncate(_ cause: String) {
            // AX's cooperative slice expires as AX_UNAVAILABLE at any node.
            let sliceExpired = request.walkDeadline.map { ProcessInfo.processInfo.systemUptime >= $0 } == true
            let reason = sliceExpired && ["unreadable-node", "walk-error"].contains(cause) ? "budget" : cause
            truncated = true
            if truncationReason == nil { truncationReason = reason }
            truncationCounts[reason, default: 0] += 1
        }
        var printed = [DriverSettleNodeKey: DriverElement](), barChildren = Set<DriverSettleNodeKey>()
        var rowBacking = [Int: [String]]()
        var textBytes = text.utf8.count
        var anonymousGroups = [(number: Int, depth: Int)]()
        var webNameOwners = [DriverSettleNodeKey: String]()
        func finishGroups(beforeDepth depth: Int) {
            while let group = anonymousGroups.last, group.depth >= depth {
                anonymousGroups.removeLast()
                // Empty tail groups can collapse before publishing their numbers.
                if elements.count == group.number + 1, let element = elements.removeValue(forKey: group.number) {
                    printed.removeValue(forKey: DriverSettleNodeKey(node: element.node))
                    if let end = text.lastIndex(of: "\n") { textBytes -= text[end...].utf8.count; text.removeSubrange(end...) }
                }
            }
        }
        var focus: String?, hasSelection = false, pageDialogs = [Int](), pages: [String]?, frames = [String]()
        // Reserve a quarter of the available read budget, capped at 650 ms for final checks.
        let available = min(request.remaining, Double(budget) / 1000)
        let margin = min(0.65, max(0.005, available / 4))
        let stop = min(request.deadline - margin, began + Double(budget) / 1000, settling?.end ?? .infinity)
        request.walkDeadline = stop
        defer { request.walkDeadline = nil }
        // Faults in one AX branch do not invalidate independently read rows.
        // Keep truncated true for the existing secure, payment, capture and reuse guards.
        var failedNodes = [DriverSettleNodeKey: Set<String>]()
        var walkParents = [DriverSettleNodeKey: DriverSettleNodeKey]()
        var repeatListers = [DriverSettleNodeKey: DriverRepeatLister](), repeatParents = [[Int]]()
        var strictListerRoles = [DriverSettleNodeKey: Bool]()
        var aliases = [DriverReadAlias](), repeatRefusalCounts = [String: Int](), repeatListerRoles = [String: Int]()
        let windowPID = pid_t(driverInteger(window["pid"])!)

        // The ordinary walk tolerates missing attributes. An unreadable
        // subrole cannot prove a branch stays outside secure or modal scope.
        func verifiedLister(_ key: DriverSettleNodeKey, _ lister: DriverRepeatLister) -> Bool {
            if let checked = strictListerRoles[key] { return checked }
            let limit = min(stop, ProcessInfo.processInfo.systemUptime + 0.010)
            request.walkDeadline = limit
            defer { request.walkDeadline = stop }
            let roles = try? key.node.attributes([kAXRoleAttribute, kAXSubroleAttribute], request: request, strict: true)
            let checked = ProcessInfo.processInfo.systemUptime < limit && roles?[kAXRoleAttribute] as? String == lister.role &&
                (roles?[kAXSubroleAttribute] as? String ?? "") == lister.subrole
            strictListerRoles[key] = checked
            return checked
        }

        func repeatRefusal(_ key: DriverSettleNodeKey, _ first: DriverSettleNodeKey?, _ second: DriverSettleNodeKey?,
                           root: DriverNode, secure: Bool, sample: DriverRepeatParent) -> String? {
            guard ProcessInfo.processInfo.systemUptime < stop, !sample.expired else { return "budget" }
            guard key.node.pid() == windowPID else { return "pid" }
            guard let first = first, let second = second, first != second,
                  let firstLister = repeatListers[first], let secondLister = repeatListers[second],
                  firstLister.root.same(root), secondLister.root.same(root) else { return "root" }
            guard first.node.pid() == windowPID, second.node.pid() == windowPID else { return "pid" }
            guard driverRepeatListerRole(secondLister.role) else { return "role" }
            guard !secure, !firstLister.secure, !secondLister.secure else { return "secure-path" }
            var ancestor: DriverSettleNodeKey? = second
            for _ in 0...64 {
                guard let current = ancestor else { break }
                if current == key { return "descendant" }
                ancestor = walkParents[current]
            }
            guard ancestor == nil else { return "descendant" }
            guard firstLister.scope.same(secondLister.scope) else { return "scope" }
            guard let actual = sample.node else { return "parent-unreadable" }
            guard actual.same(first.node) else { return "parent-mismatch" }
            guard actual.pid() == windowPID else { return "pid" }
            for lister in [first, second] {
                var ancestor: DriverSettleNodeKey? = lister
                for _ in 0...64 {
                    guard let current = ancestor, let details = repeatListers[current],
                          verifiedLister(current, details) else { return "structure" }
                    if current.node.same(root) { ancestor = nil; break }
                    ancestor = walkParents[current]
                    if ancestor == nil { return "root" }
                }
                guard ancestor == nil else { return "root" }
            }
            return ProcessInfo.processInfo.systemUptime < stop ? nil : "budget"
        }
        var subtreeReasons = [String](), subtreeCounts = [String: Int]()
        @discardableResult
        func failSubtree(_ reason: String, _ node: DriverNode, depth: Int, error: Error? = nil) -> Bool {
            let expired = ProcessInfo.processInfo.systemUptime >= stop
            // A repeat reached inside the walk slice keeps its original
            // subtree cut even when the parent probe uses the last of it.
            if expired && reason != "repeated-node" { truncate("budget"); return false }
            if let error = error {
                guard let fault = error as? DriverFault, !fault.unhealthy,
                      ["AX_UNAVAILABLE", "STALE_ELEMENT"].contains(fault.code) else { truncate("walk-error"); return false }
            }
            truncate(reason)
            // An unreadable direct child can hide a modal above every other row.
            if depth <= 1 || node.same(bound.root) { truncate("walk-error"); return false }
            if subtreeCounts[reason] == nil { subtreeReasons.append(reason) }
            subtreeCounts[reason, default: 0] += 1
            failedNodes[DriverSettleNodeKey(node: node), default: []].insert(reason)
            if expired { truncate("budget"); return false }
            return true
        }
        var documents = [(DriverNode?, Int)](), documentSections = DriverDocumentSections()
        var webRedactions = Set<Int>()
        var webCoverageUnknown = false
        var webShapes = [Int: [String]]()
        var hasPageControl = false
        var webEmptyEditors = [Int: [DriverNode]]()
        var webFocusedText: (document: Int, number: Int, node: DriverNode, length: Int)?
        var webFocusAmbiguous = false
        var needsPixels = false, protectedDocument = false, sawSecure = false
        // The last field is the outer web area's row number, if any. The
        // preceding flag keeps rule A's opaque containers and menus excluded.
        var stack: [(DriverNode, Int, Bool, DriverNode, Bool, DriverNode?, Bool, Int?)] = [(bound.root, 0, false, bound.root, false, nil, false, nil)]
        var menuPending = bound.menu
        let rowKey = id + "|" + (window["processStart"] as! String)
        // First contact uses the ordinary prefix for the window-wide password mask.
        // Keep menu disclosure on its original map, even for a fast, scrolled table.
        let priorRows = retained ?? evictedRead
        var rowNotes = "", whole = ordinaryRows || request.ordinaryRows || secureRowWindows.contains(rowKey) ||
            inspectingMenu || request.operation != "getAXState" || priorRows?.processStart != (window["processStart"] as? String) ||
            priorRows?.root.same(bound.root) != true
        var sample: DriverRowSample?, planned: DriverRowSample?
        var probes = [Double](), lastProbe: Double?
        var menuSnapshot: DriverMenuSnapshot?, menuCache: DriverMenuCache?
        var menuInputs = [DriverSettleNodeKey: DriverMenuNodeRead]()
        var menuSuffixes = [String](), menuElements = [DriverElement]()
        var closedMenuNodes = Set<DriverSettleNodeKey>()
        var settleBuilder = DriverSettleBuilder()
        try request.enterPart("window")
        while !stack.isEmpty || menuPending != nil {
            // Time whole offscreen subtrees in ordinary order. If the list fits,
            // these are already its final elements, even after a scroll.
            if let rows = sample, stack.count == rows.level || stack.last?.1 == rows.depth {
                let now = ProcessInfo.processInfo.systemUptime, left = stop - now
                if let began = lastProbe { probes.append(now - began); lastProbe = nil }
                if whole || truncated || stack.count == rows.level || left <= 0 {
                    sample = nil
                } else if probes.count == min(7, rows.hidden.count) {
                    // A few slow replies need not imply a slow list.
                    let pace = probes.sorted()[probes.count / 3]
                    if Double(rows.hidden.count - probes.count) * pace > 1.7 * (left - min(0.1, left / 10)) {
                        planned = rows
                        break
                    }
                    sample = nil
                } else if let next = stack.last, next.0.same(rows.hidden[probes.count].node) {
                    lastProbe = now
                }
            }
            if ProcessInfo.processInfo.systemUptime >= stop { truncate("budget"); break }
            if elements.count >= 10_000 { truncate("node-count"); break }
            if stack.isEmpty, let menu = menuPending {
                try request.enterPart("menu")
                // A cached menu appends without popping a depth-zero node.
                // Close the window's tail groups before assigning menu numbers.
                finishGroups(beforeDepth: 0)
                if fingerprinting { driverReuseHash("menu-root", into: &renderedHash) }
                // Append a cached menu's rows after the window's, renumbered.
                // False when the rows would overlap the window walk or overflow.
                func appendCached(_ cached: DriverMenuCache, nodes: [DriverMenuNodeRead]) throws -> Bool {
                    guard !truncated, aliases.isEmpty, !elements.isEmpty, nodes.count == cached.elements.count,
                          nodes.allSatisfy({ row in
                              let hash = row.node.ax.map { Int(CFHash($0)) } ?? row.node.path.hashValue
                              return !(seen[hash] ?? []).contains(where: { $0.same(row.node) })
                          }),
                          elements.count + cached.elements.count < 10_000,
                          textBytes + cached.suffixes.reduce(0, { $0 + $1.utf8.count + 80 }) < 1_048_576 -
                              max(20_000, max((focus?.utf8.count ?? 0) + 128,
                                  cached.elements.indices.filter { cached.elements[$0].focused }.map { cached.suffixes[$0].utf8.count + 128 }.max() ?? 0)) else { return false }
                    for (index, old) in cached.elements.enumerated() {
                        try request.check()
                        if ProcessInfo.processInfo.systemUptime >= stop { truncate("budget"); break }
                        var element = old; element.number = elements.count
                        let line = String(repeating: "\t", count: element.depth) + "\(element.number)" + cached.suffixes[index]
                        text += "\n" + line; textBytes += 1 + line.utf8.count
                        elements[element.number] = element
                        if element.focused { focus = "\(element.number)" + cached.suffixes[index] }
                        if !driverClean(nodes[index].attrs["AXSelectedText"]).isEmpty { hasSelection = true }
                        if fingerprinting { nodes[index].feed(&renderedHash) }
                    }
                    return true
                }
                // GLF1C rule M: while no menu is open, the rows of closed menus
                // come from the previous read. The witness taken before this
                // walk read the bar items fresh in its own batch: the same bar
                // item objects with the same printed attributes, none selected,
                // and the same CG windows as the previous capture. The same menu
                // requests, no menu inspection and the default depth. The
                // witness must hold again after the walk, or the read is redone
                // in full (below).
                if let seed = seed, let before = witnessBefore, let cached = retained?.menuCache, depthLimit == 64,
                   seed.menu.map({ $0.same(menu) }) == true, cached.snapshot.root.same(menu),
                   previousMenuTitles == requestedMenuTitles, cached.snapshot.requests == requestedMenuTitles,
                   !inspection.active(window, sequence: person.inputSequence()),
                   seed.witness.menuMatches(before), try appendCached(cached, nodes: cached.snapshot.nodes) {
                    menuCache = DriverMenuCache(snapshot: cached.snapshot, suffixes: cached.suffixes,
                        elements: cached.elements, wasHit: true)
                    reusedMenus = true
                    menuPending = nil; continue
                }
                // Validation is per read/action. Missing coverage, AX faults,
                // custom depths and limits all keep the original live walker.
                menuSnapshot = depthLimit == 64 && !inspection.active(window, sequence: person.inputSequence()) ? try? DriverMenuSnapshot.capture(menu, window: window,
                    requests: requestedMenuTitles, request: request) : nil
                if let snapshot = menuSnapshot {
                    menuInputs = Dictionary(snapshot.nodes.map { (DriverSettleNodeKey(node: $0.node), $0) }, uniquingKeysWith: { first, _ in first })
                    if menuInputs.count == snapshot.nodes.count, let cached = retained?.menuCache, snapshot.matches(cached.snapshot),
                       try appendCached(cached, nodes: snapshot.nodes) {
                        menuCache = DriverMenuCache(snapshot: snapshot, suffixes: cached.suffixes,
                            elements: cached.elements, wasHit: true)
                        menuPending = nil; continue
                    }
                }
                stack.append((menu, 0, false, menu, false, nil, true, nil)); menuPending = nil
            }
            let (node, depth, inheritedSecure, root, inheritedDocument, parent, inheritedOpaque, inheritedWebDocument) = stack.removeLast()
            finishGroups(beforeDepth: depth)
            let hash = node.ax.map { Int(CFHash($0)) } ?? node.path.hashValue
            if (seen[hash] ?? []).contains(where: { $0.same(node) }) {
                let key = DriverSettleNodeKey(node: node)
                let first = walkParents[key], second = parent.map(DriverSettleNodeKey.init(node:))
                let firstRole = first.flatMap { repeatListers[$0]?.roleCode } ?? 0
                let secondRole = second.flatMap { repeatListers[$0]?.roleCode } ?? 0
                let sample = driverRepeatParent(node, pid: windowPID, request: request, stop: stop)
                if let refusal = repeatRefusal(key, first, second, root: root, secure: inheritedSecure, sample: sample) {
                    let oldCuts = truncationCounts["repeated-node", default: 0]
                    let canContinue = failSubtree("repeated-node", node, depth: depth)
                    if truncationCounts["repeated-node", default: 0] > oldCuts {
                        repeatRefusalCounts[refusal, default: 0] += 1
                        repeatListerRoles[String(secondRole), default: 0] += 1
                        if driverRepeatTraceEnabled {
                            let outcome = sample.node.map { first?.node.same($0) == true ? 1 : 2 } ?? 3
                            repeatParents.append([outcome, firstRole, secondRole])
                        }
                    }
                    if !canContinue { break }
                } else {
                    // N was already visited on its own branch. Drop the
                    // second listing without revoking the first branch.
                    aliases.append(DriverReadAlias(node: node, first: first!.node, second: second!.node))
                    // gwalk1b: a separate settle walk skips what lies under a scroll bar or secure field, so it would
                    // hash this second listing. Only a first listing the builder hashed lets it stand in.
                    if root === bound.root && !settleBuilder.fed(key) { settleBuilder.invalidate() }
                    repeatListerRoles[String(secondRole), default: 0] += 1
                }
                continue
            }
            seen[hash, default: []].append(node)
            if let parent = parent { walkParents[DriverSettleNodeKey(node: node)] = DriverSettleNodeKey(node: parent) }
            let nodePID = node.pid()
            if let nodePID = nodePID, nodePID != pid_t(driverInteger(window["pid"])!) {
                if !failSubtree("foreign-pid", node, depth: depth) { break }; continue
            }
            let roleAttrs: DriverObject
            let structureStatus = DriverAXStatusSample()
            let menuInput = menuInputs[DriverSettleNodeKey(node: node)]
            // GLF3: structure first, with no label or value in the batch, so a
            // secure field is never asked for either. Rows that are not secure
            // fetch labels, states and values in a second batch.
            do { roleAttrs = try menuInput?.roleAttrs ?? node.attributes([kAXRoleAttribute, kAXSubroleAttribute, "AXHidden",
                kAXChildrenAttribute, kAXPositionAttribute, kAXSizeAttribute], request: request, strict: fingerprinting, sample: structureStatus,
                faults: countFault) }
            catch { if !failSubtree("unreadable-node", node, depth: depth, error: error) { break }; continue }
            guard let role = roleAttrs[kAXRoleAttribute] as? String else {
                if !failSubtree("unreadable-node", node, depth: depth) { break }; continue
            }
            let subrole = roleAttrs[kAXSubroleAttribute] as? String ?? ""
            let secure = inheritedSecure || driverRoleIsSecure(role, subrole)
            let parentLister = parent.flatMap { repeatListers[DriverSettleNodeKey(node: $0)] }
            repeatListers[DriverSettleNodeKey(node: node)] = DriverRepeatLister(root: root,
                scope: driverRepeatScope(role, subrole) ? node : parentLister?.scope ?? root,
                role: role, subrole: subrole, secure: secure)
            do {
                let number = elements.count
                let webRoot = driverWebDocumentRole(role)
                if webRoot { renderedWeb = true }
                if webRoot || role == "AXCanvas" || driverDocumentRoot(role, subrole) || driverRoleIsSecure(role, subrole) { uncertified = true }
                let webDocument = inheritedWebDocument ?? (webRoot ? number : nil)
                let webContent = webDocument != nil
                let documentRoot = !webContent && driverDocumentRoot(role, subrole)
                let documentContent = inheritedDocument || documentRoot
                let opaque = inheritedOpaque || documentContent || driverIncrementalOpaqueRoles.contains(role)
                if secure {
                    protectedDocument = true; sawSecure = true
                    secureRowWindows.insert(rowKey)
                    if let webDocument = webDocument { webRedactions.insert(webDocument) }
                }
                var attrs: DriverObject
                do {
                    attrs = secure ? [:] : try menuInput?.attrs ?? node.attributes([kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute,
                        kAXIdentifierAttribute, kAXHelpAttribute, kAXURLAttribute, kAXDocumentAttribute,
                        kAXEnabledAttribute, kAXFocusedAttribute, kAXSelectedAttribute, "AXExpanded", "AXPlaceholderValue",
                        "AXSelectedText", "AXDetails", "AXElementBusy"] + driverFileNameAttributes(role) + driverFieldLabelAttributes(role) +
                        (webContent && !documentContent ? driverWebDocumentAttributes(role) : []),
                        request: request, strict: fingerprinting, optionalErrors: ["AXFilename", kAXTitleUIElementAttribute], faults: countFault)
                } catch { if !failSubtree("unreadable-node", node, depth: depth, error: error) { break }; continue }
                // Geometry and children come from the structure batch. A
                // secure row keeps them out of attrs, as before.
                let structure = menuInput?.attrs ?? roleAttrs
                if !secure && menuInput == nil {
                    for key in [kAXChildrenAttribute, kAXPositionAttribute, kAXSizeAttribute] where attrs[key] == nil { attrs[key] = roleAttrs[key] }
                }
                // Web-page rows only. Safari's AXMenu rows take a popup census with their action names, so they fetch live.
                if let walk = walk, let cache = request.axCache, webContent, root === bound.root, menuInput == nil, !secure, role != "AXMenu" {
                    walk.serve(node, DriverWalkFingerprint(role: role, subrole: subrole, attributes: attrs), cache: cache)
                }
                // Privacy is structural. Hidden rows never receive a number or
                // enter the retained selector map, including in emit:false reads.
                let childSample = node.sampledChildren(structure, status: structureStatus)
                if webContent && ((nodePID == nil && node.fake == nil) ||
                    childSample == nil || !structureStatus.valueOrAbsence(kAXSubroleAttribute)) {
                    webCoverageUnknown = true
                }
                let children = try menuInput?.children ?? node.children(request, limit: max(0, 10_000 - elements.count - stack.count),
                    cached: childSample)
                if root === bound.root {
                    settleBuilder.visit(node, depth: depth, structure: roleAttrs, attributes: attrs,
                        childCount: children.0.count, request: request)
                }
                let parentElement = parent.flatMap { printed[DriverSettleNodeKey(node: $0)] }
                if role == "AXRow", driverFileNameListRoles.contains(parentElement?.role ?? "") {
                    rowBacking[number] = driverBackingNames(attrs)
                }
                let submenu = try menuInput?.submenu ?? (role == "AXMenuItem" ? children.0.filter {
                    try $0.attributes([kAXRoleAttribute], request: request)[kAXRoleAttribute] as? String == "AXMenu"
                } : [])
                let requestedSubmenu = requestedMenuTitles.contains { request in
                    let title = [driverClean(attrs[kAXTitleAttribute]), driverClean(attrs[kAXDescriptionAttribute])].first(where: { !$0.isEmpty }) ?? ""
                    return !title.isEmpty && request.compare(title, options: [.caseInsensitive, .diacriticInsensitive]) == .orderedSame
                }
                let submenuExpanded = try menuInput?.submenuExpanded ?? (driverBoolean(attrs["AXExpanded"]) == true || submenu.contains {
                    driverBoolean(try $0.attributes(["AXExpanded"], request: request)["AXExpanded"]) == true
                })
                let hideSubmenu = !submenu.isEmpty && !(requestedSubmenu && submenuExpanded || inspection.requested(node, root: root, attrs: attrs, window: window, sequence: person.inputSequence()))
                let submenuCount = try menuInput?.submenuCount ?? submenu.reduce(0) { count, menu in count + (try menu.children(request, limit: 10_000).0.count) }
                let barChild = role == "AXMenuBarItem" && parentElement?.role == "AXMenuBar" &&
                    bound.menu.map { root.same($0) && parent?.same($0) == true } == true
                let firstBarChild = barChild && parent.map { barChildren.insert(DriverSettleNodeKey(node: $0)).inserted } == true
                let apple = firstBarChild && ["", "Apple", ""].contains(driverClean(attrs[kAXTitleAttribute]))
                let appleExpanded = try menuInput?.appleExpanded ?? (apple && (driverBoolean(attrs["AXExpanded"]) == true || driverBoolean(attrs[kAXSelectedAttribute]) == true || children.0.contains {
                    driverBoolean(try $0.attributes(["AXExpanded"], request: request)["AXExpanded"]) == true
                }))
                let hideApple = apple && !appleExpanded
                let barExpanded = try barChild && driverMenuBarExpanded(attrs, children: children.0, request: request)
                let inspectingBar = try barChild && (driverMenuRequested(attrs, children: children.0, titles: requestedMenuTitles, request: request) || inspection.requested(node, root: root, attrs: attrs,
                    window: window, sequence: person.inputSequence()))
                let hideBar = barChild && !barExpanded && !inspectingBar
                let closedMenu = barChild && !barExpanded || parent.map { closedMenuNodes.contains(DriverSettleNodeKey(node: $0)) } == true
                if closedMenu { closedMenuNodes.insert(DriverSettleNodeKey(node: node)) }
                // The separate digest walks pruned rows; this read does not.
                if (hideApple || hideSubmenu) && root === bound.root { settleBuilder.invalidate() }
                if !secure && documentRoot && !inheritedDocument { documents.append((node, number)) }
                if !secure && webRoot && inheritedWebDocument == nil && !inheritedDocument { documents.append((nil, number)) }
                if request.sites, let page = driverPageAddress(role, attrs) {
                    if inheritedWebDocument == nil { pages = (pages ?? []) + [page] } else { frames.append(page) }
                }
                let roleName = number == 0 ? "standard window" : driverRoleName(role, subrole)
                if secure || webRoot || documentRoot || ["AXSheet", "AXDialog", "AXAlert", "AXForm"].contains(role) ||
                    ["AXDialog", "AXSystemDialog", "AXApplicationDialog", "AXLandmarkForm"].contains(subrole) { whole = true }
                var states = [String]()
                if driverBoolean(roleAttrs["AXHidden"]) == true { states.append("hidden") }
                if webRoot && driverBoolean(attrs["AXElementBusy"]) == true { states.append("busy") }
                if driverBoolean(attrs[kAXEnabledAttribute]) == false {
                    states.append(role == "AXMenuItem" && closedMenu ? "state unknown until opened" : "disabled")
                }
                if driverBoolean(attrs[kAXFocusedAttribute]) == true { states.append("focused") }
                if driverBoolean(attrs[kAXSelectedAttribute]) == true { states.append("selected") }
                else if !secure, attrs[kAXSelectedAttribute] != nil, try menuInput?.selectedSettable ?? node.settable(kAXSelectedAttribute, request: request, strict: fingerprinting) { states.append("selectable") }
                let booleanRole = ["AXCheckBox", "AXSwitch", "AXRadioButton"].contains(role) || ["AXSwitch"].contains(subrole)
                if booleanRole && (driverBoolean(attrs[kAXValueAttribute]) == true || driverInteger(attrs[kAXValueAttribute]) == 1) { states.append("checked") }
                // AppKit exposes an open popup's AXMenu under its window, even
                // when its AXExpanded bit incorrectly says false.
                if role == "AXMenu", root.same(bound.root) && !children.0.isEmpty || parentElement?.coordinateIdentity["AXExpanded"] == "b:1" ||
                    parentElement?.role == "AXMenuBarItem" && parentElement?.coordinateIdentity[kAXSelectedAttribute] == "b:1" { states.append("expanded") }
                else if apple && appleExpanded { states.append("expanded") }
                else if let expanded = driverBoolean(attrs["AXExpanded"]) { states.append(expanded ? "expanded" : "collapsed") }
                if !secure && !["AXMenuItem", "AXMenuBarItem"].contains(role) &&
                    ["AXTextField", "AXTextArea", "AXComboBox", "AXSlider", "AXCheckBox", "AXSwitch", "AXRadioButton", "AXSplitter", "AXScrollBar", "AXValueIndicator", "AXStepper", "AXSearchField"].contains(role),
                    try node.settable(kAXValueAttribute, request: request, strict: fingerprinting) { states.append("settable") }
                if !secure && ["AXSlider", "AXSplitter", "AXScrollBar", "AXValueIndicator", "AXStepper", "AXProgressIndicator"].contains(role), attrs[kAXValueAttribute] is NSNumber { states.append("float") }
                if booleanRole && driverBoolean(attrs[kAXValueAttribute]) != nil { states.append("boolean") }
                var printedStates = states
                if !secure, !webContent, role == "AXTextField",
                   let name = driverFileNameState(attrs, parent: parentElement, printed: printed, rowBacking: rowBacking) {
                    printedStates.removeAll { $0 == "settable" }
                    printedStates.append(name.state)
                    printedStates.append("use app.fill on row \(name.row) with the new name")
                } else if ["AXTextField", "AXTextArea", "AXComboBox"].contains(role), subrole != "AXSearchField",
                          driverBackingNames(attrs).isEmpty {
                    whole = true
                }
                // Web text cannot emit the formatter's URL field marker. This
                // includes a title that starts with URL when no AXURL exists.
                func pageText(_ value: String) -> String {
                    webContent ? value.replacingOccurrences(of: "URL: ", with: "URL\\: ", options: .caseInsensitive) : value
                }
                let label = secure ? "<redacted>" : number == 0 ? freshTitle : driverClean(attrs[kAXTitleAttribute])
                let description = driverClean(attrs[kAXDescriptionAttribute]), value = driverClean(attrs[kAXValueAttribute])
                let fieldLabel = try node.associatedFieldLabel(attrs[kAXTitleUIElementAttribute], root: root, request: request)
                let inlineStaticValue = role == "AXStaticText" && description.isEmpty && driverClean(attrs[kAXIdentifierAttribute]).isEmpty
                var printedValue = ""
                if !inlineStaticValue && !(states.contains("float") && label == value) {
                    var cut = false
                    printedValue = driverClean(attrs[kAXValueAttribute], treeValue: true) { cut = true }
                    let marked = driverFieldText(webContent ? pageText(printedValue) : printedValue)
                    if marked != printedValue {
                        // The URL and field marks count toward the output cap. Keep a final codec or mark whole.
                        printedValue = driverClean(marked) { cut = true }
                        if printedValue.reversed().prefix(while: { $0 == "\\" }).count % 2 == 1 { printedValue.removeLast() }
                    }
                    if cut, let original = attrs[kAXValueAttribute] as? String {
                        printedStates.append("value cut from \(original.utf16.count) UTF-16 units")
                    }
                }
                let bareMenuItem = role == "AXMenuBarItem" && !label.isEmpty && states.allSatisfy({ $0 == "selectable" || $0 == "collapsed" }) &&
                    !driverRoleVocabulary.contains { label == $0 || label.hasPrefix($0 + " ") || label.hasPrefix($0 + ",") }
                var line = String(repeating: "\t", count: depth) + "\(number)" +
                    (bareMenuItem ? "" : " " + driverRolePrefix(roleName, states: printedStates, label: label.isEmpty && inlineStaticValue ? value : label))
                if !label.isEmpty { line += " " + driverFieldText(pageText(label)) }
                else if inlineStaticValue && !value.isEmpty { line += " " + driverFieldText(pageText(value)) }
                let nameOnlyLine = line
                let submenuSuffix = hideSubmenu ? " (submenu, \(submenuCount) items)" : ""
                if !label.isEmpty || description.isEmpty { line += submenuSuffix }
                var hasContent = !label.isEmpty || (inlineStaticValue && !value.isEmpty)
                func field(_ prefix: String, _ value: String, escaped: Bool = false) {
                    if !value.isEmpty { line += (hasContent ? ", " : " ") + prefix + ": " + (escaped ? value : driverFieldText(prefix == "URL" ? value : pageText(value))); hasContent = true }
                }
                field("Description", description + (label.isEmpty && !description.isEmpty ? submenuSuffix : ""))
                field("Help", driverClean(attrs[kAXHelpAttribute]))
                field("Field Label", fieldLabel)
                var scrollValueBytes: Range<Int>?
                if !printedValue.isEmpty {
                    field("Value", printedValue, escaped: true)
                    if role == "AXScrollBar", !secure,
                       let number = attrs[kAXValueAttribute] as? NSNumber,
                       CFGetTypeID(number) != CFBooleanGetTypeID(), (0...1).contains(number.doubleValue) {
                        let end = textBytes + 1 + line.utf8.count
                        scrollValueBytes = (end - printedValue.utf8.count)..<end
                    }
                }
                field("Details", driverClean(attrs["AXDetails"]))
                field("Placeholder", driverClean(attrs["AXPlaceholderValue"]))
                field("ID", driverClean(attrs[kAXIdentifierAttribute]))
                field("URL", driverClean(driverPrintedURL(attrs, number: number, parent: parentElement, printed: printed, rowBacking: rowBacking)))
                let selection = driverClean(attrs["AXSelectedText"])
                if !selection.isEmpty { field("Selected text", "`" + selection.replacingOccurrences(of: "`", with: "\\`") + "`") }
                // GLF1C rule A: a non-opaque, non-secure row reuses action names
                // only for the same AX object, role and subrole. Its content stays fresh.
                let seededActions: [(label: String, action: String)]? = {
                    guard let seed = seed, root === bound.root, menuInput == nil, !opaque, !secure,
                          let link = seed.links[DriverSettleNodeKey(node: node)], link.node.same(node), !link.secure,
                          link.role == role, link.subrole == subrole else { return nil }
                    return link.pairs
                }()
                if seededActions != nil { reusedActions += 1 }
                let actions: [(label: String, action: String)] = secure || ["AXMenuItem", "AXMenuBarItem"].contains(role) ? [] : try menuInput?.actions ?? seededActions ?? node.secondaryActions(request, strict: fingerprinting, capturePopupActions: role == "AXMenu" && window["bundleId"] as? String == "com.apple.Safari")
                let secondary = Dictionary(uniqueKeysWithValues: actions.map { ($0.label, $0.action) })
                field("Secondary Actions", actions.map { $0.label }.filter { !driverUnprintedActions.contains($0) }.joined(separator: ", "))
                // rd1: page text that only repeats the name of the link, button or heading holding it gets no row or
                // number. Bare containers pass their holder's name down, and one left with no printed rows closes as an
                // anonymous group. The holder's row keeps every word. MDN's 418 page: 704 to 467 rows (2026-12-15).
                let webPlain = webContent && !documentContent && !secure && menuInput == nil
                let bareWebRow = webPlain && roleName == "container" && printedStates.isEmpty && label.isEmpty && line == nameOnlyLine
                let heldName = parent.flatMap { webNameOwners[DriverSettleNodeKey(node: $0)] }
                let repeatsHolder: Bool = {
                    guard webPlain, role == "AXStaticText", printedStates.isEmpty, line == nameOnlyLine,
                          children.0.isEmpty, !children.1, let heldName else { return false }
                    let shown = driverCollapsedSpace(label.isEmpty && inlineStaticValue ? value : label)
                    return !shown.isEmpty && heldName.contains(shown)
                }()
                if bareWebRow, let heldName { webNameOwners[DriverSettleNodeKey(node: node)] = heldName }
                else if webPlain, driverNameOwnerRoles.contains(role) {
                    let name = [label, description].map(driverCollapsedSpace).filter { !$0.isEmpty }.joined(separator: "\n")
                    if !name.isEmpty { webNameOwners[DriverSettleNodeKey(node: node)] = name }
                }
                if !repeatsHolder {
                    let lineBytes = line.utf8.count
                    let proposedFocus = driverBoolean(attrs[kAXFocusedAttribute]) == true ? "\(number) " + String(line.dropFirst(depth + String(number).count + 1)) : focus
                    let footerReserve = max(20_000, (proposedFocus?.utf8.count ?? 0) + 128)
                    if textBytes + 1 + lineBytes > 1_048_576 - footerReserve { truncate("text-limit"); break }
                    text += "\n" + line; textBytes += 1 + lineBytes
                    focus = proposedFocus
                    if !selection.isEmpty { hasSelection = true }
                    if subrole == "AXApplicationDialog", !webContent { pageDialogs.append(number) }
                    var surface = webContent ? nil : parentElement?.surface
                    if !webContent {
                        if role == "AXMenu" { surface = states.contains("expanded") ? (node, true) : nil }
                        if ["AXSheet", "AXPopover"].contains(role) { surface = (node, false) }
                    }
                    elements[number] = DriverElement(number: number, node: node, role: role,
                        identifier: secure ? "" : driverClean(attrs[kAXIdentifierAttribute]),
                        label: secure ? "" : [label, description, role == "AXStaticText" ? value : ""].first(where: { !$0.isEmpty }) ?? "", secure: secure, root: root, secondary: secondary,
                        frame: menuInput != nil ? menuInput!.frame : try? node.frame(request, cached: structure), depth: depth,
                        coordinateIdentity: secure ? [:] : driverCoordinateIdentity(attrs), focused: driverBoolean(attrs[kAXFocusedAttribute]) == true,
                        parent: parent, menuIdentity: secure ? [:] : driverCoordinateIdentity(attrs, attributes: driverMenuAttributes),
                        expanded: states.contains("expanded"), surface: surface,
                        collapsedSubmenuItems: hideSubmenu ? submenuCount : nil, subrole: subrole,
                        scrollValueBytes: scrollValueBytes, valueSettable: states.contains("settable"), popupRawActions: seededActions == nil && menuInput == nil ? node.popupRawActions : nil)
                    if DriverRecord.shared.enabled || DriverRecord.shared.address.awaitsPage(role: role) {
                        let names = node.recordedActionNames ?? (seededActions == nil ? nil :
                            retained?.elements.values.first(where: { $0.node.same(node) })?.recording?.actions)
                        elements[number]?.recording = DriverRecordNode(pid: nodePID.map(Int.init),
                            enabled: driverBoolean(attrs[kAXEnabledAttribute]), selected: driverBoolean(attrs[kAXSelectedAttribute]),
                            expanded: driverBoolean(attrs["AXExpanded"]),
                            settable: [(kAXValueAttribute, states.contains("settable")),
                                (kAXSelectedAttribute, states.contains("selectable"))].compactMap { $0.1 ? $0.0 : nil },
                            actions: names, pageURL: secure ? nil : DriverAddressRecording.pageDigest(role: role, attributes: attrs))
                    }
                    printed[DriverSettleNodeKey(node: node)] = elements[number]
                }
                if witnessBefore != nil && menuInput == nil {
                    bindingLinks[DriverSettleNodeKey(node: node)] = DriverBindingLink(node: node, parent: parent, role: role, subrole: subrole,
                        fingerprint: secure ? [:] : driverCoordinateIdentity(attrs, attributes: driverBindingAttributes), secure: secure,
                        pairs: actions, children: children.0)
                }
                if role == "AXGroup" && subrole.isEmpty && actions.isEmpty || bareWebRow, !secure, states.isEmpty, !hasContent {
                    anonymousGroups.append((number, depth))
                }
                if menuInput != nil {
                    menuSuffixes.append(String(line.dropFirst(depth + String(number).count)))
                    menuElements.append(elements[number]!)
                }
                do {
                    let (children, cutChildren) = children
                    if fingerprinting {
                        var printed = attrs
                        if number == 0 { printed[kAXTitleAttribute] = freshTitle }
                        // Preserve both names in the proof when they differ.
                        driverReuseNodeHash(role: role, subrole: subrole, hidden: states.contains("hidden"),
                            attributes: printed, valueSettable: states.contains("settable"),
                            selectedSettable: states.contains("selectable"), actions: actions, fieldLabel: fieldLabel,
                            frame: menuInput?.frame ?? (try? node.frame(request, cached: structure)), children: children.count, into: &renderedHash)
                    }
                    if cutChildren { truncate("child-count") }
                    if hideBar || hideApple || hideSubmenu { /* Intentionally omitted, not truncated. */ }
                    else if depth >= depthLimit { if !children.isEmpty { truncate("depth-limit") } }
                    else {
                        var branch = children
                        if sample == nil, root === bound.root, !whole, stage == nil, !request.sites, depthLimit == 64,
                           !cutChildren, !children.isEmpty, ["AXTable", "AXOutline", "AXList", "AXColumn"].contains(role),
                           cutList?.parent.same(node) != false,
                           let rows = driverRowSample(node, role, children, request, stack.count, depth + 1) {
                            if let cutList {
                                // Publish only on a fresh walk of the same list with the same visible set.
                                if rows.all == cutList.all && rows.visible == cutList.visible && rows.hidden == cutList.hidden {
                                    let omitted = Set(rows.hidden)
                                    branch = rows.all.filter { !omitted.contains($0) }.map(\.node)
                                    rowNotes = "\nsleight: list \(number), \(rows.visible.count)/\(rows.visible.count + omitted.count) rows. Scroll for more."
                                    truncate("budget")
                                }
                            } else {
                                sample = rows
                                probes.removeAll()
                            }
                        }
                        for child in branch.reversed() { stack.append((child, depth + 1, secure, root, documentContent, node, opaque, webDocument)) }
                    }
                    if !secure && !documentContent && role == "AXCanvas",
                       let frame = elements[number]?.frame, frame.width > 0 && frame.height > 0 {
                        needsPixels = true
                    }
                    if let webDocument = webDocument, !secure && !documentContent {
                        // A small popup can already expose its page. Window buttons outside
                        // the web document do not count, nor does an empty web area.
                        if !hasPageControl, role == "AXButton" || role == "AXLink", root.same(bound.root) {
                            hasPageControl = true
                        }
                        if let shape = driverWebDocumentShape(role, attrs, number: number) {
                            webShapes[webDocument, default: []].append(shape)
                        }
                        let rawValue = attrs[kAXValueAttribute] as? String ?? ""
                        if driverWebSelectionRoles.contains(role), driverBoolean(attrs[kAXFocusedAttribute]) == true {
                            webFocusAmbiguous = webFocusAmbiguous || webFocusedText != nil
                            webFocusedText = (webDocument, number, node, rawValue.utf16.count)
                        }
                        if (webRoot || driverDocumentRoot(role, subrole)), children.isEmpty && !cutChildren && rawValue.isEmpty,
                           let frame = elements[number]?.frame, frame.width > 0 && frame.height > 0 {
                            webEmptyEditors[webDocument, default: []].append(node)
                        }
                    }
                }
            } catch { if !failSubtree("unreadable-node", node, depth: depth, error: error) { break } }
        }
        try request.enterPart(nil)
        finishGroups(beforeDepth: 0)
        // A late form, sheet or page invalidates the shortcut for the entire window.
        // Discard the unpublished map. The retry shares the request deadline.
        let lostRows = cutList?.visible.contains { printed[$0] == nil } == true
        if planned != nil || (!rowNotes.isEmpty && (whole || lostRows || !failedNodes.isEmpty)) {
            request.walkDeadline = nil
            sheetObserved = true
            return try readTree(params, request: request, known: known, menuAfter: menuAfter, lineageFrom: retained ?? evictedRead,
                                stage: stage, settling: settling, publishObservation: publishObservation,
                                ordinaryRows: planned == nil, cutList: planned)
        }
        // A cut private walk can never be staged. Leave the full read its own budget and map.
        if stage != nil && (truncated || ProcessInfo.processInfo.systemUptime >= stop) {
            try request.check()
            // A busy element or navigation seen before expiry can still extend the wait.
            if let settling, ProcessInfo.processInfo.systemUptime >= settling.end, let seen = settleBuilder.finish() {
                settling.cut(seen.markedIncomplete())
            }
            return [:]
        }
        // Confirm the witness after the walk. Any change leaves C without one,
        // and a read that reused closed-menu rows is redone in full.
        try request.enterPart("bind")
        // Reuse cannot prove the omitted edges remained aliases.
        let cacheable = !truncated && aliases.isEmpty
        let witnessAfter = witnessBefore == nil || !cacheable ? nil : bindingWitness(bound, request: request)
        let witnessAt = person.now()
        let witnessHeld = witnessBefore.flatMap { before in
            witnessAfter.map { $0.inputSequence == before.inputSequence && before.surfacesMatch($0) } } == true
        try request.enterPart(nil)
        // Reused rows need a capture for the live action-name check.
        if (reusedMenus || reusedActions > 0) && !(witnessHeld && cacheable && !sawSecure) {
            var full = params; full.removeValue(forKey: "incrementalFrom")
            request.walkDeadline = nil
            return try readTree(full, request: request, known: known, menuAfter: menuAfter)
        }
        var documentTargets = [DriverSettleNodeKey: Int]()
        if documents.contains(where: { $0.0 != nil }) {
            for (number, element) in elements { documentTargets[DriverSettleNodeKey(node: element.node)] = number }
        }
        for (node, number) in documents {
            guard let node = node else {
                protectedDocument = protectedDocument || !cacheable || webCoverageUnknown
                if webRedactions.contains(number) {
                    documentSections.append(number, DriverDocumentRead(text: "<redacted>", readable: false, protected: true, omitted: 0))
                } else if cacheable && !webCoverageUnknown {
                    var lines = webShapes[number] ?? []
                    if let focus = webFocusedText, !webFocusAmbiguous, focus.document == number {
                        let offsets = try? focus.node.webSelection(number: focus.number, valueLength: focus.length, request: request)
                        lines.insert(contentsOf: offsets ?? [], at: 0)
                    }
                    documentSections.append(number, DriverDocumentRead(text: lines.joined(separator: "\n"),
                        readable: !lines.isEmpty, protected: false, omitted: 0))
                    // An empty canonical editor can still have attributed
                    // text. Probe one character only after its subtree is safe.
                    for editor in webEmptyEditors[number] ?? [] where !needsPixels && !protectedDocument {
                        do {
                            let text = try editor.documentAttributed(NSRange(location: 0, length: 1), request: request)
                            if text?.length ?? 0 == 0 { needsPixels = true }
                        } catch let fault as DriverFault where !fault.unhealthy && ["AX_UNAVAILABLE", "STALE_ELEMENT"].contains(fault.code) {
                            protectedDocument = true
                        }
                    }
                }
                continue
            }
            do {
                let read = try DriverDocumentRead.read(node, pid: driverInteger(window["pid"])!, request: request, targets: documentTargets)
                protectedDocument = protectedDocument || read.protected
                needsPixels = needsPixels || read.needsPixels
                documentSections.append(number, read)
            } catch let fault as DriverFault where !fault.unhealthy && ["AX_UNAVAILABLE", "STALE_ELEMENT"].contains(fault.code) {
                // An incomplete safety probe cannot justify an automatic image.
                protectedDocument = true
                documentSections.append(number, DriverDocumentRead(text: "text: structure unavailable", readable: false, protected: true, omitted: 0))
            }
        }
        // GLF3: derive the digest from the rendered walk when complete.
        try request.enterPart("digest")
        // gwalk1b: aliases alone don't need the separate walk. It visits the same nodes in the same order and marks each
        // repeated proxy incomplete, so the builder's tree is kept with that mark.
        let built = !truncated ? settleBuilder.finish().map { aliases.isEmpty ? $0 : $0.markedIncomplete() } : nil
        // An arrival probe (open() after Return) is always followed by a full read before any input, so nothing compares
        // against it. A probe is cut off by its depth, and this second walk would cover the whole page.
        let arrivalProbe = driverBoolean(params["arrivalProbe"]) == true
        let digest = built ?? (arrivalProbe || !rowNotes.isEmpty ? nil : try? DriverSettleTree.read(bound.root, request: request, includeScroll: false))
        let settleTree = digest?.faulted == false ? digest : nil
        try request.enterPart(nil)
        request.walkDeadline = nil
        try request.check()
        guard !elements.isEmpty else { throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable27) }
        let visibility = try bound.root.attributes([kAXMinimizedAttribute, "AXFullScreen"], request: request)
        mergeVisibility(&window, visibility)
        var sampledFocus: DriverNode?, focusRead = false
        window = try windowPolicy(window, root: bound.root, request: request, sampleFocus: reportAddressFocus ? { node in
            sampledFocus = node
            focusRead = true
        } : nil)
        // chromium2: an ordinary window of an app that ships Chromium, walked to its end without a web page, says so in its own
        // text, an action's tree included. The default read also counts as cut: its rows can be used, and nothing that needs a
        // whole read accepts it.
        var lacksPage = false
        if let pid = driverInteger(window["pid"]), let start = window["processStart"] as? String, chromiumProcesses["\(pid) \(start)"] == true,
           DriverPage.lacks(shown: elements.values.contains { ["AXWebArea", "AXHTMLContent"].contains($0.role) },
                            cut: truncated, subrole: window["windowSubrole"] as? String) {
            // A subtree that couldn't be read may have held the page.
            if subtreeReasons.isEmpty { text += "\n" + driverNoPageNote }
            lacksPage = depthLimit == 64
            if lacksPage { truncate(DriverPage.missing) }
        }
        let footer = focus.map { "The focused UI element is " + $0 } ?? driverNoFocusNote
        if hasSelection { text += "\n" + driverSelectionNote }
        text += rowNotes + "\n" + footer
        try request.enterPart("keyboard")
        let keyboardAfterStart = ProcessInfo.processInfo.systemUptime
        let keyboardAfter = keyboardSample()
        let keyboardAfterMs = (ProcessInfo.processInfo.systemUptime - keyboardAfterStart) * 1000
        try request.enterPart(nil)
        // A repeated object may already have printed an entire branch. Revoke
        // that branch's old rows as well as omitting the repeated occurrence.
        // Group rows by reason, so repeated faults cannot multiply wire size.
        var incompleteRows = Set<Int>(), rowsByReason = [String: [Int]]()
        for (number, element) in elements.sorted(by: { $0.key < $1.key }) {
            var current: DriverSettleNodeKey? = DriverSettleNodeKey(node: element.node)
            var reasons = Set<String>()
            for _ in 0...64 {
                guard let key = current else { break }
                reasons.formUnion(failedNodes[key] ?? [])
                current = walkParents[key]
            }
            if !reasons.isEmpty { incompleteRows.insert(number) }
            for reason in reasons { rowsByReason[reason, default: []].append(number) }
        }
        let incompleteSubtrees: [DriverObject] = subtreeReasons.map { reason in
            ["reason": reason, "count": subtreeCounts[reason]!, "rows": rowsByReason[reason] ?? []]
        }
        var observationMap = DriverReadMap(id: nextRead + 1, processStart: window["processStart"] as! String, root: bound.root, elements: elements.filter { !incompleteRows.contains($0.key) },
            text: text, truncated: truncated, windowIDs: inventory.observedWindowIDs(window).union([id]), settleTree: settleTree, subtreesComplete: incompleteSubtrees.isEmpty)
        observationMap.lacksPage = lacksPage
        observationMap.hasPageControl = hasPageControl && observationMap.subtreesComplete
        observationMap.actionWindow = DriverBoundWindow(window: window, root: bound.root, menu: bound.menu)
        observationMap.desktopRevision = gateRestoreRevisions().space
        if driverBoolean(bound.window["onScreen"]) == false {
            observationMap.desktopDocument = try desktopDocument(bound.root, request: request)
        }
        // A full or leased renderer walk may evict the published map before
        // reading AX. Carry only its lineage forward after proving root and owner.
        let lineageBasis = retained ?? evictedRead
        let sameRoot = lineageBasis?.root.same(bound.root) == true && lineageBasis?.processStart == observationMap.processStart
        let lineage = DriverGateReadLineage(helper: inputReadIncarnation, previous: lineageBasis?.inputLineage,
                                            read: observationMap.id, sameRoot: sameRoot)
        observationMap.inputLineage = lineage
        // Tree-free pointer calls measure a fresh result without issuing new
        // row numbers or replacing the map unless a changed value needs disclosure.
        if let publishObservation = publishObservation, !publishObservation(observationMap) { return [:] }
        observationMap.seeded = reusedMenus || reusedActions > 0
        observationMap.personSequence = person.inputSequence()
        observationMap.textInputEpoch = textInputEpoch
        if !truncated { observationMap.repeatAliases = aliases }
        // A window that prints a secure field anywhere keeps no capture: its
        // presses take today's path and the next read is never seeded.
        if let before = witnessBefore, witnessHeld, cacheable, !sawSecure, let bounds = driverRect(window["bounds"]) {
            observationMap.binding = DriverBindingCapture(witness: before, endedAt: witnessAt, window: window, bounds: bounds,
                menu: bound.menu, links: bindingLinks)
        }
        if cacheable {
            if let cache = menuCache { observationMap.menuCache = cache }
            else if let snapshot = menuSnapshot, menuElements.count == snapshot.nodes.count {
                observationMap.menuCache = DriverMenuCache(snapshot: snapshot, suffixes: menuSuffixes, elements: menuElements)
            }
        }
        // A record needs a sampled, stable keyboard target (focused window witness).
        let stable = keyboardBefore.flatMap { before in keyboardAfter.flatMap { before.same($0) ? $0 : nil } }
        var result: DriverObject = ["window": window, "text": text, "readId": observationMap.id, "inputLineage": lineage.token, "truncated": truncated, "reused": false, "attributeFaults": countFault.count,
            // gshown1 (review round 2, Astra 7): whether this walk was strict, so a faulted attribute failed the walk.
            "walkStrict": fingerprinting && !renderedWeb, "helperIncarnation": incarnation,
                "elapsedMs": (ProcessInfo.processInfo.systemUptime - began) * 1000]
        // A staged or failed walk must leave the last installed keys intact, including at rollover.
        var addresses = DriverRowAddresses()
        if let book = rowBooks[id], book.start == observationMap.processStart,
           book.root.same(bound.root), book.addresses.ids.count <= 16384 {
            addresses = book.addresses
        }
        result["rowKeys"] = [addresses.vector(observationMap, &nextRowAddress)]
        observationMap.addresses = addresses
        if !incompleteSubtrees.isEmpty { result["incompleteSubtrees"] = incompleteSubtrees }
        if !pageDialogs.isEmpty { result["pageDialogs"] = pageDialogs }
        if let pages { result["pages"] = pages; result["frames"] = frames }
        if reportAddressFocus {
            var probe: DriverObject = ["code": focusRead ? "no-focused-element" : "ax-read-unavailable"]
            if let node = sampledFocus {
                let rows = observationMap.elements.values.filter { $0.node.same(node) }
                let row = rows.count == 1 ? rows.first : nil
                var role = row?.role, subrole = row?.subrole
                // Identifier presence: 0 unknown, 1 absent, 2 present. A
                // protected or unproved receiver never gets an identifier read.
                var identifier = row?.secure == false && row?.identifier.isEmpty == false ? 2 : 0
                let readIdentifier = identifier == 0 && row?.secure != true && driverBoolean(window["focusedSecureField"]) == false
                var keys = row == nil ? [kAXRoleAttribute, kAXSubroleAttribute] : []
                if readIdentifier { keys.append(kAXIdentifierAttribute) }
                if !keys.isEmpty {
                    let end = ProcessInfo.processInfo.systemUptime + min(0.02, request.remaining)
                    if let attrs = try? node.attributes(keys, request: request, strict: true, before: end) {
                        if row == nil {
                            role = attrs[kAXRoleAttribute] as? String
                            subrole = attrs[kAXSubroleAttribute] as? String
                        }
                        if readIdentifier { identifier = (attrs[kAXIdentifierAttribute] as? String)?.isEmpty == false ? 2 : 1 }
                    }
                }
                probe = ["code": "focused-element", "role": DriverAXComparison.role(role),
                         "subrole": DriverAXComparison.subrole(subrole), "identifier": identifier]
                if let row { probe["row"] = row.number }
            }
            result["addressFocusProbe"] = probe
        }
        if keyboardTargetSnapshot != nil { result["keyboardTargetSamplesMs"] = [keyboardBeforeMs, keyboardAfterMs] }
        if observation.timedOut { result["diagnostics"] = ["readReuse": "observer-timeout"] }
        // Even an empty payload replaces the preceding observation's content
        // channel when parent facts merge another read of the same window.
        result["document"] = ["version": 1, "sections": documentSections.finish(),
            "needsPixels": needsPixels && !protectedDocument, "protected": protectedDocument]
        if let stage {
            if !inspectingMenu && cacheable {
                var receipt = request.axReceipt.object
                receipt["truncationReason"] = NSNull()
                receipt["truncationCounts"] = truncationCounts
                receipt["settleFromRead"] = built != nil
                receipt["liveState"] = true
                result["receipt"] = receipt
                observationMap.geometry = DriverGeometryRead(start: began, end: ProcessInfo.processInfo.systemUptime,
                    before: nil, after: nil, initial: nil, rendered: nil, final: nil, notifications: false)
                stage(DriverLiveView(map: observationMap, window: window, result: result, target: stable,
                                     uncertified: uncertified, web: renderedWeb))
            }
            return [:]
        }
        result["ownSheet"] = try installRead(observationMap, id: id, window: window, target: stable, request: request)
        sheetObserved = true
        if let walk = walk, let cache = request.axCache { walk.commit(cache) }
        walks.noteUncertified(id, bound, uncertified, web: renderedWeb)
        let renderedDigest = fingerprinting ? renderedHash.finalize().map { String(format: "%02x", $0) }.joined() : nil
        var finalRevision: Int?, finalHash: String?
        // The closing bracket of the reuse proof reads live, never cached.
        request.axCache = nil
        try request.enterPart("digest")
        if cacheable, !protectedDocument, let observer = observer, let revision = revision,
           let initial = initialDigest, initial.complete, !initial.faulted, let hash = initial.digest,
           renderedDigest == hash,
           let initialFrame = initialFrame, let bounds = driverRect(window["bounds"]),
           let finalDigest = try? DriverSettleTree.read(bound.root, request: request, includeScroll: true, forReuse: true, menu: bound.menu),
           finalDigest.complete, !finalDigest.faulted, finalDigest.digest == hash,
           let (role, frame) = try? bound.root.reuseRootSample(request), frame == initialFrame,
           person.inputSequence() == reusePersonSequence,
           { finalRevision = observer.sample(); return finalRevision == revision }() {
            finalHash = finalDigest.digest
            maps[id]?.reuse = DriverReadReuse(observer: observer, revision: revision, digest: hash,
                bounds: bounds, rootFrame: frame, rootRole: role, result: result)
        }
        try request.enterPart(nil)
        var receipt = request.axReceipt.object
        receipt["truncationReason"] = truncationReason as Any? ?? NSNull()
        receipt["truncationCounts"] = truncationCounts
        if !repeatParents.isEmpty { receipt["repeatParents"] = repeatParents }
        if !repeatListerRoles.isEmpty {
            receipt["aliasCount"] = aliases.count
            receipt["repeatRefusalCounts"] = repeatRefusalCounts
            receipt["repeatListerRoles"] = repeatListerRoles
        }
        receipt["settleFromRead"] = built != nil
        if let walk = walk { receipt["walkCacheHits"] = walk.hits; receipt["walkCacheMisses"] = walk.misses; receipt["walkCacheNotified"] = walk.notified }
        if skipProof { receipt["reuseProofSkipped"] = true }
        if seed != nil { receipt["reusedActionRows"] = reusedActions; receipt["reusedMenuRows"] = reusedMenus }
        result["receipt"] = receipt
        // The parent sends an in-action proof only against a kept capture.
        if bindWitness { result["bindCapture"] = maps[id]?.binding != nil }
        maps[id]?.geometry = DriverGeometryRead(start: began, end: ProcessInfo.processInfo.systemUptime,
            before: revision, after: finalRevision, initial: initialDigest?.digest, rendered: renderedDigest,
            final: finalHash, notifications: observer?.geometryCoverage ?? false,
            settled: finalHash != nil && initialDigest?.busyElements == 0)
        if let map = maps[id] { geometry.publish(map: map, window: window, request: request.id, reused: false) }
        // An admission read must return the inspected rows before retiring
        // them: the next menu press binds to this map. Explicit reads consume
        // the unused disclosure too. Action post-reads keep it for admission.
        if inspectingMenu {
            maps[id]?.reuse = nil
            if !truncated, let map = maps[id] {
                maps[id]?.menuDisclosure = inspection.disclosure(map.elements, window: window, sequence: person.inputSequence())
            }
            if !request.isAction { self.menuInspection.retire(window) }
        }
        if let map = maps[id] { recordPublishedRead(map, window: window, request: request.id, result: &result) }
        result["appWindows"] = appWindowCensus(window, root: bound.root, request: request) as Any? ?? NSNull()
        result["rootGeneration"] = rootGeneration(window, root: bound.root) ?? -1
        return result
    }

    private func installRead(_ map: DriverReadMap, id: String, window: DriverObject,
                             target: DriverKeyboardTarget?, request: DriverRequest) throws -> DriverObject? {
        try request.gateRuntime?.checkDesktop()
        nextRead += 1
        maps[id] = map
        rowBooks[id] = (map.id, map.processStart, map.root, map.addresses)
        if rowBooks.count > 16, let oldest = rowBooks.min(by: { $0.value.read < $1.value.read })?.key {
            rowBooks.removeValue(forKey: oldest)
        }
        let access = sheetAccess(driverInteger(window["pid"]) ?? 0, request: request, root: map.root)
        sheets.observe(map, window: id, sequence: person.inputSequence(), target: target, access: access)
        let report = sheets.report(window: id, map: map, access: access)
        if maps.count > 16, let oldest = maps.min(by: { $0.value.id < $1.value.id })?.key {
            geometry.evict(oldest); maps.removeValue(forKey: oldest)
        }
        return report
    }

    func resolveSecondaryAction(_ params: DriverObject, name: String, request: DriverRequest) throws -> (DriverElement, String) {
        let element = try resolveElement(params, request: request)
        guard !element.secure else { throw DriverFault("SECURE_FIELD", site: .treeSecureField) }
        guard let action = element.secondary[name], try element.node.secondaryActions(request).contains(where: { $0.label == name && $0.action == action }) else { throw DriverFault("ACTION_UNSUPPORTED", site: .treeActionUnsupported) }
        return (element, action)
    }

    func resolveElement(_ params: DriverObject, request: DriverRequest, requireFrame: Bool = true, checkWindow: ((DriverElement, DriverBoundWindow, DriverReadMap) throws -> Bool)? = nil) throws -> DriverElement {
        guard let id = params["windowId"] as? String, let map = maps[id],
              map.processStart == params["processStart"] as? String else { throw DriverFault("STALE_ELEMENT", site: .treeStaleElement6) }
        let bound = try boundWindow(params, request: request)
        let element = try map.retainedElement(params["target"])
        if element.node.ax != nil, element.node.pid().map(Int.init) != driverInteger(bound.window["pid"]) {
            throw DriverFault("STALE_ELEMENT", site: .treeStaleElement8)
        }
        let actionFrame = requireFrame ? element.frame : nil
        // Pointer.context records its later frame, the one used for the actual point.
        if request.isAction && !DriverPointer.methods.contains(request.operation), let actionFrame = actionFrame {
            request.actionEvent?.prepare(window: bound.window, rect: actionFrame)
        }
        if request.isAction && requireFrame { geometry.retain(element, window: bound.window, action: request.id, drag: request.operation == "drag") }
        return element
    }
}

// This vocabulary extends the existing comparison codes for the read receipt.
private let driverRepeatListerRoles = DriverAXComparison.roles + ["AXRow", "AXColumn", "AXTable", "AXCell", "AXList",
    "AXOutline", "AXGrid", "AXBrowser", "AXLayoutItem", "AXMenuBarItem", "AXTab", "AXHTMLContent"]
private let driverRepeatTraceEnabled = ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_REPEAT_TRACE"] == "1"

// The stack depth and sibling boundary delimit each timed subtree.
struct DriverRowSample {
    let parent: DriverNode
    let level, depth: Int
    let all, visible, hidden: [DriverSettleNodeKey]
}

private func driverRowSample(_ node: DriverNode, _ role: String, _ children: [DriverNode], _ request: DriverRequest,
                             _ level: Int, _ depth: Int) -> DriverRowSample? {
    let list = role == "AXList" || role == "AXColumn"
    let visibleKey = list ? "AXVisibleChildren" : "AXVisibleRows"
    let keys = ["AXRows", visibleKey]
    func members(_ raw: Any?) -> [DriverSettleNodeKey]? {
        if node.fake != nil, let offsets = raw as? [Int], offsets.allSatisfy({ children.indices.contains($0) }) {
            return offsets.map { DriverSettleNodeKey(node: children[$0]) }
        }
        return (raw as? [AXUIElement])?.map { DriverSettleNodeKey(node: DriverNode($0)) }
    }
    guard let attrs = try? node.attributes(keys, request: request),
          let visible = members(attrs[visibleKey]), !visible.isEmpty, visible.count < children.count else { return nil }
    let all = children.map { DriverSettleNodeKey(node: $0) }
    // AXVisibleChildren alone can't distinguish a row from a hidden button or header.
    guard let rows = members(attrs["AXRows"]), visible.count < rows.count else { return nil }
    let shown = Set(visible), items = Set(rows), known = Set(all)
    guard known.count == all.count, items.count == rows.count, shown.count == visible.count,
          shown.isSubset(of: items), items.isSubset(of: known) else { return nil }
    return DriverRowSample(parent: node, level: level, depth: depth, all: all,
                           visible: all.filter(shown.contains), hidden: all.filter { items.contains($0) && !shown.contains($0) })
}

private struct DriverRepeatLister {
    let root: DriverNode
    let scope: DriverNode
    let role: String
    let subrole: String
    let secure: Bool

    var roleCode: Int { driverRepeatListerRoles.firstIndex(of: role).map { $0 + 1 } ?? 0 }
}

private struct DriverRepeatParent {
    let node: DriverNode?
    let expired: Bool
}

private func driverRepeatParent(_ node: DriverNode, pid: pid_t, request: DriverRequest, stop: Double) -> DriverRepeatParent {
    guard node.pid() == pid else { return DriverRepeatParent(node: nil, expired: false) }
    // Use the same strict AXParent read and 10 ms ceiling for every repeat.
    let limit = min(stop, ProcessInfo.processInfo.systemUptime + 0.010)
    let previous = request.walkDeadline
    request.walkDeadline = limit
    defer { request.walkDeadline = previous }
    let actual = try? DriverPointer.coordinateParent(node, request: request)
    return DriverRepeatParent(node: actual, expired: ProcessInfo.processInfo.systemUptime >= limit)
}

// The two labels on most web and AppKit rows: 21,889 of 25,517 printed action lists in the
// gint23 E5 Safari and Firefox slots were exactly these. Tree lines leave them out, and the
// element keeps them, so performSecondaryAction still accepts both. Declared last so that no
// line-numbered refusal site in this file moves.
let driverUnprintedActions: Set<String> = ["show menu", "AXScrollToVisible"]
// rd1: web rows whose name page text inside them may repeat. A text row inside one, alone on its line, prints nothing new.
let driverNameOwnerRoles: Set<String> = ["AXLink", "AXButton", "AXHeading", "AXTab", "AXMenuItem", "AXMenuButton",
    "AXPopUpButton", "AXRadioButton", "AXCheckBox", "AXDisclosureTriangle", "AXToggleButton"]
func driverCollapsedSpace(_ text: String) -> String { text.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ") }

private func driverSecureFieldParent(_ node: DriverNode, focused: DriverNode, request: DriverRequest, before deadline: Double? = nil) throws -> DriverNode? {
    let parent = try node.attributes([kAXParentAttribute], request: request, strict: true, before: deadline)[kAXParentAttribute]
    if node.fake != nil, let fake = parent as? DriverObject { return DriverNode(fake: fake, path: node.path + "/parent") }
    guard let parent = parent, CFGetTypeID(parent as CFTypeRef) == AXUIElementGetTypeID() else { return nil }
    let next = DriverNode(parent as! AXUIElement)
    return next.pid() == focused.pid() ? next : nil
}

// giv1f (Neon 8c): page text never prints a field separator. One of the printed keys at the start of the label or
// after ", " inside the label or any field gets its colon escaped ("ID\: "), so a parser splits a row only where the
// helper put a field. A printed Value escapes every backslash, so "\:" there is always this mark (repl/tree-value.mjs
// unescapeFieldValue decodes it).
let driverFieldSeparator = try! NSRegularExpression(
    pattern: "(^|, )(Description|Help|Field Label|Value|Details|Placeholder|ID|URL|Selected text|Secondary Actions)(?=:)",
    options: [.caseInsensitive])
func driverFieldText(_ text: String) -> String {
    guard text.contains(":") else { return text }
    return driverFieldSeparator.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: "$1$2\\\\")
}

// App-modal refusals follow the original DriverTree refusal sites (D16).
extension DriverCore {
    func ownTabEnvelope(_ params: DriverObject, witness: DriverObject, request: DriverRequest) throws -> DriverObject {
        let bound = try boundWindow(params, request: request)
        return try person.withQuietKeyWitness(window: bound.window, witness: witness, request: request) {
            var result = try appModals(params, request: request, safariCompletionReadID: nil)
            guard result["modal"] is NSNull, driverInteger(result["windows"]) == 1,
                  let pid = driverInteger(bound.window["pid"]),
                  try sheetAccess(pid, request: request, root: bound.root).sheets(bound.root).isEmpty else { return result }
            result["window"] = bound.window
            result["ownTab"] = true
            return result
        }
    }

    // giv1e (rulings D7a, D7b, D7c): a read-only census of the target app's other AX windows for the intent verbs.
    // From AXWindows of the bound window's pid (CG rows have no subrole). A dialog or alert, or a window AX marks modal,
    // counts; a sheet (D7b) and a standard or floating window not marked modal don't. giv1f: any other subrole, or none,
    // counts unless AXModal reads false. Every failure throws: no AX list, the bound root not exactly once, over 64
    // windows, or an unreadable role. The parent treats a throw as unknown and refuses (D7c). No input, no read map.
    func appModals(_ params: DriverObject, request: DriverRequest, describeBlocker: Bool = false, sampled: (DriverBoundWindow, [DriverNode])? = nil, safariCompletionReadID: Int? = nil, safariFavorites: Bool = false, extraWindow: ExtraWindowProof? = nil) throws -> DriverObject {
        let bound = try sampled?.0 ?? boundWindow(params, request: request)
        guard let pid = driverInteger(bound.window["pid"]), pid > 0 else { throw DriverFault("IDENTITY_UNVERIFIED", site: .treeIdentityUnverified15) }
        var roots: [DriverNode]?; defer { recordAddressCensus(roots, bound: bound, request: request) }
        if let sampled { roots = sampled.1 } else if let fixture = inventory.fixture, let id = bound.window["windowId"] as? String {
            guard let candidates = fixture["axWindows"] as? [DriverObject] else { throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable28) }
            roots = candidates.enumerated().map { DriverNode(fake: $0.element, path: id + "/candidate/\($0.offset)") }
        } else {
            guard AXIsProcessTrusted() else { throw DriverFault("ACCESSIBILITY_REQUIRED", site: .treeAccessibilityRequired2) }
            let app = DriverNode(AXUIElementCreateApplication(pid_t(pid)))
            let attrs = try app.attributes([kAXWindowsAttribute], request: request, strict: true)
            guard let list = attrs[kAXWindowsAttribute] as? [AXUIElement] else { throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable29) }
            roots = list.map(DriverNode.init)
        }
        guard let roots = roots, roots.count <= 64, roots.filter({ $0.same(bound.root) }).count == 1 else { throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable30) }
        if extraWindow != nil, roots.count > 2 { return ["modal": "unknown", "windows": roots.count] }
        let known = ["AXStandardWindow", "AXFloatingWindow", "AXSystemFloatingWindow"]
        var completionList = false
        for node in roots where !node.same(bound.root) {
            guard node.pid().map({ $0 == pid_t(pid) }) ?? (inventory.fixture != nil) else { throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable31) }
            let status = DriverAXStatusSample()
            let attrs = try node.attributes([kAXRoleAttribute, kAXSubroleAttribute, "AXModal"], request: request, strict: true, sample: status)
            if let extraWindow {
                guard roots.count == 2, try provesExtraWindow(node, attrs: attrs, bound: bound, pid: pid, proof: extraWindow,
                                                             request: request, before: request.deadline) else {
                    return ["modal": "unknown", "windows": roots.count]
                }
                continue
            }
            if attrs[kAXRoleAttribute] as? String == "AXSheet" { continue }
            guard let (role, subrole, marked) = driverWindowModalFacts(attrs, status: status) else {
                if describeBlocker {
                    // Malformed metadata still blocks the editor. Give its caller only the fixed diagnostic codes.
                    let dialog = driverAppDialogWindow(node, attrs: attrs, role: attrs[kAXRoleAttribute] as? String ?? "",
                        subrole: attrs[kAXSubroleAttribute] as? String ?? "", marked: driverBoolean(attrs["AXModal"]), request: request)
                    return ["modal": "unknown", "windows": roots.count, "dialogWindow": dialog]
                }
                throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable32)
            }
            if roots.count == 2, role == "AXScrollArea", attrs[kAXSubroleAttribute] == nil, attrs["AXModal"] == nil,
               let readID = safariCompletionReadID,
               (try? safariAddressCompletion(node, bound: bound, pid: pid, proof: safariFavorites ? .favorites(readID) : .completion(readID), request: request)) == true {
                completionList = true
                continue
            }
            // An explicit dialog or alert role outranks a standard or floating subrole (gcell1 review round 1, Astra 7).
            if known.contains(subrole) && marked != true && !["AXDialog", "AXAlert"].contains(role) { continue }
            let modal: String
            if ["AXDialog", "AXSystemDialog"].contains(subrole) { modal = subrole }
            else if ["AXDialog", "AXAlert"].contains(role) || marked != false {
                modal = role == "AXWindow" ? (marked == true ? "AXModal" : "AXUnknownSubrole") : role
            } else { continue }
            try request.check()
            var result: DriverObject = ["modal": modal, "windows": roots.count, "modalObservation": driverModalObservation(role, subrole, marked)]
            if describeBlocker {
                result["dialogWindow"] = driverAppDialogWindow(node, attrs: attrs, role: role, subrole: subrole,
                                                              marked: marked, request: request)
            }
            return result
        }
        try request.check()
        var result: DriverObject = ["modal": NSNull(), "windows": roots.count]
        // Keep the existing admission verdict. The receipt distinguishes the
        // proved completion list from an ordinary two-window census.
        if safariCompletionReadID != nil { result[safariFavorites ? "safariFavoritesList" : "safariCompletionList"] = completionList }
        return result
    }

    // gsafe19 G19.4: the app's AX windows for the input ticket's probe, one AXWindows read: the bound root and the others,
    // from the same source as appModals. A fixture without an axWindows list has only the bound window.
    func probeWindows(_ bound: DriverBoundWindow?, pid: Int, request: DriverRequest, alongside other: DriverBoundWindow? = nil,
                      before deadline: Double? = nil) throws -> [DriverNode] {
        if let fixture = inventory.fixture {
            guard let candidates = fixture["axWindows"] as? [DriverObject] else {
                if let bound { return [bound.root] }
                throw Self.missingProbeWindows()
            }
            return candidates.enumerated().map { index, row in
                if let other, let root = other.root.fake, (row as NSDictionary).isEqual(to: root) { return other.root }
                if let bound, let id = bound.window["windowId"] as? String {
                    return probeFixtureWindow(row, offset: index, id: id, bound: bound)
                }
                return DriverNode(fake: row, path: "app/\(pid)/candidate/\(index)")
            }
        }
        let app = DriverNode(AXUIElementCreateApplication(pid_t(pid)))
        guard let list = try app.attributes([kAXWindowsAttribute], request: request, strict: true, before: deadline)[kAXWindowsAttribute] as? [AXUIElement] else {
            throw Self.missingProbeWindows()
        }
        return list.map(DriverNode.init)
    }
    private static func missingProbeWindows() -> DriverFault {
        DriverFault("AX_UNAVAILABLE", site: .treeProbeWindowsUnavailable)
    }
    // A fixture's window entry: the bound window's own tree is the bound root, however the root was bound (live AX
    // compares by CFEqual).
    private func probeFixtureWindow(_ entry: DriverObject, offset: Int, id: String, bound: DriverBoundWindow) -> DriverNode {
        if let root = bound.root.fake, (entry as NSDictionary).isEqual(to: root) { return bound.root }
        return DriverNode(fake: entry, path: id + "/candidate/\(offset)")
    }
    // G19.4: "the bound window's AXSheets empty or unsupported". D46: "The window is the same with no sheet or dialog".
    // Read the bound root's modal markers in the same batch. A root can turn modal in place (D80 finding 1).
    func probeSheetsClear(_ bound: DriverBoundWindow, pid: Int, request: DriverRequest, before deadline: Double? = nil) throws -> Bool {
        let root: DriverNode
        if inventory.fixture != nil {
            var live = try sheetAccess(pid, request: request, root: bound.root).object(bound.root)
            if live["AXSheets"] == nil { live["AXSheets"] = ["axError": Int(AXError.attributeUnsupported.rawValue)] }
            root = DriverNode(fake: live, path: bound.root.path)
        } else {
            root = bound.root
        }
        let status = DriverAXStatusSample()
        let attrs = try root.attributes(["AXSheets", kAXRoleAttribute, kAXSubroleAttribute, "AXModal"],
                                        request: request, strict: true, sample: status, before: deadline)
        guard let (role, subrole, marked) = driverWindowModalFacts(attrs, status: status),
              let sheets = AXError(rawValue: status["AXSheets"]) else { return false }
        guard driverBoundWindowMayReceiveInput(role: role, subrole: subrole, marked: marked) else { return false }
        return driverSheetsReadClear(sheets, attrs["AXSheets"].map { $0 as CFTypeRef })
    }
    // Ruling on G19.4 (per post): the app's AXFocusedWindow is the bound window. One AX read; a fixture names the focused
    // entry of its axWindows by index (absent: the bound window). Any failure throws.
    func probeFocusedIsBound(_ bound: DriverBoundWindow, pid: Int, request: DriverRequest, or sheet: DriverNode? = nil,
                             before deadline: Double? = nil, attribute: String = kAXFocusedWindowAttribute) throws -> Bool {
        func matches(_ candidate: DriverNode) -> Bool {
            candidate.same(bound.root) || sheet.map { candidate.same($0) } == true
        }
        if let fixture = inventory.fixture, let id = bound.window["windowId"] as? String {
            let focused: Int?
            #if SLEIGHT_DRIVER_FIXTURES
            focused = probeFocusOverride ?? driverInteger(fixture["axFocusedWindow"])
            #else
            focused = driverInteger(fixture["axFocusedWindow"])
            #endif
            guard let index = attribute == kAXMainWindowAttribute ? driverInteger(fixture["axMainWindow"]) ?? focused : focused else {
                if let root = fixture["axFocusedRoot"] as? DriverObject {
                    return matches(DriverNode(fake: root, path: "axFocusedRoot"))
                }
                return true
            }
            guard let candidates = fixture["axWindows"] as? [DriverObject], candidates.indices.contains(index) else {
                throw DriverFault("AX_UNAVAILABLE", site: .treeProbeFocusedUnavailable)
            }
            if let sheet, let root = sheet.fake, (candidates[index] as NSDictionary).isEqual(to: root) { return true }
            return matches(probeFixtureWindow(candidates[index], offset: index, id: id, bound: bound))
        }
        let app = DriverNode(AXUIElementCreateApplication(pid_t(pid)))
        guard let value = try app.attributes([attribute], request: request, strict: true, before: deadline)[attribute],
              CFGetTypeID(value as CFTypeRef) == AXUIElementGetTypeID() else {
            throw DriverFault("AX_UNAVAILABLE", site: .treeProbeFocusedUnavailable2)
        }
        return matches(DriverNode(value as! AXUIElement))
    }
    // Whether the app has this window in front (a fixture that names no window order proves nothing).
    func isAhead(_ bound: DriverBoundWindow, _ attribute: String, request: DriverRequest) -> Bool {
        guard let pid = driverInteger(bound.window["pid"]), inventory.fixture == nil || inventory.fixture?["axFocusedWindow"] != nil else { return false }
        return (try? probeFocusedIsBound(bound, pid: pid, request: request, attribute: attribute)) == true
    }
    // The app's windows (AXWindows), or the one it calls its main window (AXMainWindow). Nil when the app doesn't say.
    private func appWindows(_ pid: Int, _ attribute: String, request: DriverRequest) -> [DriverNode]? {
        if let fixture = inventory.fixture {
            let all = (fixture["axWindows"] as? [DriverObject])?.enumerated().map { DriverNode(fake: $1, path: "main/\($0)") }
            return attribute == kAXWindowsAttribute ? all : all?.enumerated().filter { $0.offset == driverInteger(fixture["axMainWindow"]) }.map(\.element)
        }
        let afterInput = attribute == kAXWindowsAttribute && request.operation == "typeText" &&
            request.priorInput?.sent == true && request.priorInput?.window == request.params["windowId"] as? String
        // The next text can overtake queued input. Allow one second, keeping 100 ms for the reply.
        let until = min(request.deadline - 0.1, ProcessInfo.processInfo.systemUptime + 1)
        while true {
            do {
                guard let value = try DriverNode(AXUIElementCreateApplication(pid_t(pid))).attributes([attribute], request: request, strict: afterInput)[attribute] else { return nil }
                if CFGetTypeID(value as CFTypeRef) == AXUIElementGetTypeID() { return [DriverNode(value as! AXUIElement)] }
                return (value as? [AXUIElement])?.map { DriverNode($0) }
            } catch var fault as DriverFault where afterInput && fault.axError == AXError.cannotComplete.rawValue {
                if request.remaining > 0.1 {
                    do { try request.pause(0.01) } catch { request.axReceipt.latch(error); return nil }
                    if ProcessInfo.processInfo.systemUptime + 0.1 < until { continue } // one full AX read
                }
                fault.disposition["step"] = "text-after-input"
                request.axReceipt.latch(fault); return nil
            } catch { return nil }
        }
    }
    // Keys and menu commands go to the window the app itself has in front, whatever window the handle stands for. On
    // 2026-12-25 text for one document replaced another's in TextEdit, Chrome and Safari. So put the bound window there
    // first, inside the app, as select_window does. The app isn't activated. A palette or panel that has the keys while
    // the bound window is the main one keeps them. This never refuses: if it doesn't work, the input goes out as before.
    func aimInput(_ bound: DriverBoundWindow, request: DriverRequest) throws {
        guard driverBoolean(bound.window["onScreen"]) == true, let pid = driverInteger(bound.window["pid"]),
              inventory.fixture == nil || inventory.fixture?["axFocusedWindow"] != nil else { return }
        // After a person's pause the input goes on in the window it began in. Their touch counts for the next one.
        request.aimAgain = { [weak self, weak request] in
            guard let self, let request else { return }
            request.priorInput = nil
            try self.aimInput(bound, request: request)
        }
        if let window = request.followed {
            guard appWindows(pid, kAXMainWindowAttribute, request: request)?.first?.same(window) != true else { return }
            try request.admitInput()
            do { _ = try DriverGate.post(.ax(window, .setMain), request.requireGateTicket()) }
            catch let fault as DriverFault where fault.code == "ACTION_UNCONFIRMED" && !fault.unhealthy {}
            return
        }
        if [kAXFocusedWindowAttribute, kAXMainWindowAttribute].contains(where: { isAhead(bound, $0, request: request) }) { return }
        // Command-N, then text: the new window is meant. Nothing but an input through this same window came before. Every
        // key of open() goes the same way: its super+l and its address must not land in two windows.
        if ["pressKey", "typeText", "modifiers"].contains(request.operation), let last = request.priorInput, last.sent,
           last.window == bound.window["windowId"] as? String,
           DriverPersonTouches.shared.last(pid) < last.began, let active = appWindows(pid, kAXMainWindowAttribute, request: request)?.first,
           last.existed?.contains(where: { $0.same(active) }) == false {
            try judgeFollowed(active, pid: pid, bound: bound, request: request)
            request.thisInput?.existed = last.existed
            request.followed = active
            return
        }
        // Someone may be looking at the other window. In a background app nobody is.
        if gateSelectionForeground()?.pid == pid_t(pid), ["pressKey", "typeText"].contains(request.operation) {
            request.lentWindow = appWindows(pid, kAXMainWindowAttribute, request: request)?.first.map { ($0, bound, request.personPauseCount) }
        }
        for step in [SelectStep.main, .raise] {
            try request.admitInput()
            do { _ = try DriverGate.post(.selectWindow(step), request.requireGateTicket()) }
            catch let fault as DriverFault where fault.code == "ACTION_UNCONFIRMED" && !fault.unhealthy { continue }
            if isAhead(bound, kAXFocusedWindowAttribute, request: request) { return }
        }
    }
    // The parent has judged the window Claude named. A key or text goes out only once its payment and password rules have judged
    // the window it really goes to. A Command shortcut with one plain character costs no read.
    private func judgeFollowed(_ window: DriverNode, pid: Int, bound: DriverBoundWindow, request: DriverRequest) throws {
        let key = ((request.params["args"] as? [Any])?.first as? String)?.lowercased() ?? ""
        let shortcut = key.range(of: #"^((shift|alt|option)\+)*(super|cmd|command|meta)\+((shift|alt|option)\+)*[^\s+]$"#, options: .regularExpression) != nil
        guard request.operation == "typeText" || request.operation == "pressKey" && !shortcut else { return }
        let changed = DriverFault("TARGET_CHANGED", "TARGET_CHANGED step=keyboard-window", site: .treeFollowedWindowChanged)
        let until = ProcessInfo.processInfo.systemUptime + 1
        repeat {
            for row in inventory.state()["windows"] as? [DriverObject] ?? [] where driverInteger(row["pid"]) == pid {
                let binding: DriverObject = ["windowId": row["windowId"] ?? "", "processStart": row["processStart"] ?? ""]
                do {
                    let there = try boundWindow(binding, request: request, known: row)
                    guard isAhead(there, kAXMainWindowAttribute, request: request) else { continue }
                    request.personObservation = try readTree(binding, request: request, known: there)
                } catch let fault as DriverFault where !fault.unhealthy && ["IDENTITY_CHANGED", "IDENTITY_UNVERIFIED", "WINDOW_NOT_FOUND", "AX_UNAVAILABLE", "STALE_ELEMENT"].contains(fault.code) { continue }
                request.personObservation?["window"] = bound.window // The call stays the named window's.
                defer { request.personObservation = nil }
                try request.checkParentAdmission()
                guard appWindows(pid, kAXMainWindowAttribute, request: request)?.first?.same(window) == true else { throw changed }
                return
            }
            // A new window is the app's main one before it is listed or has its size (TextEdit: five sizes in 127 ms). Look again.
            try request.pause(0.025)
        } while ProcessInfo.processInfo.systemUptime < until && appWindows(pid, kAXMainWindowAttribute, request: request)?.first?.same(window) == true
        throw changed
    }
    // What sleight did to the app last: an input through this window, the windows there were just before it, and when
    // it began, so that a touch during it counts too. An input that sent nothing isn't one. Opening, selecting or acquiring a window of that app forgets it.
    func rememberInput(_ request: DriverRequest) {
        guard let id = request.params["windowId"] as? String, let bound = maps[id]?.actionWindow, let pid = driverInteger(bound.window["pid"]) else { return }
        request.priorInput = lastInputs[pid]
        request.thisInput = DriverLastInput(window: id, pid: pid, app: bound.window["bundleId"] as? String, existed: appWindows(pid, kAXWindowsAttribute, request: request))
    }
    func inputSent(_ request: DriverRequest, _ result: DriverObject) {
        request.aimAgain = nil
        if result["delivery"] as? String != "not-sent" { popupPress = nil }
        if result["safariPopupPressed"] as? Bool == true, result["delivery"] as? String == "sent-unverified",
           let window = result["window"] as? DriverObject, let pid = driverInteger(window["pid"]),
           let start = window["processStart"] as? String, let id = window["windowId"] as? String {
            popupPress = (pid, start, id, person.inputSequence(), nil)
        }
        if result["delivery"] as? String == "not-sent" { request.thisInput = nil } else { request.thisInput?.sent = true }
    }
    // The person's window comes back, unless they have touched the app or picked another one by now. The keys may still wait
    // in the app's own queue, and a switch too early would send the last of them to that window. A failure changes nothing.
    func returnLentWindow(_ request: DriverRequest) {
        request.aimAgain = nil
        if request.inputAdmitted, let input = request.thisInput { lastInputs[input.pid] = input }
        guard let (window, bound, pauses) = request.lentWindow else { return }
        request.lentWindow = nil
        Thread.sleep(forTimeInterval: 0.1)
        // A touch from here on ends the return. It must not wait for quiet and then switch.
        request.personUnitRetry = { throw DriverPersonWatch.historyRefusal() }
        guard request.personPauseCount == pauses, (try? request.personWatch?.checkPostLatch()) != nil,
              isAhead(bound, kAXFocusedWindowAttribute, request: request), isAhead(bound, kAXMainWindowAttribute, request: request) else { return }
        // No admission of its own: it only gives the person's window back, and the pauses and the latch were checked just now.
        _ = try? DriverGate.post(.ax(window, .setMain), request.requireGateTicket())
    }
    // Ruling on G19.4 (before the first post and after the last): every window of the app other than the bound one, with
    // no count cap, inside a time budget. True while one is a dialog, alert, system dialog or modal window by appModals'
    // rules (driverModalWindow), or when the list doesn't hold the bound window exactly once, a read fails, a window
    // belongs to another process or the budget runs out.
    // D7a: "A verb refuses before input whenever the target app has one up."
    // D7b: "a sheet counts only when it is on the verb's target window (a document-modal sheet does not block other windows)."
    // D7c: "when the driver cannot list the target app's windows, the D7a check stays fail-closed (open, fill and choose refuse)."
    enum AddressListProof {
        case completion(Int), favorites(Int)
    }
    // A D30 retry carries the exact receiver of the gate's verified refocus
    // click. Its authority is consumed by admission, before the first census.
    struct EmailRefocusProof {
        let receiver: DriverNode
        let root: DriverNode
        let readID: Int
        let sequence: UInt64
    }
    enum ExtraWindowProof {
        case address(AddressListProof)
        case email(EmailRefocusProof)
        case editing
    }

    enum TextMoveWindowStep { case insert, cut, rollback }

    // D38. The census entry owns the recorded toolbar's completion table.
    // "open() may press Return when that list is the only extra surface. The proof is the list's role, its owner pid
    // and its position under the address field. Any other window, sheet or popover still stops."
    // D42: "open() may proceed while the only extra surface is Safari's address dropdown in favorites mode,
    // with D38's proof (same pid, scroll area under the focused address field). Every other window, sheet or dialog still stops."
    private func safariAddressCompletion(_ node: DriverNode, bound: DriverBoundWindow, pid: Int, proof: AddressListProof,
                                         request: DriverRequest, before deadline: Double? = nil) throws -> Bool {
        let readID: Int
        switch proof { case let .completion(id), let .favorites(id): readID = id }
        guard (bound.window["bundleId"] as? String)?.lowercased() == "com.apple.safari",
              let id = bound.window["windowId"] as? String, let processStart = bound.window["processStart"] as? String,
              let map = maps[id], map.id == readID, map.processStart == processStart,
              !map.truncated, map.subtreesComplete, !map.seeded, map.root.same(bound.root),
              node.pid() == pid_t(pid),
              !map.elements.values.contains(where: {
                  ["AXSheet", "AXDialog", "AXAlert", "AXPopover"].contains($0.role) || ["AXDialog", "AXSystemDialog"].contains($0.subrole)
              }),
              try probeSheetsClear(bound, pid: pid, request: request, before: deadline),
              let field = DriverAddressRecording.addressField(map, bundle: "com.apple.safari"),
              field.role == "AXTextField", field.focused, field.node.pid() == pid_t(pid),
              try sheetAccess(pid, request: request, root: bound.root).sheets(bound.root).isEmpty else { return false }
        let tables = map.elements.values.filter { $0.role == "AXTable" && $0.identifier == "CompletionListTableView" }
        guard let group = field.parent, map.elements.values.contains(where: {
            $0.node.same(node) && $0.role == "AXScrollArea" && $0.parent?.same(group) == true
        }) else { return false }
        let owned: [DriverNode]
        switch proof {
        case .completion:
            guard tables.count == 1, let table = tables.first, table.node.pid() == pid_t(pid),
                  table.parent?.same(node) == true else { return false }
            owned = [table.node]
        case .favorites:
            guard tables.isEmpty else { return false }
            let rows = map.elements.values.filter { $0.parent?.same(node) == true }
            let lists = rows.filter { $0.role == "AXList" && $0.identifier == "StartPageCollectionView" }
            guard lists.count == 1, lists[0].node.pid() == pid_t(pid), rows.allSatisfy({
                $0.role == "AXScrollBar" || $0.node.same(lists[0].node)
            }) else { return false }
            owned = rows.map(\.node)
        }
        let frameKeys = [kAXPositionAttribute, kAXSizeAttribute]
        let list = try node.attributes(frameKeys + [kAXChildrenAttribute], request: request, strict: true, before: deadline)
        let address = try field.node.attributes(frameKeys + [kAXRoleAttribute, kAXSubroleAttribute, kAXIdentifierAttribute,
            kAXFocusedAttribute, kAXEnabledAttribute], request: request, strict: true, before: deadline)
        guard let children = list[kAXChildrenAttribute] as? [Any], children.count == owned.count,
              owned.allSatisfy({ node in
                  children.filter { CFEqual($0 as CFTypeRef, DriverBrowserKeys.reference(node)) }.count == 1
              }),
              address[kAXRoleAttribute] as? String == "AXTextField", address[kAXSubroleAttribute] == nil,
              address[kAXIdentifierAttribute] as? String == "WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD",
              driverBoolean(address[kAXFocusedAttribute]) == true, driverBoolean(address[kAXEnabledAttribute]) != false
        else { return false }
        let listFrame = try node.frame(request, cached: list), fieldFrame = try field.node.frame(request, cached: address)
        return driverSurfaceUnder(listFrame, field: fieldFrame)
    }

    private func provesExtraWindow(_ node: DriverNode, attrs: DriverObject, bound: DriverBoundWindow, pid: Int,
                                   proof: ExtraWindowProof, request: DriverRequest, before deadline: Double) throws -> Bool {
        guard attrs[kAXRoleAttribute] as? String == "AXScrollArea", attrs[kAXSubroleAttribute] == nil,
              attrs["AXModal"] == nil, node.pid() == pid_t(pid) else { return false }
        switch proof {
        case .editing:
            return try safariEditingCompletion(node, bound: bound, pid: pid, request: request, before: deadline)
        case let .address(list):
            return try safariAddressCompletion(node, bound: bound, pid: pid, proof: list, request: request, before: deadline)
        case let .email(refocus):
            return try safariEmailAutoFill(node, bound: bound, pid: pid, proof: refocus, request: request, before: deadline)
        }
    }

    // D38's field and table are siblings through the toolbar group. A live
    // child check also covers a list that appeared after typing began.
    private func safariEditingCompletion(_ node: DriverNode, bound: DriverBoundWindow, pid: Int,
                                         request: DriverRequest, before deadline: Double) throws -> Bool {
        guard bound.window["bundleId"] as? String == "com.apple.Safari", request.ownSheet == nil, !request.secureInputActive(for: Int32(exactly: pid)),
              request.params["openStep"] == nil, request.params["openLocation"] == nil,
              let args = request.params["args"] as? [Any], let read = driverInteger(request.params["readId"]),
              let id = bound.window["windowId"] as? String, let map = maps[id],
              map.id == read || (map.id > read && request.inputTicketPosted()),
              map.processStart == bound.window["processStart"] as? String, map.root.same(bound.root),
              !map.truncated, map.subtreesComplete, !map.seeded,
              !map.elements.values.contains(where: {
                  ["AXSheet", "AXDialog", "AXAlert", "AXPopover"].contains($0.role) ||
                  ["AXDialog", "AXSystemDialog"].contains($0.subrole)
              }),
              let field = DriverAddressRecording.addressField(map, bundle: "com.apple.safari"),
              field.focused, field.role == "AXTextField", field.subrole.isEmpty, let group = field.parent,
              map.elements.values.filter({ $0.focused }).count == 1 else { return false }
        switch request.operation {
        case "typeText":
            guard args.count == 1, let text = args[0] as? String, !text.isEmpty,
                  !text.contains(where: { $0.isNewline }) else { return false }
        case "setValue":
            guard args.count == 2, driverInteger(args[0]) == field.number, let value = args[1] as? String,
                  !value.contains(where: { $0.isNewline }) else { return false }
        case "pressKey":
            let key = try DriverKeyboard.parse("pressKey", args)
            guard key.keys.isEmpty && ["Return", "Escape", "BackSpace", "Delete"].contains(key.key ?? "") ||
                  key.keys == ["meta"] && key.key == "a" else { return false }
        default: return false
        }

        guard let path = try DriverGatePlacement.ancestry(field.node, root: bound.root, pid: pid_t(pid), retained: map,
                                                          protectionOnly: false, request: request, before: deadline),
              path.map(\.role) == ["AXTextField", "AXGroup", "AXToolbar", "AXWindow"],
              path[1].node.same(group), path.allSatisfy({ $0.node.pid() == pid_t(pid) && !$0.secure &&
                  !$0.matches(.dialog) && !$0.matches(.sheet) && !$0.matches(.popover) && !$0.matches(.alert) }) else { return false }
        let children = try group.attributes([kAXChildrenAttribute], request: request, strict: true, before: deadline)
        guard let raw = children[kAXChildrenAttribute] as? [Any], raw.count <= 4 else { return false }
        let (siblings, cut) = try group.children(request, limit: 4, cached: raw)
        guard !cut, siblings.count == raw.count, siblings.filter({ $0.same(field.node) }).count == 1,
              siblings.filter({ $0.same(node) }).count == 1 else { return false }
        let keys = [kAXRoleAttribute, kAXSubroleAttribute, kAXIdentifierAttribute, "AXModal"]
        var chrome = Set<String>()
        for sibling in siblings where !sibling.same(field.node) && !sibling.same(node) {
            guard sibling.pid() == pid_t(pid) else { return false }
            let item = try sibling.attributes(keys, request: request, strict: true, before: deadline)
            guard let role = item[kAXRoleAttribute] as? String, let id = item[kAXIdentifierAttribute] as? String,
                  item[kAXSubroleAttribute] == nil, item["AXModal"] == nil, chrome.insert(role).inserted,
                  role == "AXImage" && id.hasPrefix("UnifiedFieldIcon?") || role == "AXButton" && id == "ReloadButton"
            else { return false }
        }

        let frame = [kAXPositionAttribute, kAXSizeAttribute]
        let status = DriverAXStatusSample()
        let list = try node.attributes(frame + [kAXRoleAttribute, kAXSubroleAttribute, "AXModal", "AXSheets", kAXChildrenAttribute],
                                       request: request, strict: true, sample: status, before: deadline)
        guard list[kAXRoleAttribute] as? String == "AXScrollArea", list[kAXSubroleAttribute] == nil, list["AXModal"] == nil,
              let sheets = AXError(rawValue: status["AXSheets"]), driverSheetsReadClear(sheets, list["AXSheets"].map { $0 as CFTypeRef }),
              let items = list[kAXChildrenAttribute] as? [Any], items.count == 1,
              let table = try node.children(request, limit: 1, cached: items).0.first, table.pid() == pid_t(pid) else { return false }
        let tables = map.elements.values.filter { $0.identifier == "CompletionListTableView" }
        if tables.isEmpty {
            guard request.operation == "typeText", request.inputTicketPosted() else { return false }
        } else {
            guard tables.count == 1, tables[0].role == "AXTable", tables[0].node.same(table),
                  tables[0].parent?.same(node) == true, map.elements.values.contains(where: {
                      $0.node.same(node) && $0.role == "AXScrollArea" && $0.parent?.same(group) == true
                  }) else { return false }
        }
        let content = try table.attributes(keys, request: request, strict: true, before: deadline)
        guard content[kAXRoleAttribute] as? String == "AXTable", content[kAXSubroleAttribute] == nil,
              content["AXModal"] == nil, content[kAXIdentifierAttribute] as? String == "CompletionListTableView" else { return false }
        let address = try field.node.attributes(keys + frame + [kAXFocusedAttribute, kAXEnabledAttribute],
                                                request: request, strict: true, before: deadline)
        guard address[kAXRoleAttribute] as? String == "AXTextField", address[kAXSubroleAttribute] == nil,
              address["AXModal"] == nil, address[kAXIdentifierAttribute] as? String == "WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD",
              driverBoolean(address[kAXFocusedAttribute]) == true, driverBoolean(address[kAXEnabledAttribute]) == true,
              try driverSurfaceUnder(node.frame(request, cached: list), field: field.node.frame(request, cached: address)),
              try probeSheetsClear(bound, pid: pid, request: request, before: deadline),
              try probeFocusedIsBound(bound, pid: pid, request: request, before: deadline) else { return false }
        return ProcessInfo.processInfo.systemUptime < deadline
    }

    // D52: "after D30's refocus click into a Safari field, Safari's email AutoFill suggestion list may pass with the
    // same kind of proof D42 gives the address dropdown (same process, scroll area, positioned under the focused
    // field). Any other window, sheet or dialog still stops."
    // D65: "D52's proof is a field labelled email, Glide's own refocus click into it and the recorded list shape
    // under it. Glide never reads or acts on the list's rows."
    private func safariEmailAutoFill(_ node: DriverNode, bound: DriverBoundWindow, pid: Int, proof: EmailRefocusProof,
                                     request: DriverRequest, before deadline: Double) throws -> Bool {
        guard ["setValue", "appModals"].contains(request.operation), proof.root.same(bound.root),
              (bound.window["bundleId"] as? String)?.lowercased() == "com.apple.safari",
              let id = bound.window["windowId"] as? String, let start = bound.window["processStart"] as? String,
              let map = maps[id], map.id == proof.readID, map.processStart == start, map.root.same(bound.root),
              !map.truncated, map.subtreesComplete, !map.seeded,
              !map.elements.values.contains(where: {
                  ["AXSheet", "AXDialog", "AXAlert", "AXPopover"].contains($0.role) ||
                  ["AXDialog", "AXSystemDialog"].contains($0.subrole) || $0.identifier == "CompletionListTableView"
              }) else { return false }
        let focused = DriverBrowserKeys.flagRows(map).filter(\.focused)
        guard focused.count == 1, let field = focused.first, field.node.same(proof.receiver), field.node.pid() == pid_t(pid),
              field.role == "AXTextField", field.subrole.isEmpty, !field.secure,
              field.label.range(of: #"\be-?mail\b"#, options: [.regularExpression, .caseInsensitive]) != nil,
              driverElementUnderWebArea(field, map: map),
              try field.node.belongs(to: bound.root, pid: pid, request: request, before: deadline),
              try safariEmailListShape(node, pid: pid, request: request, before: deadline) else { return false }

        let roots = try probeWindows(bound, pid: pid, request: request, before: deadline)
        guard roots.count == 2, roots.filter({ $0.same(bound.root) }).count == 1, roots.contains(where: { $0.same(node) }),
              try probeSheetsClear(bound, pid: pid, request: request, before: deadline) else { return false }
        let frame = [kAXPositionAttribute, kAXSizeAttribute]
        let sheetStatus = DriverAXStatusSample()
        let list = try node.attributes(frame + [kAXRoleAttribute, kAXSubroleAttribute, "AXModal", "AXSheets"], request: request,
                                       strict: true, sample: sheetStatus, before: deadline)
        let target = try field.node.attributes(frame + [kAXRoleAttribute, kAXSubroleAttribute, kAXFocusedAttribute, kAXEnabledAttribute],
                                                request: request, strict: true, before: deadline)
        guard let sheets = AXError(rawValue: sheetStatus["AXSheets"]), driverSheetsReadClear(sheets, list["AXSheets"].map { $0 as CFTypeRef }),
              list[kAXRoleAttribute] as? String == "AXScrollArea", list[kAXSubroleAttribute] == nil, list["AXModal"] == nil,
              target[kAXRoleAttribute] as? String == "AXTextField", target[kAXSubroleAttribute] == nil,
              driverBoolean(target[kAXFocusedAttribute]) == true, driverBoolean(target[kAXEnabledAttribute]) != false else { return false }
        let surface = try node.frame(request, cached: list), fieldFrame = try field.node.frame(request, cached: target)
        return driverSurfaceUnder(surface, field: fieldFrame) &&
            person.inputSequence() == proof.sequence && ProcessInfo.processInfo.systemUptime < deadline
    }

    // Compare structural AX metadata only. The suggestion text, values and
    // selectors never enter a read map or leave the helper.
    private func safariEmailListShape(_ list: DriverNode, pid: Int, request: DriverRequest, before deadline: Double) throws -> Bool {
        let keys = [kAXRoleAttribute, kAXSubroleAttribute, kAXIdentifierAttribute, kAXChildrenAttribute, "AXModal"]
        func read(_ node: DriverNode) throws -> DriverObject? {
            guard node.pid() == pid_t(pid) else { return nil }
            let attrs = try node.attributes(keys, request: request, strict: true, before: deadline)
            return attrs["AXModal"] == nil ? attrs : nil
        }
        func children(_ node: DriverNode, _ attrs: DriverObject, limit: Int) throws -> [DriverNode]? {
            guard let value = attrs[kAXChildrenAttribute] else { return [] }
            guard let raw = value as? [Any], raw.count <= limit else { return nil }
            let (nodes, more) = try node.children(request, limit: limit, cached: raw)
            return !more && nodes.count == raw.count ? nodes : nil
        }
        guard let surface = try read(list), let tables = try children(list, surface, limit: 1), tables.count == 1,
              let table = tables.first, let attrs = try read(table),
              attrs[kAXRoleAttribute] as? String == "AXTable", attrs[kAXSubroleAttribute] == nil,
              attrs[kAXIdentifierAttribute] as? String == "CompletionListTableView",
              let rows = try children(table, attrs, limit: 24) else { return false }
        var columns = 0, suggestions = 0
        for row in rows {
            guard let facts = try read(row), let cells = try children(row, facts, limit: 1) else { return false }
            if facts[kAXRoleAttribute] as? String == "AXColumn", facts[kAXSubroleAttribute] == nil, cells.isEmpty {
                columns += 1; continue
            }
            guard facts[kAXRoleAttribute] as? String == "AXRow", facts[kAXSubroleAttribute] as? String == "AXTableRow",
                  cells.count == 1, let cell = cells.first, let slot = try read(cell),
                  slot[kAXRoleAttribute] as? String == "AXCell", slot[kAXSubroleAttribute] == nil,
                  let leaves = try children(cell, slot, limit: 4) else { return false }
            for leaf in leaves {
                guard let item = try read(leaf), let role = item[kAXRoleAttribute] as? String,
                      ["AXStaticText", "AXImage"].contains(role), item[kAXSubroleAttribute] == nil,
                      try children(leaf, item, limit: 0)?.isEmpty == true else { return false }
                if role == "AXStaticText" { suggestions += 1 }
            }
        }
        return columns <= 1 && suggestions > 0
    }
}
private func driverSurfaceUnder(_ surface: CGRect, field: CGRect) -> Bool {
    let gap = surface.minY - field.maxY
    return !surface.isEmpty && !field.isEmpty && gap >= 0 && gap <= 16 &&
        surface.minX <= field.minX && surface.maxX >= field.maxX
}

private func driverElementUnderWebArea(_ element: DriverElement, map: DriverReadMap) -> Bool {
    var current = element, foundWebArea = false
    for _ in 0..<64 {
        if current.node.same(map.root) { return foundWebArea }
        if ["AXToolbar", "AXPopover", "AXMenu", "AXMenuBar", "AXSheet", "AXDialog", "AXAlert", "AXTabGroup"].contains(current.role) ||
            ["AXDialog", "AXSystemDialog"].contains(current.subrole) { return false }
        if current.role == "AXWebArea" { foundWebArea = true }
        guard let parent = current.parent,
              let next = map.elements.values.first(where: { $0.node.same(parent) && $0.depth < current.depth }) else { return false }
        current = next
    }
    return false
}

private func driverAppDialogWindow(_ node: DriverNode, attrs: DriverObject, role: String, subrole: String,
                                   marked: Bool?, request: DriverRequest) -> String {
    // Keep this code vocabulary in sync with repl/focus-steps.mjs. AX providers can return arbitrary strings.
    let roles = ["AXWindow", "AXDialog", "AXAlert", "AXScrollArea", "AXDrawer", "AXPopover", "AXApplication", "AXGroup", "AXUnknown", "AXTextField", "AXTextArea"]
    let subroles = ["AXStandardWindow", "AXFloatingWindow", "AXSystemFloatingWindow", "AXDialog", "AXSystemDialog", "AXUnknown"]
    let roleCode = roles.contains(role) ? role : "other"
    let subroleCode = subroles.contains(subrole) ? subrole :
        (attrs[kAXSubroleAttribute] == nil || attrs[kAXSubroleAttribute] as? String == "" ? "none" : "other")
    let modalCode = marked.map { $0 ? "modal-true" : "modal-false" } ??
        (attrs["AXModal"] == nil ? "modal-missing" : "modal-unknown")
    // Read only the first blocker. A title failure is diagnostic and cannot change the refusal.
    let titleCode: String
    if let titleAttrs = try? node.attributes([kAXTitleAttribute], request: request, strict: true) {
        if let title = titleAttrs[kAXTitleAttribute] as? String { titleCode = title.isEmpty ? "untitled" : "titled" }
        else { titleCode = titleAttrs[kAXTitleAttribute] == nil ? "untitled" : "title-unknown" }
    } else { titleCode = "title-unknown" }
    return "\(roleCode)/\(subroleCode)/\(modalCode)/\(titleCode)"
}

private func closureCGSample(window: Int?, before deadline: Double, request: DriverRequest,
                             fixture: DriverObject?, index: inout Int, options: CGWindowListOption) throws -> [AppWindow] {
    while true {
        let rows: [DriverObject]
        if let fixture {
            if let samples = fixture["closureCGSamples"] as? [[DriverObject]], !samples.isEmpty {
                rows = samples[min(index, samples.count - 1)]
                index += 1
            } else {
                guard let sample = fixture["closureCGWindows"] as? [DriverObject] else { throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable23) }
                rows = sample
            }
        } else {
            guard let list = DriverInventory.windowList(options) else { throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable24) }
            rows = list
        }
        guard let sample = DriverInventory.appWindows(includeOffScreen: true, rows: rows, limit: 10000),
              ProcessInfo.processInfo.systemUptime < deadline else { throw DriverFault("AX_UNAVAILABLE", site: .treeAxUnavailable25) }
        // A closing window can remain visible during its animation.
        guard let window, sample.contains(where: { $0.includes(window) && $0.onScreen }),
              ProcessInfo.processInfo.systemUptime + 0.05 < deadline else { return sample }
        Thread.sleep(forTimeInterval: 0.05)
        try request.check()
    }
}

private func boundWindowAbsent(_ window: Int?, all: [AppWindow], owned: [AppWindow]) -> Bool {
    guard let window, !all.contains(where: { $0.includes(window) }) else { return false }
    // Missing visibility means offscreen only on a complete row. An unreadable value proves nothing.
    return owned.allSatisfy {
        !$0.onScreen && $0.rawOnScreen == false &&
            ($0.row[kCGWindowIsOnscreen as String] != nil || ($0.id != nil && $0.layer != nil))
    }
}

func driverFileNameAttributes(_ role: String) -> [String] {
    ["AXRow", "AXTextField"].contains(role) ? ["AXFilename"] : []
}

private let driverFileNameListRoles: Set<String> = ["AXOutline", "AXList", "AXTable"]

private func driverFileNameRow(_ parent: DriverElement?, printed: [DriverSettleNodeKey: DriverElement]) -> Int? {
    var ancestor = parent
    while let node = ancestor {
        if node.role == "AXRow" { return node.number }
        if ["AXWindow", "AXSheet", "AXDialog", "AXPopover", "AXMenu"].contains(node.role) { break }
        ancestor = node.parent.flatMap { printed[DriverSettleNodeKey(node: $0)] }
    }
    return nil
}

private func driverBackingNames(_ attrs: DriverObject) -> [String] {
    [kAXURLAttribute, "AXFilename"].compactMap { DriverSemantic.backingName(attrs[$0], attribute: $0) }
}

private func driverFileNameState(_ attrs: DriverObject, parent: DriverElement?,
                                 printed: [DriverSettleNodeKey: DriverElement], rowBacking: [Int: [String]]) -> (state: String, row: Int)? {
    guard let value = attrs[kAXValueAttribute] as? String,
          let row = driverFileNameRow(parent, printed: printed), let backing = rowBacking[row] else { return nil }
    let names = driverBackingNames(attrs) + backing
    guard !names.isEmpty else { return nil }
    let state = names.allSatisfy { $0.utf16.elementsEqual(value.utf16) } ? "file name" : "file name uncommitted"
    return (state, row)
}

private func driverPrintedURL(_ attrs: DriverObject, number: Int, parent: DriverElement?,
                              printed: [DriverSettleNodeKey: DriverElement], rowBacking: [Int: [String]]) -> Any? {
    if let url = attrs[kAXURLAttribute] { return url }
    let document = attrs[kAXDocumentAttribute]
    guard DriverSemantic.backingName(document, attribute: kAXURLAttribute) != nil else { return document }
    if rowBacking[number] != nil || driverFileNameRow(parent, printed: printed).map({ rowBacking[$0] != nil }) == true {
        // The row verb treats a printed file URL as preflight evidence. AXDocument does not identify the item.
        return nil
    }
    return document
}

// The verdict has already been decided. Only fixed categories can leave this observation of its first match.
private func driverModalObservation(_ role: String, _ subrole: String, _ marked: Bool?) -> DriverObject {
    let roles = ["AXWindow", "AXDialog", "AXAlert", "AXPopover", "AXMenu", "AXList", "AXTextField", "AXGroup"]
    let subroles = ["AXStandardWindow", "AXFloatingWindow", "AXSystemFloatingWindow", "AXDialog", "AXSystemDialog"]
    let reason: String
    if subrole == "AXDialog" || subrole == "AXSystemDialog" { reason = "dialog-subrole" }
    else if role == "AXDialog" { reason = "dialog-role" }
    else if role == "AXAlert" { reason = "alert-role" }
    else if marked == true { reason = "ax-modal" }
    else if role == "AXWindow" { reason = "unknown-window-subrole" }
    else { reason = "other-role" }
    return ["reason": reason, "role": roles.contains(role) || role.range(of: "^AX[A-Za-z]{1,40}$", options: .regularExpression) != nil ? role : "other",
            "subrole": subrole.isEmpty ? "absent" : subroles.contains(subrole) ? subrole : "other",
            "axModal": marked as Any? ?? NSNull()]
}


private extension DriverCore {
    func identifyWindow(_ metadata: DriverObject, request: DriverRequest, retained: DriverNode?, clickSample: DriverClickIdentitySample? = nil) throws -> DriverBoundWindow {
        let census = DriverRecord.shared.windowCensus(metadata, request: request, fixture: inventory.fixture) {
            retained ?? (metadata["windowId"] as? String).flatMap { maps[$0]?.root }
        }
        defer { DriverRecord.shared.recordWindowCensus(census) }
        if inventory.fixture != nil { clickSample?.windows.fixture(kAXWindowsAttribute, value: inventory.fixture?["axWindows"]) }; do { return try identifyWindowGuard(metadata, request: request, census: census, clickSample: clickSample) }
        catch let fault as DriverFault {
            census?.site = fault.diagnosticSite
            throw fault
        }
    }
}


final class DriverCompletedClick {
    let bound: DriverBoundWindow
    let count: Int
    let last: Double
    let personSequence: UInt64
    var resampled = false

    init(bound: DriverBoundWindow, count: Int, last: Double, personSequence: UInt64) {
        self.bound = bound
        self.count = count
        self.last = last
        self.personSequence = personSequence
    }

    func matches(_ window: DriverObject) -> Bool {
        let prior = bound.window
        guard let bounds = driverRect(window["bounds"]), let original = driverRect(prior["bounds"]) else { return false }
        return ["windowId", "processStart", "bundleId"].allSatisfy { window[$0] as? String == prior[$0] as? String } &&
            driverInteger(window["pid"]) == driverInteger(prior["pid"]) && driverSameBounds(bounds, original) &&
            driverBoolean(window["onScreen"]) == true && driverBoolean(window["hidden"]) == false
    }
}

private final class DriverClickIdentitySample {
    let retained: DriverNode
    private(set) var windows = DriverAXStatusSample()
    let metadata = DriverAXStatusSample()
    private(set) var nodes: [DriverNode] = []
    var eligible = 0
    var titleMismatch = false

    init(retained: DriverNode) { self.retained = retained }

    func setWindows(_ nodes: [DriverNode], status: DriverAXStatusSample?) {
        self.nodes = nodes
        if let status { windows = status }
    }

    var windowsRead: Bool { windows.batch == 0 && windows[kAXWindowsAttribute] == 0 }

    func failedFallback(_ node: DriverNode, owner: pid_t?, pid: Int, bounds: Bool?, cgTitle: String,
                        attributes: DriverObject, status: DriverAXStatusSample?) {
        guard windowsRead, nodes.count == 1, owner == pid_t(pid), bounds == true, node.same(retained), !cgTitle.isEmpty,
              let status, status.batch == 0, status[kAXTitleAttribute] == 0,
              attributes[kAXTitleAttribute] is String, optionalMissing(status["AXWindowNumber"]),
              status[kAXDocumentAttribute] == 0 && (attributes[kAXDocumentAttribute] is String || attributes[kAXDocumentAttribute] is URL) ||
                optionalMissing(status[kAXDocumentAttribute]) else { return }
        titleMismatch = true
    }

    private func optionalMissing(_ status: Int32) -> Bool {
        status == AXError.noValue.rawValue || status == AXError.attributeUnsupported.rawValue
    }
}

private extension DriverCore {
    func identifyForClickObservation(_ metadata: DriverObject, params: DriverObject, request: DriverRequest,
                                     retained: DriverNode?) throws -> DriverBoundWindow {
        guard request.observingCompletedClick, let click = request.completedClick, !click.resampled,
              click.matches(metadata), let receipt = request.browserPostReceipt,
              receipt.count == click.count, receipt.last == click.last,
              request.inputRelease?.confirmed == true, request.inputRelease?.unitActive == false,
              !request.focusBeliefActive else {
            return try identifyWindow(metadata, request: request, retained: retained)
        }
        let sample = DriverClickIdentitySample(retained: click.bound.root)
        do {
            return try identifyWindow(metadata, request: request, retained: click.bound.root, clickSample: sample)
        } catch let fault as DriverFault where fault.code == "IDENTITY_UNVERIFIED" && !fault.unhealthy &&
            (fault.disposition["windowBinding"] as? DriverObject)?["step"] as? String == "candidates" &&
            sample.eligible == 0 && sample.titleMismatch {
            click.resampled = true
            return try resampleClickIdentity(click, params: params, request: request, original: fault)
        }
    }

    func resampleClickIdentity(_ click: DriverCompletedClick, params: DriverObject, request: DriverRequest,
                               original: DriverFault) throws -> DriverBoundWindow {
        let start = click.last + 0.050, previousDeadline = request.walkDeadline
        let end = min(click.last + 0.100, request.deadline, previousDeadline ?? request.deadline)
        func checkObservation() throws {
            try request.check()
            if request.inputRelease?.revoked == true { throw DriverFault("USER_STOPPED", site: .treeUserStopped) }
            try request.inputRelease?.checkPersonInterrupt()
            if request.inputRelease?.isYielding == true || person.inputSequence() != click.personSequence {
                throw DriverFault("PERSON_TOOK_OVER", site: .treePersonTookOver)
            }
            try request.personWatch?.checkPostLatch()
            try session.checkBeforeDesktop(allowLocked: request.allowLocked)
        }
        try checkObservation()
        let now = clickIdentityClock(click.last)
        guard now < end, start < end else { throw original }
        if now < start { Thread.sleep(forTimeInterval: start - now) }
        try checkObservation()
        let began = clickIdentityClock(click.last)
        guard began >= start, began < end else { throw original }
        let previousCache = request.axCache, previousResponder = request.keyboardResponderCache
        request.walkDeadline = end
        request.axCache = nil
        request.keyboardResponderCache = nil
        var admitted = false, finished: Double?
        defer {
            request.walkDeadline = previousDeadline
            request.axCache = previousCache
            request.keyboardResponderCache = previousResponder
            if DriverRecord.shared.enabled {
                driverInputDiagnostic(["event": "click-identity-resample", "version": 1, "call": request.id,
                    "startMs": (began - click.last) * 1000, "finishMs": ((finished ?? clickIdentityClock(click.last)) - click.last) * 1000,
                    "posts": click.count, "resamplePosts": (request.browserPostReceipt?.count ?? click.count) - click.count,
                    "admitted": admitted ? 1 : 0])
            }
        }
        let sample = DriverClickIdentitySample(retained: click.bound.root)
        let recovered: DriverBoundWindow?
        do {
            let fresh = try inventory.bound(params) // GID4 fresh CG inventory
            if click.matches(fresh) {
                let bound = try identifyWindow(fresh, request: request, retained: click.bound.root, clickSample: sample)
                recovered = try acceptClickIdentity(bound, click: click, sample: sample, params: params, request: request) ? bound : nil
            } else { recovered = nil }
        } catch is DriverFault { recovered = nil }
        try checkObservation()
        let observedUntil = clickIdentityClock(click.last)
        finished = observedUntil
        guard let recovered, observedUntil <= end, request.browserPostReceipt?.count == click.count else { throw original }
        admitted = true
        return recovered
    }

    func acceptClickIdentity(_ bound: DriverBoundWindow, click: DriverCompletedClick, sample: DriverClickIdentitySample,
                             params: DriverObject, request: DriverRequest) throws -> Bool {
        guard sample.windowsRead, sample.eligible == 1, bound.root.same(click.bound.root),
              click.matches(bound.window), bound.window["identityCorroboration"] as? String != "pid-bounds",
              let pid = driverInteger(bound.window["pid"]) else { return false }
        let attrs = try bound.root.attributes([kAXRoleAttribute, kAXSubroleAttribute, "AXModal"], request: request, strict: true)
        guard attrs[kAXRoleAttribute] as? String == kAXWindowRole, attrs[kAXSubroleAttribute] as? String == "AXStandardWindow",
              attrs["AXModal"] == nil || driverBoolean(attrs["AXModal"]) == false else { return false }
        guard try sheetAccess(pid, request: request, root: bound.root).sheets(bound.root).isEmpty else { return false }
        return try appModals(params, request: request, sampled: (bound, sample.nodes))["modal"] is NSNull
    }
}

private func clickIdentityClock(_ post: Double) -> Double { ProcessInfo.processInfo.systemUptime }

func driverFieldLabelAttributes(_ role: String) -> [String] {
    ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"].contains(role) ? [kAXTitleUIElementAttribute] : []
}

extension DriverNode {
    // A linked name is independent of the field's own Title and Description.
    func associatedFieldLabel(_ element: Any?, root: DriverNode, request: DriverRequest) throws -> String {
        guard let linked = element else { return "" }

        let label: DriverNode
        if fake != nil, let row = linked as? DriverObject {
            label = DriverNode(fake: row, path: path + "/title")
        } else if CFGetTypeID(linked as CFTypeRef) == AXUIElementGetTypeID() {
            label = DriverNode(linked as! AXUIElement)
        } else { return "" }
        let axes = [kAXRoleAttribute, kAXSubroleAttribute]
        let role = try label.attributes(axes, request: request)
        guard role[kAXRoleAttribute] as? String == "AXStaticText",
              !driverRoleIsSecure(nil, role[kAXSubroleAttribute] as? String) else { return "" }
        if label.fake == nil, try !inLabelScope(label, root: root, axes: axes, request: request) { return "" }
        let names = [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute]
        let values = try label.attributes(names, request: request)
        return names.lazy.map { driverClean(values[$0]) }.first(where: { !$0.isEmpty }) ?? ""
    }

    func inLabelScope(_ label: DriverNode, root: DriverNode, axes: [String], request: DriverRequest, before deadline: Double? = nil) throws -> Bool {
        guard let owner = pid(), label.pid() == owner else { return false }
        var current = label
        for _ in 0..<66 {
            guard let parent = try driverSecureFieldParent(current, focused: self, request: request, before: deadline) else { break }
            if parent.same(root) { return true }
            let role = try parent.attributes(axes, request: request, before: deadline)
            if driverRoleIsSecure(role[kAXRoleAttribute] as? String, role[kAXSubroleAttribute] as? String) { break }
            current = parent
        }
        return false
    }
}

func driverRoleIsSecure(_ role: String?, _ subrole: String?) -> Bool {
    role == "AXSecureTextField" || subrole == "AXSecureTextField"
}

private extension DriverPerson {
    func navigationCounters() -> [UInt32: UInt64]? {
        // Both reads cover both devices. Exact equality with the complete first
        // sample also rejects a missing or partial second sample.
        let types = DriverHIDOnsets.all + [11, 2, 4, 26]
        guard let first = providers.requestHIDCounters?(),
              first.count == types.count, types.allSatisfy({ first[$0] != nil }),
              providers.requestHIDCounters?() == first else { return nil }
        return first
    }
}

private extension DriverCore {
    func identifyForNavigation(_ window: DriverObject, params: DriverObject, request: DriverRequest,
                               retained: DriverNode?) throws -> DriverBoundWindow {
        guard let budget = request.params["navigationProbeMs"] else {
            return try identifyForClickObservation(window, params: params, request: request, retained: retained)
        }
        guard !request.isAction, ["personState", "getAXState", "verifyWindowIdentity"].contains(request.operation),
              let ms = driverInteger(budget), (1...150).contains(ms) else { throw request.invalidParams("params") }
        let end = min(ProcessInfo.processInfo.systemUptime + Double(ms) / 1000,
                      request.deadline, request.walkDeadline ?? request.deadline)
        guard let id = window["windowId"] as? String, let start = window["processStart"] as? String,
              let map = maps[id].flatMap({ $0.processStart == start ? $0 : nil })?.root ?? retained,
              driverBoolean(window["onScreen"]) == true, driverBoolean(window["hidden"]) == false,
              let bounds = driverRect(window["bounds"]) else {
            return try identifyWindow(window, request: request, retained: retained)
        }
        // A scoped epoch can stay quiet when both endpoints are in another app.
        // Hold the raw HID baseline across the first bind as well as the resample.
        let counters = person.navigationCounters()
        let personSequence = person.inputSequence(), tap = person.textInputTapCheckpoint()
        let sample = DriverClickIdentitySample(retained: map)
        do {
            return try identifyWindow(window, request: request, retained: map, clickSample: sample)
        } catch let fault as DriverFault where fault.code == "IDENTITY_UNVERIFIED" && !fault.unhealthy &&
            (fault.disposition["windowBinding"] as? DriverObject)?["step"] as? String == "candidates" &&
            sample.eligible == 0 && sample.titleMismatch {
            let recovered = try resampleNavigationIdentity(window, bounds: bounds, root: map, params: params,
                request: request, original: fault, end: end, personSequence: personSequence, tap: tap, counters: counters)
            return recovered
        }
    }

    func resampleNavigationIdentity(_ window: DriverObject, bounds: CGRect, root: DriverNode, params: DriverObject,
                                    request: DriverRequest, original: DriverFault, end: Double,
                                    personSequence: UInt64, tap: UInt64?, counters: [UInt32: UInt64]?) throws -> DriverBoundWindow {
        guard ProcessInfo.processInfo.systemUptime + 0.050 < end else { throw original }
        let watch = try person.begin(window: window)
        defer { watch.finish() }
        let takeover = DriverFault("PERSON_TOOK_OVER", site: .treePersonTookOver2)
        func checkObservation() throws {
            try request.check()
            guard try watch.check() == nil, !watch.inputUnknown,
                  person.inputSequence() == personSequence, person.textInputTapCheckpoint() == tap else { throw takeover }
            guard !watch.strictMode else { throw original }
            try session.checkBeforeDesktop(allowLocked: request.allowLocked)
            guard let counters, person.navigationCounters() == counters else { throw takeover }
        }
        try checkObservation()
        try request.pause(0.050)
        try checkObservation()
        guard ProcessInfo.processInfo.systemUptime < end else { throw original }

        let previousDeadline = request.walkDeadline, previousCache = request.axCache
        request.walkDeadline = end; request.axCache = nil
        defer { request.walkDeadline = previousDeadline; request.axCache = previousCache }
        let sample = DriverClickIdentitySample(retained: root)
        var recovered: DriverBoundWindow?
        do {
            let fresh = try inventory.bound(params) // Fresh WindowServer evidence for this read.
            if ["windowId", "processStart", "bundleId"].allSatisfy({ fresh[$0] as? String == window[$0] as? String }),
               driverInteger(fresh["pid"]) == driverInteger(window["pid"]),
               driverRect(fresh["bounds"]) == bounds,
               driverBoolean(fresh["onScreen"]) == true, driverBoolean(fresh["hidden"]) == false {
                let bound = try identifyWindow(fresh, request: request, retained: root, clickSample: sample)
                if sample.windowsRead, sample.eligible == 1, bound.root.same(root),
                   bound.window["identityCorroboration"] as? String != "pid-bounds",
                   let pid = driverInteger(fresh["pid"]) {
                    let attrs = try bound.root.attributes([kAXRoleAttribute, kAXSubroleAttribute, "AXModal"], request: request, strict: true)
                    if attrs[kAXRoleAttribute] as? String == kAXWindowRole,
                       attrs[kAXSubroleAttribute] as? String == "AXStandardWindow",
                       attrs["AXModal"] == nil || driverBoolean(attrs["AXModal"]) == false,
                       try sheetAccess(pid, request: request, root: bound.root).sheets(bound.root).isEmpty,
                       try appModals(params, request: request, sampled: (bound, sample.nodes))["modal"] is NSNull {
                        recovered = bound
                    }
                }
            }
        } catch let fault as DriverFault where !fault.unhealthy &&
            ["WINDOW_NOT_FOUND", "NO_WINDOWS_AVAILABLE", "IDENTITY_CHANGED", "IDENTITY_UNVERIFIED", "AX_UNAVAILABLE", "STALE_ELEMENT"].contains(fault.code) {
            // A failed resample keeps the original candidate refusal.
        }
        try checkObservation()
        guard let recovered, ProcessInfo.processInfo.systemUptime < end else { throw original }
        return recovered
    }
}

private final class DriverCloseProofDiagnostic {
    let call: Int
    var ax = -1, children = -1, bound = -1, owned = -1, result = 0

    init(call: Int) { self.call = call }

    func observeCG(_ rows: [AppWindow], owned: [AppWindow], bound number: Int?) {
        guard DriverRecord.shared.enabled, let number else { return }
        bound = disposition(rows.filter { $0.includes(number) })
        self.owned = disposition(owned)
    }

    private func disposition(_ rows: [AppWindow]) -> Int {
        if rows.isEmpty { return 0 }
        if rows.contains(where: \.onScreen) { return 2 }
        return rows.allSatisfy({ $0.row[kCGWindowIsOnscreen as String] != nil && $0.rawOnScreen == false }) ? 1 : 3
    }

    func emit() {
        if DriverRecord.shared.enabled {
            driverInputDiagnostic(["event": "close-proof", "version": 1, "call": call,
                "ax": ax, "children": children, "bound": bound, "owned": owned, "result": result])
        }
    }
}

extension DriverCore {
    func verifyClosure(_ params: DriverObject, expected: DriverObject, request: DriverRequest) throws -> DriverObject {
        guard let raw = params["ownClose"] else { return try closedLastWindow(params, expected: expected, request: request) }
        guard let witness = raw as? DriverObject, let id = expected["windowId"] as? String,
              id == params["windowId"] as? String, let number = UInt32(id), number > 0,
              let start = expected["processStart"] as? String, start == params["processStart"] as? String,
              let pid = driverInteger(expected["pid"]), pid > 0, let bundle = expected["bundleId"] as? String
        else { throw request.invalidParams("params") }
        return try person.withQuietKeyWitness(window: expected, witness: witness, request: request) {
            var sample = 0
            let deadline = min(request.deadline, ProcessInfo.processInfo.systemUptime + 0.35)
            let rows = try closureCGSample(window: Int(number), before: deadline, request: request,
                fixture: inventory.fixture, index: &sample, options: .optionAll)
            // Neither address may still be listed, even if ordered out.
            let gone = rows.allSatisfy { $0.id != nil && !$0.includes(Int(number)) }
            return ["ownClose": gone, "closedWindow": gone, "windowId": id, "processStart": start,
                    "pid": pid, "bundleId": bundle, "match": "native-window-absent+quiet"]
        }
    }
}

// The window rule of appModals (giv1e D7a to D7c, giv1f) for the input ticket's probe: a sheet, and a standard or
// floating window AX doesn't mark modal, don't count; a dialog or system dialog subrole, an alert or dialog role, or any
// other window unless AXModal reads false, does.
func driverModalWindow(role: String, subrole: String, marked: Bool?) -> Bool {
    if role == "AXSheet" { return false }
    // An explicit dialog or alert role, or a dialog subrole, counts whatever else the window says (review round 1, Astra 7).
    if ["AXDialog", "AXAlert"].contains(role) || ["AXDialog", "AXSystemDialog"].contains(subrole) { return true }
    if ["AXStandardWindow", "AXFloatingWindow", "AXSystemFloatingWindow"].contains(subrole) && marked != true { return false }
    return marked != false
}

func driverBoundWindowMayReceiveInput(role: String, subrole: String, marked: Bool?) -> Bool {
    role == "AXWindow" && !["AXDialog", "AXSystemDialog"].contains(subrole) && marked != true
}

func driverWindowModalFacts(_ attrs: DriverObject, status: DriverAXStatusSample) -> (String, String, Bool?)? {
    guard let role = attrs[kAXRoleAttribute] as? String,
          status.valueOrAbsence(kAXSubroleAttribute), status.valueOrAbsence("AXModal") else { return nil }
    let subrole = attrs[kAXSubroleAttribute] as? String
    let marked = driverBoolean(attrs["AXModal"])
    guard subrole != nil || attrs[kAXSubroleAttribute] == nil,
          marked != nil || attrs["AXModal"] == nil else { return nil }
    return (role, subrole ?? "", marked)
}

// The per-post AXSheets answer that lets a post through: the attribute is unsupported, or it reads as an empty array.
func driverSheetsReadClear(_ status: AXError, _ value: CFTypeRef?) -> Bool {
    switch status {
    case .attributeUnsupported: return true
    case .success:
        guard let value, CFGetTypeID(value) == CFArrayGetTypeID(), let list = value as? [Any] else { return false }
        return list.isEmpty
    default: return false
    }
}
