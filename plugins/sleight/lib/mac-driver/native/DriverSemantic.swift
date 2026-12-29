import AppKit
import ApplicationServices

// DriverMain owns an inert semantic adapter while its methods remain disabled.
var driverSemanticAdapter: DriverSemantic?

// Only the AX message runs off-queue. The caller keeps ownership of cleanup
// and checks Stop every 5 ms while a slow application processes its press.
// A1 (sleight-arch, after ggate2's stop): "Discovery, the critical reads [...]
// and the gate's decision all run on the worker that issues the AXPress, under
// the post's one absolute deadline [...]. If any has changed or expired, nothing
// is sent and the delivery is not-sent. The caller polls Stop while it waits and
// never treats an expired call as in flight. Only an AXPress that has started
// when Stop arrives is maybe-sent." The worker is queued, invoking or returned.
// Cancelling queued work makes the worker skip `press`, and the worker reads
// the absolute deadline itself at entry. 600 ms remains the completion bound.
final class DriverMenuPress {
    private enum State { case queued, invoking, returned, cancelled }
    private let lock = NSLock()
    private let ready = DispatchSemaphore(value: 0)
    private var state = State.queued
    private var outcome: Result<Void, Error>?
    // The gate schedules its own commandPress decision here (core b0b36afe1).
    static func enqueueGateDecision(_ decision: @escaping () -> Void) {
        DispatchQueue.global(qos: .userInitiated).async(execute: decision)
    }
    #if SLEIGHT_DRIVER_FIXTURES
    // Holds a worker before it reads its state (the A1 delayed-worker control).
    static var fixtureBeforeEntry: (() -> Void)?
    #endif
    // `press` receives the time left before `deadline`, read on the worker at entry.
    static func run(deadline: Double, check: () throws -> Void,
                    press: @escaping (Double) throws -> Void) throws {
        let start = ProcessInfo.processInfo.systemUptime
        // The post's one absolute deadline. 600 ms is the outer completion bound and never extends the request's.
        let end = min(deadline, start + 0.6)
        guard end > start else { throw expired() }
        try check()
        let work = DriverMenuPress()
        #if SLEIGHT_DRIVER_FIXTURES
        let hold = fixtureBeforeEntry
        #endif
        DispatchQueue.global().async {
            #if SLEIGHT_DRIVER_FIXTURES
            hold?()
            #endif
            work.lock.lock()
            let entry = ProcessInfo.processInfo.systemUptime
            guard work.state == .queued, entry < end else {
                if work.state == .queued { work.state = .cancelled; work.outcome = .failure(expired()) }
                work.lock.unlock(); work.ready.signal(); return
            }
            work.state = .invoking
            work.lock.unlock()
            let result = Result { try press(end - entry) }
            work.lock.lock(); work.outcome = result; work.state = .returned; work.lock.unlock()
            work.ready.signal()
        }
        do {
            while true {
                try check()
                if work.ready.wait(timeout: .now() + 0.005) == .success {
                    try check()
                    work.lock.lock(); let result = work.outcome!; work.lock.unlock()
                    try result.get(); return
                }
                if ProcessInfo.processInfo.systemUptime >= end {
                    // A worker that never started is expired, not in flight.
                    work.lock.lock(); let queued = work.state == .queued; if queued { work.state = .cancelled }; work.lock.unlock()
                    if queued { throw expired() }
                    throw DriverFault("ACTION_UNCONFIRMED", unhealthy: true, site: .semanticActionUnconfirmed)
                }
            }
        } catch {
            work.lock.lock()
            let invoked = work.state != .queued && work.state != .cancelled
            let pending = work.state == .invoking
            if work.state == .queued { work.state = .cancelled }
            work.lock.unlock()
            // Retire the helper if the AX call still owns an outstanding reply.
            // It cannot carry an unobserved completion into another action.
            if pending, let cause = error as? DriverFault {
                var fault = DriverFault(cause.code, cause.message, unhealthy: true, site: .semanticFault)
                fault.disposition = cause.disposition; throw fault
            }
            // Queued work that never reached `press` sent nothing for this effect.
            if !invoked, var fault = error as? DriverFault {
                fault.disposition["commandPress"] = "not-sent"
                throw fault
            }
            throw error
        }
    }
    private static func expired() -> DriverFault {
        var fault = DriverFault("DEADLINE_EXCEEDED", site: .semanticDeadlineExceeded)
        fault.disposition["commandPress"] = "not-sent"
        return fault
    }
}

private enum DriverValueFocusFault: Error { case malformedRelation }
private struct DriverFocusLost: Error { let reply: DriverObject }
struct DriverSemanticAccess {
    var attributes: (DriverNode, [String], DriverRequest) throws -> DriverObject
    var isSettable: (DriverNode, String, DriverRequest) throws -> Bool
    var fixtureWrite: (DriverNode, String, Any, DriverRequest) throws -> Void
    var actionNames: (DriverNode, DriverRequest) throws -> [String]
    var secondaryActions: (DriverNode, DriverRequest) throws -> [(label: String, action: String)]
    var fixtureAction: (DriverNode, String, DriverRequest) throws -> Void
    var parent: (DriverNode, DriverRequest) throws -> DriverNode?
    var children: (DriverNode, DriverRequest) throws -> [DriverNode]
    var focused: (DriverBoundWindow, DriverRequest) throws -> DriverNode?
    var fieldFocus: ((DriverBoundWindow, DriverRequest) throws -> DriverNode?)?

    init(attributes: @escaping (DriverNode, [String], DriverRequest) throws -> DriverObject,
         isSettable: @escaping (DriverNode, String, DriverRequest) throws -> Bool,
         set: @escaping (DriverNode, String, Any, DriverRequest) throws -> Void,
         actionNames: @escaping (DriverNode, DriverRequest) throws -> [String],
         secondaryActions: @escaping (DriverNode, DriverRequest) throws -> [(label: String, action: String)],
         perform: @escaping (DriverNode, String, DriverRequest) throws -> Void,
         parent: @escaping (DriverNode, DriverRequest) throws -> DriverNode?,
         children: @escaping (DriverNode, DriverRequest) throws -> [DriverNode],
         focused: @escaping (DriverBoundWindow, DriverRequest) throws -> DriverNode?,
         fieldFocus: ((DriverBoundWindow, DriverRequest) throws -> DriverNode?)? = nil) {
        self.attributes = attributes
        self.isSettable = isSettable
        fixtureWrite = set
        self.actionNames = actionNames
        self.secondaryActions = secondaryActions
        fixtureAction = perform
        self.parent = parent
        self.children = children
        self.focused = focused
        self.fieldFocus = fieldFocus
    }

    private static func appFocus(_ bound: DriverBoundWindow, _ request: DriverRequest, strict: Bool) throws -> DriverNode? {
        guard bound.root.ax != nil, let pid = driverInteger(bound.window["pid"]) else { return nil }
        let app = DriverNode(AXUIElementCreateApplication(pid_t(pid)))
        return try readAppFocus(app, request: request, strict: strict)
    }

    static func readAppFocus(_ app: DriverNode, request: DriverRequest, strict: Bool) throws -> DriverNode? {
        let attrs = try app.attributes([kAXFocusedUIElementAttribute], request: request, strict: strict)
        guard let raw = attrs[kAXFocusedUIElementAttribute] else { return nil }
        guard CFGetTypeID(raw as CFTypeRef) == AXUIElementGetTypeID() else {
            if strict { throw DriverValueFocusFault.malformedRelation }
            return nil
        }
        return DriverNode(raw as! AXUIElement)
    }

    static var system: DriverSemanticAccess {
        DriverSemanticAccess(attributes: { node, names, request in
            var attrs = try node.attributes(names, request: request, strict: true, optionalErrors: [kAXSubroleAttribute, kAXDescriptionAttribute])
            if let raw = attrs[kAXSelectedTextRangeAttribute], CFGetTypeID(raw as CFTypeRef) == AXValueGetTypeID() {
                var range = CFRange()
                guard AXValueGetType(raw as! AXValue) == .cfRange,
                      AXValueGetValue(raw as! AXValue, .cfRange, &range) else { throw DriverFault("AX_UNAVAILABLE", site: .semanticAxUnavailable) }
                attrs[kAXSelectedTextRangeAttribute] = [range.location, range.length]
            }
            return attrs
        }, isSettable: { try $0.settable($1, request: $2) }, set: { _, _, _, _ in
            throw DriverInputTicket.missing("semantic-write-purpose")
        }, actionNames: { node, request in
            try node.timeout(request)
            guard let ax = node.ax else { throw DriverFault("ACTION_UNSUPPORTED", site: .semanticActionUnsupported2) }
            var names: CFArray?
            let status = AXUIElementCopyActionNames(ax, &names)
            guard status == .success, let result = names as? [String] else { var fault = DriverFault("AX_UNAVAILABLE", site: .semanticAxUnavailable3); fault.axError = status.rawValue; throw fault }
            return result
        }, secondaryActions: { try $0.secondaryActions($1) }, perform: { _, _, _ in
            throw DriverInputTicket.missing("semantic-action-purpose")
        }, parent: { node, request in
            let attrs = try node.attributes([kAXParentAttribute], request: request, strict: true)
            guard let raw = attrs[kAXParentAttribute], CFGetTypeID(raw as CFTypeRef) == AXUIElementGetTypeID() else { return nil }
            return DriverNode(raw as! AXUIElement)
        }, children: { node, request in
            let (children, truncated) = try node.children(request, limit: 256)
            guard !truncated else { throw DriverFault("ACTION_UNSUPPORTED", site: .semanticActionUnsupported4) }
            return children
        }, focused: { try appFocus($0, $1, strict: false) },
           fieldFocus: { try appFocus($0, $1, strict: true) })
    }
}

final class DriverSemantic {
    typealias Guard = (DriverRequest, DriverCore) throws -> Void
    static let methods = ["setValue", "selectText", "performSecondaryAction", "paste"]
    static let textLimit = driverSemanticTextLimit
    let access: DriverSemanticAccess
    let beforeInput: Guard
    typealias Qualification = (DriverBoundWindow, DriverElement, DriverStrictTextPath, String) -> Bool
    typealias UnicodeSender = (DriverRequest, DriverCore, Int32, String) throws -> Void
    private let qualification: Qualification
    private let sendUnicode: UnicodeSender?
    private let pause: (Double) -> Void
    private let menuFocus: DriverFocusBelief?
    private let valueClock: () -> Double
    private let valueWait: (Double) -> Void

    #if SLEIGHT_DRIVER_FIXTURES
    static var fixtureStartup: ((DriverObject) -> DriverSemantic)?
    #endif
    static func startup(fixture: DriverObject?) -> DriverSemantic? {
        #if SLEIGHT_DRIVER_FIXTURES
        // Existing stdin fixtures must never inspect the real clipboard bank.
        if let fixture = fixture { return fixtureStartup?(fixture) }
        #endif
        return DriverSemantic(beforeInput: { _, _ in throw DriverFault("ACTION_UNSUPPORTED", site: .semanticActionUnsupported5) })
    }

