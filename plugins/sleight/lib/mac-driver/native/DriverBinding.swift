import AppKit
import ApplicationServices

// GLF1C reuses secondary-action names and closed menu rows from the previous
// read when the current read proves the same objects and window.

// Every attribute a printed row shows, except AXFocused: keyboard focus inside
// the window is free (GLR1), and no plain-press or policy rule reads the flag.
// Secondary actions and children are compared separately.
let driverBindingAttributes = [kAXTitleAttribute, kAXDescriptionAttribute, kAXIdentifierAttribute, kAXValueAttribute,
    kAXEnabledAttribute, kAXSelectedAttribute, "AXExpanded", kAXHelpAttribute, kAXURLAttribute, kAXDocumentAttribute,
    "AXPlaceholderValue", "AXSelectedText", "AXDetails"]

func driverBindingSameNodes(_ a: [DriverNode], _ b: [DriverNode]) -> Bool {
    a.count == b.count && zip(a, b).allSatisfy { $0.same($1) }
}

struct DriverBindingLink {
    let node: DriverNode
    let parent: DriverNode?
    let role: String
    let subrole: String
    let fingerprint: [String: String]
    let secure: Bool
    // The printed secondary actions, in order (rule A reuses them).
    let pairs: [(label: String, action: String)]
    let children: [DriverNode]
    var actions: [String] { pairs.map { $0.label + "\u{0}" + $0.action } }
}

// Rule A never reuses action names inside these containers: their rows are
// recycled for other content (GLF1A case 15) or are web content (case 16).
let driverIncrementalOpaqueRoles: Set<String> = ["AXWebArea", "AXHTMLContent", "AXTable", "AXOutline", "AXList",
    "AXGrid", "AXBrowser", "AXRow", "AXCell"]
// Computed: DriverTree.swift, which defines driverMenuAttributes, comes later in the
// one-file build, so a stored global here would read it before it exists.
var driverBindingBarAttributes: [String] { [kAXRoleAttribute, kAXSubroleAttribute] + driverMenuAttributes }

// Sampled when C's walk begins and confirmed equal when it ends.
struct DriverBindingWitness {
    let inputSequence: UInt64
    let windows: Set<String>
    let rootChildren: [DriverNode]
    let focusedWindow: DriverNode
    // The menu bar's items and their printed attributes, read in the
    // witness's own batch (none selected, or there is no witness).
    let barItems: [DriverNode]
    let barPrints: [[String: String]]
    // Rule M's menu witness: same CG windows, same bar item objects, same
    // printed bar attributes.
    func menuMatches(_ other: DriverBindingWitness) -> Bool {
        windows == other.windows && driverBindingSameNodes(barItems, other.barItems) && barPrints == other.barPrints
    }
    func surfacesMatch(_ other: DriverBindingWitness) -> Bool {
        menuMatches(other) && driverBindingSameNodes(rootChildren, other.rootChildren) && focusedWindow.same(other.focusedWindow)
    }
}

struct DriverBindingCapture {
    let witness: DriverBindingWitness
    let endedAt: Double
    let window: DriverObject
    let bounds: CGRect
    let menu: DriverNode?
    let links: [DriverSettleNodeKey: DriverBindingLink]
}

extension DriverInventory {
    // Fact e: the pid's on-screen CG windows on every layer. A popover, a
    // pop-up's menu or an open menu adds a window of the same pid.
    func onScreenWindowIDs(pid: Int) -> Set<String>? {
        if let fixture = fixture {
            let rows = fixture["cgWindows"] as? [DriverObject] ?? fixture["windows"] as? [DriverObject] ?? []
            return Set(rows.filter { driverInteger($0["pid"]) == pid && driverBoolean($0["onScreen"]) != false }
                .compactMap { $0["windowId"] as? String })
        }
        guard let rows = Self.windowList([.optionOnScreenOnly, .excludeDesktopElements]),
              rows.count <= 10_000 else { return nil }
        return Set(rows.filter { driverInteger($0[kCGWindowOwnerPID as String]) == pid }
            .compactMap { driverInteger($0[kCGWindowNumber as String]).map(String.init) })
    }
    func pointerWindows(_ pid: Int, menu: Bool, all: Bool = true) -> [AppWindow]? {
        let rows = fixture.map { fixture in
            (fixture["cgWindows"] as? [DriverObject] ?? fixture["windows"] as? [DriverObject] ?? []).map { row -> DriverObject in
                ["kCGWindowNumber": Int(row["windowId"] as? String ?? "") ?? 0, "kCGWindowOwnerPID": row["pid"] ?? 0,
                 "kCGWindowLayer": row["layer"] ?? 0, "kCGWindowIsOnscreen": row["onScreen"] ?? true,
                 "kCGWindowName": row["title"] ?? "", "kCGWindowBounds": driverRect(row["bounds"])?.dictionaryRepresentation as Any]
            }
        }
        return Self.appWindows(pid: pid, includeOffScreen: all, levels: menu ? [AppWindow.menu] : nil, rows: rows, limit: 10_000)
    }

