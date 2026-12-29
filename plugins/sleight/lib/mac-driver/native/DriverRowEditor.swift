import Foundation
import ApplicationServices
struct DriverRowAppAccess {
    let app: DriverNode
    let attributes: ([String], DriverRequest, _ editing: Bool) throws -> DriverRowFocusSample
    // The rows a list shows now.
    var rows: (DriverNode, DriverRequest) throws -> [DriverNode] = { list, request in
        let shown = try list.attributes(["AXVisibleRows"], request: request)["AXVisibleRows"] as? [AXUIElement] ?? []
        return try shown.isEmpty ? list.children(request, limit: 256).0 : shown.prefix(256).map(DriverNode.init)
    }

    static func live(_ pid: Int32) -> DriverRowAppAccess {
        let app = DriverNode(AXUIElementCreateApplication(pid))
        return DriverRowAppAccess(
            app: app,
            attributes: { names, request, editing in
                try DriverRowFocusSample.read(app, names: names, pid: pid,
                                              request: request, editing: editing)
            }
        )
    }
}
struct DriverRowFocusSample {
    let nodes: [String: DriverNode]
    let windowError: Int32?
    let reportedMain: DriverNode?
    subscript(_ attribute: String) -> DriverNode? { nodes[attribute] }
    var window: DriverNode? { self[kAXFocusedWindowAttribute] }
    var main: DriverNode? { self[kAXMainWindowAttribute] }

    static func read(_ app: DriverNode, names: [String], pid: Int32, request: DriverRequest, editing: Bool, before deadline: Double? = nil) throws -> Self {
        var windowError: Int32?
        let raw = try app.attributes(names, request: request, strict: true,
                                     optionalErrors: editing ? [kAXFocusedWindowAttribute] : [], before: deadline) { name, error in
            if editing && name == kAXFocusedWindowAttribute { windowError = error }
        }
        let reported = raw.compactMapValues(driverRowAXNode)
        let nodes = app.fake != nil ? reported : reported.filter { $0.value.pid() == pid }
        return Self(nodes: nodes, windowError: windowError, reportedMain: reported[kAXMainWindowAttribute])
    }
}

private func driverRowAXNode(_ value: Any) -> DriverNode? {
    if let fixture = value as? DriverNode { return fixture }
    guard CFGetTypeID(value as CFTypeRef) == AXUIElementGetTypeID() else { return nil }
    return DriverNode(value as! AXUIElement)
}
enum DriverRowKey { case select(DriverNode, Bool), open, selectAll(DriverNode, CFRange), cancel, text(String) }
// Finder sorts a renamed row away a moment later. A click at a place from the read then hit the neighbour, and Return opened
// its name: a4.txt got the name meant for a3.txt (2026-12-25). The editor itself can't say whose name it holds. So the file
// Claude's read named has to be the only selected one before Return, and the one being edited before any text.
struct DriverRowProof {
    let row: DriverNode, list: DriverNode, file: String, request: DriverRequest, rows: (DriverNode, DriverRequest) throws -> [DriverNode]

