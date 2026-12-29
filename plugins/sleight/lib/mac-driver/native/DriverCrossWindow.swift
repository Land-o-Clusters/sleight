import AppKit
import ApplicationServices

// GXW1 owns one AX-only transaction. Text and offsets stay inside this process.
// Providers are parent-owned; no request can replace these closures.
enum DriverMoveStage { case insert, cut, reselect }
struct DriverMoveEdit {
    let stage: DriverMoveStage
    let range: NSRange
}
struct DriverMoveField {
    let readable: () throws -> Void
    let value: () throws -> String
    let selection: () throws -> NSRange
    let line: (Int) throws -> NSRange
    let setRange: (NSRange, DriverMoveEdit) throws -> Void
    let setText: (String, DriverMoveEdit) throws -> Void
}
struct DriverCrossWindowAccess {
    let fields: () throws -> (DriverMoveField, DriverMoveField)
    let verify: () throws -> Void
    let stop: () throws -> Void
    let person: () throws -> Void
    let clipboard: () throws -> Void
    let admit: () throws -> Void
    let inPage: () -> Bool
}

struct DriverCrossWindowBackend {
    var semantic = DriverSemanticAccess.system
    var bindWindow: ((DriverObject, DriverRequest) throws -> DriverBoundWindow)?
    var query: ((DriverNode, String, CFTypeRef, DriverRequest) throws -> CFTypeRef)?
    var stop: (() throws -> Void)?
    var clipboard: (() throws -> Void)?
    #if SLEIGHT_DRIVER_FIXTURES
    // Fixture-only stand-in for the gate's counting sink. Production builds
    // have no other route to an effect.
    var gate: ((Intent) throws -> DriverGateHold?)?
    #endif
}

