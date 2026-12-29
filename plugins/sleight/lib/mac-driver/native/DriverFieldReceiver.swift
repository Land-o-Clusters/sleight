import ApplicationServices
import Foundation

// A cached tree is still the admission map. This sample is only about the
// object about to receive the write, and cannot deliver or remap that tree.
struct DriverFieldReceiver {
    static let methods: Set<String> = ["setValue", "typeText", "pressKey", "paste"]
    let node: DriverNode
    let names: [String: String], sameReceiver: Bool, precedingLabels: [String], ancestorLabels: [String]

    static func sample(_ request: DriverRequest, core: DriverCore) throws -> Self {
        guard let id = request.params["windowId"] as? String, let map = core.maps[id], map.id == driverInteger(request.params["readId"]) else {
            throw DriverFault("STALE_READ", site: .fieldReceiverStaleRead)
        }
        let row: DriverElement
        if request.operation == "setValue" {
            var target = request.params
            target["target"] = (target["args"] as? [Any])?.first
            row = try core.resolveElement(target, request: request, requireFrame: false)
        } else {
            let bound = try core.boundWindow(request.params, request: request)
            guard map.root.same(bound.root), let pid = driverInteger(bound.window["pid"]).flatMap(Int32.init(exactly:)) else {
                throw DriverFault("STALE_ELEMENT", site: .fieldReceiverStaleElement)
            }
            let root = DriverBrowserKeys.reference(bound.root), access = core.keyboardAncestorAccess
            if bound.root.fake != nil && !access.isElement(root) {
                let focused = map.elements.values.filter(\.focused)
                guard focused.count == 1 else { throw unproved() }
                row = focused[0]
            } else {
                let deadline = ProcessInfo.processInfo.systemUptime + min(0.1, request.remaining)
                func copy(_ element: CFTypeRef, _ attribute: String) throws -> CFTypeRef? {
                    try request.check()
                    let remaining = deadline - ProcessInfo.processInfo.systemUptime
                    guard remaining > 0 else { throw unproved() }
                    return try access.copy(element, attribute, remaining)
                }
                // Paste binds to the app's focus. Keyboard delivery follows
                // the focused window or web area's live responder relation.
                let receiver = try request.operation == "paste" ? copy(access.application(pid), kAXFocusedUIElementAttribute) :
                    DriverKeyboardTarget.focusedResponder(pid, root: root, access: access, allowDiscovery: false, copy: copy)
                guard let receiver = receiver, access.isElement(receiver), access.pid(receiver) == pid,
                      let focused = map.elements.values.first(where: { CFEqual(DriverBrowserKeys.reference($0.node), receiver) }) else {
                    throw unproved()
                }
                row = focused
            }
        }
        return try inspect(row, map: map, sameReceiver: matchesExpected(row, map: map, method: request.operation), request: request)
    }

    // A3 finding 8. The gate supplies the receiver it will use for this post.
    // Classification must not resolve the request's selector again.
    static func samplePinned(_ node: DriverNode, map: DriverReadMap, request: DriverRequest, before deadline: Double) throws -> Self {
        let matches = map.elements.values.filter { $0.node.same(node) }
        guard matches.count == 1, let row = matches.first else { throw unproved() }
        return try inspect(row, map: map, sameReceiver: true, request: request, before: deadline)
    }

