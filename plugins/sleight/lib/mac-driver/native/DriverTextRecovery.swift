import Foundation
import ApplicationServices

// The retry fence binds the exact AX object and window instance. It stores only
// a digest of the original request, and never adopts the replacement receiver.
final class DriverTextRecovery {
    private struct Stop {
        let cell: Int
        let field: CFTypeRef
        let window: CFTypeRef
        let binding: String
        let digest: Data
    }
    private var stops = [Stop]()

    struct Attempt {
        let field: CFTypeRef
        let window: CFTypeRef
        let pid: Int32
        let readValue: () -> String?
    }

    private func scope(_ request: DriverRequest) -> (cell: Int, binding: String)? {
        guard let cell = driverInteger(request.params["textCell"]), cell > 0,
              let id = request.params["windowId"] as? String,
              let start = request.params["processStart"] as? String else { return nil }
        return (cell, id + ":" + start)
    }

    private func same(_ stop: Stop, _ attempt: Attempt, _ binding: String) -> Bool {
        stop.binding == binding && CFEqual(stop.window, attempt.window) && CFEqual(stop.field, attempt.field)
    }

    func check(_ attempt: Attempt, _ request: DriverRequest) throws {
        guard let (cell, binding) = scope(request) else { return }
        stops.removeAll { $0.cell > cell || cell - $0.cell > 1 }
        guard let stop = stops.last(where: { same($0, attempt, binding) }) else { return }
        try request.check()
        let retry = (request.params["args"] as? [String])?.first
        let complete = attempt.readValue().map { value in
            guard let retry = retry, !retry.isEmpty else { return false }
            return value.utf16.suffix(retry.utf16.count).elementsEqual(retry.utf16) &&
                DriverKeyboardCompletion.hash(value) == stop.digest
        } == true
        try request.check()
        if complete { throw DriverTextAlreadyPresent() }
        var fault = DriverFault("TARGET_CHANGED", "TARGET_CHANGED step=text-retype", site: .textRecoveryTargetChanged)
        fault.disposition = ["step": "text-retype", "delivery": "not-sent", "retry": "read-first", "personTookOver": false]
        throw fault
    }

    func remember(_ attempt: Attempt, _ request: DriverRequest, text: String) {
        guard let (cell, binding) = scope(request) else { return }
        stops.removeAll { $0.cell > cell || cell - $0.cell > 1 || same($0, attempt, binding) }
        stops.append(Stop(cell: cell, field: attempt.field, window: attempt.window, binding: binding,
                          digest: DriverKeyboardCompletion.hash(text)))
        if stops.count > 64 { stops.removeFirst() }
    }
}

struct DriverTextAlreadyPresent: Error {
    func receipt(_ window: DriverObject) -> DriverObject {
        ["window": window, "delivery": "not-sent", "retry": "read-first", "personTookOver": false,
         "settled": false, "textAlreadyPresent": true]
    }
}

extension DriverTextDivergence {
    func sawReceiver(_ focused: CFTypeRef?) {
        receiver = true
        replacement = focused
    }

    func bindField(_ attempt: DriverTextRecovery.Attempt, core: DriverCore, request: DriverRequest) throws {
        if let previous = recovery, CFEqual(previous.field, attempt.field), CFEqual(previous.window, attempt.window) { return }
        try core.textRecovery.check(attempt, request)
        recovery = attempt
    }

    func bindField(_ field: CFTypeRef, window: CFTypeRef, pid: Int32, core: DriverCore, request: DriverRequest) throws {
        let access = core.keyboardAncestorAccess
        let attempt = DriverTextRecovery.Attempt(field: field, window: window, pid: pid, readValue: {
            guard let id = request.params["windowId"] as? String, (try? request.check()) != nil else { return nil }
            return (try? DriverKeyboard.sampleTextSnapshot(pid, id, min(0.1, request.remaining), true,
                root: window, access: access, exactField: field))?.value
        })
        try bindField(attempt, core: core, request: request)
    }

    func describeReceiverStop(_ original: DriverFault?, core: DriverCore, request: DriverRequest,
                              count: Int, mayHaveSent: Bool) -> DriverFault? {
        guard var fault = original, fault.code == "TARGET_CHANGED", fault.disposition["step"] as? String == "text-receiver" else {
            return original
        }
        let text = (request.params["args"] as? [String])?.first ?? ""
        if let attempt = recovery, mayHaveSent, !text.isEmpty { core.textRecovery.remember(attempt, request, text: text) }
        fault.disposition["textReceiver"] = DriverTextReceiverFacts.sample(
            recovery, observed: replacement, access: core.keyboardAncestorAccess, request: request, text: text, count: count)
        return fault
    }
}