enum DriverCrossWindowMove {
    static func move(source: String, destination: String, same: Bool, line: Int, access: DriverCrossWindowAccess, request: DriverRequest) -> DriverObject {
        var edits = 0, attempted = false, unconfirmed = false
        var result: DriverObject = ["path": "accessibility", "windowId": source, "deliveryVerified": false]
        if !same { result["toWindowId"] = destination }
        func check() throws {
            try access.stop(); try access.person(); try access.clipboard(); try access.verify()
        }
        do {
            guard line > 0 else { throw DriverFault("INVALID_PARAMS", site: .crossWindowDestinationIndexInvalid) }
            try access.stop()
            let (a, b) = try access.fields()
            try check()
            try a.readable(); try b.readable()
            let left = try a.value() as NSString, selection = try a.selection()
            let right = same ? left : try b.value() as NSString
            let target = try b.line(line - 1)
            guard let splice = DriverMoveSplice(source: left, selection: selection, destination: right, line: target, sameWindow: same)
                else { throw DriverFault("INVALID_PARAMS", site: .crossWindowSpliceUnproved) }
            let drop = splice.insert.location
            guard !same || drop < selection.location || drop > NSMaxRange(selection) else {
                throw DriverFault("INVALID_PARAMS", site: .crossWindowDropInsideSelection)
            }
            try access.admit()
            // What the two fields hold if both writes land. In one field, both edits change the same text.
            var pasted = right as String, cut = left as String
            func edit(_ field: DriverMoveField, _ stage: DriverMoveStage, _ range: NSRange, _ text: String) throws {
                let step = DriverMoveEdit(stage: stage, range: range)
                try check(); try field.readable(); try field.setRange(range, step)
                try check(); try field.readable(); attempted = true
                try field.setText(text, step)
                if stage == .cut && !same { cut = (cut as NSString).replacingCharacters(in: range, with: text) }
                else { pasted = (pasted as NSString).replacingCharacters(in: range, with: text) }
                edits += 1
            }
            // Work backwards in a single field so the first edit leaves the second offset valid.
            if same && drop < selection.location {
                try edit(a, .cut, splice.cut, "")
                try edit(b, .insert, splice.insert, splice.insertion)
            } else {
                try edit(b, .insert, splice.insert, splice.insertion)
                if !same {
                    // Two windows can share one buffer. AX ranges count UTF-16 units, so even
                    // canonically equivalent text can put the cut at a different character.
                    result["reason"] = "insert-verify"
                    var inserted = false
                    for attempt in 0..<10 {
                        if attempt > 0 { Thread.sleep(forTimeInterval: 0.05) }
                        try check()
                        if try b.value().utf16.elementsEqual(pasted.utf16) { inserted = true; break }
                    }
                    if inserted { result["outcome"] = "inserted but not cut" }
                    guard inserted, try a.value().utf16.elementsEqual(cut.utf16), try a.selection() == selection else {
                        result["ok"] = false; result["code"] = "ACTION_UNCONFIRMED"
                        result["delivery"] = "sent-unverified"; result["retry"] = "read-first"
                        result["edits"] = edits; result["textChanged"] = attempted
                        return result
                    }
                    result.removeValue(forKey: "reason"); result.removeValue(forKey: "outcome")
                }
                try edit(a, .cut, splice.cut, "")
            }
            // A web page can accept these writes and ignore them, or apply them late, so there the fields must show the move.
            var confirmed = !access.inPage()
            for attempt in 0..<10 where !confirmed {
                if attempt > 0 { Thread.sleep(forTimeInterval: 0.05) }
                confirmed = (try? b.value()) == pasted && (same || (try? a.value()) == cut)
            }
            if same && confirmed {
                let index = drop + splice.leadingUnits - (drop > selection.location ? splice.cut.length : 0)
                let moved = NSRange(location: index, length: selection.length)
                try check(); try a.readable()
                try a.setRange(moved, .init(stage: .reselect, range: moved))
            }
            result["ok"] = confirmed
            result["delivery"] = "sent-unverified"
            if !confirmed {
                unconfirmed = true
                result["code"] = "ACTION_UNCONFIRMED"; result["retry"] = "read-first"
                result["error"] = "The move isn't confirmed. Read the field before you type or delete anything."
            }
        } catch {
            let fault = error as? DriverFault
            request.textMoveFault = fault
            result["ok"] = false
            result["code"] = fault?.axError == -25204 ? "AX_TIMEOUT" : fault?.code ?? "AX_UNAVAILABLE"
            result["error"] = "Text move stopped after \(edits) edits."
            // The app's focus is in the other window, or nowhere. The parent's advice for this names the order that works.
            if !attempted, fault?.message == "source-focus" || fault?.disposition["reason"] as? String == "focus-not-bound" { result["reason"] = "source-focus" }
        }
        result["edits"] = edits
        if !unconfirmed { result["textChanged"] = attempted }
        return result
    }

