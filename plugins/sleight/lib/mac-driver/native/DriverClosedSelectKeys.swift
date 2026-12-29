import Foundation
import ApplicationServices

// Resolve the requested option once. The delivery path posts ordinary PID-routed keys.
final class DriverClosedSelectKeys {
    struct GateKey { let planned: DriverKeyboardEvent }
    let strokes: [String]
    private(set) var keysDelivered = 0
    var sequenceKeyCount: Int? { keysDelivered }
    var sequenced: Bool { true }
    func didPostKey() { keysDelivered += 1 }

    init(_ request: DriverRequest, core: DriverCore) throws {
        guard let option = request.params["selectOption"] as? String, !option.isEmpty,
              let args = request.params["args"] as? [Any], args.count == 1,
              let id = request.params["windowId"] as? String, let map = core.maps[id],
              let row = driverInteger(args[0]), let opener = map.elements[row],
              opener.role == "AXPopUpButton" else { throw Self.refusal("select-binding") }
        let bound = try core.boundWindow(request.params, request: request)
        let access = core.keyboardAncestorAccess
        let select = DriverBrowserKeys.reference(opener.node)
        guard let pid = driverInteger(bound.window["pid"]).flatMap(Int32.init(exactly:)),
              access.pid(select) == pid, map.processStart == request.params["processStart"] as? String else {
            throw Self.refusal("select-process")
        }
        func copy(_ node: CFTypeRef, _ key: String) throws -> CFTypeRef? {
            try request.check()
            return try access.copy(node, key, request.remaining)
        }
        guard !opener.secure, try copy(select, kAXSubroleAttribute) as? String != "AXSecureTextField",
              let children = try copy(select, kAXChildrenAttribute) as? [CFTypeRef] else { throw Self.refusal("select-options") }
        var enabled = [String](), selected: Int?
        for child in children {
            guard access.isElement(child), access.pid(child) == pid,
                  try copy(child, kAXRoleAttribute) as? String == "AXMenuItem",
                  try copy(child, kAXSubroleAttribute) as? String != "AXSecureTextField",
                  driverBoolean(try copy(child, kAXEnabledAttribute)) != false,
                  let label = try copy(child, kAXTitleAttribute) as? String else { continue }
            if driverBoolean(try copy(child, kAXSelectedAttribute)) == true { selected = enabled.count }
            enabled.append(label)
        }
        guard let current = selected, let target = enabled.firstIndex(of: option) else { throw Self.refusal("select-option") }
        // Protection 3 (D157, D37): each arrow lands on an option and changes the page's value, so every option from the
        // current value to the target goes to the parent's payment rule before any key (strip3: payment only).
        // strip1a dropped this call with the closed-select guards (base 784be47ae DriverClosedSelectKeys.swift:486).
        // The checkpoint carries at most 64 labels, so a longer path goes in chunks.
        let path = Array(enabled[min(current, target)...max(current, target)])
        guard let policy = request.selectOptionPolicy else { throw Self.refusal("select-option") }
        for start in stride(from: 0, to: path.count, by: 64) {
            guard try policy(Array(path[start..<min(start + 64, path.count)])) else {
                var fault = DriverFault("ACTION_UNSUPPORTED", site: .closedSelectConsequentialOption)
                fault.disposition["reason"] = "select-consequential-option"
                throw fault
            }
        }
        strokes = Array(repeating: target > current ? "Down" : "Up", count: abs(target - current))
    }

    private static func refusal(_ reason: String) -> DriverFault {
        var fault = DriverFault("ACTION_UNSUPPORTED", site: .closedSelectKeysActionUnsupported)
        fault.disposition["reason"] = reason
        return fault
    }
}

extension DriverKeyboard {
    func closedSelect(_ request: DriverRequest, core: DriverCore,
                      fault: (DriverObject, DriverFault?) -> DriverFault) throws -> DriverObject {
        let select = try DriverClosedSelectKeys(request, core: core)
        if gateEdge.active, !select.strokes.isEmpty {
            let layout = try DriverKeyboard.systemLayout()
            let downs = try select.strokes.map {
                DriverKeyboardEvent(type: "keyDown", keyCode: try DriverKeyboard.mapping($0, layout).keyCode, flags: 0)
            }
            try DriverKeyboardGateEdge.reserve(downs, for: request)
        }
        var result: DriverObject = ["delivery": "not-sent", "window": try core.boundWindow(request.params, request: request).window]
        do {
            for stroke in select.strokes {
                result = try postClosedSelectKey(stroke, request: request, core: core, select: select, fault: fault)
            }
        } catch var failure as DriverFault {
            failure.disposition["keysDelivered"] = select.keysDelivered
            if select.keysDelivered > 0 { failure.disposition["delivery"] = "sent-unverified" }
            throw failure
        }
        result["keysDelivered"] = select.keysDelivered
        return result
    }

    private func postClosedSelectKey(_ stroke: String, request: DriverRequest, core: DriverCore,
                                     select: DriverClosedSelectKeys, fault: (DriverObject, DriverFault?) -> DriverFault) throws -> DriverObject {
        var params = request.params.filter { ["windowId", "processStart", "readId", "personToken", "allowLocked"].contains($0.key) }
        params["args"] = [stroke]
        let key = DriverRequest(copying: request, method: "pressKey", params: params)
        do { return try handle(key, core: core, select: select) }
        catch let error as DriverKeyboardFault { throw fault(error.json, error.refusalOrigin) }
    }
}