    // Nil only for a list whose rows carry no file, in the read or now: other apps' lists stay as they were. A row without its
    // file in a list of files can't be proven, so it is refused.
    init?(_ row: DriverElement, map: DriverReadMap?, request: DriverRequest, moved: DriverFault,
          rows: @escaping (DriverNode, DriverRequest) throws -> [DriverNode]) throws {
        guard let map, let list = row.parent else { return nil }
        func owner(_ field: DriverElement) -> DriverElement? { // the row a name field stands in, straight or through a cell
            var above = field.parent
            for _ in 0..<2 {
                guard let next = map.elements.values.first(where: { above?.same($0.node) == true }) else { return nil }
                if next.role == "AXRow" { return next }
                above = next.parent
            }
            return nil
        }
        let names = map.elements.values.filter { $0.role == "AXTextField" && Self.file($0.menuIdentity) != nil }
        if let name = names.first(where: { owner($0)?.node.same(row.node) == true }), let file = Self.file(name.menuIdentity) {
            (self.row, self.list, self.file, self.request, self.rows) = (row.node, list, file, request, rows)
            return
        }
        let live = (try? rows(list, request)) ?? []
        if names.contains(where: { owner($0)?.parent?.same(list) == true }) || live.contains(where: { !Self.files(in: $0, request: request).isEmpty }) { throw moved }
        return nil
    }
    private static func file(_ identity: [String: String]) -> String? {
        identity[kAXURLAttribute].flatMap { ["missing", "unsupported"].contains($0) ? nil : $0 }
    }
    // The files that a row's own fields name now.
    private static func files(in row: DriverNode, request: DriverRequest) -> [String] {
        guard let cells = try? row.children(request, limit: 2).0 else { return [] }
        let fields = cells + (cells.first.flatMap { try? $0.children(request, limit: 8).0 } ?? [])
        return fields.compactMap { field in
            (try? field.attributes([kAXURLAttribute], request: request)).flatMap { file(driverCoordinateIdentity($0, attributes: [kAXURLAttribute])) }
        }
    }
    // Every file the list shows, where ours is, and which rows are selected. Nil for the selection when a row doesn't say.
    func look() throws -> (files: Set<String>, row: DriverNode?, selected: [DriverNode]?) {
        var files = Set<String>(), here: DriverNode?, selected: [DriverNode]? = []
        for node in try rows(list, request) {
            let facts = (try? node.attributes([kAXRoleAttribute, kAXSelectedAttribute], request: request)) ?? [:]
            if let role = facts[kAXRoleAttribute] as? String, role != "AXRow" { continue }
            let shown = Self.files(in: node, request: request)
            files.formUnion(shown)
            if shown.contains(file) { here = node }
            guard let on = driverBoolean(facts[kAXSelectedAttribute]) else { selected = nil; continue }
            if on { selected?.append(node) }
        }
        return (files, here, selected)
    }
    // Before Return: our file's row is the only selected one. Returns the files the list shows then.
    func alone() throws -> Set<String>? {
        let seen = try look()
        guard let here = seen.row, seen.selected?.count == 1, seen.selected?[0].same(here) == true else { return nil }
        return seen.files
    }
    // Finder takes the name field out of a row while its name is edited, and the editor hangs under the app (2026-12-25). So ours is
    // the one if exactly our file has gone from the list, the only selected row has no name, and the editor stands in it.
    func edited(_ editor: DriverNode, before: Set<String>) throws -> Bool {
        let seen = try look()
        guard before.subtracting(seen.files) == [file], seen.selected?.count == 1, let open = seen.selected?.first,
              Self.files(in: open, request: request).isEmpty, let frame = try? open.frame(request), let field = try? editor.frame(request) else { return false }
        return frame.minY - 2 <= field.midY && field.midY <= frame.maxY + 2
    }
    func wait(_ holds: () throws -> Bool) throws -> Bool {
        let until = ProcessInfo.processInfo.systemUptime + 0.4
        while try !holds() { if ProcessInfo.processInfo.systemUptime > until { return false }; try request.pause(0.02) }
        return true
    }
}