    static func execute(_ params: DriverObject, request: DriverRequest, core: DriverCore, backend: DriverCrossWindowBackend = DriverCrossWindowBackend()) -> DriverObject {
        let same = params["mode"] as? String == "same"
        let source = params["source"] as? DriverObject ?? [:], destination = same ? source : params["destination"] as? DriverObject ?? [:]
        let aid = source["windowId"] as? String ?? "", bid = destination["windowId"] as? String ?? ""
        let semantic = backend.semantic
        let desktop = core.gateRestoreRevisions().space
        var roots: [DriverBoundWindow] = []
        var textNodes: [DriverNode] = []
        var inPage = false
        var ticket: DriverGateTicket?
        func bind(_ expected: DriverObject) throws -> DriverBoundWindow {
            guard let id = expected["windowId"] as? String, let start = expected["processStart"] as? String else { throw DriverFault("IDENTITY_UNVERIFIED", site: .crossWindowWindowIdentityMissing) }
            let bound = try backend.bindWindow?(expected, request) ?? core.boundWindow(["windowId": id, "processStart": start], request: request)
            guard bound.window["processStart"] as? String == start,
                  driverInteger(bound.window["pid"]) == driverInteger(expected["pid"]) else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=drag-binding", site: .crossWindowWindowBindingChanged) }
            return bound
        }
        func verify() throws {
            guard let pid = driverInteger(source["pid"]).flatMap(pid_t.init(exactly:)), pid > 1,
                  let start = source["processStart"] as? String,
                  driverInteger(destination["pid"]) == Int(pid), destination["processStart"] as? String == start
                else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=drag-binding", site: .crossWindowDestinationBindingChanged) }
            if backend.bindWindow == nil { try core.inventory.checkProcess(pid, start: start) }
            guard desktop == core.gateRestoreRevisions().space else { throw core.desktopRefusal("desktop-changed") }
            if !roots.isEmpty { try core.verifyDesktopInput(.visible(roots), request: request) }
        }
        func readable(_ node: DriverNode, _ root: DriverNode) throws {
            var current = node
            for _ in 0..<64 {
                var attrs = try semantic.attributes(current, [kAXRoleAttribute, kAXSubroleAttribute], request)
                guard let role = attrs[kAXRoleAttribute] as? String, !role.isEmpty else { throw DriverFault("SECURE_FIELD", site: .crossWindowFieldRoleMissing) }
                // The batched read drops a per-attribute fault, and a subrole fault can
                // hide AXSecureTextField. Re-read a missing subrole strictly and use that
                // value: a failed or timed-out read throws before any text read; a
                // successful read with no value means no subrole (drag.js readableText).
                if attrs[kAXSubroleAttribute] == nil, current.fake == nil {
                    attrs[kAXSubroleAttribute] = try current.attributes([kAXSubroleAttribute], request: request, strict: true)[kAXSubroleAttribute]
                }
                if attrs[kAXRoleAttribute] as? String == "AXSecureTextField" || attrs[kAXSubroleAttribute] as? String == "AXSecureTextField" { throw DriverFault("SECURE_FIELD", site: .crossWindowSecureField) }
                if role == "AXWebArea" { inPage = true }
                if role == "AXWindow" {
                    guard current.same(root) else { throw core.desktopRefusal("focus-not-bound") }
                    return
                }
                guard let parent = try semantic.parent(current, request) else { throw DriverFault("SECURE_FIELD", site: .crossWindowFieldParentMissing) }
                current = parent
            }
            throw DriverFault("SECURE_FIELD", site: .crossWindowFieldAncestryUnproved)
        }
        func allReadable() throws {
            for (node, bound) in zip(textNodes, roots) { try readable(node, bound.root) }
        }
        func plan(_ node: DriverNode, _ root: DriverNode, _ edit: DriverMoveEdit, _ step: TextMovePlan.Step) throws -> TextMovePlan {
            guard let a = roots.first, let b = roots.last else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=window-root", site: .crossWindowMoveRootsMissing) }
            return TextMovePlan(source: a, destination: b, field: node, step: step, stage: edit.stage)
        }
        func gate(_ intent: Intent) throws -> DriverGateHold? {
            #if SLEIGHT_DRIVER_FIXTURES
            if let gate = backend.gate { return try gate(intent) }
            #endif
            guard let ticket else { throw DriverFault("DRIVER_INTERNAL", "DRIVER_INTERNAL INPUT_TICKET", site: .crossWindowMoveTicketMissing) }
            return try DriverGate.post(intent, ticket)
        }
        func field(_ node: DriverNode, _ root: DriverNode) -> DriverMoveField {
            func read(_ name: String) throws -> Any? {
                try allReadable()
                return try semantic.attributes(node, [name], request)[name]
            }
            func query(_ name: String, _ argument: CFTypeRef) throws -> CFTypeRef {
                try allReadable(); try node.timeout(request)
                if let query = backend.query { return try query(node, name, argument, request) }
                guard let ax = node.ax else { throw DriverFault("AX_UNAVAILABLE", site: .crossWindowSelectionElementMissing) }
                var result: CFTypeRef?
                let status = AXUIElementCopyParameterizedAttributeValue(ax, name as CFString, argument, &result)
                guard status == .success, let result = result else { throw DriverFault(status == .cannotComplete ? "AX_TIMEOUT" : "AX_UNAVAILABLE", site: .crossWindowSelectionReadFailed) }
                return result
            }
            func range(_ value: Any?) throws -> NSRange {
                if let pair = value as? [Int], pair.count == 2 { return NSRange(location: pair[0], length: pair[1]) }
                guard let value = value, CFGetTypeID(value as CFTypeRef) == AXValueGetTypeID() else { throw DriverFault("AX_UNAVAILABLE", site: .crossWindowSelectionValueTypeInvalid) }
                var result = CFRange()
                guard AXValueGetValue(value as! AXValue, .cfRange, &result), result.location >= 0, result.length >= 0 else { throw DriverFault("AX_UNAVAILABLE", site: .crossWindowSelectionRangeInvalid) }
                return NSRange(location: result.location, length: result.length)
            }
            return DriverMoveField(readable: { try allReadable() }, value: {
                guard let value = try read(kAXValueAttribute) as? String else { throw DriverFault("AX_UNAVAILABLE", site: .crossWindowFieldValueUnreadable) }; return value
            }, selection: { try range(read(kAXSelectedTextRangeAttribute)) }, line: { number in
                let result = try range(query(kAXRangeForLineParameterizedAttribute, NSNumber(value: number)))
                return result
            }, setRange: { target, edit in
                try request.check(); try allReadable()
                let step: TextMovePlan.Step = edit.stage == .reselect ? .reselect(CFRange(location: target.location, length: target.length))
                    : .selectRange(CFRange(location: target.location, length: target.length))
                _ = try gate(.textMove(plan(node, root, edit, step)))
            }, setText: { text, edit in
                try request.check(); try allReadable()
                _ = try gate(.textMove(plan(node, root, edit, .replace(text))))
            })
        }
        let access = DriverCrossWindowAccess(fields: {
            try verify()
            roots = same ? [try bind(source)] : [try bind(source), try bind(destination)]
            guard let focused = try semantic.focused(roots[0], request) else { throw DriverFault("ACTION_UNSUPPORTED", "source-focus", site: .crossWindowSourceFocusMissing) }
            try readable(focused, roots[0].root)
            if same {
                textNodes = [focused]
                let sourceField = field(focused, roots[0].root)
                return (sourceField, sourceField)
            }
            let role = try semantic.attributes(focused, [kAXRoleAttribute], request)[kAXRoleAttribute] as? String
            guard ["AXTextArea", "AXTextField"].contains(role ?? "") else { throw DriverFault("ACTION_UNSUPPORTED", "source-focus", site: .crossWindowDestinationRoleInvalid) }
            var candidates: [DriverNode] = [], visited = 0
            func walk(_ node: DriverNode, _ depth: Int) throws {
                visited += 1
                guard depth < 64, visited <= 4096 else { throw DriverFault("ACTION_UNSUPPORTED", site: .crossWindowDestinationWalkExceeded) }
                let role = try semantic.attributes(node, [kAXRoleAttribute], request)[kAXRoleAttribute] as? String
                if ["AXTextArea", "AXTextField", "AXSecureTextField"].contains(role ?? "") { candidates.append(node); return }
                for child in try semantic.children(node, request) { try walk(child, depth + 1) }
            }
            try walk(roots[1].root, 0)
            guard candidates.count == 1, !focused.same(candidates[0]) else { throw DriverFault("ACTION_UNSUPPORTED", site: .crossWindowDestinationFieldAmbiguous) }
            try readable(candidates[0], roots[1].root)
            textNodes = [focused, candidates[0]]
            return (field(focused, roots[0].root), field(candidates[0], roots[1].root))
        }, verify: verify, stop: { try request.check(); try backend.stop?() }, person: {
            try request.resumePersonInput()
        }, clipboard: {
            if let clipboard = backend.clipboard { try clipboard(); return }
            try request.admitClipboardBaseline(); try request.checkClipboardStep(after: 0)
        }, admit: {
            // D83: the base admission keeps running; the gate's ticket is minted after it.
            try request.admitConvertedInput()
            #if SLEIGHT_DRIVER_FIXTURES
            if backend.gate != nil { return } // The stand-in replaces admission with dispatch.
            #endif
            ticket = try DriverGate.admit(request)
        }, inPage: { inPage })
        return move(source: aid, destination: bid, same: same, line: driverInteger(params["line"]) ?? 0, access: access, request: request)
    }
}
