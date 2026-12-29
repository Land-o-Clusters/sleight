import AppKit
import ApplicationServices
import Foundation
import Security

// Resolve the same ordered icons for the tool and the uncached gate proof.
// The apps listing deliberately uses only the application's own bar.
struct DriverStatusIcons {
    let bar: DriverNode?
    let items: [DriverNode]

    private static func nodes(_ value: Any?) -> [DriverNode]? {
        guard let raw = value as? [Any], raw.count <= 256,
              raw.allSatisfy({ CFGetTypeID($0 as CFTypeRef) == AXUIElementGetTypeID() }) else { return nil }
        return raw.map { DriverNode($0 as! AXUIElement) }
    }

    static func read(app: DriverNode, pid: pid_t, request: DriverRequest, before deadline: Double) throws -> Self? {
        guard app.pid() == pid else { return nil }
        let facts = try app.attributes(["AXExtrasMenuBar", kAXChildrenAttribute], request: request, strict: true, before: deadline)
        let bar: DriverNode
        if let raw = facts["AXExtrasMenuBar"] {
            guard CFGetTypeID(raw as CFTypeRef) == AXUIElementGetTypeID() else { return nil }
            bar = DriverNode(raw as! AXUIElement)
        } else {
            guard let entries = nodes(facts[kAXChildrenAttribute] ?? []), entries.allSatisfy({ $0.pid() == pid }) else { return nil }
            let bars = try entries.filter {
                try $0.attributes([kAXRoleAttribute], request: request, strict: true, before: deadline)[kAXRoleAttribute] as? String == "AXMenuBar"
            }
            if bars.count < 2 { return try hosted(pid, request: request, before: deadline) }
            bar = bars[1]
        }
        guard bar.pid() == pid else { return nil }
        let fields = try bar.attributes([kAXRoleAttribute, kAXChildrenAttribute], request: request, strict: true, before: deadline)
        guard fields[kAXRoleAttribute] as? String == "AXMenuBar", let items = nodes(fields[kAXChildrenAttribute]),
              items.allSatisfy({ $0.pid() == pid }) else { return nil }
        return Self(bar: bar, items: items)
    }

    // AppKit on macOS 27 hosts a remote button inside a system-owned group.
    // Traverse only these two levels. Never read another client's button.
    private static func hosted(_ pid: pid_t, request: DriverRequest, before deadline: Double) throws -> Self? {
        let path = "/System/Library/CoreServices/MenuBarAgent.app"
        let agents = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.MenuBarAgent")
        guard agents.count == 1, let agent = agents.first, agent.bundleURL?.path == path,
              agent.executableURL?.path == path + "/Contents/MacOS/MenuBarAgent" else { return nil }
        let hostPID = agent.processIdentifier
        let rule = "anchor apple and identifier \"com.apple.MenuBarAgent\""
        var guest: SecCode?, constraint: SecRequirement?
        guard hostPID != pid, let start = driverStart(hostPID),
              SecRequirementCreateWithString(rule as CFString, [], &constraint) == errSecSuccess, let requirement = constraint,
              SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributePid as String: hostPID] as CFDictionary, [], &guest) == errSecSuccess,
              let code = guest, SecCodeCheckValidity(code, [], requirement) == errSecSuccess else { return nil }

        let host = DriverNode(AXUIElementCreateApplication(hostPID))
        let inventory = try host.attributes([kAXWindowsAttribute], request: request, strict: true, before: deadline)
        guard let windows = nodes(inventory[kAXWindowsAttribute]) else { return nil }
        func contents(_ container: DriverNode, role: String) throws -> [DriverNode]? {
            guard container.pid() == hostPID else { return nil }
            let keys = [kAXRoleAttribute, kAXSubroleAttribute, kAXChildrenAttribute]
            let fields = try container.attributes(keys, request: request, strict: true, before: deadline)
            guard let actual = fields[kAXRoleAttribute] as? String,
                  fields[kAXSubroleAttribute] == nil || fields[kAXSubroleAttribute] is String else { return nil }
            guard actual == role, !driverRoleIsSecure(role, fields[kAXSubroleAttribute] as? String) else { return [] }
            return nodes(fields[kAXChildrenAttribute] ?? [])
        }

        var buttons = [DriverNode]()
        for window in windows {
            guard let groups = try contents(window, role: "AXWindow") else { return nil }
            for group in groups {
                guard let children = try contents(group, role: "AXGroup") else { return nil }
                for child in children {
                    guard let owner = child.pid() else { return nil }
                    guard owner == pid else { continue }
                    let facts = try child.attributes([kAXRoleAttribute, kAXSubroleAttribute], request: request, strict: true, before: deadline)
                    guard let role = facts[kAXRoleAttribute] as? String,
                          facts[kAXSubroleAttribute] == nil || facts[kAXSubroleAttribute] is String else { return nil }
                    guard role == "AXButton",
                          !driverRoleIsSecure("AXButton", facts[kAXSubroleAttribute] as? String) else { continue }
                    if !buttons.contains(where: { $0.same(child) }) { buttons.append(child) }
                }
            }
        }
        guard !buttons.isEmpty, !agent.isTerminated, driverStart(hostPID) == start else { return nil }
        return Self(bar: nil, items: buttons)
    }
}