extension DriverCore {
    func fillRow(_ request: DriverRequest, text: String, number: Int,
                 send: (DriverRowKey) throws -> Void) throws {
        let bound = try boundWindow(request.params, request: request)
        guard let pid = driverInteger(bound.window["pid"]).flatMap(Int32.init(exactly:)), pid > 0,
              let application = rowEditorApp ?? (inventory.fixture == nil ? .live(pid) : nil)
        else { throw DriverFault("AX_UNAVAILABLE", site: .rowEditorReadIncomplete) }
        var target = request.params
        target["target"] = number
        let row = try resolveElement(target, request: request, requireFrame: false)
        guard row.role == "AXRow" else { throw DriverFault("INVALID_PARAMS", site: .rowEditorOutlineRequired) }
        guard !row.secure else { throw DriverFault("SECURE_FIELD", site: .rowEditorSecureField) }
        try aimInput(bound, request: request)
        // A late or refused write is no proof either way. The next look decides.
        func write(_ key: DriverRowKey) throws {
            do { try send(key) } catch let fault as DriverFault where fault.code == "ACTION_UNCONFIRMED" && !fault.unhealthy {}
        }
        let moved = DriverFault("TARGET_CHANGED", "TARGET_CHANGED step=keyboard-responder", site: .rowEditorDifferentRow)
        let proof = try DriverRowProof(row, map: (request.params["windowId"] as? String).flatMap { maps[$0] }, request: request, moved: moved, rows: application.rows)
        var before = try proof?.alone()
        if let proof, before == nil {
            let seen = try proof.look()
            guard let here = seen.row else { throw moved }
            for other in seen.selected ?? [] where !other.same(here) { try write(.select(other, false)) }
            try write(.select(here, true))
            guard try proof.wait({ before = try proof.alone(); return before != nil }) else { throw moved }
        }
        try send(.open)
        // Return creates the editor asynchronously. Locate it without reading its contents.
        let deadline = ProcessInfo.processInfo.systemUptime + min(1, request.remaining)
        let editor: DriverNode
        while true {
            try request.check()
            if let field = try application.attributes([kAXFocusedUIElementAttribute], request, true)[kAXFocusedUIElementAttribute] {
                let attrs = try field.attributes([kAXRoleAttribute, kAXSubroleAttribute], request: request,
                                                  strict: true, optionalErrors: [kAXSubroleAttribute])
                let role = attrs[kAXRoleAttribute] as? String
                guard !driverRoleIsSecure(role, attrs[kAXSubroleAttribute] as? String) else {
                    throw DriverFault("SECURE_FIELD", site: .rowEditorSecurityUnreadable)
                }
                if role == "AXTextField" || role == "AXTextArea" { editor = field; break }
            }
            guard ProcessInfo.processInfo.systemUptime < deadline else {
                throw DriverFault("STALE_ELEMENT", site: .rowEditorEditorNotFocused)
            }
            try request.pause(0.02)
        }
        if let proof, let before, try !proof.wait({ try proof.edited(editor, before: before) }) {
            try send(.cancel)
            throw DriverFault("TARGET_CHANGED", moved.message, site: .rowEditorEditorMoved)
        }
        // Finder leaves the ending out of the editor's first selection, and Command-A does nothing while another app is in front:
        // "blue.txt" over berry.txt became blue.txt.txt (2026-12-25). Select by count, prove it, or end the edit unchanged.
        let until = ProcessInfo.processInfo.systemUptime + 0.3
        while true {
            let attrs = try editor.attributes([kAXNumberOfCharactersAttribute, kAXSelectedTextRangeAttribute], request: request)
            let count = driverInteger(attrs[kAXNumberOfCharactersAttribute]) ?? -1
            if count >= 0, DriverPauseFacts.range(attrs[kAXSelectedTextRangeAttribute]) == NSRange(location: 0, length: count) { break }
            guard count >= 0, ProcessInfo.processInfo.systemUptime < until else {
                try send(.cancel)
                throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=row-selection-unconfirmed", site: .rowEditorSelectionUnconfirmed)
            }
            try write(.selectAll(editor, CFRange(location: 0, length: count)))
            try request.pause(0.02)
        }
        for character in text { try send(.text(String(character))) }
        // The caller's Return may only follow while this editor still has the keys. If it doesn't, some of the text may be in the
        // name already, and the reply says so (delivery "unknown"). No Escape: it would go to whatever has the keys now.
        if proof != nil, try application.attributes([kAXFocusedUIElementAttribute], request, true)[kAXFocusedUIElementAttribute]?.same(editor) != true {
            throw DriverFault("TARGET_CHANGED", moved.message, site: .rowEditorFocusChanged)
        }
        // nat2: the caller commits with its own Return, as on the engine path and as fill leaves any field. Both
        // recorded Glide rename runs (int2, int3pair round 2) pressed Return after fill, and a second Return reopened
        // the editor.
    }
}
