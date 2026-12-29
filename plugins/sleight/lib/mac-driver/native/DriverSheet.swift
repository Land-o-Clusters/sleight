import Foundation
import ApplicationServices

// GLS5 F5: provenance for a sheet that this helper's own admitted input
// opened (S1). Records are created only by the first complete read after an
// own action, as DriverPopupBank does, and end at the first failed fact (S6).
// The parent decides sheet kinds and selectors; this bank proves objects.
final class DriverSheetBank {
    struct Link { let node: DriverNode; let read: Int }
    struct Record {
        let root: DriverNode
        var chain: [Link]
        let sequence: UInt64
        let windowIDs: Set<String>
        let focusedWindow: CFTypeRef
        // The keyboard target sampled at the read that recorded the last link.
        var target: DriverKeyboardTarget
        var targetRead: Int
        var confirmed: Int
        // SF1: the file panel kind from chain[0]'s own AXIdentifier, never row text.
        let panel: String?
        // SF3: the default button judged at `confirmed`, re-checked at delivery.
        var pin: Pin?
    }
    // SF2: a default is safe only as the proven file panel's own OK button
    // (AppKit's `OKButton`) while the panel is the only sheet. Any other default,
    // in any language, is consequential.
    struct Pin { let node: DriverNode; let number: Int; let identifier: String; let title: String; let safe: Bool }
    static let panels = ["save-panel": "save", "open-panel": "open"]
    private struct Input { let map: DriverReadMap; let sequence: UInt64 }
    private var records: [String: Record] = [:]
    private var pending: [String: Input] = [:]
    static let textRoles: Set<String> = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"]

    func began(_ map: DriverReadMap, window: String, sequence: UInt64) { pending[window] = Input(map: map, sequence: sequence) }
    func cancel(window: String) { pending.removeValue(forKey: window) }
    func end(window: String) { records.removeValue(forKey: window); pending.removeValue(forKey: window) }
    // Only a record that the given read re-proved can grant input.
    func live(window: String, read: Int) -> Record? { records[window].flatMap { $0.confirmed == read ? $0 : nil } }

    static func openedDialog(before: DriverReadMap, after: DriverReadMap) -> Bool {
        guard before.id != after.id, before.root.same(after.root),
              before.processStart == after.processStart else { return false }
        func dialogs(_ map: DriverReadMap) -> Set<DriverSettleNodeKey> {
            let byNode = Dictionary(grouping: map.elements.values, by: { DriverSettleNodeKey(node: $0.node) })
            let children = Dictionary(grouping: map.elements.values) { row in row.parent.map { DriverSettleNodeKey(node: $0) } }
            return Set(map.elements.values.compactMap { row in
                let key = DriverSettleNodeKey(node: row.node)
                if ["AXSheet", "AXDialog", "AXAlert"].contains(row.role) ||
                    ["AXDialog", "AXSystemDialog"].contains(row.subrole) { return key }
                // Safari exposes some web confirmations as a group with a
                // heading, explanatory text and two direct decision buttons.
                guard row.role == "AXGroup", let parent = row.parent,
                      let parentRole = byNode[DriverSettleNodeKey(node: parent)]?.first?.role,
                      ["AXWebArea", "AXHTMLContent"].contains(parentRole),
                      let parts = children[key],
                      parts.sorted(by: { $0.number < $1.number }).map(\.role) ==
                          ["AXHeading", "AXStaticText", "AXButton", "AXButton"] else { return nil }
                return key
            })
        }
        return !dialogs(after).isSubset(of: dialogs(before))
    }