    private static func inspect(_ row: DriverElement, map: DriverReadMap, sameReceiver: Bool, request: DriverRequest,
                                before deadline: Double? = nil) throws -> Self {
        let node = row.node, attrs = ["title": kAXTitleAttribute, "description": kAXDescriptionAttribute,
                     "placeholder": "AXPlaceholderValue", "help": kAXHelpAttribute, "identifier": kAXIdentifierAttribute]
        let values = row.secure ? [:] : try node.attributes([kAXRoleAttribute, kAXSubroleAttribute] + Array(attrs.values) + [kAXTitleUIElementAttribute],
                                         request: request, strict: true, optionalErrors: [kAXSubroleAttribute, kAXDescriptionAttribute],
                                         before: deadline)
        let role = values[kAXRoleAttribute] as? String
        if row.secure || driverRoleIsSecure(role, values[kAXSubroleAttribute] as? String) {
            throw DriverFault("SECURE_FIELD", site: .fieldReceiverSecureField)
        }
        guard let role else { throw unproved() }
        guard DriverBrowserKeys.textRoles.contains(role) else { return Self(node: node, names: ["kind": "other"], sameReceiver: sameReceiver, precedingLabels: [], ancestorLabels: []) }
        var names = ["kind": "field"]
        for (key, attr) in attrs {
            if let value = values[attr] { names[key] = try name(value) }
        }
        if let raw = values[kAXTitleUIElementAttribute] {
            let label: DriverNode
            if node.fake != nil, let row = raw as? DriverObject { label = DriverNode(fake: row, path: node.path + "/title") }
            else if CFGetTypeID(raw as CFTypeRef) == AXUIElementGetTypeID() { label = DriverNode(raw as! AXUIElement) }
            else { throw unproved() }
            if node.fake == nil,
               try !node.inLabelScope(label, root: map.root, axes: [kAXRoleAttribute, kAXSubroleAttribute], request: request, before: deadline) {
                throw unproved()
            }
            let axes = [kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute]
            let linked = try label.attributes(axes, request: request, strict: true, optionalErrors: [kAXDescriptionAttribute], before: deadline)
            if linked[kAXRoleAttribute] as? String == "AXStaticText", !driverRoleIsSecure(nil, linked[kAXSubroleAttribute] as? String) {
                let candidates = try [kAXTitleAttribute, kAXDescriptionAttribute].compactMap { try linked[$0].map(name) }
                if let text = candidates.first(where: { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) {
                    names["fieldLabel"] = text
                } else if let value = try label.attributes([kAXValueAttribute], request: request, strict: true, before: deadline)[kAXValueAttribute] {
                    names["fieldLabel"] = try name(value)
                }
            }
        }
        return try sampleContext(row, map: map, names: names, sameReceiver: sameReceiver, request: request, before: deadline)
    }
    private static func name(_ value: Any) throws -> String {
        guard let text = value as? String, text.utf16.count <= 16_384 else { throw unproved() }
        return driverClean(text)
    }

    static func unproved() -> DriverFault { DriverFault("TARGET_CHANGED", "TARGET_CHANGED step=field-receiver", site: .fieldReceiverTargetChanged) }

    var frame: DriverObject {
        var fields: DriverObject = names
        fields["sameReceiver"] = sameReceiver
        if names["kind"] == "field" {
            fields["precedingLabels"] = precedingLabels
            fields["ancestorLabels"] = ancestorLabels
        }
        return fields
    }

    private static func matchesExpected(_ row: DriverElement, map: DriverReadMap, method: String) -> Bool {
        if method == "setValue" { return true } // resolveElement selected the expected node.
        // The tree footer identifies the last printed focused row, including when a container is also focused.
        let expected = map.elements.values.filter(\.focused).max { $0.number < $1.number }
        return expected?.node.same(row.node) == true
    }

    private static func sampleContext(_ row: DriverElement, map: DriverReadMap, names: [String: String],
                                      sameReceiver: Bool, request: DriverRequest, before deadline: Double?) throws -> Self {
        let previous = request.walkDeadline
        let end = min(previous ?? request.deadline, deadline ?? request.deadline,
                      request.deadline, ProcessInfo.processInfo.systemUptime + 0.1)
        let limit = deadline.map { _ in end }
        if limit == nil { request.walkDeadline = end }
        defer { if limit == nil { request.walkDeadline = previous } }

        let node = row.node
        guard let retained = row.parent else { throw unproved() }
        // A field whose immediate parent changed needs a fresh tree for sibling policy.
        let parent = node.fake != nil && node.fake?[kAXParentAttribute] == nil ? retained :
            try DriverPointer.coordinateParent(node, request: request, before: limit)
        guard let parent, parent.same(retained), parent.pid() == node.pid() else { throw unproved() }
        let preceding = try samplePrecedingLabels(node, parent: parent, request: request, before: limit)
        let ancestors = try sampleAncestors(parent, map: map, request: request, before: limit)
        guard ProcessInfo.processInfo.systemUptime < end else { throw unproved() }
        return Self(node: node, names: names, sameReceiver: sameReceiver, precedingLabels: preceding, ancestorLabels: ancestors)
    }

    private static func samplePrecedingLabels(_ node: DriverNode, parent: DriverNode, request: DriverRequest, before deadline: Double?) throws -> [String] {
        let raw = try parent.attributes([kAXChildrenAttribute], request: request, strict: true, before: deadline)[kAXChildrenAttribute]
        let siblings = try children(raw, of: parent)
        guard Set(siblings.map(DriverSettleNodeKey.init(node:))).count == siblings.count,
              let at = siblings.firstIndex(where: { $0.same(node) }) else { throw unproved() }

        // Use the same order and stopping conditions as diff.mjs precedingFieldLabel.
        // Limit decorative probes as well. Exhaustion gives no proof of a clear field.
        var labels = [String]()
        lookback: for (offset, sibling) in siblings[..<at].reversed().enumerated() {
            guard offset < 12 else { throw unproved() }
            switch try precedingLabel(sibling, parent: parent, request: request, before: deadline) {
            case .decoration: continue
            case .boundary: break lookback
            case .label(let text):
                labels.append(text)
                if labels.count == 3 { break lookback }
            }
        }
        return labels
    }

    private enum Preceding { case decoration, boundary, label(String) }

    private static func precedingLabel(_ sibling: DriverNode, parent: DriverNode, request: DriverRequest, before deadline: Double?) throws -> Preceding {
        let state = try structure(sibling, parent: parent, request: request, before: deadline)
        let role = driverRoleName(state.role, state.subrole)
        if ["text", "separator", "image", "heading"].contains(role) {
            if let child = state.children.first {
                _ = try printedChild(child, parent: sibling, request: request, before: deadline)
                return .boundary
            }
            return role == "text" ? .label(try labelRow(sibling, request: request, before: deadline)) : .decoration
        }
        guard ["group", "container", "layout item"].contains(role) else { return .boundary }
        let source = try sibling.attributes([kAXTitleAttribute, kAXDescriptionAttribute], request: request, strict: true, before: deadline)
        let title = try source[kAXTitleAttribute].map(name) ?? ""
        let caption = try title.isEmpty ? source[kAXDescriptionAttribute].map(name) ?? "" : title
        guard caption.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return .boundary }
        // The tree can omit an anonymous empty AXGroup. It cannot prove a boundary here.
        if state.role == "AXGroup", state.subrole.isEmpty, state.children.isEmpty { throw unproved() }
        guard let child = state.children.first else { return .boundary }
        let leaf = try printedChild(child, parent: sibling, request: request, before: deadline)
        if state.children.count > 1 {
            guard !state.children[1].same(child) else { throw unproved() }
            _ = try printedChild(state.children[1], parent: sibling, request: request, before: deadline)
            return .boundary
        }
        guard driverRoleName(leaf.role, leaf.subrole) == "text" else { return .boundary }
        if let grandchild = leaf.children.first {
            _ = try printedChild(grandchild, parent: child, request: request, before: deadline)
            return .boundary
        }
        return .label(try labelRow(child, request: request, before: deadline))
    }

