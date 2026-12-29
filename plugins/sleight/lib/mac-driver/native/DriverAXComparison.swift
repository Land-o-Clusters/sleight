import Foundation
import ApplicationServices

// Private diagnostics only. None of these relations grants input authority.
enum DriverAXComparison {
    static let roles = ["AXWindow", "AXLayoutArea", "AXTextArea", "AXTextField", "AXButton",
        "AXGroup", "AXScrollArea", "AXStaticText", "AXMenu", "AXMenuItem", "AXMenuBar", "AXToolbar",
        "AXApplication", "AXWebArea", "AXCanvas", "AXImage", "AXSheet", "AXDialog", "AXComboBox", "AXSecureTextField",
        "AXSplitGroup", "AXTabGroup", "AXSearchField"]
    static let subroles = ["AXStandardWindow", "AXDialog", "AXSecureTextField", "AXCloseButton",
        "AXMinimizeButton", "AXZoomButton", "AXFullScreenButton", "AXUnknown"]
    // 0 unavailable, 1 equal, 2 sampled ancestor, 3 sampled descendant,
    // 4 sibling, 5 unrelated. Unknown provider roles have code zero.
    static func role(_ value: String?) -> Int {
        value.flatMap { roles.firstIndex(of: $0) }.map { $0 + 1 } ?? 0
    }
    static func subrole(_ value: String?) -> Int {
        value.flatMap { subroles.firstIndex(of: $0) }.map { $0 + 1 } ?? 0
    }
    static func relation(_ expected: [CFTypeRef], _ sampled: [CFTypeRef], complete: Bool = true) -> Int {
        guard let e = expected.first, let s = sampled.first else { return 0 }
        if CFEqual(e, s) { return 1 }
        if expected.dropFirst().contains(where: { CFEqual($0, s) }) { return 2 }
        if sampled.dropFirst().contains(where: { CFEqual($0, e) }) { return 3 }
        if expected.count > 1, sampled.count > 1, CFEqual(expected[1], sampled[1]) { return 4 }
        return complete ? 5 : 0
    }
    // At most 64 objects per side, 20 ms total. Only pid, role, subrole and
    // parent are read. Missing, cyclic, foreign or unrooted paths are unknown.
    static func path(_ start: CFTypeRef?, root: CFTypeRef, pid: Int32, end: Double,
                     access: DriverTextAccess) -> [CFTypeRef]? {
        guard var node = start else { return nil }
        var seen = [CFTypeRef]()
        for _ in 0..<64 {
            guard ProcessInfo.processInfo.systemUptime < end, access.isElement(node), access.pid(node) == pid,
                  !seen.contains(where: { CFEqual($0, node) }) else { return nil }
            seen.append(node)
            if CFEqual(node, root) { return seen }
            guard let parent = try? access.copy(node, kAXParentAttribute, max(0.001, end - ProcessInfo.processInfo.systemUptime)) else { return nil }
            node = parent
        }
        return nil
    }
    static func fields(_ expected: CFTypeRef?, _ sampled: CFTypeRef?, root: CFTypeRef, pid: Int32,
                       budget: Double, access: DriverTextAccess) -> [Int] {
        let end = ProcessInfo.processInfo.systemUptime + min(0.020, max(0, budget))
        let e = path(expected, root: root, pid: pid, end: end, access: access)
        let s = path(sampled, root: root, pid: pid, end: end, access: access)
        func name(_ node: CFTypeRef?, _ key: String) -> String? {
            guard let node = node, ProcessInfo.processInfo.systemUptime < end,
                  access.isElement(node), access.pid(node) == pid else { return nil }
            return (try? access.copy(node, key, max(0.001, end - ProcessInfo.processInfo.systemUptime))) as? String
        }
        // Equality needs no ancestry. Other relations require both rooted paths.
        let relation = relation(e ?? expected.map { [$0] } ?? [], s ?? sampled.map { [$0] } ?? [], complete: e != nil && s != nil)
        return [relation, role(name(expected, kAXRoleAttribute)), role(name(sampled, kAXRoleAttribute)),
                subrole(name(expected, kAXSubroleAttribute)), subrole(name(sampled, kAXSubroleAttribute))]
    }
    // First failed identity compare after the exact-object fast path. A rebuilt
    // chain needs every component's role, subrole, nonempty id and frame.
    static func identity(_ expected: DriverKeyboardTarget, _ current: DriverKeyboardTarget) -> (Int, Int) {
        if let a = expected.pendingWindowFocus, let b = current.pendingWindowFocus {
            if !a.same(b) { return (1, 0) }
        } else if expected.pendingWindowFocus != nil || current.pendingWindowFocus != nil { return (1, 0) }
        if !CFEqual(expected.window, current.window) { return (2, 0) }
        if expected.modals.count != current.modals.count { return (3, 0) }
        if !zip(expected.modals, current.modals).allSatisfy({ CFEqual($0.0, $0.1) }) { return (4, 0) }
        if expected.responder == nil && current.responder == nil { return (0, 0) }
        if expected.responder == nil || current.responder == nil { return (5, 0) }
        if CFEqual(expected.responder!, current.responder!) { return (0, 0) }
        if current.chain.isEmpty || expected.chain.isEmpty { return (6, 0) }
        if current.chain.count != expected.chain.count { return (7, 0) }
        for (index, pair) in zip(expected.chain, current.chain).enumerated() {
            let (e, s) = pair
            if CFEqual(e.element, s.element) { continue }
            if e.role != s.role { return (8, index) }
            if e.subrole != s.subrole { return (9, index) }
            if s.identifier?.isEmpty != false { return (10, index) }
            if e.identifier != s.identifier { return (11, index) }
            if e.frame != s.frame { return (12, index) }
        }
        return (0, 0)
    }
}