struct DriverGateStatusItemProof {
    let owner: DriverGateHoldBank.Process
    let window: DriverBoundWindow
    let item: DriverNode
    let point: CGPoint
}

struct DriverGateStatusScope {
    let owner: DriverGateHoldBank.Process
    let window: DriverBoundWindow?
    let item: DriverNode
    let app: DriverNode
    let siblings: [DriverNode]
    let hosted: Bool
}

// The hosted button has no menu child. Observe the application's sender
// only for this synchronous press, on the gate caller's own run loop.
final class DriverStatusMenuWatch {
    private let observer: AXObserver
    private let app: AXUIElement
    private let loop: CFRunLoop
    private var sender: DriverNode?
    private var ambiguous = false

    init?(_ scope: DriverGateStatusScope) {
        var value: AXObserver?
        guard let app = scope.app.ax,
              AXObserverCreate(scope.owner.pid, { _, element, _, context in
                  guard let context else { return }
                  let watch = Unmanaged<DriverStatusMenuWatch>.fromOpaque(context).takeUnretainedValue()
                  if watch.sender != nil { watch.ambiguous = true }
                  watch.sender = DriverNode(element)
              }, &value) == .success, let observer = value else { return nil }
        self.app = app
        self.observer = observer
        loop = CFRunLoopGetCurrent()
        guard AXObserverAddNotification(observer, app, "AXMenuOpened" as CFString,
                                        Unmanaged.passUnretained(self).toOpaque()) == .success else { return nil }
        CFRunLoopAddSource(loop, AXObserverGetRunLoopSource(observer), .defaultMode)
    }

    func matches(_ menu: DriverNode?) -> Bool {
        CFRunLoopRunInMode(.defaultMode, 0.001, false)
        guard !ambiguous else { return false }
        guard let menu else { return sender == nil }
        return sender?.same(menu) == true
    }

    deinit {
        CFRunLoopRemoveSource(loop, AXObserverGetRunLoopSource(observer), .defaultMode)
        AXObserverRemoveNotification(observer, app, "AXMenuOpened" as CFString)
    }
}

// AppKit may omit NSPopover from AXWindows. Never treat an ordinary window
// or an arbitrary dialog as a status panel.
struct DriverStatusPanel: Equatable {
    let number: Int
    let layer: Int
    let frame: CGRect
}

struct DriverGateStatusMenu {
    let menu: DriverNode?
    let expanded: Bool
}

struct DriverGateNotificationProof {
    let owner: DriverGateHoldBank.Process
    let node: DriverNode
    let action: String
}

func driverGateNotificationAction(_ names: [String], button: String, proposed: String) throws -> String? {
    let matches = names.filter { name in
        guard name.hasPrefix("Name:") else { return false }
        return localEqual(String((name.split(separator: "\n", omittingEmptySubsequences: false).first ?? "").dropFirst(5)), button)
    }
    guard matches.count == 1, let expected = matches.first, localEqual(expected, proposed) else { return nil }
    try DriverKeyboard.refuseClipboardLabel(button)
    try DriverKeyboard.refusePasteLabel(button)
    return expected
}