    init(access: DriverSemanticAccess = .system,
         qualification: @escaping Qualification = { _, _, _, _ in false },
         beforeInput: @escaping Guard,
         sendUnicode: UnicodeSender? = nil,
         menuFocus: DriverFocusBelief? = nil,
         valueClock: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime },
         valueWait: @escaping (Double) -> Void = { Thread.sleep(forTimeInterval: $0) },
         pause: @escaping (Double) -> Void = { Thread.sleep(forTimeInterval: $0) }) {
        self.access = access; self.qualification = qualification
        self.beforeInput = beforeInput; self.sendUnicode = sendUnicode; self.pause = pause
        self.menuFocus = menuFocus; self.valueClock = valueClock; self.valueWait = valueWait
    }
    func shutdown() {} // No clipboard state or recovery callback to drain.
    func register(in runtime: DriverRuntime) {
        for method in Self.methods {
            runtime.registerAction(method: method, handler: { [self] request, core in try handle(request, core: core) })
        }
    }
    private func text(_ value: Any?, empty: Bool = true) throws -> String {
        guard let value = value as? String, (empty || !value.isEmpty), Self.withinTextLimit(value) else { throw DriverFault("INVALID_PARAMS", site: .semanticInvalidParams) }
        return value
    }
    private func target(_ value: Any) throws {
        if let object = value as? DriverObject, object.count == 1, driverBoolean(object["focused"]) == true { return }
        if let n = driverInteger(value), n >= 0 { return }
        if let object = value as? DriverObject, object.count == 1,
           let key = object.keys.first, ["id", "label"].contains(key),
           let value = object[key] as? String, !value.isEmpty, value.utf16.count <= 16_384 { return }
        throw DriverFault("INVALID_PARAMS", site: .semanticInvalidParams2)
    }
    private func args(_ request: DriverRequest) throws -> [Any] {
        try request.keys(["windowId", "processStart", "args"], optional: request.operation == "setValue" ? ["readId", "personToken", "fillReadback", "openStep", "focusClick"] : ["readId", "personToken"])
        guard let args = request.params["args"] as? [Any] else { throw DriverFault("INVALID_PARAMS", site: .semanticInvalidParams3) }
        switch request.operation {
        case "setValue":
            guard args.count == 2 else { throw DriverFault("INVALID_PARAMS", site: .semanticInvalidParams4) }; try target(args[0])
            if args[1] is String { _ = try text(args[1]) }
            else if let number = args[1] as? NSNumber, number.doubleValue.isFinite { }
            else { throw DriverFault("INVALID_PARAMS", site: .semanticInvalidParams5) }
        case "selectText":
            guard args.count == 2 || args.count == 3 else { throw DriverFault("INVALID_PARAMS", site: .semanticInvalidParams6) }
            try target(args[0]); _ = try text(args[1], empty: false)
            if args.count == 3 {
                guard let options = args[2] as? DriverObject,
                      Set(options.keys).isSubset(of: ["prefix", "suffix", "selectionType"]) else { throw DriverFault("INVALID_PARAMS", site: .semanticInvalidParams7) }
                for key in ["prefix", "suffix"] where options[key] != nil { _ = try text(options[key]) }
                if let type = options["selectionType"] { guard ["text", "cursor_before", "cursor_after"].contains(type as? String ?? "") else { throw DriverFault("INVALID_PARAMS", site: .semanticInvalidParams8) } }
            }
        case "performSecondaryAction":
            guard args.count == 2 else { throw DriverFault("INVALID_PARAMS", site: .semanticInvalidParams9) }
            try target(args[0]); _ = try text(args[1], empty: false)
        case "paste":
            guard args.count == 1 || args.count == 2 else { throw DriverFault("INVALID_PARAMS", site: .semanticInvalidParams10) }
            _ = try text(args[0])
            if args.count == 2 {
                guard let options = args[1] as? DriverObject, Set(options.keys).isSubset(of: ["format"]),
                      options["format"] == nil || ["text", "md", "html"].contains(options["format"] as? String ?? "") else { throw DriverFault("INVALID_PARAMS", site: .semanticInvalidParams11) }
            }
        default: throw DriverFault("METHOD_NOT_FOUND", site: .semanticMethodNotFound)
        }
        return args
    }
    // Role/subrole and every ancestor are checked before any value access. This
    // also catches a field that became secure since the retained tree was read.
    // Chrome's own alert(), confirm() and prompt() are windows of their own, whose rows the page's window lists too. So a walk
    // can also end at the window right above a dialog that this read listed.
    private func isPageDialogWindow(_ node: DriverNode, _ role: String, below: DriverNode, _ element: DriverElement, _ map: DriverReadMap?) -> Bool {
        role == kAXWindowRole && node.pid() == element.root.pid() &&
            map?.elements.values.contains { $0.subrole == "AXApplicationDialog" && $0.node.same(below) } == true
    }
    private func readMap(_ request: DriverRequest, _ core: DriverCore) -> DriverReadMap? { (request.params["windowId"] as? String).flatMap { core.maps[$0] } }
    // Returns the node where the walk ended.
    @discardableResult
    private func nonsecure(_ element: DriverElement, request: DriverRequest, map: DriverReadMap? = nil) throws -> DriverNode {
        guard !element.secure else { throw DriverFault("SECURE_FIELD", site: .semanticSecureField) }
        var current = element.node, below = current
        for _ in 0..<66 {
            let attrs = try access.attributes(current, [kAXRoleAttribute, kAXSubroleAttribute], request)
            guard let role = attrs[kAXRoleAttribute] as? String else { throw DriverFault("STALE_ELEMENT", site: .semanticStaleElement4) }
            if role == "AXSecureTextField" || attrs[kAXSubroleAttribute] as? String == "AXSecureTextField" { throw DriverFault("SECURE_FIELD", site: .semanticSecureField2) }
            try valueEvidence(attrs, checkNames: false)
            if current.same(element.root) || isPageDialogWindow(current, role, below: below, element, map) { return current }
            let above: DriverNode?
            // The open menu of a web page's select hangs under no window: it can't name its parent (-25200, gsel6 17 of 17).
            // The walk ends there, in the window's own process, with every row below it checked.
            do { above = try access.parent(current, request) }
            catch let fault as DriverFault where role == "AXMenu" && fault.axError == AXError.failure.rawValue && current.pid() == element.root.pid() { return current }
            guard let parent = above else { throw DriverFault("STALE_ELEMENT", site: .semanticStaleElement5) }
            below = current; current = parent
        }
        throw DriverFault("STALE_ELEMENT", site: .semanticStaleElement6)
    }
    private let valueAttributes = [kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute,
        kAXDescriptionAttribute, kAXIdentifierAttribute, kAXHelpAttribute, "AXPlaceholderValue"]
    private func valueEvidence(_ attrs: DriverObject, checkNames: Bool = true, phoneEvidence: ((DriverObject) -> Void)? = nil) throws {
        guard let role = attrs[kAXRoleAttribute] as? String, !role.isEmpty else { throw DriverFault("STALE_ELEMENT", site: .semanticStaleElement7) }
        if role == "AXSecureTextField" || attrs[kAXSubroleAttribute] as? String == "AXSecureTextField" { throw DriverFault("SECURE_FIELD", site: .semanticSecureField3) }
        if checkNames { phoneEvidence?(attrs) }
        // Adapters can retain a raw subrole error. Only multiline text treats it as absent.
        if let value = attrs[kAXSubroleAttribute], !(value is NSNull), !(value is String) {
            guard CFGetTypeID(value as CFTypeRef) == AXValueGetTypeID(),
                  AXValueGetType(value as! AXValue) == .axError else { throw DriverFault("AX_UNAVAILABLE", site: .semanticAxUnavailable4) }
            if role != "AXTextArea" {
                var failure = AXError.failure
                _ = AXValueGetValue(value as! AXValue, .axError, &failure)
                var fault = DriverFault("AX_UNAVAILABLE", site: .semanticAxUnavailable5); fault.axError = failure.rawValue; throw fault
            }
        }
    }
    // Rechecks around provider queries need fresh field identity and parent
    // evidence. They reuse the ancestry proof instead of walking it again.
    private func valueField(_ element: DriverElement, plainText: Bool, request: DriverRequest,
                            attributes supplied: DriverObject? = nil, checkParent: Bool = true,
                            diagnose: Bool = false) throws {
        guard !element.secure else { throw DriverFault("SECURE_FIELD", site: .semanticSecureField5) }
        func labeled<T>(_ step: String, _ read: () throws -> T) throws -> T {
            do { return try read() }
            catch var fault as DriverFault {
                if diagnose && fault.code == "AX_UNAVAILABLE" { fault.disposition["step"] = step }
                throw fault
            }
        }
        let attrs = try labeled("set-value-field-read") { try supplied ?? access.attributes(element.node, valueAttributes, request) }
        try labeled("set-value-field-subrole") { try valueEvidence(attrs) }
        guard let role = attrs[kAXRoleAttribute] as? String, role == element.role else { throw DriverFault("STALE_ELEMENT", site: .semanticStaleElement8) }
        if plainText && role == "AXComboBox" {
            throw DriverFault("ACTION_UNSUPPORTED", "Click the combo box, type the text, then pick an option.", site: .semanticClick)
        }
        if plainText && (!["AXTextField", "AXTextArea", "AXSearchField"].contains(role) ||
            !["", "AXSearchField"].contains(attrs[kAXSubroleAttribute] as? String ?? "")) {
            throw DriverFault("ACTION_UNSUPPORTED", "setValue text requires a plain text field or text area.", site: .semanticSetValue)
        }
        let label = [driverClean(attrs[kAXTitleAttribute]), driverClean(attrs[kAXDescriptionAttribute])].first(where: { !$0.isEmpty }) ?? ""
        guard label == element.label, driverClean(attrs[kAXIdentifierAttribute]) == element.identifier else { throw DriverFault("STALE_ELEMENT", site: .semanticStaleElement9) }
        if checkParent, let retained = element.parent {
            let parent = try labeled("set-value-field-parent") { try access.parent(element.node, request) }
            guard let parent = parent, parent.same(retained) else { throw DriverFault("STALE_ELEMENT", site: .semanticStaleElement10) }
        }
    }
    // It proves the chain of roles, secure markers, pids and edges before and after the write. The result says whether
    // the element is inside a web page.
    @discardableResult
    private func valueTarget(_ element: DriverElement, plainText: Bool, request: DriverRequest, map: DriverReadMap? = nil, phoneEvidence: ((DriverObject) -> Void)? = nil) throws -> Bool {
        guard !element.secure else { throw DriverFault("SECURE_FIELD", site: .semanticSecureField6) }
        var current = element.node, seen = [DriverNode](), inPage = false, named = false
        for depth in 0..<66 {
            guard !seen.contains(where: { $0.same(current) }),
                  current.ax == nil || current.pid() == element.root.pid() else { throw DriverFault("STALE_ELEMENT", site: .semanticStaleElement12) }
            seen.append(current)
            let attrs = try access.attributes(current, valueAttributes, request)
            let role = attrs[kAXRoleAttribute] as? String ?? ""
            if role == "AXWebArea" { inPage = true }
            let boundary = current.same(element.root) ||
                ["AXWindow", "AXApplication", "AXWebArea", "AXSheet", "AXDialog", "AXAlert", "AXPopover"].contains(role)
            let names = [kAXTitleAttribute, kAXDescriptionAttribute, kAXIdentifierAttribute, kAXHelpAttribute, "AXPlaceholderValue"]
            var pin = false, hasName = false
            for key in names {
                guard let name = attrs[key] as? String, !name.isEmpty else { continue }
                hasName = true
                if name.range(of: #"(?i)\bpin\b"#, options: .regularExpression) != nil { pin = true }
            }
            try valueEvidence(attrs, checkNames: depth == 0 || !boundary && (!named || pin), phoneEvidence: phoneEvidence)
            if depth > 0 && (boundary || hasName) { named = true }
            if current.same(element.root) || isPageDialogWindow(current, role, below: seen[max(0, depth - 1)], element, map) { return inPage }
            guard let parent = try access.parent(current, request) else { throw DriverFault("STALE_ELEMENT", site: .semanticStaleElement13) }
            current = parent
        }
        throw DriverFault("STALE_ELEMENT", site: .semanticStaleElement15)
    }
    private func refuseMaskedValue(_ value: Any?) throws {
        let text = (value as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty && text.unicodeScalars.allSatisfy({ "•●*·".unicodeScalars.contains($0) }) { throw DriverFault("SECURE_FIELD", site: .semanticSecureField7) }
    }
    private func checked(_ request: DriverRequest, core: DriverCore, target: Any, focused: Bool = false) throws -> (DriverElement, DriverBoundWindow) {
        try request.check()
        try beforeInput(request, core)
        try request.check()
        // Check process start before the read map, matching pointer/keyboard binding.
        let bound = try core.boundWindow(request.params, request: request)
        var params = request.params; params["target"] = target
        let element = try core.resolveElement(params, request: request)
        if request.operation != "setValue" { try nonsecure(element, request: request, map: readMap(request, core)) }
        let activation = !request.inputAdmitted && ["click", "doubleClick", "performSecondaryAction"].contains(request.operation)
        let attrs = try access.attributes(element.node, [kAXEnabledAttribute] + (activation ? DriverKeyboard.clipboardMenuAttributes : []), request)
        if activation { try DriverKeyboard.refuseClipboardMenu(attrs, layout: element.node.fake == nil ? nil : [:]) }
        guard driverBoolean(attrs[kAXEnabledAttribute]) != false else { throw DriverFault("ELEMENT_DISABLED", site: .semanticElementDisabled) }
        try request.check()
        return (element, bound)
    }
    // A Command-click on a page list's option toggles that option alone through its own AXSelected, so it needs no
    // scrolling. A measurement run can pick the pointer route instead. Never try a second route after a sent toggle.
    func settingsSelectionRoute(_ request: DriverRequest) throws -> Int? {
        guard request.operation == "click", let args = request.params["args"] as? [Any], args.count == 2,
              let options = args[1] as? DriverObject, options["key"] != nil else { return nil }
        guard Set(options.keys) == ["key"], options["key"] as? String == "super",
              driverInteger(args[0]) != nil, request.ownSheet == nil else { throw DriverFault("ACTION_UNSUPPORTED", site: .semanticActionUnsupported6) }
        switch ProcessInfo.processInfo.environment["SLEIGHT_SETTINGS_SELECT_ROUTE"] {
        case "command-flag": return 2
        default: return 1
        }
    }

    func measureSettingsSelection(_ request: DriverRequest, core: DriverCore, route: Int,
                                  send: (DriverElement, DriverBoundWindow, Bool) throws -> DriverObject) throws -> DriverObject {
        var beforeCount = 0
        var firstDelta = [-1, -1, -1], secondDelta = [-1, -1, -1]
        var stage = 1
        defer {
            driverInputDiagnostic(["event": "settings-selection", "version": 1, "call": request.id,
                "route": route, "admitted": request.inputAdmitted ? 1 : 0, "stage": stage,
                "beforeCount": beforeCount, "first": firstDelta, "second": secondDelta])
        }
        guard let number = driverInteger((request.params["args"] as? [Any])?.first),
              let id = request.params["windowId"] as? String,
              let map = core.maps[id], !map.truncated else { throw DriverFault("ACTION_UNSUPPORTED", site: .semanticActionUnsupported8) }
        stage = 2
        guard let row = map.elements[number], !row.secure, let parent = row.parent,
              ["AXStaticText", "AXRow", "AXCell", "AXListItem"].contains(row.role) else {
            throw DriverFault("ACTION_UNSUPPORTED", site: .semanticActionUnsupported9)
        }
        stage = 3
        guard let list = map.elements.values.first(where: { $0.node.same(parent) }),
              ["AXList", "AXOutline", "AXTable"].contains(list.role), !list.secure else {
            throw DriverFault("ACTION_UNSUPPORTED", site: .semanticActionUnsupported10)
        }
        stage = 4
        let sequence = core.person.inputSequence()
        let (target, bound) = try checked(request, core: core, target: number)
        let pid = driverInteger(bound.window["pid"])
        guard target.node.same(row.node), map.root.same(bound.root), let pid = pid,
              try access.parent(row.node, request)?.same(list.node) == true,
              try access.children(row.node, request).isEmpty else { throw DriverFault("STALE_ELEMENT", site: .semanticStaleElement16) }

        stage = 5
        var ancestor = list.node
        var inWeb = false
        for _ in 0..<64 {
            try request.check()
            let attrs = try access.attributes(ancestor, [kAXRoleAttribute, kAXSubroleAttribute], request)
            try valueEvidence(attrs, checkNames: false)
            guard let role = attrs[kAXRoleAttribute] as? String,
                  !["AXSheet", "AXDialog", "AXAlert", "AXPopover"].contains(role),
                  !["AXSheet", "AXDialog", "AXSystemDialog"].contains(attrs[kAXSubroleAttribute] as? String ?? ""),
                  ancestor.pid().map(Int.init) == pid else { throw DriverFault("ACTION_UNSUPPORTED", site: .semanticActionUnsupported11) }
            if role == "AXWebArea" { inWeb = true }
            if ancestor.same(bound.root) { break }
            guard let next = try access.parent(ancestor, request) else { throw DriverFault("STALE_ELEMENT", site: .semanticStaleElement17) }
            ancestor = next
        }
        guard inWeb, ancestor.same(bound.root) else { throw DriverFault("ACTION_UNSUPPORTED", site: .semanticActionUnsupported12) }

        typealias Snapshot = (rows: Set<DriverSettleNodeKey>, selected: Set<DriverSettleNodeKey>)
        let rowKey = DriverSettleNodeKey(node: row.node)
        func snapshot() throws -> Snapshot {
            try request.check()
            guard core.person.inputSequence() == sequence,
                  try core.boundWindow(request.params, request: request).root.same(bound.root),
                  try access.attributes(list.node, [kAXRoleAttribute], request)[kAXRoleAttribute] as? String == list.role,
                  try access.parent(row.node, request)?.same(list.node) == true else { throw DriverFault("TARGET_CHANGED", "TARGET_CHANGED step=binding-link", site: .semanticTargetChanged) }
            let children = try access.children(list.node, request)
            guard children.count <= 256 else { throw DriverFault("ACTION_UNSUPPORTED", site: .semanticActionUnsupported13) }
            var rows = Set<DriverSettleNodeKey>(), selected = Set<DriverSettleNodeKey>()
            for child in children {
                try request.check()
                let attrs = try access.attributes(child, [kAXRoleAttribute, kAXSubroleAttribute, kAXEnabledAttribute, kAXSelectedAttribute], request)
                guard child.pid().map(Int.init) == pid else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=pid", site: .semanticIdentityChanged) }
                if child.same(row.node) {
                    try valueEvidence(attrs, checkNames: false)
                    guard attrs[kAXRoleAttribute] as? String == row.role,
                          driverBoolean(attrs[kAXEnabledAttribute]) != false else { throw DriverFault("TARGET_CHANGED", "TARGET_CHANGED step=binding-link", site: .semanticTargetChanged2) }
                }
                if let isSelected = driverBoolean(attrs[kAXSelectedAttribute]) {
                    let key = DriverSettleNodeKey(node: child)
                    guard rows.insert(key).inserted else { throw DriverFault("TARGET_CHANGED", "TARGET_CHANGED step=binding-link", site: .semanticTargetChanged3) }
                    if isSelected { selected.insert(key) }
                } else if attrs[kAXSelectedAttribute] != nil { throw DriverFault("AX_UNAVAILABLE", site: .semanticAxUnavailable6) }
            }
            guard rows.contains(rowKey) else { throw DriverFault("ACTION_UNSUPPORTED", site: .semanticActionUnsupported14) }
            return (rows, selected)
        }
        stage = 6
        let before = try snapshot()
        beforeCount = before.selected.count
        guard sequence == core.person.inputSequence() else { throw DriverFault("PERSON_TOOK_OVER", site: .semanticPersonTookOver) }
        let expected = before.selected.symmetricDifference([rowKey])
        var first: Snapshot?, second: Snapshot?
        func counts(_ sample: Snapshot) -> [Int] {
            [sample.selected.contains(rowKey) == before.selected.contains(rowKey) ? 0 : 1,
             sample.selected.subtracting(before.selected).count,
             before.selected.subtracting(sample.selected).count]
        }
        stage = 7
        var result = try send(row, bound, expected.contains(rowKey))
        if ["sent-unverified", "sent-verified"].contains(result["delivery"] as? String ?? ""),
           result["requiresRead"] as? Bool != true, result["personTookOver"] as? Bool != true,
           result["focusChanged"] as? Bool != true {
            do {
                first = try snapshot()
                firstDelta = counts(first!)
                let firstAt = valueClock()
                let interval = 0.100
                if request.remaining > interval {
                    valueWait(interval)
                    try request.check()
                    if valueClock() >= firstAt + interval {
                        second = try snapshot()
                        if let second = second { secondDelta = counts(second) }
                    }
                }
            } catch let fault as DriverFault where !fault.unhealthy && fault.code != "USER_STOPPED" {
                // A failed measurement cannot be used as a retry instruction.
            }
        }
        result["settingsSelectionRoute"] = route
        let verified = first?.rows == before.rows && second?.rows == before.rows &&
            first?.selected == expected && second?.selected == expected && core.person.inputSequence() == sequence
        if verified {
            result["delivery"] = "sent-verified"
        } else {
            var fault = DriverFault("ACTION_UNCONFIRMED", site: .semanticActionUnconfirmed5)
            fault.disposition = ["delivery": "unknown", "retry": "read-first", "requiresRead": true,
                "settingsSelectionRoute": route,
                "changedRows": (second ?? first).map { $0.selected.symmetricDifference(before.selected).count } ?? -1]
            throw fault
        }
        return result
    }

    func writeSettingsSelection(_ request: DriverRequest, core: DriverCore) throws -> DriverObject {
        try measureSettingsSelection(request, core: core, route: 1) { row, bound, selected in
            try beforeInput(request, core)
            try nonsecure(row, request: request)
            guard try access.isSettable(row.node, kAXSelectedAttribute, request) else { throw DriverFault("VALUE_NOT_SETTABLE", site: .semanticValueNotSettable) }
            try request.admitInput()
            let ticket = try request.requireGateTicket()
            _ = try DriverGate.post(.ax(row.node, .setSelected(selected)), ticket) // X1
            request.recordBrowserPost()
            return result(bound.window, verified: false)
        }
    }

    // The settings combo lists its options under the combo or in the next
    // sibling list. Keep the actual AX objects through the post-click reads.
    func prepareComboChoice(_ request: DriverRequest, core: DriverCore) throws
        -> ((DriverObject) throws -> DriverObject)? {
        guard request.operation == "click", let args = request.params["args"] as? [Any],
              args.count == 1, let number = driverInteger(args[0]),
              let id = request.params["windowId"] as? String, let map = core.maps[id],
              !map.truncated, let row = map.elements[number], row.role == "AXStaticText",
              !row.label.isEmpty, let parent = row.parent,
              let list = map.elements.values.first(where: { $0.node.same(parent) && $0.role == "AXList" }),
              let owner = list.parent else { return nil }
        let container = map.elements.values.first { $0.node.same(owner) }
        let previous = map.elements.values.filter { $0.number < list.number && $0.parent?.same(owner) == true }
            .max { $0.number < $1.number }
        guard let combo = container?.role == "AXComboBox" ? container : previous,
              combo.role == "AXComboBox", combo.coordinateIdentity[kAXExpandedAttribute] != "b:0" else { return nil }

        let sequence = core.person.inputSequence()
        let (checkedRow, bound) = try checked(request, core: core, target: number)
        guard checkedRow.node.same(row.node), try access.parent(row.node, request)?.same(list.node) == true,
              try access.parent(list.node, request)?.same(owner) == true,
              try access.attributes(list.node, [kAXRoleAttribute], request)[kAXRoleAttribute] as? String == "AXList",
              try access.children(row.node, request).isEmpty,
              try access.children(list.node, request).contains(where: { $0.same(row.node) }) else { throw DriverFault("STALE_ELEMENT", site: .semanticStaleElement18) }
        if !owner.same(combo.node) {
            let siblings = try access.children(owner, request)
            guard let index = siblings.firstIndex(where: { $0.same(combo.node) }), index + 1 < siblings.count,
                  siblings[index + 1].same(list.node) else { throw DriverFault("STALE_ELEMENT", site: .semanticStaleElement19) }
        }
        try nonsecure(combo, request: request)
        let comboIdentity = try access.attributes(combo.node, valueAttributes + [kAXExpandedAttribute], request)
        try valueEvidence(comboIdentity)
        // Firefox can list the open options without an expanded flag. The
        // live list and its visible row prove ownership. Closing still needs
        // an explicit false flag on both post-click value samples.
        guard comboIdentity[kAXRoleAttribute] as? String == "AXComboBox",
              comboIdentity[kAXExpandedAttribute].map({ driverBoolean($0) == true }) != false else {
            throw DriverFault("STALE_ELEMENT", site: .semanticStaleElement20)
        }
        let option = try access.attributes(row.node, valueAttributes, request)
        try valueEvidence(option)
        guard option[kAXRoleAttribute] as? String == "AXStaticText" else { throw DriverFault("STALE_ELEMENT", site: .semanticStaleElement21) }
        let value = try access.attributes(row.node, [kAXValueAttribute], request)[kAXValueAttribute]
        let label = [option[kAXTitleAttribute], option[kAXDescriptionAttribute], value].map { driverClean($0) }
            .first { !$0.isEmpty }
        guard let label = label, label.utf16.elementsEqual(row.label.utf16), Self.withinTextLimit(label) else {
            throw DriverFault("STALE_ELEMENT", site: .semanticStaleElement22)
        }

        return { pointer in
            var out = pointer
            guard ["sent-unverified", "sent-verified"].contains(pointer["delivery"] as? String ?? "") else { return out }
            var matched = false
            if pointer["requiresRead"] as? Bool != true, pointer["personTookOver"] as? Bool != true,
               pointer["focusChanged"] as? Bool != true {
                do {
                    func sample() throws -> Bool {
                        try request.check()
                        guard core.person.inputSequence() == sequence,
                              try core.boundWindow(request.params, request: request).root.same(bound.root) else { return false }
                        try self.nonsecure(combo, request: request)
                        let attrs = try self.access.attributes(combo.node, self.valueAttributes + [kAXExpandedAttribute], request)
                        try self.valueEvidence(attrs)
                        guard attrs[kAXRoleAttribute] as? String == "AXComboBox",
                              driverBoolean(attrs[kAXExpandedAttribute]) == false,
                              let current = try self.access.attributes(combo.node, [kAXValueAttribute], request)[kAXValueAttribute] as? String,
                              Self.withinTextLimit(current) else { return false }
                        try self.refuseMaskedValue(current)
                        return current.utf16.elementsEqual(label.utf16)
                    }
                    let first = try sample()
                    let firstAt = self.valueClock()
                    let interval = 0.100
                    if request.remaining > interval {
                        self.valueWait(interval)
                        try request.check()
                        if self.valueClock() >= firstAt + interval {
                            let second = try sample()
                            matched = first && second && core.person.inputSequence() == sequence
                        }
                    }
                } catch let fault as DriverFault where !fault.unhealthy && fault.code != "USER_STOPPED" {
                    // The pointer already sent. This read cannot authorize a repeat.
                }
            }
            out["comboChoice"] = matched ? "chosen" : "value-changed"
            out["delivery"] = matched ? "sent-verified" : "sent-unverified"
            if !matched {
                out["requiresRead"] = true
                out["retry"] = "read-first"
                if out["reason"] == nil { out["reason"] = "value-changed" }
            }
            return out
        }
    }

    func result(_ window: DriverObject, verified: Bool) -> DriverObject {
        ["window": window, "delivery": verified ? "sent-verified" : "sent-unverified", "retry": "read-first", "personTookOver": false, "settled": false]
    }
    func disposition(_ error: Error, request: DriverRequest) -> DriverFault {
        var fault = error as? DriverFault ?? DriverFault("AX_UNAVAILABLE", site: .semanticAxUnavailable7)
        if fault.disposition["delivery"] == nil { fault.disposition["delivery"] = request.inputAdmitted ? "unknown" : "not-sent" }
        if fault.disposition["retry"] == nil { fault.disposition["retry"] = request.inputAdmitted ? "read-first" : "safe" }
        if request.operation == "paste" { fault.disposition["clipboard"] = "untouched" }
        return fault
    }
    private func handle(_ request: DriverRequest, core: DriverCore, fillTrace: FillReadbackTrace) throws -> DriverObject {
        // Fixed diagnostic labels distinguish provider evidence from AXValue write/read-back.
        var valueStep = "set-value-args"
        do {
            let args = try args(request)
            if request.operation == "paste" { return try paste(request, core: core, args: args) }
            valueStep = "set-value-resolve"
            let (element, bound) = try checked(request, core: core, target: args[0])
            switch request.operation {
            case "setValue":
                valueStep = "set-value-field"
                let inPage = try valueTarget(element, plainText: args[1] is String, request: request, map: readMap(request, core))
                valueStep = "set-value-settable"
                // Chrome calls a web page's choice settable and ignores the write, so refuse it as Safari does.
                let webChoice = inPage && ["AXCheckBox", "AXSwitch", "AXRadioButton"].contains(element.role)
                guard try !webChoice && access.isSettable(element.node, kAXValueAttribute, request) else {
                    var fault = DriverFault("VALUE_NOT_SETTABLE", site: .semanticValueNotSettable2)
                    if webChoice {
                        let now = (try? access.attributes(element.node, [kAXValueAttribute], request))?[kAXValueAttribute] as? NSNumber
                        fault.disposition["reason"] = "web-choice" + (["0": "-off", "1": "-on"][now?.stringValue ?? ""] ?? "")
                    }
                    throw fault
                }
                let fresh = element
                let retry = request.personUnitRetry
                defer { request.personUnitRetry = retry }
                func unsent(_ reason: String) -> DriverObject {
                    ["window": bound.window, "delivery": "not-sent", "retry": "safe", "personTookOver": false, "settled": false, "reason": reason]
                }
                if inPage, args[1] is String, let attempt = driverInteger(request.params["focusClick"]), !core.fillsUnfocused(bound.window) {
                    func missing(_ attempt: Int) throws -> String? {
                        if let reason = try missingFocus(element, attempt, request, core) { return reason }
                        // A page can turn a field into a password field when it gets the focus.
                        if attempt > 1 { try valueTarget(element, plainText: true, request: request) }
                        return nil
                    }
                    // Nothing is sent yet: the parent clicks the field and asks again.
                    if let reason = try missing(attempt) { return unsent(reason) }
                    // A write can wait for the person, who can move the focus meanwhile.
                    if let retry { request.personUnitRetry = { try retry(); if let reason = try missing(2) { throw DriverFocusLost(reply: unsent(reason)) } } }
                }
                valueStep = "set-value-send"
                let wanted = args[1] is String ? nil : (args[1] as? NSNumber)?.doubleValue
                let old = try element.role == "AXSlider" && wanted != nil ? sliderValue(element, request) : nil
                try request.admitInput()
                guard let value = try Self.exactGateValue(args[1]) else { throw DriverInputTicket.missing("semantic-value") }
                let ticket = try request.requireGateTicket()
                _ = try DriverGate.post(.ax(fresh.node, .setValue(value)), ticket) // X2
                if let old, let wanted { try stepSlider(element, from: old, to: wanted, request) }
                return result(bound.window, verified: false)
            case "selectText": return try select(request, core: core, element: element, window: bound.window, args: args)
            case "performSecondaryAction":
                let name = args[1] as! String
                try DriverKeyboard.refuseClipboardLabel(name); try DriverKeyboard.refusePasteLabel(name)
                guard let action = element.secondary[name], action != kAXPressAction,
                      !["AXShowAlternateUI", "AXShowDefaultUI"].contains(action),
                      try access.secondaryActions(element.node, request).contains(where: { $0.label == name && $0.action == action }) else { throw DriverFault("ACTION_UNSUPPORTED", site: .semanticActionUnsupported16) }
                let fresh = element
                if action == "AXShowMenu", try isSafariSelect(fresh, in: bound, request: request) {
                    return try openSafariPopup(fresh, in: bound, request: request, core: core, target: args[0])
                }
                try DriverKeyboard.refuseClipboardAction(action); try beforeInput(request, core); try request.check()
                try nonsecure(fresh, request: request)
                try request.admitInput()
                let effect = Self.gateEffect(action: action)
                let ticket = try request.requireGateTicket()
                _ = try DriverGate.post(.ax(fresh.node, effect), ticket) // X3
                return result(bound.window, verified: false)
            default: throw DriverFault("METHOD_NOT_FOUND", site: .semanticMethodNotFound2)
            }
        } catch let pause as DriverPersonPause { throw pause }
          catch let lost as DriverFocusLost { return lost.reply }
          catch {
            var fault = disposition(error, request: request)
            if request.operation == "setValue" { fault.disposition["clipboard"] = "untouched" }
            if request.operation == "setValue", fault.disposition["step"] == nil,
               (["AX_UNAVAILABLE", "VALUE_UNREADABLE", "ACTION_UNCONFIRMED"].contains(fault.code) || fault.code == "ACTION_UNSUPPORTED" && valueStep == "set-value-field") {
                fault.disposition["step"] = valueStep
            }
            throw fault
        }
    }
    // Without the focus, the text goes nowhere or replaces another field's (docs/known-problems.md), so the parent clicks
    // the field once. The page handles that click in its own time: attempt 2 watches for the focus for up to 300 ms.
    private func missingFocus(_ element: DriverElement, _ attempt: Int, _ request: DriverRequest, _ core: DriverCore) throws -> String? {
        func focused(_ node: DriverNode) throws -> Bool? {
            driverBoolean(try access.attributes(node, [kAXFocusedAttribute], request)[kAXFocusedAttribute])
        }
        guard try focused(element.node) == false else { return nil }
        if attempt == 1 { return "focus-click" }
        let end = valueClock() + 0.3
        while valueClock() < end {
            try request.check(); valueWait(0.01)
            if try focused(element.node) != false { return nil }
        }
        // The write would miss. It is held back only when another of the page's fields in this read says it has the focus.
        let fields = (request.params["windowId"] as? String).flatMap { core.maps[$0] }?.elements.values.filter {
            DriverBrowserKeys.textRoles.contains($0.role) && !$0.node.same(element.node) }
        for field in fields ?? [] {
            try request.check()
            guard let has = try? focused(field.node), has else { continue }
            var current: DriverNode? = field.node
            for _ in 0..<66 {
                guard let node = current else { break }
                if (try? access.attributes(node, [kAXRoleAttribute], request))?[kAXRoleAttribute] as? String == "AXWebArea" { return "focus-elsewhere" }
                current = try? access.parent(node, request)
            }
        }
        return nil
    }
    private func sliderValue(_ element: DriverElement, _ request: DriverRequest) throws -> Double? {
        (try access.attributes(element.node, [kAXValueAttribute], request)[kAXValueAttribute] as? NSNumber)?.doubleValue
    }
    // An app can accept a slider's value and keep the old one. The slider's own step actions still move it. The first
    // read ends this for a slider that took the value; only an unchanged one is watched, for at most 100 ms.
    private func stepSlider(_ element: DriverElement, from old: Double, to wanted: Double, _ request: DriverRequest) throws {
        func moved(from value: Double) throws -> Double? {
            let end = valueClock() + 0.1
            while true {
                guard let now = try sliderValue(element, request) else { return nil }
                if now != value { return now }
                guard valueClock() < end else { return nil }
                try request.check(); valueWait(0.005)
            }
        }
        let step = wanted > old ? kAXIncrementAction : kAXDecrementAction
        guard wanted != old, element.secondary.values.contains(step), try moved(from: old) == nil else { return }
        var value = old
        func take(_ step: String) throws -> Double? {
            let ticket = try request.requireGateTicket()
            _ = try DriverGate.post(.ax(element.node, .secondary(step)), ticket) // X16
            return try moved(from: value)
        }
        while wanted > old ? value < wanted : value > wanted, request.remaining > 1 {
            guard let next = try take(step) else { return }
            // The last step can pass the wanted value and end farther from it. Then the one before was the nearest.
            let farther = abs(next - wanted) >= abs(value - wanted)
            value = next
            if farther { _ = try take(step == kAXIncrementAction ? kAXDecrementAction : kAXIncrementAction); return }
        }
    }
    private func valueProofFault(_ reason: String) -> DriverFault {
        var fault = DriverFault("ACTION_UNCONFIRMED", "The requested AXValue could not be confirmed. Read the field before continuing.", site: .semanticThe)
        fault.disposition = ["clipboard": "untouched", "delivery": "unknown", "retry": "read-first", "valueReadback": reason]
        return fault
    }
    private static func equalValue(_ a: Any?, _ b: Any) -> Bool {
        if let b = b as? String { return (a as? String).map { sameText($0, b) } ?? false }
        guard let a = a as? NSNumber, let b = b as? NSNumber else { return false }
        // AX checkbox providers commonly return numeric 0/1 after a CFBoolean write.
        if CFGetTypeID(a) == CFBooleanGetTypeID() || CFGetTypeID(b) == CFBooleanGetTypeID() {
            return [0.0, 1.0].contains(a.doubleValue) && a.doubleValue == b.doubleValue
        }
        return a == b
    }
    private static func sameText(_ a: String, _ b: String) -> Bool { a.utf16.elementsEqual(b.utf16) }
    private static func withinTextLimit(_ value: String) -> Bool {
        // Stop at the first excess byte, including for non-ASCII providers.
        driverWithinSemanticTextLimit(value)
    }
    private func stringValue(_ element: DriverElement, request: DriverRequest) throws -> String {
        // Selection searches must use the same name and ancestry evidence as
        // setValue, including revealed-password fields with a plain AX role.
        try valueTarget(element, plainText: false, request: request)
        let count = try access.attributes(element.node, [kAXNumberOfCharactersAttribute], request)[kAXNumberOfCharactersAttribute]
        guard driverInteger(count).map({ $0 <= Self.textLimit }) != false else { throw DriverStrictText.unsupported() }
        try valueTarget(element, plainText: false, request: request)
        guard let value = try access.attributes(element.node, [kAXValueAttribute], request)[kAXValueAttribute] as? String,
              Self.withinTextLimit(value) else { throw DriverFault("ACTION_UNSUPPORTED", site: .semanticActionUnsupported18) }
        try refuseMaskedValue(value)
        try valueTarget(element, plainText: false, request: request)
        return value
    }
    private func range(_ element: DriverElement, value: String, request: DriverRequest) throws -> [Int] {
        try nonsecure(element, request: request)
        guard let raw = try access.attributes(element.node, [kAXSelectedTextRangeAttribute], request)[kAXSelectedTextRangeAttribute] as? [Any],
              raw.count == 2, let location = driverInteger(raw[0]), let length = driverInteger(raw[1]), location >= 0,
              length >= 0, location <= value.utf16.count, length <= value.utf16.count - location else { throw DriverFault("ACTION_UNSUPPORTED", site: .semanticActionUnsupported19) }
        let units = value as NSString
        func scalarBoundary(_ offset: Int) -> Bool {
            if offset == 0 || offset == units.length { return true }
            return !(0xD800...0xDBFF).contains(units.character(at: offset - 1)) ||
                   !(0xDC00...0xDFFF).contains(units.character(at: offset))
        }
        guard scalarBoundary(location), scalarBoundary(location + length) else { throw DriverStrictText.unsupported() }
        return [location, length]
    }
    private func select(_ request: DriverRequest, core: DriverCore, element: DriverElement, window: DriverObject, args: [Any]) throws -> DriverObject {
        let value = try stringValue(element, request: request), needle = args[1] as! String
        let options = args.count == 3 ? args[2] as! DriverObject : [:]
        let (match, matches) = try driverSelectionMatch(value, needle: needle, options: options, check: request.check)
        guard let found = match else { throw DriverFault("STALE_ELEMENT", site: .semanticStaleElement23) }
        guard matches == 1 else {
            var fault = DriverFault("AMBIGUOUS_ELEMENT", site: .semanticAmbiguousElement)
            fault.disposition = ["delivery": request.inputAdmitted ? "unknown" : "not-sent",
                "retry": request.inputAdmitted ? "read-first" : "safe", "matchCount": matches]
            throw fault
        }
        let selected = [found.location, found.length]
        guard try access.isSettable(element.node, kAXSelectedTextRangeAttribute, request) else { throw DriverFault("VALUE_NOT_SETTABLE", site: .semanticValueNotSettable5) }
        let (fresh, _) = try checked(request, core: core, target: args[0])
        guard try access.isSettable(fresh.node, kAXSelectedTextRangeAttribute, request) else { throw DriverFault("VALUE_NOT_SETTABLE", site: .semanticValueNotSettable6) }
        try beforeInput(request, core); try request.check()
        guard Self.sameText(try stringValue(fresh, request: request), value) else { throw DriverFault("STALE_ELEMENT", site: .semanticStaleElement24) }
        try nonsecure(fresh, request: request)
        try request.admitInput()
        let selection = CFRange(location: selected[0], length: selected[1])
        let ticket = try request.requireGateTicket()
        _ = try DriverGate.post(.ax(fresh.node, .setSelectedRange(selection)), ticket) // X4
        let (after, _) = try checked(request, core: core, target: args[0])
        guard Self.sameText(try stringValue(after, request: request), value),
              try range(after, value: value, request: request) == selected else { throw DriverFault("ACTION_UNCONFIRMED", site: .semanticActionUnconfirmed6) }
        var out = result(window, verified: true); out["selectedRange"] = selected; out["matchCount"] = matches; return out
    }

    // An item of a menu the web page draws is a page control and gets the pointer: Chrome accepts a press on it and does
    // nothing (4 of 4). A select's rows are not, since its open menu is the system's.
    private func isPageMenuItem(_ item: DriverElement, in map: DriverReadMap) -> Bool {
        var row = item
        while let node = row.parent, let above = map.elements.values.first(where: { $0.node.same(node) }), above.role != "AXPopUpButton" {
            if above.role == "AXWebArea" { return true }
            row = above
        }
        return false
    }

    // RT8 must run lease, payment and flow admission before calling this seam.
    // A menu target is bound by its retained title path, not a window-relative
    // pointer frame. Dormant AppKit menu items often have no frame at all.
    // Every path component and sibling match is checked again before AXPress.
    // Keyboard equivalents address the app's main window. Prove the
    // bound root before an unopened path can send even its parent press.
    func tryMenuPress(_ request: DriverRequest, core: DriverCore, validateOnly: Bool = false) throws -> DriverObject? {
        guard request.operation == "click", let args = request.params["args"] as? [Any], args.count == 1 || args.count == 2 else { return nil }
        guard let id = request.params["windowId"] as? String, let map = core.maps[id] else { return nil }
        let candidates: [DriverElement]
        if let n = driverInteger(args[0]) { candidates = map.elements[n].map { [$0] } ?? [] }
        else if let selector = args[0] as? DriverObject, selector.count == 1 {
            if let label = selector["label"] as? String { candidates = map.elements.values.filter { $0.label == label } }
            else if let identifier = selector["id"] as? String { candidates = map.elements.values.filter { $0.identifier == identifier } }
            else { return nil }
        } else { return nil }
        guard candidates.contains(where: { ["AXMenuItem", "AXMenuBarItem"].contains($0.role) }) else { return nil }
        if candidates.contains(where: { isPageMenuItem($0, in: map) }) { return nil }
        if args.count == 2 {
            let options = args[1] as? DriverObject
            let plain = options.map { options in
                Set(options.keys).isSubset(of: ["mouseButton", "clickCount"]) &&
                    (options["mouseButton"] == nil || options["mouseButton"] as? String == "left") &&
                    (options["clickCount"] == nil || driverInteger(options["clickCount"]) == 1)
            } ?? false
            if !plain {
                if candidates.contains(where: { $0.role == "AXMenuBarItem" }) {
                    var fault = DriverFault("ACTION_UNSUPPORTED", site: .semanticActionUnsupported20)
                    fault.disposition["menuRefusal"] = "menu-compound"
                    throw fault
                }
                return nil
            }
        }
        do {
            try request.check()
            try beforeInput(request, core)
            let bound = try core.boundWindow(request.params, request: request)
            var params = request.params
            params["target"] = args[0]
            let fresh = try core.resolveElement(params, request: request, requireFrame: false)
            guard ["AXMenuItem", "AXMenuBarItem"].contains(fresh.role) else {
                throw DriverFault("STALE_ELEMENT", site: .semanticStaleElement26)
            }
            try nonsecure(fresh, request: request)
            let attrs = try access.attributes(fresh.node, DriverKeyboard.clipboardMenuAttributes, request)
            try DriverKeyboard.refuseClipboardMenu(attrs, layout: fresh.node.fake == nil ? nil : [:])
            let inspectingTitle = fresh.role == "AXMenuBarItem"
            var inspectingSubmenu = !inspectingTitle && map.elements.values.contains {
                $0.role == "AXMenu" && $0.parent?.same(fresh.node) == true
            }
            if validateOnly { return result(bound.window, verified: false) }
            // In front, no interval would end and close a submenu that Stop left open. So its items are only listed.
            if !inspectingTitle, !inspectingSubmenu, let interval = try menuInterval(fresh, bound: bound, core: core), try interval.front() {
                inspectingSubmenu = try hasSubmenu(fresh.node, request)
            }
            // The next read lists the items below these rows. Opening a submenu can change its enabled bit, so take it as it is now.
            func list(_ rows: [DriverNode]) throws {
                for var row in map.elements.values where rows.contains(where: { $0.same(row.node) }) {
                    guard let attrs = try? row.node.attributes(driverCoordinateAttributes, request: request) else { continue }
                    row.coordinateIdentity = driverCoordinateIdentity(attrs)
                    try core.menuInspection.record(row, window: bound.window, sequence: core.person.inputSequence(), inventory: core.inventory)
                }
            }
            request.actionEvent?.prepare(window: bound.window)
            func inspected() -> DriverObject {
                var out = result(bound.window, verified: false)
                out["delivery"] = "not-sent"; out["retry"] = "safe"
                out["semantics"] = "menu-inspection"
                out["note"] = inspectingTitle ? "inspected the requested menu without opening it" : "inspected the requested submenu without opening it"
                return out
            }
            if inspectingSubmenu || inspectingTitle {
                try core.menuInspection.record(fresh, window: bound.window, sequence: core.person.inputSequence(), inventory: core.inventory)
                if inspectingSubmenu, bound.menu.map({ fresh.root.same($0) }) == true { try list(menuPath(fresh, bound: bound, request: request)) }
                return inspected()
            }
            try core.aimInput(bound, request: request)
            try request.admitInput()
            let (opened, sent) = try pressMenuItem(fresh, map: map, bound: bound, request: request, core: core)
            if !sent { try list(opened); return inspected() }
            request.recordBrowserPost()
            core.menuInspection.retire(bound.window)
            try list(opened)
            var out = result(bound.window, verified: false)
            out["semantics"] = "menu-accessibility"
            return out
        } catch let pause as DriverPersonPause { throw pause }
          catch { throw disposition(error, request: request) }
    }

    // Nil where a menu item keeps the direct press: a pop-up's item, a full-screen window, a fixture without an interval.
    private func menuInterval(_ item: DriverElement, bound: DriverBoundWindow, core: DriverCore) throws
        -> (focus: DriverFocusBelief, pid: Int32, start: String, front: () throws -> Bool)? {
        var providers = DriverFocusProviders.system
        providers.targetPersonWatch = false; providers.restore = { _, _, _ in false }
        guard let focus = menuFocus ?? (core.inventory.fixture == nil ? DriverFocusBelief(providers: providers) : nil),
              let bar = bound.menu, item.root.same(bar), driverBoolean(bound.window["fullScreen"]) == false,
              let pid = driverInteger(bound.window["pid"]).flatMap(Int32.init(exactly:)), let start = bound.window["processStart"] as? String else { return nil }
        return (focus, pid, start, { try focus.providers.frontmost().pid == pid })
    }
    private func menuRole(_ node: DriverNode, _ request: DriverRequest) throws -> String? {
        try access.attributes(node, [kAXRoleAttribute], request)[kAXRoleAttribute] as? String
    }
    private func hasSubmenu(_ node: DriverNode, _ request: DriverRequest) throws -> Bool {
        try access.children(node, request).contains { try menuRole($0, request) == "AXMenu" }
    }
    // From the title in the menu bar down to the item, without the menus between them.
    private func menuPath(_ item: DriverElement, bound: DriverBoundWindow, request: DriverRequest) throws -> [DriverNode] {
        var path = [item.node], above = try access.parent(item.node, request)
        while let node = above, bound.menu.map({ node.same($0) }) != true, path.count < 66 {
            if try menuRole(node, request) != "AXMenu" { path.insert(node, at: 0) }
            above = try access.parent(node, request)
        }
        return path
    }
    private struct MenuIntervalLost: Error {}
    // An app decides which menu items work when their menu opens, and finds the document's commands only while it believes
    // it is active. In a background TextEdit a bare press did nothing for Select All or Wrap to Page, and once a menu had
    // been open its items still read enabled (2026-12-25). So open the menu and close it inside the active interval, then
    // press. The menu shows for 15 to 72 ms. The end of the interval closes a menu that Stop, the person or a deadline left
    // open (12 of 12). A submenu's own row is only opened: returns the rows whose items the next read should list.
    private func pressMenuItem(_ item: DriverElement, map: DriverReadMap, bound: DriverBoundWindow, request: DriverRequest, core: DriverCore) throws -> (opened: [DriverNode], sent: Bool) {
        var sent = false
        func press(_ node: DriverNode, _ effect: AXEffect = .press) throws { sent = true; _ = try DriverGate.post(.ax(node, effect), request.requireGateTicket()) } // X5
        func on(_ node: DriverNode, _ name: String) -> Bool { driverBoolean((try? access.attributes(node, [name], request))?[name]) == true }
        guard let (focus, pid, start, front) = try menuInterval(item, bound: bound, core: core) else { try press(item.node); return ([], sent) }
        let naming = [kAXTitleAttribute, kAXIdentifierAttribute]
        func name(_ node: DriverNode) throws -> [String: String] { driverCoordinateIdentity(try access.attributes(node, naming, request), attributes: naming) }
        let submenu = try hasSubmenu(item.node, request), rows = try menuPath(item, bound: bound, request: request)
        // In front the item is pressed directly, and a submenu is only listed: no interval would end and close it.
        func ahead() throws -> (opened: [DriverNode], sent: Bool) { if !submenu { try press(item.node) }; return (submenu ? rows : [], sent) }
        if try front() { return try ahead() }
        let names = try rows.map(name)
        var path = rows, pressed = false
        // An app can build a menu anew when it opens, as TextEdit does with Window. Then the item is the row of the same name
        // and kind, if that name is still the one of the read and was and is the only one of its menu. Any doubt keeps the old row.
        func rebuilt(_ index: Int) -> DriverNode? {
            guard !map.truncated, let old = map.elements.values.first(where: { $0.node.same(rows[index]) }), let menu = old.parent,
                  naming.allSatisfy({ names[index][$0] == old.coordinateIdentity[$0] }),
                  map.elements.values.filter({ $0.parent?.same(menu) == true && $0.label == old.label && $0.identifier == old.identifier }).count == 1,
                  let found = try? access.children(path[index - 1], request).flatMap({ try access.children($0, request) }).filter({ try name($0) == names[index] }),
                  found.count == 1, (try? hasSubmenu(found[0], request)) == (index < rows.count - 1 || submenu) else { return nil }
            return found[0]
        }
        // An app can answer an opening press late although the menu is there. The rows below decide.
        func disclose(_ node: DriverNode, _ effect: AXEffect = .press) throws {
            do { try press(node, effect) } catch let fault as DriverFault where fault.code == "ACTION_UNCONFIRMED" && !fault.unhealthy {}
        }
        func choose(_ check: () throws -> Void) throws {
            func wait(_ steps: Int, _ done: () -> Bool = { false }) throws { for _ in 0..<steps { try check(); if done() { return }; focus.providers.pause(0.01) } }
            // The opening press can overtake the activation. Then the menu opens and the item stays disabled (1 of 5).
            try wait(15) { (try? focus.providers.belief(pid, 0.05)) == true }
            for index in 1..<path.count {
                try disclose(path[index - 1]); try wait(15) { on(path[index - 1], kAXSelectedAttribute) }
                if !on(path[index], kAXEnabledAttribute) { path[index] = rebuilt(index) ?? path[index] }
                try wait(5) { on(path[index], kAXEnabledAttribute) }
            }
            if submenu { try disclose(path[path.count - 1]); try wait(5) }
            if let menu = try access.children(path[0], request).first { try disclose(menu, .cancel) }
            try wait(15) { !on(path[0], kAXSelectedAttribute) }
            if submenu { return }
            try check(); try press(path[path.count - 1])
            pressed = true; try wait(10)
        }
        while true {
            var begun = false
            func recovery(_ state: String) { if begun { driverBeliefRecovery(state, pid: Int(pid), start: start, windowID: bound.window["windowId"] as! String, ownedActivationRequired: focus.providers.gated) } }
            let pauses = request.personPauseCount
            let check = {
                try request.resumePersonInput(); try request.check(); try core.checkActionProcess(bound, request: request)
                // The person's pause ended the interval. Before the item's own press, that opening starts over.
                if !pressed, request.personPauseCount != pauses { throw MenuIntervalLost() }
            }
            do {
                _ = try focus.run(pid: pid, background: false, restoreFocus: false, check: check, identity: {}, cheapCheck: check,
                    cleanupIdentity: { try core.inventory.checkProcess(pid, start: start) }, launchCheck: { try request.launchAdmission?() },
                    remaining: { request.remaining }, cleanupAfterInterval: true, keyInterval: true, inputRelease: request.inputRelease,
                    stopRequested: { request.stopRequested }, willActivate: { begun = true; recovery("begin") }, intervalState: { request.focusBeliefActive = $0 },
                    admit: { try request.admitInput() }, gateTicket: { try request.requireGateTicket() }) { check, _ in
                        if !begun { throw MenuIntervalLost() } // The app came to the front, so there is no interval.
                        try choose(check); return [:]
                    }
                recovery("cleared")
                return (submenu ? rows : [], sent)
            } catch {
                let failure = error as? DriverFocusFault, cause = failure?.cause ?? error
                if failure?.beliefCleared == true || failure?.activationCancelled == true { recovery("cleared") }
                guard cause is MenuIntervalLost, failure?.cleanupFailed != true else { throw cause }
                if try front() { return try ahead() }
                path = rows
            }
        }
    }


    // Parent-only cleanup of a menu belief interrupted by helper retirement.
    // No activation, command press, keyboard event or document read is allowed.
    func recoverMenuBelief(_ request: DriverRequest, core: DriverCore) throws -> DriverObject {
        try request.keys(["pid", "processStart", "windowId"], optional: ["inspectOnly", "lastPersonInputAt"])
        guard request.params["inspectOnly"] == nil || driverBoolean(request.params["inspectOnly"]) == true else { throw DriverFault("INVALID_PARAMS", site: .semanticInvalidParams12) }
        guard let pid = driverInteger(request.params["pid"]), pid > 1, pid <= Int(Int32.max),
              let start = request.params["processStart"] as? String else { throw DriverFault("INVALID_PARAMS", site: .semanticInvalidParams13) }
        let parentInput = request.params["lastPersonInputAt"] as? Double
        guard request.params["lastPersonInputAt"] == nil || parentInput.map({ $0.isFinite && $0 >= 0 }) == true else { throw DriverFault("INVALID_PARAMS", site: .semanticInvalidParams14) }
        let focus = menuFocus ?? DriverFocusBelief()
        let recovered: DriverObject = ["beliefCleared": true, "menuClosed": true]
        func processAlive() throws -> Bool {
            do { try core.inventory.checkProcess(Int32(pid), start: start); return true }
            catch let fault as DriverFault where fault.code == "IDENTITY_CHANGED" { return false }
        }
        if focus.providers.gated {
            // D110: a new helper has no Hold for the interrupted activation.
            // A failed process probe leaves the old activation unresolved.
            try request.check()
            if let current = core.inventory.knownProcessStart(Int32(pid)), current != start { return recovered }
            return ["beliefCleared": false, "menuClosed": false, "activationUnowned": true, "requiresRead": true]
        }
        guard try processAlive() else { return recovered }
        func safeToPost() throws -> Bool {
            try request.check()
            guard try processAlive() else { return false }
            let owner = try focus.providers.frontmost()
            if owner.pid == Int32(pid), owner.processStart == start { return false }
            let now = focus.providers.now()
            let parentTouch = parentInput.map { now - max(0, Date().timeIntervalSince1970 - $0 / 1000) } ?? -Double.infinity
            let latestTouch = max(DriverPersonTouches.shared.last(pid), parentTouch)
            guard now - latestTouch >= 0.5, !focus.providers.personInputSince(now - 0.5) else {
                throw DriverFault("PERSON_TOOK_OVER", site: .semanticPersonTookOver2)
            }
            try request.check()
            return true
        }
        func superseded() -> DriverObject {
            var result = recovered; result["superseded"] = true; return result
        }
        guard try safeToPost() else { return try processAlive() ? superseded() : recovered }
        if request.params["inspectOnly"] as? Bool == true { return ["beliefCleared": false, "menuClosed": false] }
        let deactivate = try focus.providers.makeEvent(false)
        guard try safeToPost() else { return try processAlive() ? superseded() : recovered }
        try deactivate(Int32(pid))
        let end = focus.providers.now() + min(0.15, request.remaining)
        while try focus.providers.belief(Int32(pid), max(0.001, min(0.05, end - focus.providers.now()))) {
            try request.check()
            guard focus.providers.now() < end else { throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=belief-recovery", unhealthy: true, site: .semanticKeyFocusUnavailable3) }
            focus.providers.pause(0.005)
        }
        let bound: DriverBoundWindow
        do { bound = try core.boundWindow(request.params.filter { !["pid", "inspectOnly", "lastPersonInputAt"].contains($0.key) }, request: request) }
        catch let fault as DriverFault where fault.code == "WINDOW_NOT_FOUND" { return recovered }
        guard driverInteger(bound.window["pid"]) == pid else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=pid", site: .semanticIdentityChanged2) }
        guard let bar = bound.menu else { return recovered }
        let cleanup = DriverRequest(copying: request, method: "menuCleanup", params: request.params,
            reserving: max(0, request.remaining - 0.1))
        for parent in try access.children(bar, cleanup) {
            let attrs = try access.attributes(parent, ["AXExpanded", kAXSelectedAttribute], cleanup)
            if driverBoolean(attrs["AXExpanded"]) == true || driverBoolean(attrs[kAXSelectedAttribute]) == true {
                let menus = try access.children(parent, cleanup).filter {
                    try access.attributes($0, [kAXRoleAttribute], cleanup)[kAXRoleAttribute] as? String == "AXMenu"
                }
                guard menus.count == 1, try access.parent(menus[0], cleanup)?.same(parent) == true else { throw DriverFault("STALE_ELEMENT", site: .semanticStaleElement37) }
                guard try safeToPost() else { return try processAlive() ? superseded() : recovered }
                try access.release(menus[0], kAXCancelAction, cleanup)
            }
        }
        guard try processAlive() else { return recovered }
        return recovered
    }

    func isWebControl(_ element: DriverElement, in bound: DriverBoundWindow, request: DriverRequest) throws -> Bool {
        guard element.root.same(bound.root), let pid = driverInteger(bound.window["pid"]) else { return false }
        var node = element.node
        var web = false
        for _ in 0..<66 {
            if node.same(bound.root) { return web }
            guard node.pid().map({ Int($0) == pid }) ?? (node.fake != nil),
                  let role = try access.attributes(node, [kAXRoleAttribute], request)[kAXRoleAttribute] as? String,
                  !["AXMenu", "AXMenuItem", "AXMenuBar", "AXMenuBarItem", "AXSheet", "AXDialog", "AXPopover"].contains(role),
                  let parent = try access.parent(node, request) else { return false }
            if role == "AXWebArea" { web = true }
            node = parent
        }
        return false
    }

    private func isSafariSelect(_ element: DriverElement, in bound: DriverBoundWindow, request: DriverRequest) throws -> Bool {
        guard element.role == "AXPopUpButton", bound.window["bundleId"] as? String == "com.apple.Safari",
              request.ownSheet == nil else { return false }
        return try isWebControl(element, in: bound, request: request)
    }

    func trySafariPopupPress(_ request: DriverRequest, core: DriverCore) throws -> DriverObject? {
        guard request.operation == "click", request.ownSheet == nil, let args = request.params["args"] as? [Any],
              let id = request.params["windowId"] as? String, let map = core.maps[id], let target = args.first else { return nil }
        let matches: (DriverElement) -> Bool
        if let number = driverInteger(target) { matches = { $0.number == number } }
        else if let selector = target as? DriverObject, selector.count == 1 {
            if let label = selector["label"] as? String { matches = { $0.label == label } }
            else if let identifier = selector["id"] as? String { matches = { $0.identifier == identifier } }
            else { return nil }
        } else { return nil }
        guard map.elements.values.contains(where: { $0.role == "AXPopUpButton" && matches($0) }) else { return nil }
        let parsed = try DriverPointer.arguments(method: request.operation, args: args)
        guard parsed.button == .left, parsed.count == 1,
              try core.boundWindow(request.params, request: request).window["bundleId"] as? String == "com.apple.Safari" else { return nil }
        let (element, bound) = try checked(request, core: core, target: target)
        guard try isSafariSelect(element, in: bound, request: request) else { return nil }
        try request.keys(["windowId", "processStart", "args"], optional: ["readId", "personToken"])
        return try openSafariPopup(element, in: bound, request: request, core: core, target: target)
    }

    private func openSafariPopup(_ element: DriverElement, in bound: DriverBoundWindow,
                                 request: DriverRequest, core: DriverCore, target: Any) throws -> DriverObject {
        let frame = try DriverPointer.webTargetFrame(element, bound: bound, core: core, request: request)
        request.actionEvent?.prepare(window: bound.window, rect: frame ?? element.frame)
        try request.admitInput()
        let opening: AXEffect = request.operation == "performSecondaryAction" ? .safariPopupOpen : .press
        _ = try DriverGate.post(.ax(element.node, opening), request.requireGateTicket()) // X9
        request.recordBrowserPost()
        var out = result(bound.window, verified: false)
        out["safariPopupPressed"] = true
        return out
    }

    struct RevealedClick {
        typealias Admission = (request: DriverRequest, target: DriverElement)
        let request: DriverRequest
        let target: DriverElement
        let press: () throws -> DriverObject?
    }

    // Reveal the exact admitted web control once. Each pointer attempt has
    // to establish an in-window midpoint under its own admission.
    func revealWebControl(_ request: DriverRequest, core: DriverCore) throws -> RevealedClick? {
        guard request.operation == "click", request.ownSheet == nil,
              let args = request.params["args"] as? [Any], args.count == 1, !(args[0] is [Any]),
              let id = request.params["windowId"] as? String, let map = core.maps[id], !map.truncated else { return nil }
        let (element, bound) = try checked(request, core: core, target: args[0])
        guard let watch = request.personWatch, !watch.inputUnknown else { return nil }
        let selectOption = element.role == "AXStaticText" && ["b:0", "b:1"].contains(element.coordinateIdentity[kAXSelectedAttribute] ?? "")
        guard DriverWebRevealGeometry.roles.contains(element.role) || ["AXButton", "AXComboBox", "AXPopUpButton"].contains(element.role) || selectOption,
              try isWebControl(element, in: bound, request: request) else { return nil }
        let scroll = "AXScrollToVisible"
        guard element.secondary.values.contains(scroll),
              try access.actionNames(element.node, request).contains(scroll) else { return nil }
        let facts = try DriverPauseFacts(map: map, request: request)
        let binding = request.params.filter { ["windowId", "processStart", "allowLocked"].contains($0.key) }
        let sequence = core.person.inputSequence()
        func unchanged() throws {
            try request.check()
            try watch.admitWitness()
            try watch.checkPostLatch()
            guard !watch.inputUnknown, core.person.inputSequence() == sequence else { throw DriverFault("PERSON_TOOK_OVER", site: .semanticPersonTookOver4) }
            let current = try core.boundWindow(request.params, request: request)
            guard current.root.same(bound.root),
                  driverRect(current.window["bounds"]) == driverRect(bound.window["bounds"]) else {
                throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=bounds", site: .semanticIdentityChanged3)
            }
        }
        func sample(_ phase: DriverWebRevealTrace.Phase?, previous: CGRect? = nil) throws -> (DriverObject, DriverReadMap) {
            try unchanged()
            let observation = try core.readTree(binding, request: request)
            guard let fresh = core.maps[id], try facts.changed(fresh, request: request) == nil,
                  facts.matchesRevealText(fresh) else {
                let refusal = DriverFault("TARGET_CHANGED", "TARGET_CHANGED step=coordinate-object", site: .semanticTargetChanged4)
                if let phase { throw revealReadRefusal(refusal, element: element, phase: phase, request: request) }
                throw refusal
            }
            if let phase { DriverWebRevealTrace.read(phase, element: element, map: fresh, previous: previous, request: request) }
            return (observation, fresh)
        }
        func checkpoint(_ observation: DriverObject, map: DriverReadMap) throws {
            request.personObservation = observation
            request.personObservation?["resumeArgs"] = facts.resumeArguments(map, request: request)
            request.personObservation?["checkpointReason"] = "own-reveal"
            defer { request.personObservation = nil }
            try request.checkParentAdmission()
            try request.checkClipboardStep(after: 1)
        }
        let owned = try DriverWebRevealGeometry.plan(element, bound: bound, map: map, request: request)
        func admission(_ latest: DriverReadMap) throws -> RevealedClick.Admission {
            let remapped = facts.resumeArguments(latest, request: request)
            var params = request.params; params["readId"] = latest.id; params["args"] = remapped
            let revealed = DriverRequest(copying: request, method: request.operation, params: params)
            revealed.personFacts = try DriverPauseFacts(map: latest, request: revealed)
            let (fresh, _) = try checked(revealed, core: core, target: remapped[0])
            guard fresh.node.same(element.node) else { throw DriverFault("STALE_ELEMENT", site: .semanticStaleElement62) }
            return (revealed, try DriverWebRevealGeometry.confirm(owned, target: fresh, bound: bound, map: latest,
                request: revealed, trace: true))
        }
        try unchanged()
        try DriverWebRevealGeometry.admit(owned, element: element, bound: bound, map: map, request: request, unchanged: unchanged)
        let revealTicket = try request.requireGateTicket()
        _ = try DriverGate.post(.ax(element.node, .scrollToVisible), revealTicket) // X10
        request.recordBrowserPost(); DriverWebRevealTrace.record(.scroll, role: element.role, request: request)
        try request.checkClipboardStep(after: 1)
        // Both the parent checkpoint and the gate use this post-scroll read.
        request.invalidateWindowBinding()
        let (observation, latest) = try sample(.finalRead, previous: element.frame)
        try checkpoint(observation, map: latest)
        try unchanged()
        let firstAttempt = try admission(latest)
        func press() throws -> DriverObject? {
            // The gate verifies the cleared row's live placement after reveal.
            guard request.revealPress == element.number,
                  request.browserPostReceipt?.count == 1 else { return nil }
            let (revealed, target) = firstAttempt
            guard try access.actionNames(target.node, revealed).contains(kAXPressAction),
                  let limits = try DriverWebRevealGeometry.sample(target, bound: bound, map: latest, request: revealed),
                  !latest.elements.values.contains(where: {
                      ["AXSheet", "AXDialog", "AXAlert", "AXPopover"].contains($0.role) ||
                      ["AXDialog", "AXSystemDialog"].contains($0.subrole) || $0.role == "AXMenu" && $0.expanded
                  }),
                  let pid = driverInteger(bound.window["pid"]),
                  let root = try? bound.root.attributes([kAXRoleAttribute, kAXSubroleAttribute, "AXModal"], request: revealed, strict: true),
                  root[kAXRoleAttribute] as? String == kAXWindowRole, root[kAXSubroleAttribute] as? String == "AXStandardWindow",
                  root["AXModal"] == nil || driverBoolean(root["AXModal"]) == false,
                  (try? core.sheetAccess(pid, request: revealed, root: bound.root).sheets(bound.root).isEmpty) == true,
                  let census = try? core.appModals(revealed.params, request: revealed),
                  census["modal"] is NSNull else { return nil }
            let point = CGPoint(x: limits.frame.midX, y: limits.frame.midY)
            guard DriverPointer.contains(limits.viewport, point),
                  try !DriverPointer.webClickIsClipped(point, element: target, bound: bound, core: core, request: revealed) else { return nil }
            let names = [kAXTitleAttribute, kAXDescriptionAttribute, kAXIdentifierAttribute]
            let attrs = try access.attributes(target.node, DriverKeyboard.clipboardMenuAttributes +
                [kAXIdentifierAttribute, kAXSubroleAttribute, kAXEnabledAttribute], revealed)
            let live = driverCoordinateIdentity(attrs, attributes: names)
            guard attrs[kAXRoleAttribute] as? String == target.role,
                  (attrs[kAXSubroleAttribute] as? String ?? "") == target.subrole,
                  driverBoolean(attrs[kAXEnabledAttribute]) != false, !live.values.contains("unsupported"),
                  live.allSatisfy({ target.coordinateIdentity[$0.key] == $0.value }),
                  try target.node.frame(revealed) == limits.frame else { return nil }
            try DriverKeyboard.refuseClipboardMenu(attrs, layout: target.node.fake == nil ? nil : [:])
            revealed.actionEvent?.prepare(window: bound.window, rect: limits.frame)
            try revealed.admitInput()
            try revealed.checkClipboardStep(after: 1)
            try unchanged()
            _ = try DriverGate.post(.ax(target.node, .press), revealTicket) // D31/D54
            revealed.recordBrowserPost()
            core.menuInspection.retire(bound.window)
            var out = result(bound.window, verified: false)
            out["semanticPress"] = true
            return out
        }
        return RevealedClick(request: firstAttempt.request, target: firstAttempt.target, press: press)
    }

    // Only plain single clicks on AXPress-advertising sibling buttons/tabs or
    // buttons inside the bound window's sheet. Nil leaves ordinary pointer dispatch to RT8.
    // Once a press is attempted, a thrown failure MUST NOT fall back to a pointer click.
    func trySiblingPress(_ request: DriverRequest, core: DriverCore, across: Bool = false,
                         hitTest: ((CGPoint) throws -> DriverNode?)? = nil) throws -> DriverObject? {
        guard request.operation == "click", let args = request.params["args"] as? [Any],
              DriverGateInputPolicy.plainLeftClick(args) else { return nil }
        do { try target(args[0]) } catch { return nil }
        do {
            try request.keys(["windowId", "processStart", "args"], optional: ["readId", "personToken"])
            var selector = request.params; selector["target"] = args[0]
            let candidate = try core.resolveElement(selector, request: request)
            let metadata = try access.attributes(candidate.node, [kAXRoleAttribute, kAXSubroleAttribute], request)
            guard across || Self.buttonOrTab(metadata) else { return nil }
            let (element, bound) = try checked(request, core: core, target: args[0])
            defer { request.pressTarget = nil }
            if across {
                guard try access.actionNames(element.node, request).contains(kAXPressAction) else { throw core.desktopRefusal() }
            } else {
                guard try siblingEligible(element, bound: bound, request: request, core: core) else { return nil }
                // A background AXPress can stall entering a modal loop. Keep the
                // numbered row and its gate, but use the pointer when the app
                // itself hits this plain button at its live center.
                if element.role == "AXButton", element.subrole.isEmpty, element.surface == nil,
                   metadata[kAXRoleAttribute] as? String == "AXButton", driverClean(metadata[kAXSubroleAttribute]).isEmpty,
                   driverBoolean(bound.window["onScreen"]) == true, bound.window["dialogHost"] == nil,
                   let pid = driverInteger(bound.window["pid"]), let map = readMap(request, core),
                   let parent = element.parent, map.elements.values.contains(where: { $0.role == "AXGroup" && $0.node.same(parent) }),
                   !map.elements.values.contains(where: { ["AXWebArea", "AXSheet"].contains($0.role) }),
                   let rect = driverRect(bound.window["bounds"]), let frame = try? element.node.frame(request),
                   DriverPointer.validRect(frame), rect.contains(frame),
                   let hit = try? DriverPointer.appHitTest(request: request, core: core, pid: pid, hitTest: hitTest)(
                       CGPoint(x: frame.midX, y: frame.midY)), hit.same(element.node) {
                    request.checkPointerButton = { [self] live, target, point in
                        guard target.same(element.node),
                              let hit = try? DriverPointer.appHitTest(request: live, core: core, pid: pid, hitTest: hitTest)(point),
                              hit.same(target) else { return false }
                        try nonsecure(element, request: live, map: map)
                        let attrs = try access.attributes(target, [kAXRoleAttribute, kAXSubroleAttribute, kAXEnabledAttribute], live)
                        return attrs[kAXRoleAttribute] as? String == "AXButton" && driverClean(attrs[kAXSubroleAttribute]).isEmpty &&
                            driverBoolean(attrs[kAXEnabledAttribute]) != false
                    }
                    return nil
                }
            }
            try beforeInput(request, core); try request.check()
            try nonsecure(element, request: request, map: readMap(request, core))
            let frame: CGRect?
            if across { frame = element.frame }
            else { frame = try DriverPointer.webTargetFrame(element, bound: bound, core: core, request: request) ?? element.frame }
            if let action = request.actionEvent {
                action.prepare(window: bound.window, rect: frame)
                if let frame { action.plan([CGPoint(x: frame.midX, y: frame.midY)]) }
            }
            try request.admitInput()
            if Self.buttonOrTab(metadata) { request.pressTarget = element.node }
            let ticket = try request.requireGateTicket()
            _ = try DriverGate.post(.ax(element.node, .press), ticket) // X12
            request.recordBrowserPost()
            core.menuInspection.retire(bound.window)
            var out = result(bound.window, verified: false)
            out["semanticPress"] = true; return out
        } catch let pause as DriverPersonPause { throw pause }
          catch {
            // Pointer dispatch has its own full admission path. No AX mutation has
            // happened here until admitInput, so pre-press failures may fall through.
            try request.checkClipboardAdmission()
            if !request.inputAdmitted { return nil }
            throw disposition(error, request: request)
        }
    }
    // Today's sibling AXPress eligibility (GLF1A fact h shares it).
    func siblingEligible(_ element: DriverElement, bound: DriverBoundWindow, request: DriverRequest, core: DriverCore) throws -> Bool {
        let attrs = try access.attributes(element.node, [kAXRoleAttribute, kAXSubroleAttribute], request)
        guard Self.buttonOrTab(attrs), try access.actionNames(element.node, request).contains(kAXPressAction),
              let parent = try access.parent(element.node, request) else { return false }
        // The document's pointer window need not own the sheet's pixels. AXSheets
        // can also be empty. Use the numbered read and prove live ancestry instead.
        if element.role == "AXButton", attrs[kAXRoleAttribute] as? String == "AXButton",
           let pid = driverInteger(bound.window["pid"]), let id = request.params["windowId"] as? String,
           let map = core.maps[id], map.id == driverInteger(request.params["readId"]), map.root.same(bound.root) {
            let sheets = map.elements.values.filter { $0.role == "AXSheet" }
            if sheets.count == 1, let sheet = sheets.first,
               try access.attributes(sheet.node, [kAXRoleAttribute], request)[kAXRoleAttribute] as? String == "AXSheet",
               try core.sheetAccess(pid, request: request, root: bound.root).inside(element.node, sheet: sheet.node, root: bound.root) {
                return true
            }
        }
        let role = try access.attributes(parent, [kAXRoleAttribute], request)[kAXRoleAttribute] as? String
        guard ["AXGroup", "AXTabGroup"].contains(role ?? "") else { return false }
        let children = try access.children(parent, request)
        guard children.count <= 256, children.contains(where: { $0.same(element.node) }) else { return false }
        // Admission just produced this map. Use its roles to find a
        // likely witness, then check that one live sibling. AX roles
        // can drift silently, so cached roles alone never authorize a
        // press. Unknown/replaced/drifted witnesses use the old scan.
        if let id = request.params["windowId"] as? String, let map = core.maps[id],
           map.id == driverInteger(request.params["readId"]) {
            let retained = Dictionary(map.elements.values.map { (DriverSettleNodeKey(node: $0.node), $0) }, uniquingKeysWith: { first, _ in first })
            if let witness = children.first(where: { child in
                guard !child.same(element.node), child.pid().map({ Int($0) == driverInteger(bound.window["pid"]) }) ?? true,
                      let row = retained[DriverSettleNodeKey(node: child)], row.parent?.same(parent) == true else { return false }
                return Self.buttonOrTab([kAXRoleAttribute: row.role, kAXSubroleAttribute: row.subrole])
            }), Self.buttonOrTab(try access.attributes(witness, [kAXRoleAttribute, kAXSubroleAttribute], request)) {
                return true
            }
        }
        var count = 0
        for child in children {
            if let pid = child.pid(), driverInteger(bound.window["pid"]) != Int(pid) { continue }
            let metadata = try access.attributes(child, [kAXRoleAttribute, kAXSubroleAttribute], request)
            if Self.buttonOrTab(metadata) { count += 1 }
        }
        // The only button of an alert(): the pointer would go to the page's window.
        if count < 2, let map = readMap(request, core), !isPageMenuItem(element, in: map) { return try !nonsecure(element, request: request, map: map).same(element.root) }
        return count >= 2
    }
    private static func buttonOrTab(_ attrs: DriverObject) -> Bool {
        ["AXButton", "AXTab"].contains(attrs[kAXRoleAttribute] as? String ?? "") || attrs[kAXSubroleAttribute] as? String == "AXTabButton"
    }

    private func paste(_ request: DriverRequest, core: DriverCore, args: [Any]) throws -> DriverObject {
        let format = args.count == 2 ? (args[1] as! DriverObject)["format"] as? String ?? "text" : "text"
        let text = args[0] as! String
        var selectedElement: DriverElement?, boundWindow: DriverBoundWindow?
        var before = "", selected = [Int](), expected = ""
        return try DriverStrictText.dispatch(request, text: text, format: format, resolve: {
            let bound = try core.boundWindow(request.params, request: request)
            guard let focus = try access.focused(bound, request), let id = request.params["windowId"] as? String,
                  let map = core.maps[id], map.id == driverInteger(request.params["readId"]) else { throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=semantic-read", site: .semanticKeyFocusUnavailable4) }
            guard let initial = map.elements.values.first(where: { $0.node.same(focus) }) else { throw DriverFault("STALE_ELEMENT", site: .semanticStaleElement63) }
            let (element, _) = try checked(request, core: core, target: initial.number, focused: true)
            guard ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"].contains(element.role) else { throw DriverStrictText.unsupported() }
            // Qualification covers selection replacement, Unicode, multiline,
            // undo and app events. A settable bit alone grants no qualification.
            let ax = try qualification(bound, element, .selectedText, text) && access.isSettable(element.node, kAXSelectedTextAttribute, request)
            let unicode = qualification(bound, element, .unicode, text) && text.utf16.count <= 16_384
            guard ax || unicode else { throw DriverStrictText.unsupported() }
            before = try stringValue(element, request: request)
            selected = try range(element, value: before, request: request)
            expected = (before as NSString).replacingCharacters(in: NSRange(location: selected[0], length: selected[1]), with: text)
            guard !Self.sameText(expected, before), Self.withinTextLimit(expected) else { throw DriverStrictText.unsupported() }
            selectedElement = element; boundWindow = bound
            return ax ? .selectedText : .unicode
        }, admit: { path in
            let (fresh, bound) = try checked(request, core: core, target: selectedElement!.number, focused: true)
            guard fresh.node.same(selectedElement!.node), qualification(bound, fresh, path, text) else { throw DriverStrictText.unsupported() }
            guard try path != .selectedText || access.isSettable(fresh.node, kAXSelectedTextAttribute, request) else { throw DriverStrictText.unsupported() }
            try beforeInput(request, core); try request.check()
            guard Self.sameText(try stringValue(fresh, request: request), before),
                  try range(fresh, value: before, request: request) == selected else { throw DriverFault("STALE_ELEMENT", site: .semanticStaleElement64) }
            try nonsecure(fresh, request: request)
            selectedElement = fresh; boundWindow = bound
            if path == .selectedText, let element = fresh.node.ax, let window = bound.root.ax {
                request.bindGateSelectedText(DriverTextSnapshot(element: element, window: window, value: before,
                    selection: NSRange(location: selected[0], length: selected[1])))
            }
        }, send: { path in
            if path == .selectedText {
                // The native paste binder (bindGateSelectedText in admit) carries the exact field, value and selection.
                let ticket = try request.requireGateTicket()
                _ = try DriverGate.post(.ax(selectedElement!.node, .setSelectedText(text)), ticket) // X13
            } else {
                guard let pid = driverInteger(boundWindow!.window["pid"]), pid > 0, pid <= Int(Int32.max) else { throw DriverFault("IDENTITY_UNVERIFIED", site: .semanticIdentityUnverified3) }
                if let sendUnicode = sendUnicode { try sendUnicode(request, core, Int32(pid), text) }
                else {
                    try DriverStrictText.postUnicode(request, pid: Int32(pid), text: text, checkpoint: {
                        _ = try checked(request, core: core, target: selectedElement!.number, focused: true)
                    })
                }
            }
        }, observe: { path in
            do {
                let finalRange = [selected[0] + text.utf16.count, 0]
                // Posted events are asynchronous. Observe for at most 250 ms,
                // within the original deadline, with full admission checks on
                // every poll. Mismatch never causes another input send.
                let until = min(request.deadline, ProcessInfo.processInfo.systemUptime + 0.250)
                for attempt in 0...10 {
                    let (after, _) = try checked(request, core: core, target: selectedElement!.number, focused: true)
                    if Self.sameText(try stringValue(after, request: request), expected),
                       try range(after, value: expected, request: request) == finalRange {
                        var out = result(boundWindow!.window, verified: true); out["selectedRange"] = finalRange; return out
                    }
                    let remaining = until - ProcessInfo.processInfo.systemUptime
                    guard path == .unicode, attempt < 10, remaining > 0 else { throw DriverFault("ACTION_UNCONFIRMED", site: .semanticActionUnconfirmed11) }
                    try request.check(); pause(min(0.025, remaining)); try request.check()
                }
                throw DriverFault("ACTION_UNCONFIRMED", site: .semanticActionUnconfirmed12)
            } catch let fault as DriverFault where ["STALE_ELEMENT", "WINDOW_NOT_FOUND", "NO_WINDOWS_AVAILABLE", "IDENTITY_UNVERIFIED"].contains(fault.code) {
                return result(boundWindow!.window, verified: false)
            }
        })
    }
}

extension DriverSemantic {
    private func waitForValueReadback(_ observer: DriverValueObservation?, isFileName: Bool,
                                      request: DriverRequest) throws -> Bool {
        // File names use the full 100 ms interval. A notification may only describe the editor buffer.
        let revision = observer?.checkpoint()
        return try DriverValueObservation.wait(request: request, clock: valueClock, pause: valueWait,
                                               allowEarlyReturn: !isFileName) { observer?.checkpoint() != revision }
    }

    private func valueWriteResult(_ window: DriverObject, committed: Bool, sent: Bool = true, readback: String = "matched") -> DriverObject {
        var out = result(window, verified: committed)
        if !sent { out["delivery"] = "not-sent" }
        out["valueVerified"] = committed; out["valueReadback"] = committed ? readback : "uncommitted"
        out["clipboard"] = "untouched"
        return out
    }

    static func backingName(_ value: Any?, attribute: String) -> String? {
        if attribute == kAXURLAttribute {
            let url = value as? URL ?? (value as? String).flatMap { withinTextLimit($0) ? URL(string: $0) : nil }
            guard let url, url.isFileURL, !url.lastPathComponent.isEmpty, url.lastPathComponent != "/" else { return nil }
            return url.lastPathComponent
        }
        guard attribute == "AXFilename", let text = value as? String, !text.isEmpty, withinTextLimit(text) else { return nil }
        return (text as NSString).lastPathComponent
    }
}

private extension DriverSemantic {
    // An unchanged sample says nothing about a queued AX write. Observe that one write for
    // at most two more intervals. A lasting match can finish the rung. A pending write never
    // grants a second AX write, focus, a selection or keyboard input.
    func finishValueReadback(_ first: Any, _ second: Any, old: Any, wanted: Any,
                             request: DriverRequest, core: DriverCore, field: DriverElement, allowRecovery: Bool,
                             personSequence: UInt64?, sample: () throws -> Any) throws -> String {
        if Self.equalValue(first, wanted) {
            guard Self.equalValue(second, wanted) else { throw valueProofFault("reverted") }
            return "matched"
        } else if try confirmedPhoneReadback(first, second, old: old, wanted: wanted, request: request, core: core, field: field, sequence: allowRecovery ? personSequence : nil) { return "formatted" }
        guard Self.equalValue(first, old), Self.equalValue(second, old) else { throw valueProofFault("different") }
        guard allowRecovery, driverBoolean(request.params["fillReadback"]) == true, old is String, wanted is String,
              request.ownSheet == nil else { throw valueProofFault("unchanged") }
        guard let person = request.personWatch else { throw valueProofFault("unreadable") }

        func next() throws -> Any {
            guard try waitForValueReadback(nil, isFileName: false, request: request) else { throw valueProofFault("unreadable") }
            try checkFillReadbackEnvelope(request, core: core, field: field)
            try person.admitWitness()
            let value = try sample() // Checks the original AX receiver and its live ancestry.
            guard try access.isSettable(field.node, kAXValueAttribute, request) else { throw valueProofFault("unreadable") }
            try checkFillReadbackEnvelope(request, core: core, field: field)
            try person.admitWitness()
            return value
        }
        let later = try next()
        guard Self.equalValue(later, wanted) else {
            throw valueProofFault(Self.equalValue(later, old) ? "unchanged" : "different")
        }
        guard Self.equalValue(try next(), wanted) else { throw valueProofFault("reverted") }
        return "matched-after-unchanged"
    }

    func checkFillReadbackEnvelope(_ request: DriverRequest, core: DriverCore, field: DriverElement) throws {
        do {
            let sheets = try access.attributes(field.root, ["AXSheets"], request)["AXSheets"]
            let app = try core.appModals(request.params, request: request)
            guard (sheets == nil || (sheets as? [Any])?.isEmpty == true), app["modal"] is NSNull else {
                throw valueProofFault("envelope")
            }
        } catch let fault as DriverFault where !fault.unhealthy &&
            ["AX_UNAVAILABLE", "STALE_ELEMENT", "WINDOW_NOT_FOUND", "IDENTITY_UNVERIFIED", "NO_WINDOWS_AVAILABLE"].contains(fault.code) {
            throw valueProofFault("envelope")
        }
    }
}

private extension DriverSemantic {
    // Firefox navigation uses the unopened File command. A disabled receiver
    // must not open File to see if the command would become enabled.
    func refuseOpeningFirefoxLocation(_ path: [DriverCompoundSelector], window: DriverObject) throws {
        guard window["bundleId"] as? String == "org.mozilla.firefox", path.count == 2,
              path[0].role == "AXMenuBarItem", path[0].label.caseInsensitiveCompare("File") == .orderedSame,
              path[1].role == "AXMenuItem",
              driverIsOpenLocationLabel(path[1].label) else { return }
        throw DriverFault("ELEMENT_DISABLED", site: .semanticElementDisabled7)
    }
}

func driverIsOpenLocationLabel(_ label: String) -> Bool {
    ["open location", "open location…", "open location..."].contains(label.lowercased())
}

// Images and radios in a web form may need a reveal before there is a point
// to click. The element's AX action lets its own scroll area move it once.
struct DriverWebRevealGeometry {
    static let roles: Set<String> = ["AXImage", "AXRadioButton"]
    let owner: DriverNode
    let viewport: CGRect
    let frame: CGRect

    private var midpoint: CGPoint { CGPoint(x: frame.midX, y: frame.midY) }

    fileprivate static func sample(_ target: DriverElement, bound: DriverBoundWindow,
                               map: DriverReadMap, request: DriverRequest) throws -> Self? {
        do { return try geometry(target, bound: bound, map: map, request: request) }
        catch let failure as DriverPointerFault { throw driverInputFault(failure.json, origin: failure.refusalOrigin) }
    }

    private static func geometry(_ target: DriverElement, bound: DriverBoundWindow,
                                 map: DriverReadMap, request: DriverRequest) throws -> Self? {
        guard !map.truncated, map.root.same(bound.root), target.root.same(bound.root),
              let pid = driverInteger(bound.window["pid"]).flatMap(Int32.init(exactly:)),
              let bounds = driverRect(bound.window["bounds"]), DriverPointer.validRect(bounds) else { return nil }
        let chain = try DriverPointer.pointerChain(target.node, root: bound.root, pid: pid, map: map, request: request)
        let forbidden = ["AXMenu", "AXMenuItem", "AXMenuBar", "AXMenuBarItem", "AXSheet", "AXDialog", "AXAlert", "AXPopover"]
        guard chain.first?.role == target.role, !chain.contains(where: { $0.secure || forbidden.contains($0.role) }),
              let index = DriverPointerSurface.scroller(chain), index >= 2, chain[index].role == "AXScrollArea",
              chain[index - 1].role == "AXWebArea", chain.filter({ $0.role == "AXWebArea" }).count == 1 else { return nil }
        // Every live edge must agree with the retained read, including the
        // web-area to scroll-area edge. A reparented row cannot move its new area.
        var parent = target.parent
        for link in chain.dropFirst() {
            guard parent?.same(link.node) == true,
                  let row = map.elements.values.first(where: { $0.node.same(link.node) }),
                  row.role == link.role else { return nil }
            parent = row.parent
        }
        let area = try DriverPointer.surface(Array(chain[index...]), bounds: bounds, request: request)
        let control = try DriverPointer.surface(chain, bounds: bounds, request: request)
        guard DriverPointer.validRect(area.visible), control.frame == target.frame else { return nil }
        return Self(owner: chain[index].node, viewport: area.visible, frame: control.frame)
    }

    static func plan(_ target: DriverElement, bound: DriverBoundWindow,
                     map: DriverReadMap, request: DriverRequest) throws -> Self? {
        guard roles.contains(target.role) else { return nil }
        guard let before = try tracedSample(target, bound: bound, map: map, request: request, phase: .plan),
              !DriverPointer.contains(before.viewport, before.midpoint) else {
            throw DriverFault("TARGET_CHANGED", "TARGET_CHANGED step=scroll-owner", site: .semanticTargetChanged5)
        }
        return before
    }

    static func admit(_ before: Self?, element: DriverElement, bound: DriverBoundWindow, map: DriverReadMap,
                      request: DriverRequest, unchanged: () throws -> Void) throws {
        try request.admitInput()
        guard let before = before else { return }
        try unchanged()
        guard let current = try sample(element, bound: bound, map: map, request: request),
              current.owner.same(before.owner), current.viewport == before.viewport, current.frame == before.frame else {
            throw DriverFault("TARGET_CHANGED", "TARGET_CHANGED step=scroll-owner", site: .semanticTargetChanged6)
        }
    }

    static func confirm(_ before: Self?, target: DriverElement, bound: DriverBoundWindow,
                        map: DriverReadMap, request: DriverRequest, trace: Bool) throws -> DriverElement {
        guard let before = before else { return target }
        guard let after = try tracedSample(target, bound: bound, map: map, request: request,
                                          phase: trace ? .revealed : nil, before: before),
              after.owner.same(before.owner), after.viewport == before.viewport else {
            throw DriverFault("TARGET_CHANGED", "TARGET_CHANGED step=scroll-owner", site: .semanticTargetChanged7)
        }
        guard after.frame != before.frame, DriverPointer.contains(after.viewport, after.midpoint) else {
            throw DriverFault("ACTION_UNCONFIRMED", "ACTION_UNCONFIRMED step=scroll-reveal", site: .semanticActionUnconfirmed13)
        }
        return target
    }
}

extension DriverSemantic {
    func handle(_ request: DriverRequest, core: DriverCore) throws -> DriverObject {
        let trace = FillReadbackTrace()
        defer { trace.emit(request) }
        do {
            let result = try handle(request, core: core, fillTrace: trace)
            trace.finish(result["valueReadback"] as? String)
            return result
        } catch {
            trace.finish((error as? DriverFault)?.disposition["valueReadback"] as? String)
            throw error
        }
    }

    private final class FillReadbackTrace {
        enum Sample: Int { case old = 1, match, different, unreadable }
        var samples = [Sample]()
        private var verdict = 0

        func classifyLast(match: Bool, old: Bool) {
            samples[samples.count - 1] = match ? .match : old ? .old : .different
        }

        func finish(_ readback: String?) {
            switch readback {
            case "matched", "matched-after-unchanged", "formatted": verdict = 1
            case "unchanged": verdict = 2
            case "reverted": verdict = 3
            case "different": verdict = 4
            case "unreadable": verdict = 5
            case "over-limit": verdict = 6
            case "envelope": verdict = 7
            case "uncommitted": verdict = 8
            default: verdict = 0
            }
        }

        // One private record per observed text write. The sample count gives the number
        // attempted, including a failed read. Indexes 2 and 3 are the extra observations.
        func emit(_ request: DriverRequest) {
            guard !samples.isEmpty else { return }
            driverInputDiagnostic(["event": "fill-readback", "version": 1, "call": request.id,
                "grant": driverBoolean(request.params["fillReadback"]) == true ? 1 : 0,
                "samples": samples.map(\.rawValue), "verdict": verdict])
        }
    }
}

extension DriverSemantic {
    static func supportsPhoneReadback(_ field: DriverElement, wanted: Any) -> Bool {
        !field.secure && field.role == "AXTextField" && field.label.lowercased() == "phone" && phoneDigits(wanted) != nil
    }

    private static func phoneDigits(_ value: Any) -> String? {
        // The recorded field displays ten ASCII digits. Accept only ordinary grouping and the recorded US mask.
        guard let text = value as? String, text.utf8.count <= 14,
              text.range(of: #"\A(?:[0-9]{10}|[0-9]{3}[ .-][0-9]{3}[ .-][0-9]{4}|\([0-9]{3}\) [0-9]{3}-[0-9]{4})\z"#,
                         options: .regularExpression) != nil else { return nil }
        return String(text.filter { "0123456789".contains($0) })
    }

    private func isOrdinaryPhoneField(_ field: DriverElement, request: DriverRequest) throws -> Bool {
        let attrs = try access.attributes(field.node, valueAttributes, request)
        try valueField(field, plainText: true, request: request, attributes: attrs)
        return try access.isSettable(field.node, kAXValueAttribute, request) && Self.ordinaryPhoneMetadata(attrs)
    }

    private static func ordinaryPhoneMetadata(_ attrs: DriverObject) -> Bool {
        [kAXTitleAttribute, kAXDescriptionAttribute].allSatisfy { ["", "phone"].contains(driverClean(attrs[$0]).lowercased()) } &&
            ["", "phone", "tel"].contains(driverClean(attrs[kAXIdentifierAttribute]).lowercased()) &&
            driverClean(attrs[kAXHelpAttribute]).isEmpty &&
            (driverClean(attrs["AXPlaceholderValue"]).isEmpty || Self.phoneDigits(attrs["AXPlaceholderValue"] ?? "") != nil)
    }

    func directPhoneReadback(_ field: DriverElement, wanted: Any, request: DriverRequest) throws -> Bool {
        try Self.supportsPhoneReadback(field, wanted: wanted) && access.isSettable(field.node, kAXValueAttribute, request)
    }

    private func confirmedPhoneReadback(_ first: Any, _ second: Any, old: Any, wanted: Any,
                                        request: DriverRequest, core: DriverCore, field: DriverElement, sequence: UInt64?) throws -> Bool {
        guard let sequence, old is String, !Self.equalValue(first, old), Self.equalValue(first, second),
              Self.phoneDigits(first) == Self.phoneDigits(wanted), request.ownSheet == nil,
              try isOrdinaryPhoneField(field, request: request) else { return false }
        guard let person = request.personWatch else { throw valueProofFault("unreadable") }
        try checkFillReadbackEnvelope(request, core: core, field: field)
        try person.admitWitness()
        try request.check()
        guard core.person.inputSequence() == sequence else {
            var fault = DriverFault("PERSON_TOOK_OVER", site: .semanticPersonTookOver5)
            fault.disposition["personTookOver"] = true
            throw fault
        }
        return true
    }
}

extension DriverWebRevealGeometry {
    private static func tracedSample(_ target: DriverElement, bound: DriverBoundWindow, map: DriverReadMap,
                                     request: DriverRequest, phase: DriverImageRevealTrace.Phase?, before: Self? = nil) throws -> Self? {
        let observed = try sample(target, bound: bound, map: map, request: request)
        if let phase, DriverImageRevealTrace.applies(target.role, request: request) {
            var status = 0
            if let observed = observed {
                let visible = DriverPointer.contains(observed.viewport, observed.midpoint)
                status = visible ? 2 : 1
                if let before = before {
                    if !observed.owner.same(before.owner) || observed.viewport != before.viewport { status = 4 }
                    else if visible && observed.frame != before.frame { status = 3 }
                }
            }
            DriverImageRevealTrace.record(phase, request: request, identity: before == nil ? 0 : 1, geometry: status)
        }
        return observed
    }
}

extension DriverSemantic {
    private func revealReadRefusal(_ failure: DriverFault, element: DriverElement,
                                   phase: DriverWebRevealTrace.Phase, request: DriverRequest) -> DriverFault {
        DriverWebRevealTrace.record(phase, role: element.role, request: request)
        if DriverImageRevealTrace.applies(element.role, request: request) {
            DriverImageRevealTrace.record(.revealed, request: request)
        }
        return failure
    }
}

// ggconvC staging against the core at b0b36afe1: a closed table of the request shapes the gate decides for batch C.
// A covered purpose always posts through the gate and never falls back. A purpose it does not cover keeps its
// unchanged base route (D83), listed with what it waits for in lanes160/ggconvC-REPORT.md. Delete each case when
// the core decides it. Targets are a number or a `{label}`, `{id}` or `{focused}` selector; the gate binds them to the
// retained row itself.
extension DriverRequest {
    func gateCovers(_ effect: AXEffect) -> Bool {
        let args = params["args"] as? [Any] ?? []
        if case .setSelectedText = effect { return operation == "paste" }
        guard let target = args.first, driverInteger(target) != nil || DriverRequest.gateSelector(target) else { return false }
        switch effect {
        case .setFocused(.accessibilityFocus): return operation == "click" && DriverGateInputPolicy.plainLeftClick(args)
        case .press, .commandPress: return operation == "click" && args.count == 1
        case .setValue, .setFocused(.focusForValueFallback(.text)): return operation == "setValue" && args.count == 2
        case .setSelectedRange: return operation == "selectText"
        case .setSelected: return operation == "click" && args.count == 2
        case .scrollToVisible:
            return ["click", "doubleClick", "rightClick"].contains(operation) && args.count == 1 ||
                operation == "performSecondaryAction" && args.count == 2
        case .showMenu:
            return operation == "rightClick" && args.count == 1 || operation == "performSecondaryAction" && args.count == 2
        case .confirm, .cancel, .secondary, .safariPopupOpen: return operation == "performSecondaryAction" && args.count == 2
        default: return false
        }
    }
    static func gateSelector(_ target: Any) -> Bool {
        guard let object = target as? DriverObject, object.count == 1, let key = object.keys.first else { return false }
        return key == "focused" ? driverBoolean(object[key]) == true : ["label", "id"].contains(key) && object[key] is String
    }
    // After the route's own admission (admitInput), the request's one gate ticket.
    func gateTicket(_ effect: AXEffect) throws -> DriverGateTicket? {
        gateCovers(effect) ? try requireGateTicket() : nil
    }
    // D83: T, the legacy ticket check that access.write and access.act ran (checkInputTicket), is not repeated here.
    // The gate runs the same predicate at dispatch without recording an attempt (DriverGate.dispatch,
    // ticket.legacy.validate(request, .ax)), retired and other-request at admission, and secure input for keys.
}

extension DriverSemantic {
    // Astra review 1: the core carries a number as Double. A numeric operand that does not survive that round trip
    // exactly refuses before any write (not-sent), instead of writing a different value or falling back ungated.
    static func exactGateValue(_ value: Any) throws -> DriverGateAXValue? {
        guard let converted = DriverGateAXValue(value) else { return nil }
        guard case let .number(double) = converted, let number = value as? NSNumber else { return converted }
        // A decoded NSDecimalNumber can compare equal to its rounded Double (Astra review 2), so it always refuses.
        let exact = !(number is NSDecimalNumber) && (CFNumberIsFloatType(number) ? NSNumber(value: double).isEqual(to: number)
            : Int64(exactly: double).map { $0 == number.int64Value && Double($0) == double } ?? false)
        guard exact else {
            var fault = DriverFault("ACTION_UNSUPPORTED", "ACTION_UNSUPPORTED step=inexact-number", site: .semanticActionUnsupported)
            fault.disposition = ["delivery": "not-sent", "retry": "safe"]
            throw fault
        }
        return converted
    }
}

extension DriverSemantic {
    // The canonical live AX effect for an action name (ggate2-SPLIT.md: "Resolve a secondary action to its canonical
    // live AX effect before applying policy"). The gate maps the label to the action itself and refuses the excluded ones.
    static func gateEffect(action: String) -> AXEffect {
        switch action {
        case kAXPressAction: return .press
        case kAXShowMenuAction: return .showMenu
        case kAXConfirmAction: return .confirm
        case kAXCancelAction: return .cancel
        case "AXScrollToVisible": return .scrollToVisible
        default: return .secondary(action)
        }
    }
}