    private static func menuSelected(_ map: DriverReadMap) -> Bool {
        map.elements.values.contains { $0.role == "AXMenuBarItem" && $0.coordinateIdentity[kAXSelectedAttribute] == "b:1" }
    }
    // S2: the new sheet is the only new surface in the read. A menu, popover,
    // dialog or second sheet that appeared with it refuses the record.
    private static func onlyNew(_ sheet: DriverNode, map: DriverReadMap, before: DriverReadMap) -> Bool {
        let old = Set(before.elements.values.map { DriverSettleNodeKey(node: $0.node) })
        return map.elements.values.allSatisfy { element in
            let surface = ["AXSheet", "AXDialog", "AXPopover", "AXAlert"].contains(element.role) ||
                element.role == "AXMenu" && element.expanded || ["AXDialog", "AXSystemDialog"].contains(element.subrole)
            return !surface || element.node.same(sheet) || old.contains(DriverSettleNodeKey(node: element.node))
        }
    }
    private static func creatable(_ sheet: DriverNode, input: Input?, map: DriverReadMap, sequence: UInt64) -> Bool {
        guard let input = input, !input.map.truncated, input.map.root.same(map.root), input.sequence == sequence,
              input.map.windowIDs == map.windowIDs,
              !input.map.elements.values.contains(where: { $0.node.same(sheet) }),
              map.elements.values.contains(where: { $0.node.same(sheet) && $0.role == "AXSheet" && $0.root.same(map.root) }) else { return false }
        return onlyNew(sheet, map: map, before: input.map)
    }

    // Called once at the end of every successful walk of the window.
    func observe(_ map: DriverReadMap, window: String, sequence: UInt64, target: DriverKeyboardTarget?, access: DriverSheetAccess) {
        let input = pending.removeValue(forKey: window)
        guard !map.truncated, let target = target, !Self.menuSelected(map) else { records.removeValue(forKey: window); return }
        do {
            if var record = records[window] {
                guard record.root.same(map.root), record.sequence == sequence, record.windowIDs == map.windowIDs,
                      CFEqual(record.focusedWindow, target.window),
                      record.chain.allSatisfy({ link in map.elements.values.contains { $0.node.same(link.node) && $0.role == "AXSheet" } }),
                      try access.attached(record.chain, root: map.root, open: true) else { records.removeValue(forKey: window); return }
                let nested = try access.sheets(record.chain.last!.node)
                if !nested.isEmpty {
                    guard nested.count == 1, Self.creatable(nested[0], input: input, map: map, sequence: sequence) else {
                        records.removeValue(forKey: window); return
                    }
                    record.chain.append(Link(node: nested[0], read: map.id))
                    record.target = target; record.targetRead = map.id
                }
                record.confirmed = map.id; record.pin = Self.pin(record, map: map, access: access); records[window] = record
                return
            }
            let listed = try access.sheets(map.root)
            guard listed.count == 1, try access.sheets(listed[0]).isEmpty,
                  Self.creatable(listed[0], input: input, map: map, sequence: sequence) else { return }
            var record = Record(root: map.root, chain: [Link(node: listed[0], read: map.id)], sequence: sequence,
                windowIDs: map.windowIDs, focusedWindow: target.window, target: target, targetRead: map.id, confirmed: map.id,
                panel: Self.panels[try access.identity(listed[0]).identifier], pin: nil)
            record.pin = Self.pin(record, map: map, access: access)
            records[window] = record
        } catch { records.removeValue(forKey: window) }
    }
    private static func pin(_ record: Record, map: DriverReadMap, access: DriverSheetAccess) -> Pin? {
        guard let last = record.chain.last?.node, let button = try? access.defaultButton(last),
              let found = map.elements.first(where: { $0.value.node.same(button) }),
              !found.value.secure, found.value.coordinateIdentity[kAXEnabledAttribute] != "b:0",
              (try? access.inside(button, sheet: last, root: map.root)) == true, let identity = try? access.identity(button) else { return nil }
        let safe = record.chain.count == 1 && record.panel != nil && identity.identifier == "OKButton"
        return Pin(node: button, number: found.key, identifier: identity.identifier, title: identity.title, safe: safe)
    }
    // SF3: the live default is the pinned object with the same identifier and title.
    static func pinned(_ record: Record, access: DriverSheetAccess) throws -> Bool {
        guard let pin = record.pin, pin.safe, let last = record.chain.last?.node, let live = try access.defaultButton(last),
              live.same(pin.node), try access.enabled(live) else { return false }
        let identity = try access.identity(live)
        return identity.identifier == pin.identifier && identity.title == pin.title
    }