extension DriverCore {
    func proveGateStatusItem(_ node: DriverNode, parameters: DriverObject, request: DriverRequest,
                             before deadline: Double) throws -> DriverGateStatusItemProof? {
        guard !person.witnessListening,
              let scope = try proveGateStatusScope(parameters, request: request, before: deadline),
              let window = scope.window, node.same(scope.item) else { return nil }
        let frame = try node.frame(request, before: deadline)
        let point = CGPoint(x: frame.midX, y: frame.midY)
        guard !frame.isEmpty, point.x.isFinite, point.y.isFinite,
              try person.quietAge(window: window.window) >= 2 else { return nil }
        let rest = deadline - ProcessInfo.processInfo.systemUptime
        guard rest > 0 else { return nil }
        let system = AXUIElementCreateSystemWide()
        guard AXUIElementSetMessagingTimeout(system, Float(min(0.05, rest))) == .success else { return nil }
        var hit: AXUIElement?
        guard AXUIElementCopyElementAtPosition(system, Float(point.x), Float(point.y), &hit) == .success,
              let hit, try DriverNode(hit).belongs(to: node, pid: Int(scope.owner.pid), request: request, before: deadline),
              ProcessInfo.processInfo.systemUptime < deadline else { return nil }
        return .init(owner: scope.owner, window: window, item: node, point: point)
    }

    func proveGateStatusScope(_ parameters: DriverObject, request: DriverRequest, before deadline: Double) throws -> DriverGateStatusScope? {
        guard inventory.fixture == nil,
              let payload = (parameters["args"] as? [Any])?.last as? DriverObject, let name = payload["app"] as? String,
              let identity = (payload["driverIdentity"] ?? payload["boundProcess"]) as? DriverObject,
              let pid = driverInteger(identity["pid"]).flatMap(pid_t.init(exactly:)), pid > 0,
              let start = identity["processStart"] as? String,
              let bundle = (payload["driverIdentity"] == nil ? payload["appId"] : identity["bundleId"]) as? String else { return nil }
        let index = driverInteger(payload["item"]) ?? 0
        guard index >= 0, payload["item"] == nil || driverInteger(payload["item"]) != nil else { return nil }

        let probe = DriverRequest(copying: request, method: request.operation, params: request.params)
        probe.walkDeadline = deadline
        probe.axCache = nil
        let bound: DriverBoundWindow?
        if payload["driverIdentity"] != nil {
            guard driverBoolean(identity["identityVerified"]) == true,
                  let id = identity["windowId"] as? String, let title = identity["title"] as? String else { return nil }
            let verified = try boundWindow(["windowId": id, "processStart": start], request: probe)
            guard driverBoolean(verified.window["identityVerified"]) == true, driverInteger(verified.window["pid"]) == Int(pid),
                  verified.window["windowId"] as? String == id, verified.window["processStart"] as? String == start,
                  verified.window["title"] as? String == title, verified.window["bundleId"] as? String == bundle else { return nil }
            guard driverBoolean(verified.window["onScreen"]) == true else { throw desktopRefusal() }
            if driverBoolean(verified.window["minimized"]) == true { throw desktopRefusal("window-minimized") }
            bound = verified
        } else { bound = nil }
        let io = DriverLocalIO(probe, fixture: nil)
        let apps = io.applications().filter { localEqual($0["name"] as? String ?? "", name) }
        guard apps.count == 1, let owner = apps.first, !io.own(owner),
              driverInteger(owner["pid"]) == Int(pid), owner["appId"] as? String == bundle else { return nil }
        do {
            if bound == nil { try io.requireStatusInput(payload, app: owner) }
            else { try io.checkInputLease(payload["lease"] as? DriverObject, appID: bundle, pid: Int(pid), identity: identity) }
        } catch { return nil }

        let app = DriverNode(AXUIElementCreateApplication(pid))
        guard let icons = try DriverStatusIcons.read(app: app, pid: pid, request: probe, before: deadline),
              icons.items.indices.contains(index) else { return nil }
        let items = icons.items, node = items[index]
        // The signed host supplied the window and group above a remote button.
        // Only the button itself belongs to the approved process on that path.
        guard node.pid() == pid,
              let placement = try DriverGatePlacement.read(node, root: icons.bar ?? node, pid: pid, retained: nil,
                                                          request: probe, before: deadline),
              !placement.isSecure else { return nil }
        return .init(owner: .init(pid: pid, start: start), window: bound, item: node, app: app,
                     siblings: items.enumerated().compactMap { $0.offset == index ? nil : $0.element }, hosted: icons.bar == nil)
    }

