import AppKit
import ApplicationServices

// Operator-only CLI, before renderer recovery, runtime construction or nonce
// admission. No setter, action performer, event post or application activation.
enum DriverAXSelfTest {
    static func arguments(_ args: [String]) -> (Int32, UInt32)? {
        guard args.count == 3, ["--diagnose-ax", "--diagnose-word"].contains(args[0]),
              args[1].allSatisfy({ "0123456789".contains($0) }),
              args[2].allSatisfy({ "0123456789".contains($0) }),
              let pid = Int32(args[1]), pid > 1, let window = UInt32(args[2]), window > 0 else { return nil }
        return (pid, window)
    }
    // [site, raw AXError (1 means no AX call), shape]. Shape: 0 absent,
    // 1 expected, 2 malformed/ambiguous, 3 not executed. Text never leaves AX.
    static func run(pid: Int32, windowID: UInt32, word: Bool = false) -> [[Int]] {
        let app = AXUIElementCreateApplication(pid), system = AXUIElementCreateSystemWide()
        let deadline = ProcessInfo.processInfo.systemUptime + 5
        var result = [[Int]]()
        func add(_ site: Int, _ raw: AXError? = nil, _ shape: Int = 1) {
            guard result.count < 512 else { return }
            result.append([site, raw.map { Int($0.rawValue) } ?? 1, shape])
        }
        func copy(_ node: AXUIElement, _ name: String, _ site: Int) -> CFTypeRef? {
            guard ProcessInfo.processInfo.systemUptime < deadline else { add(site, nil, 3); return nil }
            let timeout = AXUIElementSetMessagingTimeout(node, Float(min(0.1, max(0.001, deadline - ProcessInfo.processInfo.systemUptime))))
            add(site + 1, timeout)
            var value: CFTypeRef?
            let status = AXUIElementCopyAttributeValue(node, name as CFString, &value)
            add(site, status, value == nil ? 0 : 1)
            return status == .success ? value : nil
        }
        add(1, nil, AXIsProcessTrusted() ? 1 : 0)
        for (index, name) in [kAXFocusedWindowAttribute, kAXFocusedUIElementAttribute, kAXFrontmostAttribute,
                               "AXManualAccessibility", "AXEnhancedUserInterface"].enumerated() {
            _ = copy(app, name, 10 + index * 2)
        }
        _ = copy(system, kAXFocusedUIElementAttribute, 30)
        let roots = copy(app, kAXWindowsAttribute, 40) as? [AXUIElement] ?? []
        // Same pid, number where available, otherwise unique CG bounds + AX
        // title, as identifyWindow does. Never infer an AXWindowNumber.
        let cg = (CGWindowListCopyWindowInfo(.optionIncludingWindow, windowID) as? [DriverObject] ?? [])
            .filter { driverInteger($0[kCGWindowOwnerPID as String]) == Int(pid) }
        let bounds = cg.count == 1 ? driverRect(cg[0][kCGWindowBounds as String].map { raw -> DriverObject in
            let b = raw as? DriverObject ?? [:]
            return ["x": b["X"] as Any, "y": b["Y"] as Any, "width": b["Width"] as Any, "height": b["Height"] as Any]
        }) : nil
        let title = cg.first?[kCGWindowName as String] as? String
        var matches = [AXUIElement]()
        for root in roots.prefix(64) {
            var owner: pid_t = 0
            let status = AXUIElementGetPid(root, &owner); add(50, status, owner == pid ? 1 : 2)
            guard status == .success, owner == pid else { continue }
            if let number = copy(root, "AXWindowNumber", 52) {
                if driverInteger(number) == Int(windowID) { matches.append(root) }
            } else {
                let position = copy(root, kAXPositionAttribute, 54), size = copy(root, kAXSizeAttribute, 56)
                let name = copy(root, kAXTitleAttribute, 58) as? String
                var point = CGPoint.zero, dimensions = CGSize.zero
                if let position = position, let size = size, let bounds = bounds,
                   CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID(),
                   AXValueGetValue(position as! AXValue, .cgPoint, &point), AXValueGetValue(size as! AXValue, .cgSize, &dimensions),
                   driverSameBounds(CGRect(origin: point, size: dimensions), bounds), name == title {
                    matches.append(root)
                }
            }
        }
        add(60, nil, matches.count == 1 ? 1 : matches.isEmpty ? 0 : 2)
        guard matches.count == 1 else { return result }
        let root = matches[0]
        if word {
            return result + wordRows(root: root, pid: pid, budget: max(0, deadline - ProcessInfo.processInfo.systemUptime),
                access: .system, hit: { point in
                    var element: AXUIElement?
                    AXUIElementSetMessagingTimeout(system, 0.1)
                    defer { AXUIElementSetMessagingTimeout(system, 0) }
                    guard AXUIElementCopyElementAtPosition(system, Float(point.x), Float(point.y), &element) == .success else { return nil }
                    return element
                })
        }
        _ = copy(root, kAXFocusedUIElementAttribute, 62)
        _ = copy(root, "AXSheets", 64)
        // Read-only capability queries, including both unusual renderer flags.
        for (index, name) in ["AXManualAccessibility", "AXEnhancedUserInterface"].enumerated() {
            var answer = DarwinBoolean(false)
            let status = AXUIElementIsAttributeSettable(app, name as CFString, &answer)
            add(70 + index, status, answer.boolValue ? 1 : 0)
        }
        var mainSettable = DarwinBoolean(false)
        let mainStatus = AXUIElementIsAttributeSettable(root, kAXMainAttribute as CFString, &mainSettable)
        add(72, mainStatus, mainSettable.boolValue ? 1 : 0)
        var actions: CFArray?
        let actionStatus = AXUIElementCopyActionNames(root, &actions)
        add(73, actionStatus, (actions as? [String])?.contains(kAXRaiseAction) == true ? 1 : 0)
        // Mutation/delivery cannot be tested by a no-input probe. Report those
        // sites explicitly instead of treating capability as execution proof.
        for site in 74...77 { add(site, nil, 3) }
        var observer: AXObserver?
        let created = AXObserverCreate(pid, { _, _, _, _ in }, &observer); add(80, created)
        if let observer = observer {
            let names = ["AXValueChanged", "AXChildrenChanged", "AXFocusedUIElementChanged", "AXFocusedWindowChanged",
                "AXWindowCreated", "AXUIElementDestroyed", "AXSheetCreated", "AXMenuOpened", "AXMenuClosed",
                "AXLayoutChanged", "AXMoved", "AXResized", "AXElementBusyChanged", "AXTitleChanged", "AXScrollPositionChanged"]
            for (scope, element) in [app, root].enumerated() {
                for (index, name) in names.enumerated() {
                    let site = 1000 + 100 * scope + 2 * index
                    guard ProcessInfo.processInfo.systemUptime < deadline else { add(site, nil, 3); continue }
                    let status = AXObserverAddNotification(observer, element, name as CFString, nil)
                    add(site, status)
                    if status == .success { add(site + 1, AXObserverRemoveNotification(observer, element, name as CFString)) }
                }
            }
        }
        // Construction/round-trip only. These objects are never dispatched.
        if let source = CGEventSource(stateID: .privateState) {
            for (index, active) in [false, true].enumerated() {
                let event = try? DriverFocusProviders.activationEvent(active, source: source)
                add(90 + index, nil, event == nil ? 0 : 1)
            }
        } else { add(90, nil, 0); add(91, nil, 0) }
        if let bounds = bounds {
            let sink = DriverPointerNativeSink()
            let step = DriverPointerStep(event: DriverPointerEvent(type: .mouseMoved, point: CGPoint(x: bounds.midX, y: bounds.midY)))
            let prepared = try? sink.prepare([step], window: DriverPointerWindow(pid: pid, windowID: windowID, bounds: bounds, json: [:]))
            add(92, nil, prepared == nil ? 0 : 1)
        }
        add(94, nil, (try? DriverFocusProviders.frontmost()) == nil ? 0 : 1)
        for site in 95...97 { add(site, nil, 3) }
        // Probe the text paths' strict batch slots and settable bits on actual
        // window descendants. Neither AXValue nor AXSelectedText is read.
        var pending = [root], seen = [AXUIElement](), fields = 0
        while !pending.isEmpty, seen.count < 128, fields < 8, ProcessInfo.processInfo.systemUptime < deadline {
            let node = pending.removeFirst()
            if seen.contains(where: { CFEqual($0, node) }) { continue }; seen.append(node)
            var owner: pid_t = 0
            guard AXUIElementGetPid(node, &owner) == .success, owner == pid else { continue }
            let role = copy(node, kAXRoleAttribute, 100) as? String
            if ["AXTextArea", "AXTextField", "AXSearchField", "AXComboBox"].contains(role ?? "") {
                let base = 2000 + fields * 100; fields += 1
                let names = [kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute,
                    kAXIdentifierAttribute, kAXHelpAttribute, "AXPlaceholderValue", kAXParentAttribute, kAXEnabledAttribute]
                var values: CFArray?
                let status = AXUIElementCopyMultipleAttributeValues(node, names as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &values)
                add(base, status)
                for (index, value) in (values as? [Any] ?? []).prefix(names.count).enumerated() {
                    var error = AXError.success
                    if CFGetTypeID(value as CFTypeRef) == AXValueGetTypeID(), AXValueGetType(value as! AXValue) == .axError {
                        _ = AXValueGetValue(value as! AXValue, .axError, &error)
                    }
                    add(base + 1 + index, error)
                }
                for (index, name) in [kAXValueAttribute, kAXSelectedTextRangeAttribute].enumerated() {
                    var answer = DarwinBoolean(false)
                    add(base + 20 + index, AXUIElementIsAttributeSettable(node, name as CFString, &answer), answer.boolValue ? 1 : 0)
                }
            }
            let children = copy(node, kAXChildrenAttribute, 102) as? [AXUIElement] ?? []
            pending.append(contentsOf: children.prefix(max(0, 128 - seen.count - pending.count)))
        }
        return Array(result.prefix(512))
    }