    // A raw child only proves a printed boundary when the renderer cannot collapse it.
    private static func printedChild(_ node: DriverNode, parent: DriverNode, request: DriverRequest, before deadline: Double?) throws
        -> (role: String, subrole: String, children: [DriverNode]) {
        let state = try structure(node, parent: parent, request: request, before: deadline)
        guard state.role != "AXGroup" || !state.subrole.isEmpty else { throw unproved() }
        return state
    }

    private static func structure(_ node: DriverNode, parent: DriverNode, request: DriverRequest, before deadline: Double?) throws
        -> (role: String, subrole: String, children: [DriverNode]) {
        let axes = [kAXRoleAttribute, kAXSubroleAttribute, kAXChildrenAttribute, kAXParentAttribute]
        let attrs = try node.attributes(axes, request: request, strict: true, before: deadline)
        guard let role = attrs[kAXRoleAttribute] as? String, !role.isEmpty,
              attrs[kAXSubroleAttribute] == nil || attrs[kAXSubroleAttribute] is String else { throw unproved() }
        if node.fake == nil {
            guard node.pid() == parent.pid(), let edge = attrs[kAXParentAttribute],
                  CFGetTypeID(edge as CFTypeRef) == AXUIElementGetTypeID(),
                  DriverNode(edge as! AXUIElement).same(parent) else { throw unproved() }
        }
        return try (role, attrs[kAXSubroleAttribute] as? String ?? "", children(attrs[kAXChildrenAttribute], of: node))
    }

    private static func children(_ raw: Any?, of node: DriverNode) throws -> [DriverNode] {
        guard let raw else { return [] }
        if node.fake != nil, let rows = raw as? [DriverObject], rows.count <= 10_000 {
            return rows.enumerated().map { DriverNode(fake: $0.element, path: node.path + "/\($0.offset)") }
        }
        guard let elements = raw as? [AXUIElement], elements.count <= 10_000,
              elements.allSatisfy({ CFGetTypeID($0) == AXUIElementGetTypeID() }) else { throw unproved() }
        return elements.map(DriverNode.init)
    }