    // A window level alone cannot distinguish an overlay from a tracking menu.
    // Hit-test the visible surface and ask only for its role, never its contents.
    private func statusMenuAt(_ rect: CGRect, before deadline: Double) -> Bool {
        let system = AXUIElementCreateSystemWide()
        var hit: AXUIElement?, value: CFTypeRef?
        guard ProcessInfo.processInfo.systemUptime < deadline,
              AXUIElementSetMessagingTimeout(system, 0.03) == .success else { return false }
        defer { AXUIElementSetMessagingTimeout(system, 0) }
        guard AXUIElementCopyElementAtPosition(system, Float(rect.midX), Float(rect.midY), &hit) == .success,
              let hit, AXUIElementSetMessagingTimeout(hit, 0.03) == .success,
              AXUIElementCopyAttributeValue(hit, kAXRoleAttribute as CFString, &value) == .success,
              let role = value as? String else { return false }
        return role == "AXMenu" || role == "AXMenuItem"
    }

    // The window includes AppKit's shadow, which can start above the
    // display. Hit-test in the owner, then prove the menu by its visible rows.
    private func hostedMenu(at rect: CGRect, scope: DriverGateStatusScope, request: DriverRequest,
                            before deadline: Double) throws -> DriverNode? {
        guard let app = scope.app.ax else { return nil }
        try scope.app.timeout(request, before: deadline)
        var hit: AXUIElement?
        guard AXUIElementCopyElementAtPosition(app, Float(rect.midX), Float(rect.midY), &hit) == .success,
              let hit else { return nil }
        var menu = DriverNode(hit)
        guard menu.pid() == scope.owner.pid else { return nil }
        let fields = try menu.attributes([kAXRoleAttribute, kAXParentAttribute], request: request, strict: true, before: deadline)
        if fields[kAXRoleAttribute] as? String == "AXMenuItem" {
            guard let parent = fields[kAXParentAttribute], CFGetTypeID(parent as CFTypeRef) == AXUIElementGetTypeID() else { return nil }
            menu = DriverNode(parent as! AXUIElement)
        } else if fields[kAXRoleAttribute] as? String != "AXMenu" { return nil }
        guard menu.pid() == scope.owner.pid else { return nil }
        let facts = try menu.attributes([kAXRoleAttribute, kAXVisibleChildrenAttribute], request: request, strict: true, before: deadline)
        guard facts[kAXRoleAttribute] as? String == "AXMenu",
              let visible = gateStatusChildren(facts[kAXVisibleChildrenAttribute], pid: scope.owner.pid),
              !visible.isEmpty else { return nil }
        return menu
    }