    enum MenuWindow { case document, popup(UInt32, CGRect) }
    func menuWindow(pid: pid_t, frame: CGRect?, point: CGPoint, menu: Bool = true) -> MenuWindow? {
        guard let rows = pointerWindows(Int(pid), menu: menu) else { return nil }
        let shown = rows.filter(\.onScreen)
        if shown.isEmpty { return .document }
        guard let frame else { return nil }
        func numbered(_ row: AppWindow) -> Bool { (row.id.flatMap(UInt32.init(exactly:)) ?? 0) > 0 }
        let matches = rows.filter { numbered($0) && $0.bounds.map { driverSameBounds($0, frame) } == true }
        // Two overlapping shells stay unfolded. An exact AXMenu can still name its unique covered NSWindow.
        guard matches.count == 1, let row = matches.first, let bounds = row.bounds, bounds.contains(point),
              let id = row.id.flatMap(UInt32.init(exactly:)), id > 0,
              menu ? shown.contains(where: { numbered($0) && $0.bounds?.contains(bounds) == true }) :
                (row.onScreen || row.candidate != nil) && (driverWindowLayer(row.layer) || row.layer == AppWindow.menu)
        else { return nil }
        return .popup(id, bounds)
    }
}

extension DriverCore {
    // A read without a witness walks the rows without reusing action names.
    func bindingWitness(_ bound: DriverBoundWindow, request: DriverRequest) -> DriverBindingWitness? {
        guard let pid = driverInteger(bound.window["pid"]) else { return nil }
        let sequence = person.inputSequence()
        guard let windows = inventory.onScreenWindowIDs(pid: pid),
              let attrs = try? bound.root.attributes([kAXChildrenAttribute, "AXSheets"], request: request, strict: true),
              (attrs["AXSheets"] as? [Any] ?? []).isEmpty,
              let children = try? bound.root.children(request, limit: 10_000, cached: attrs[kAXChildrenAttribute]), !children.1,
              let focused = bindingFocusedWindow(bound, pid: pid, request: request) else { return nil }
        var barItems = [DriverNode](), barPrints = [[String: String]]()
        if let menu = bound.menu {
            guard let items = try? menu.children(request, limit: 256), !items.1 else { return nil }
            for item in items.0 {
                // One batch per bar item: its selection and its printed row.
                guard let state = try? item.attributes(driverBindingBarAttributes, request: request, strict: true),
                      driverBoolean(state[kAXSelectedAttribute]) != true else { return nil }
                barItems.append(item); barPrints.append(driverCoordinateIdentity(state, attributes: driverBindingBarAttributes))
            }
        }
        return DriverBindingWitness(inputSequence: sequence, windows: windows, rootChildren: children.0, focusedWindow: focused,
                                    barItems: barItems, barPrints: barPrints)
    }
    private func bindingFocusedWindow(_ bound: DriverBoundWindow, pid: Int, request: DriverRequest) -> DriverNode? {
        if let fixture = inventory.fixture {
            guard let id = fixture["focusedWindow"] as? String, id != bound.window["windowId"] as? String else { return bound.root }
            guard let tree = (fixture["trees"] as? DriverObject)?[id] as? DriverObject else { return nil }
            return DriverNode(fake: tree, path: "focused/" + id)
        }
        let app = DriverNode(AXUIElementCreateApplication(pid_t(pid)))
        guard let attrs = try? app.attributes([kAXFocusedWindowAttribute], request: request, strict: true),
              let value = attrs[kAXFocusedWindowAttribute], CFGetTypeID(value as CFTypeRef) == AXUIElementGetTypeID() else { return nil }
        let node = DriverNode(value as! AXUIElement)
        return node.pid() == pid_t(pid) ? node : nil
    }
}