    // Row numbers for the parent. The default button is reported only when it
    // exists, is enabled, is not secure and lies inside the last sheet.
    func report(window: String, map: DriverReadMap, access: DriverSheetAccess) -> DriverObject? {
        guard let record = live(window: window, read: map.id), let last = record.chain.last?.node else { return nil }
        var numbers = [DriverSettleNodeKey: Int]()
        for (number, element) in map.elements { numbers[DriverSettleNodeKey(node: element.node)] = min(number, numbers[DriverSettleNodeKey(node: element.node)] ?? number) }
        let rows = record.chain.compactMap { numbers[DriverSettleNodeKey(node: $0.node)] }
        guard rows.count == record.chain.count else { return nil }
        _ = last
        var out: DriverObject = ["rows": rows, "created": record.chain.map { $0.read }, "keyboardReadId": record.targetRead,
            "defaultSafe": record.pin?.safe == true]
        if let panel = record.panel { out["panel"] = panel }
        if let pin = record.pin { out["defaultButton"] = pin.number }
        return out
    }
}

// Live AX (or, for fixtures, the current fixture tree) behind the record.
struct DriverSheetAccess {
    let pid: Int
    let request: DriverRequest
    let live: (DriverNode) -> DriverObject?
    // Fixture nodes are live only while the current tree has the same key at their path.
    func object(_ node: DriverNode) throws -> DriverObject {
        guard let current = live(node), current["key"] as? String == node.fake?["key"] as? String else { throw DriverFault("STALE_ELEMENT", site: .sheetStaleElement) }
        return current
    }
    func sheets(_ node: DriverNode, before deadline: Double? = nil) throws -> [DriverNode] {
        if node.fake != nil {
            let current = try object(node), children = current["children"] as? [DriverObject] ?? []
            let list = current["AXSheets"]
            if deadline != nil, let list, !(list is [Any]) {
                if driverInteger((list as? DriverObject)?["axError"]) == Int(AXError.attributeUnsupported.rawValue) { return [] }
                throw Self.unreadableSheetList()
            }
            return try (list as? [Any] ?? []).map { raw in
                guard let index = driverInteger(raw), children.indices.contains(index),
                      driverInteger(children[index]["pid"]).map({ $0 == pid }) ?? true else { throw DriverFault("AX_UNAVAILABLE", site: .sheetAxUnavailable) }
                return DriverNode(fake: children[index], path: node.path + "/\(index)")
            }
        }
        let status = deadline.map { _ in DriverAXStatusSample() }
        guard let value = try node.attributes(["AXSheets"], request: request, strict: true, sample: status, before: deadline)["AXSheets"] else {
            if let status, status["AXSheets"] != AXError.attributeUnsupported.rawValue { throw Self.unreadableSheetList() }
            return []
        }
        guard CFGetTypeID(value as CFTypeRef) == CFArrayGetTypeID(), let rows = value as? [Any], rows.count <= 64 else { throw DriverFault("AX_UNAVAILABLE", site: .sheetAxUnavailable2) }
        return try rows.map { row in
            guard CFGetTypeID(row as CFTypeRef) == AXUIElementGetTypeID() else { throw DriverFault("AX_UNAVAILABLE", site: .sheetAxUnavailable3) }
            let sheet = DriverNode(row as! AXUIElement)
            guard sheet.pid() == pid_t(pid) else { throw DriverFault("AX_UNAVAILABLE", site: .sheetAxUnavailable4) }
            return sheet
        }
    }
    private static func unreadableSheetList() -> DriverFault {
        DriverFault("AX_UNAVAILABLE", site: .sheetGateListUnavailable)
    }
    // Each link is the only sheet of its parent. `open` allows one unrecorded
    // sheet under the last link, which observe() decides about.
    func attached(_ chain: [DriverSheetBank.Link], root: DriverNode, open: Bool = false) throws -> Bool {
        for (index, link) in chain.enumerated() {
            let listed = try sheets(index == 0 ? root : chain[index - 1].node)
            guard listed.count == 1, listed[0].same(link.node) else { return false }
        }
        if open { return true }
        guard let last = chain.last else { return false }
        return try sheets(last.node).isEmpty
    }
    func defaultButton(_ sheet: DriverNode) throws -> DriverNode? {
        if sheet.fake != nil {
            guard let suffix = try object(sheet)["AXDefaultButton"] as? String else { return nil }
            var current = try object(sheet), path = sheet.path
            for part in suffix.split(separator: "/") {
                guard let index = Int(part), let children = current["children"] as? [DriverObject], children.indices.contains(index) else { return nil }
                current = children[index]; path += "/\(index)"
            }
            return DriverNode(fake: current, path: path)
        }
        guard let value = try sheet.attributes(["AXDefaultButton"], request: request, strict: true)["AXDefaultButton"],
              CFGetTypeID(value as CFTypeRef) == AXUIElementGetTypeID() else { return nil }
        return DriverNode(value as! AXUIElement)
    }
    func identity(_ node: DriverNode) throws -> (identifier: String, title: String) {
        let attrs = node.fake != nil ? try object(node) : try node.attributes([kAXIdentifierAttribute, kAXTitleAttribute], request: request, strict: true)
        return (attrs[kAXIdentifierAttribute] as? String ?? "", attrs[kAXTitleAttribute] as? String ?? "")
    }
    func enabled(_ node: DriverNode) throws -> Bool {
        let attrs = node.fake != nil ? try object(node) : try node.attributes([kAXEnabledAttribute], request: request)
        return driverBoolean(attrs[kAXEnabledAttribute]) != false
    }
    func textField(_ node: DriverNode) throws -> Bool {
        let attrs = node.fake != nil ? try object(node) : try node.attributes([kAXRoleAttribute, kAXSubroleAttribute], request: request)
        guard let role = attrs[kAXRoleAttribute] as? String, DriverSheetBank.textRoles.contains(role),
              attrs[kAXSubroleAttribute] as? String != "AXSecureTextField" else { return false }
        return node.fake != nil ? attrs["settable"] as? Bool == true : try node.settable(kAXValueAttribute, request: request, strict: true)
    }
    // The live parent chain passes through the sheet object and ends at the
    // root, every step in the app's pid.
    func inside(_ node: DriverNode, sheet: DriverNode, root: DriverNode) throws -> Bool {
        if node.fake != nil {
            guard node.path.hasPrefix(sheet.path + "/"), sheet.path.hasPrefix(root.path + "/"),
                  (try? object(sheet))?["AXRole"] as? String == "AXSheet", let current = try? object(node) else { return false }
            return driverInteger(current["pid"]).map { $0 == pid } ?? true
        }
        var current = node, passed = false
        for _ in 0..<66 {
            guard current.pid() == pid_t(pid) else { return false }
            if current.same(sheet) { passed = true }
            if current.same(root) { return passed }
            guard let value = try current.attributes([kAXParentAttribute], request: request)[kAXParentAttribute],
                  CFGetTypeID(value as CFTypeRef) == AXUIElementGetTypeID() else { return false }
            current = DriverNode(value as! AXUIElement)
        }
        return false
    }
}

extension DriverCore {
    func sheetAccess(_ pid: Int, request: DriverRequest, root: DriverNode) -> DriverSheetAccess {
        DriverSheetAccess(pid: pid, request: request, live: { [self] node in
            guard let fixture = inventory.fixture, node.path == root.path || node.path.hasPrefix(root.path + "/") else { return nil }
            var current: DriverObject?
            if let marker = root.path.range(of: "/candidate/") {
                current = Int(root.path[marker.upperBound...]).flatMap { index in
                    (fixture["axWindows"] as? [DriverObject]).flatMap { $0.indices.contains(index) ? $0[index] : nil } }
            } else { current = (fixture["trees"] as? DriverObject)?[root.path] as? DriverObject }
            for part in node.path.dropFirst(root.path.count).split(separator: "/") {
                guard let index = Int(part), let children = current?["children"] as? [DriverObject], children.indices.contains(index) else { return nil }
                current = children[index]
            }
            return current
        })
    }
}