    func gateStatusPanels(_ scope: DriverGateStatusScope, request: DriverRequest, before deadline: Double,
                          opening: Bool = false, tracking: DriverStatusPanel? = nil, rootMenu: Int? = nil) throws
        -> (numbers: Set<Int>, panels: [DriverStatusPanel], menu: (node: DriverNode, surface: DriverStatusPanel)?)? {
        var menu: (node: DriverNode, surface: DriverStatusPanel)?
        let icon = try scope.item.frame(request, before: deadline)
        guard !icon.isEmpty,
              let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [DriverObject] else { return nil }
        var numbers = Set<Int>(), panels = [DriverStatusPanel]()
        for row in rows {
            let owned = driverInteger(row[kCGWindowOwnerPID as String]) == Int(scope.owner.pid)
            let id = driverInteger(row[kCGWindowNumber as String])
            if owned {
                guard let id else { return nil }
                numbers.insert(id)
            }
            guard let bounds = row[kCGWindowBounds as String] as? DriverObject,
                  let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary), !rect.isEmpty else { continue }
            if opening && statusMenuAt(rect, before: deadline) { return nil }
            guard owned, let number = id, let layer = driverInteger(row[kCGWindowLayer as String]),
                  layer > 0, !driverWindowLayer(layer) else { continue }
            // A submenu has its own window. Reprove the original surface by number.
            if let rootMenu, rootMenu != number { continue }
            let surface = DriverStatusPanel(number: number, layer: layer, frame: rect)
            let anchored = rect.minX <= icon.midX && icon.midX <= rect.maxX &&
                rect.minY <= icon.maxY + icon.height && rect.maxY > icon.maxY
            if scope.hosted, let found = try hostedMenu(at: rect, scope: scope, request: request, before: deadline) {
                guard !opening, anchored, menu == nil else { return nil }
                menu = (found, surface)
            } else if tracking?.number == number || (anchored && rect.minY >= icon.midY) {
                panels.append(surface)
            }
        }
        return (numbers, panels, menu)
    }

    private func statusFlag(_ value: Any?) -> Bool? {
        if let bit = driverBoolean(value) { return bit }
        guard let number = driverInteger(value), number == 0 || number == 1 else { return nil }
        return number == 1
    }

    private func statusParent(_ facts: DriverObject, _ expected: DriverNode) -> Bool {
        guard let parent = facts[kAXParentAttribute], CFGetTypeID(parent as CFTypeRef) == AXUIElementGetTypeID() else { return false }
        return DriverNode(parent as! AXUIElement).same(expected)
    }

    func gateStatusMenu(_ opener: DriverNode, request: DriverRequest, before deadline: Double,
                        status: Bool = false, shared: DriverNode? = nil) throws -> DriverGateStatusMenu? {
        let keys = [kAXChildrenAttribute, kAXExpandedAttribute, kAXSelectedAttribute]
        let attrs = try opener.attributes(keys, request: request, strict: true, before: deadline)
        guard let raw = gateStatusChildren(attrs[kAXChildrenAttribute], pid: opener.pid()) else { return nil }
        var menus = [DriverNode]()
        for node in raw {
            guard let role = try node.attributes([kAXRoleAttribute], request: request, strict: true, before: deadline)[kAXRoleAttribute] as? String else { return nil }
            if role == "AXMenu" { menus.append(node) }
        }
        let selected = statusFlag(attrs[kAXSelectedAttribute])
        if menus.isEmpty, attrs[kAXExpandedAttribute].map({ statusFlag($0) == false }) ?? true {
            guard !status || attrs[kAXSelectedAttribute] == nil || selected != nil else { return nil }
            return .init(menu: nil, expanded: status && selected == true)
        }
        guard menus.count == 1, let menu = menus.first else { return nil }
        let facts = try menu.attributes([kAXParentAttribute, kAXExpandedAttribute, kAXVisibleChildrenAttribute],
                                        request: request, strict: true, before: deadline)
        // AppKit returns AXExpanded=0 on a visible tracking menu even
        // when expansion isn't in its attribute list. Use the icon's
        // selected transition together with that menu's visible rows.
        if status, let selected, let rawVisible = facts[kAXVisibleChildrenAttribute] {
            guard let visible = gateStatusChildren(rawVisible, pid: opener.pid()),
                  selected == !visible.isEmpty || (!selected && shared?.same(menu) == true) else { return nil }
            return .init(menu: menu, expanded: selected)
        }
        if !status, let raw = facts[kAXVisibleChildrenAttribute] {
            guard statusParent(facts, opener), let visible = gateStatusChildren(raw, pid: opener.pid()) else { return nil }
            return .init(menu: menu, expanded: !visible.isEmpty)
        }
        let declared = [attrs[kAXExpandedAttribute], facts[kAXExpandedAttribute]].compactMap { $0 }
        let values = declared.compactMap(statusFlag)
        guard values.count == declared.count, values.allSatisfy({ $0 == values.first }),
              statusParent(facts, opener) else { return nil }
        // Providers without visible rows can still describe a closed submenu.
        if !status { return .init(menu: menu, expanded: values.first == true) }
        guard let expanded = values.first, selected != true || expanded else { return nil }
        if let raw = facts[kAXVisibleChildrenAttribute] {
            guard let rows = gateStatusChildren(raw, pid: opener.pid()), expanded == !rows.isEmpty else { return nil }
        }
        return .init(menu: menu, expanded: expanded)
    }

    func gateStatusIcon(_ scope: DriverGateStatusScope, request: DriverRequest, before deadline: Double) throws -> DriverGateStatusMenu? {
        guard let current = try gateStatusMenu(scope.item, request: request, before: deadline, status: true) else { return nil }
        for other in scope.siblings {
            guard !other.same(scope.item),
                  let sibling = try gateStatusMenu(other, request: request, before: deadline, status: true,
                                                   shared: current.expanded ? current.menu : nil),
                  !sibling.expanded || sibling.menu == nil else { return nil }
        }
        return current
    }

    func readStatusMenu(_ menu: DriverNode, request: DriverRequest, depth: Int = 0) throws -> [DriverObject]? {
        let facts = try menu.attributes([kAXChildrenAttribute], request: request, strict: true)
        guard let raw = facts[kAXChildrenAttribute], let children = gateStatusChildren(raw, pid: menu.pid()) else { return nil }
        let keys = [kAXRoleAttribute, kAXParentAttribute, kAXTitleAttribute, kAXEnabledAttribute, kAXMenuItemMarkCharAttribute]
        var items = [DriverObject]()
        for node in children {
            let row = try node.attributes(keys, request: request, strict: true)
            guard statusParent(row, menu), let role = row[kAXRoleAttribute] as? String else { return nil }
            if role == "AXSeparator" { continue }
            guard role == "AXMenuItem", let title = row[kAXTitleAttribute] as? String else { return nil }
            if title.isEmpty { continue }
            guard let enabled = statusFlag(row[kAXEnabledAttribute]) else { return nil }
            var item: DriverObject = ["title": title]
            if !enabled { item["disabled"] = true }
            if let mark = row[kAXMenuItemMarkCharAttribute] as? String, !mark.isEmpty { item["checked"] = true }
            if depth < 3 {
                guard let nested = try gateStatusMenu(node, request: request, before: request.deadline) else { return nil }
                if let sub = nested.menu {
                    guard let rows = try readStatusMenu(sub, request: request, depth: depth + 1) else { return nil }
                    item["submenu"] = rows
                }
            }
            items.append(item)
        }
        return items
    }

    func gateStatusMenuLeaf(_ path: [String], menu: DriverNode, opened: [DriverNode], request: DriverRequest,
                            before deadline: Double) throws -> (node: DriverNode, submenu: DriverNode?)? {
        guard opened.count < path.count, path.count <= 8 else { return nil }
        var chain = [(menu: DriverNode, node: DriverNode, title: String)]()
        var container = menu
        for (index, title) in path.prefix(opened.count + 1).enumerated() {
            let rows = try container.attributes([kAXChildrenAttribute], request: request, strict: true, before: deadline)
            guard let children = gateStatusChildren(rows[kAXChildrenAttribute], pid: menu.pid()) else { return nil }
            let matches = try children.filter { child in
                let facts = try child.attributes([kAXTitleAttribute], request: request, strict: true, before: deadline)
                return (facts[kAXTitleAttribute] as? String).map { localEqual($0, title) } == true
            }
            guard matches.count == 1, let node = matches.first else { return nil }
            chain.append((container, node, title))
            if index < opened.count {
                guard let next = try gateStatusMenu(node, request: request, before: deadline),
                      next.expanded, next.menu?.same(opened[index]) == true else { return nil }
                container = opened[index]
            }
        }

        // The provider can reuse a row while we scan its siblings. Walk just
        // the chosen chain again, ending with one identity and clipboard batch.
        let keys = DriverKeyboard.clipboardMenuAttributes + [kAXMenuItemCmdGlyphAttribute, kAXSubroleAttribute,
                                                            kAXParentAttribute, kAXEnabledAttribute, "AXHidden"]
        var expected: DriverNode? = menu
        for step in chain {
            guard expected?.same(step.menu) == true,
                  let nested = try gateStatusMenu(step.node, request: request, before: deadline) else { return nil }
            expected = nested.menu
            if let expected {
                guard nested.expanded == opened.contains(where: { $0.same(expected) }) else { return nil }
            }
            let rows = try step.menu.attributes([kAXVisibleChildrenAttribute], request: request, strict: true, before: deadline)
            if let raw = rows[kAXVisibleChildrenAttribute] {
                guard let visible = gateStatusChildren(raw, pid: menu.pid()),
                      visible.contains(where: { $0.same(step.node) }) else { return nil }
            }
            let facts = try step.node.attributes(keys, request: request, strict: true, before: deadline)
            guard facts[kAXRoleAttribute] as? String == "AXMenuItem",
                  !driverRoleIsSecure(facts[kAXRoleAttribute] as? String, facts[kAXSubroleAttribute] as? String),
                  let label = facts[kAXTitleAttribute] as? String, localEqual(label, step.title),
                  statusFlag(facts["AXHidden"]) != true, statusFlag(facts[kAXEnabledAttribute]) == true,
                  statusParent(facts, step.menu) else { return nil }
            try DriverKeyboard.refuseClipboardMenu(facts)
        }
        guard let last = chain.last, (expected == nil) == (chain.count == path.count),
              !opened.contains(where: { expected?.same($0) == true }), expected?.same(menu) != true else { return nil }
        return (last.node, expected)
    }

    func proveGateNotification(_ target: DriverNode, action: String, parameters: DriverObject,
                               request: DriverRequest, before deadline: Double) throws -> DriverGateNotificationProof? {
        guard inventory.fixture == nil, let args = (parameters["args"] as? [Any])?.last as? DriverObject,
              let number = driverInteger(args["banner"]), number >= 0, let button = args["button"] as? String else { return nil }
        let apps = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.notificationcenterui").filter { !$0.isTerminated }
        guard apps.count == 1, let app = apps.first,
              app.bundleURL?.standardizedFileURL.resolvingSymlinksInPath().path.hasPrefix("/System/Library/CoreServices/") == true,
              app.executableURL?.lastPathComponent == "NotificationCenter", let start = driverStart(app.processIdentifier) else { return nil }
        let pid = app.processIdentifier
        let root = DriverNode(AXUIElementCreateApplication(pid))
        let attrs = try root.attributes([kAXWindowsAttribute], request: request, strict: true, before: deadline)
        guard let windows = gateStatusChildren(attrs[kAXWindowsAttribute], pid: pid) else { return nil }
        var banners = [(node: DriverNode, actions: [String])](), count = 0
        func walk(_ node: DriverNode, _ depth: Int) throws -> Bool {
            count += 1
            guard depth <= 8, count <= 300 else { return false }
            let facts = try node.attributes([kAXRoleAttribute, kAXSubroleAttribute, kAXChildrenAttribute], request: request, strict: true, before: deadline)
            guard let role = facts[kAXRoleAttribute] as? String else { return false }
            if driverRoleIsSecure(role, facts[kAXSubroleAttribute] as? String) { return true }
            guard let native = node.ax, let children = gateStatusChildren(facts[kAXChildrenAttribute], pid: pid) else { return false }
            try node.timeout(request, before: deadline)
            var raw: CFArray?
            let status = AXUIElementCopyActionNames(native, &raw)
            guard status == .attributeUnsupported || status == .success && raw is [String] else { return false }
            let buttons = (raw as? [String] ?? []).filter { $0.hasPrefix("Name:") }
            if !buttons.isEmpty {
                for child in children {
                    let content = try child.attributes([kAXRoleAttribute, kAXSubroleAttribute], request: request, strict: true, before: deadline)
                    guard content[kAXRoleAttribute] as? String == "AXStaticText",
                          !driverRoleIsSecure(content[kAXRoleAttribute] as? String, content[kAXSubroleAttribute] as? String) else { continue }
                    let value = try child.attributes([kAXValueAttribute], request: request, strict: true, before: deadline)
                    if (value[kAXValueAttribute] as? String)?.isEmpty == false {
                        banners.append((node, buttons))
                        return true
                    }
                }
            }
            for child in children {
                if try !walk(child, depth + 1) { return false }
            }
            return true
        }
        for window in windows {
            if try !walk(window, 0) { return nil }
        }
        guard banners.indices.contains(number), banners[number].node.same(target) else { return nil }
        guard let expected = try driverGateNotificationAction(banners[number].actions, button: button, proposed: action) else { return nil }
        return .init(owner: .init(pid: pid, start: start), node: target, action: expected)
    }

    private func gateStatusChildren(_ raw: Any?, pid: pid_t?) -> [DriverNode]? {
        guard let pid else { return nil }
        guard let raw else { return [] }
        guard let values = raw as? [Any], values.count <= 256,
              values.allSatisfy({ CFGetTypeID($0 as CFTypeRef) == AXUIElementGetTypeID() }) else { return nil }
        let nodes = values.map { DriverNode($0 as! AXUIElement) }
        return nodes.allSatisfy { $0.pid() == pid } ? nodes : nil
    }
}