enum DriverTextReceiverFacts {
    // AX attributes are provider strings. Forward only the fixed vocabulary
    // used for receiver diagnostics, including missing and unrecognized codes.
    static let roles: Set<String> = [
        "AXApplication", "AXWindow", "AXSheet", "AXDialog", "AXWebArea", "AXGroup", "AXToolbar",
        "AXTextField", "AXSecureTextField", "AXTextArea", "AXSearchField", "AXComboBox", "AXStaticText",
        "AXButton", "AXPopUpButton", "AXMenuButton", "AXMenu", "AXMenuItem", "AXMenuBar", "AXMenuBarItem",
        "AXPopover", "AXList", "AXListItem", "AXTable", "AXRow", "AXCell", "AXOutline", "AXScrollArea",
        "AXLink", "AXRadioButton", "AXCheckBox", "AXImage", "AXUnknown",
    ]
    static let subroles: Set<String> = [
        "AXUnknown", "AXSecureTextField", "AXSearchField", "AXStandardWindow", "AXDialog", "AXSystemDialog",
        "AXFloatingWindow", "AXSystemFloatingWindow", "AXAutoFill", "AXAutoFillSuggestion", "AXSuggestion",
        "AXTableRow", "AXOutlineRow", "AXListItem", "AXTextInput", "AXWebApplication",
    ]
    private static let popups: Set<String> = ["AXMenu", "AXList", "AXPopover", "AXPopUpButton"]
    private struct SampleEnded: Error {}

    static func sample(_ attempt: DriverTextRecovery.Attempt?, observed: CFTypeRef?, access: DriverTextAccess, request: DriverRequest,
                       text: String, count: Int) -> DriverObject {
        var facts: DriverObject = ["role": "unknown", "subrole": "unknown", "sameWindow": "unknown",
                                   "attachedPopup": "unknown", "oldPartial": "unknown"]
        guard let attempt = attempt, (try? request.check()) != nil else { return facts }
        let end = ProcessInfo.processInfo.systemUptime + min(0.075, request.remaining)
        func copy(_ node: CFTypeRef, _ attribute: String) throws -> CFTypeRef? {
            let left = end - ProcessInfo.processInfo.systemUptime
            guard left > 0 else { throw SampleEnded() }
            try request.check()
            return try access.copy(node, attribute, left)
        }
        let app = access.application(attempt.pid)
        if var focus = observed ?? (try? copy(app, kAXFocusedUIElementAttribute)) {
            // Some web providers expose the web area or window as an
            // intermediate focus. Its focus link can name the actual row.
            for _ in 0..<8 {
                guard access.isElement(focus), let role = try? copy(focus, kAXRoleAttribute) as? String,
                      ["AXWebArea", "AXWindow", "AXApplication"].contains(role),
                      let child = try? copy(focus, kAXFocusedUIElementAttribute), !CFEqual(child, focus) else { break }
                focus = child
            }
            if access.isElement(focus), access.pid(focus) == attempt.pid {
                let role = (try? copy(focus, kAXRoleAttribute)) as? String
                if let role = role, roles.contains(role) { facts["role"] = role }
                do {
                    if let raw = try copy(focus, kAXSubroleAttribute) {
                        if let subrole = raw as? String, subroles.contains(subrole) { facts["subrole"] = subrole }
                    } else { facts["subrole"] = "none" }
                } catch {}
                relation(from: focus, to: attempt, access: access, copy: copy, facts: &facts)
            } else if access.isElement(focus), access.pid(focus) != nil {
                facts["sameWindow"] = "no"
                facts["attachedPopup"] = "no"
            }
        }
        if count > 0, count < text.unicodeScalars.count, let value = attempt.readValue() {
            let prefix = String(text.unicodeScalars.prefix(count))
            facts["oldPartial"] = value.utf16.starts(with: prefix.utf16) ? "yes" : "no"
        }
        return facts
    }

    private static func relation(from focus: CFTypeRef, to attempt: DriverTextRecovery.Attempt,
                                 access: DriverTextAccess, copy: (CFTypeRef, String) throws -> CFTypeRef?,
                                 facts: inout DriverObject) {
        var node = focus
        var popup = false
        for _ in 0..<24 {
            guard access.isElement(node), access.pid(node) == attempt.pid else { break }
            if CFEqual(node, attempt.field), popup { facts["attachedPopup"] = "yes" }
            guard let role = try? copy(node, kAXRoleAttribute) as? String else { break }
            if role == kAXWindowRole {
                facts["sameWindow"] = CFEqual(node, attempt.window) ? "yes" : "no"
                if facts["attachedPopup"] as? String != "yes" { facts["attachedPopup"] = "no" }
                return
            }
            if popups.contains(role) {
                popup = true
                if linked(node, to: attempt.field, access: access, copy: copy) ||
                    linked(attempt.field, to: node, access: access, copy: copy) {
                    facts["attachedPopup"] = "yes"
                }
            }
            guard let parent = try? copy(node, kAXParentAttribute), !CFEqual(parent, node) else { break }
            node = parent
        }
        if let raw = try? copy(focus, kAXWindowAttribute), access.isElement(raw), access.pid(raw) == attempt.pid {
            facts["sameWindow"] = CFEqual(raw, attempt.window) ? "yes" : "no"
        }
    }

    private static func linked(_ node: CFTypeRef, to target: CFTypeRef, access: DriverTextAccess,
                               copy: (CFTypeRef, String) throws -> CFTypeRef?) -> Bool {
        guard let links = (try? copy(node, "AXLinkedUIElements")) as? [CFTypeRef] else { return false }
        return links.prefix(32).contains { access.isElement($0) && CFEqual($0, target) }
    }
}