    // Word mode reads the bound window's structure and page geometry, never its
    // text or names. [site, compare, relation, expectedRole, sampledRole,
    // expectedSubrole, sampledSubrole]. Page indices are structural, not labels.
    // Compare 40: app vs window focus; 41: page vs app focus; 42: page vs hit;
    // 43: initial app focus vs the final sample. Missing samples stay explicit.
    static func wordRows(root: CFTypeRef, pid: Int32, budget: Double, access: DriverTextAccess,
                         hit: (CGPoint) -> CFTypeRef?) -> [[Int]] {
        let end = ProcessInfo.processInfo.systemUptime + min(3, max(0, budget))
        func copy(_ node: CFTypeRef, _ name: String) -> CFTypeRef? {
            guard ProcessInfo.processInfo.systemUptime < end, access.isElement(node), access.pid(node) == pid else { return nil }
            return try? access.copy(node, name, min(0.1, max(0.001, end - ProcessInfo.processInfo.systemUptime)))
        }
        let app = access.application(pid)
        let focused = copy(app, kAXFocusedUIElementAttribute)
        let windowFocus = copy(root, kAXFocusedUIElementAttribute)
        var result = [[Int]]()
        func add(_ site: Int, _ compare: Int, _ expected: CFTypeRef?, _ sampled: CFTypeRef?) {
            result.append([site, compare] + DriverAXComparison.fields(expected, sampled, root: root, pid: pid,
                budget: max(0, end - ProcessInfo.processInfo.systemUptime), access: access))
        }
        add(3000, 40, windowFocus, focused)
        var pending: [(CFTypeRef, Int)] = [(root, 0)], seen = [CFTypeRef](), pages = 0
        while let (node, depth) = pending.popLast(), seen.count < 128, pages < 8,
              ProcessInfo.processInfo.systemUptime < end {
            guard !seen.contains(where: { CFEqual($0, node) }), depth <= 16 else { continue }
            seen.append(node)
            let role = copy(node, kAXRoleAttribute) as? String
            let subrole = copy(node, kAXSubroleAttribute) as? String
            if role == "AXSecureTextField" || subrole == "AXSecureTextField" { continue }
            if role == "AXLayoutArea" || role == "AXTextArea" {
                add(3010 + pages * 2, 41, node, focused)
                var point = CGPoint.zero, size = CGSize.zero
                let position = copy(node, kAXPositionAttribute), dimensions = copy(node, kAXSizeAttribute)
                if let position = position, let dimensions = dimensions,
                   CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(dimensions) == AXValueGetTypeID(),
                   AXValueGetValue(position as! AXValue, .cgPoint, &point), AXValueGetValue(dimensions as! AXValue, .cgSize, &size),
                   point.x.isFinite, point.y.isFinite, size.width.isFinite, size.height.isFinite, size.width > 0, size.height > 0,
                   ProcessInfo.processInfo.systemUptime < end {
                    add(3011 + pages * 2, 42, node, hit(CGPoint(x: point.x + size.width / 2, y: point.y + size.height / 2)))
                } else { add(3011 + pages * 2, 42, node, nil) }
                pages += 1
            }
            let children = copy(node, kAXChildrenAttribute) as? [CFTypeRef] ?? []
            pending.append(contentsOf: children.prefix(max(0, 128 - seen.count - pending.count)).reversed().map { ($0, depth + 1) })
        }
        if pages == 0 { add(3010, 41, nil, focused); add(3011, 42, nil, nil) }
        add(3030, 43, focused, copy(app, kAXFocusedUIElementAttribute))
        return result
    }
}