    private static func labelRow(_ node: DriverNode, request: DriverRequest, before deadline: Double?) throws -> String {
        // Read value only from a verified static leaf. Encode attributes as tree fields
        // so a label containing a field separator cannot hide its words from JS.
        let fields = [("Description", kAXDescriptionAttribute), ("Help", kAXHelpAttribute),
                      ("Value", kAXValueAttribute), ("Placeholder", "AXPlaceholderValue"), ("ID", kAXIdentifierAttribute)]
        let attrs = try node.attributes([kAXTitleAttribute] + fields.map { $0.1 }, request: request, strict: true, before: deadline)
        let title = try attrs[kAXTitleAttribute].map(name) ?? ""
        let inlineValue = driverClean(attrs[kAXDescriptionAttribute]).isEmpty && driverClean(attrs[kAXIdentifierAttribute]).isEmpty
        let value = try attrs[kAXValueAttribute].map { raw in
            if raw is NSNumber || raw is URL { return driverClean(raw) }
            return try name(raw)
        } ?? ""
        let label = title.isEmpty && inlineValue ? value : title
        var body = driverRolePrefix("text", states: [], label: label)
        if !label.isEmpty { body += " " + driverFieldText(label) }
        var hasContent = !label.isEmpty
        for (key, attr) in fields {
            if key == "Value", inlineValue { continue }
            let text = try key == "Value" ? value : attrs[attr].map(name) ?? ""
            if text.isEmpty { continue }
            body += (hasContent ? ", " : " ") + key + ": " + driverFieldText(text)
            hasContent = true
        }
        guard body.utf16.count <= 16_384 else { throw unproved() }
        return body
    }

    private static func sampleAncestors(_ parent: DriverNode, map: DriverReadMap, request: DriverRequest, before deadline: Double?) throws -> [String] {
        let axes = [kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXParentAttribute]
        var current = parent, seen = Set<DriverSettleNodeKey>(), labels = [String]()
        // D117 permits the full 64-edge tree depth for a gated text setter.
        // The edge from the field to its immediate parent is already proved.
        let maximumAncestors = deadline != nil && request.operation == "setValue" ? 63 : 12
        for _ in 0..<maximumAncestors {
            if current.same(map.root) { return labels }
            guard current.pid() == parent.pid(), seen.insert(DriverSettleNodeKey(node: current)).inserted else { throw unproved() }
            let values = try current.attributes(axes, request: request, strict: true, before: deadline)
            guard let role = values[kAXRoleAttribute] as? String, !role.isEmpty,
                  values[kAXSubroleAttribute] == nil || values[kAXSubroleAttribute] is String else { throw unproved() }
            let roleName = driverRoleName(role, values[kAXSubroleAttribute] as? String ?? "")
            if driverRoleIsSecure(role, values[kAXSubroleAttribute] as? String) {
                labels.append("secure text field")
            } else if roleName != "web area", roleName != "HTML content" {
                let title = try values[kAXTitleAttribute].map(name) ?? ""
                let description = try values[kAXDescriptionAttribute].map(name) ?? ""
                if !title.isEmpty || !description.isEmpty {
                    var body = driverRolePrefix(roleName, states: [], label: title)
                    if !title.isEmpty { body += " " + driverFieldText(title) }
                    if !description.isEmpty { body += (title.isEmpty ? " " : ", ") + "Description: " + driverFieldText(description) }
                    guard body.utf16.count <= 16_384 else { throw unproved() }
                    labels.append(body)
                }
            }
            if let raw = values[kAXParentAttribute] {
                if current.fake != nil, let fake = raw as? DriverObject {
                    current = DriverNode(fake: fake, path: current.path.split(separator: "/").dropLast().joined(separator: "/"))
                } else {
                    guard CFGetTypeID(raw as CFTypeRef) == AXUIElementGetTypeID() else { throw unproved() }
                    current = DriverNode(raw as! AXUIElement)
                }
            } else if current.fake != nil, current.fake?[kAXParentAttribute] == nil,
                      let retained = map.elements.values.first(where: { $0.node.same(current) })?.parent {
                current = retained
            } else { throw unproved() }
        }
        guard current.same(map.root) else { throw unproved() }
        return labels
    }
}
