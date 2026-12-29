import ApplicationServices
import Foundation

struct DriverGatePlacement {
    struct Link {
        let node: DriverNode
        let role: String
        let subrole: String
        let facts: DriverObject
        var reusableNames = false

        var secure: Bool { driverRoleIsSecure(role, subrole) }

        func sameReceiver(as other: Link) -> Bool {
            role == other.role && subrole == other.subrole && node.same(other.node)
        }

        // Read only after the structural walk clears the entire path. A provider
        // can switch protection between that walk and this batch.
        func readNames(placeholder: Bool = false, request: DriverRequest, before deadline: Double) throws
            -> (secure: Bool, names: DriverObject, reusable: Bool)? {
            let keys = DriverGatePlacement.targetKeys + (placeholder ? ["AXPlaceholderValue"] : []) + [kAXRoleAttribute, kAXSubroleAttribute]
            var names = try node.attributes(keys, request: request, strict: true,
                                            optionalErrors: [kAXDescriptionAttribute, kAXHelpAttribute], before: deadline)
            guard let liveRole = names.removeValue(forKey: kAXRoleAttribute) as? String, !liveRole.isEmpty else { return nil }
            let liveSubrole = names.removeValue(forKey: kAXSubroleAttribute)
            guard liveSubrole == nil || liveSubrole is String else { return nil }
            let secure = driverRoleIsSecure(liveRole, liveSubrole as? String)
            guard secure || role != "AXTextArea" || liveRole == role else { return nil }
            // A changed pair can still classify this key, but cannot vouch for the next one.
            return (secure, names, liveRole == role && (liveSubrole as? String ?? "") == subrole)
        }

        func matches(_ barrier: Barrier) -> Bool {
            barrier.matches(role: role, subrole: subrole) || barrier == .dialog && driverBoolean(facts["AXModal"]) == true
        }
    }

    enum Barrier: String, CaseIterable {
        case sheet, dialog, alert, popover, menu, toolbar, tabGroup

        func matches(role: String, subrole: String) -> Bool {
            switch self {
            case .sheet: return role == "AXSheet" || subrole == "AXSheet"
            case .dialog: return [role, subrole].contains { ["AXDialog", "AXSystemDialog", "AXModal"].contains($0) }
            case .alert: return role == "AXAlert" || subrole == "AXAlert"
            case .popover: return role == "AXPopover" || subrole == "AXPopover"
            case .menu: return ["AXMenu", "AXMenuBar"].contains(role)
            case .toolbar: return role == "AXToolbar"
            case .tabGroup: return ["AXTabGroup", "AXTab", "AXTabButton"].contains(role) || subrole == "AXTabButton"
            }
        }
    }

    let links: [Link]

    private static let protectionKeys = [kAXRoleAttribute, kAXSubroleAttribute, kAXParentAttribute]
    // D126 adds Help, which the parent's payment classifier reads in the printed row.
    private static let targetKeys = [kAXIdentifierAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXHelpAttribute]

    // D8: "Identity follows role, subrole, identifier, title or description, and the parent chain."
    static func read(_ target: DriverNode, root: DriverNode, pid: pid_t, retained: DriverReadMap?, identityTarget: DriverNode? = nil,
                     previousIdentity: Link? = nil, request: DriverRequest, before deadline: Double) throws -> Self? {
        guard var links = try ancestry(target, root: root, pid: pid, retained: retained, protectionOnly: false,
                                       request: request, before: deadline) else { return nil }
        let identity = identityTarget ?? target
        if !links.contains(where: \.secure), let index = links.firstIndex(where: { $0.node.same(identity) }) {
            let link = links[index]
            let names: DriverObject
            let reusable: Bool
            if let previousIdentity, link.sameReceiver(as: previousIdentity) {
                names = previousIdentity.facts.filter { targetKeys.contains($0.key) }
                reusable = true
            } else {
                guard let batch = try link.readNames(request: request, before: deadline), !batch.secure else { return nil }
                names = batch.names
                reusable = batch.reusable
            }
            links[index] = Link(node: link.node, role: link.role, subrole: link.subrole,
                                facts: link.facts.merging(names) { _, new in new }, reusableNames: reusable)
        }
        return Self(links: links)
    }

    // Only a protection check can use a detached chain. Stop at the first secure link
    // so a failed read farther up can never erase that evidence.
    static func ancestry(_ target: DriverNode, root: DriverNode, pid: pid_t, retained: DriverReadMap?, protectionOnly: Bool,
                         request: DriverRequest, before deadline: Double) throws -> [Link]? {
        let keys = protectionOnly ? protectionKeys : protectionKeys + ["AXModal", "AXExpanded"]
        var node = target, links: [Link] = []
        while links.count < 66 {
            guard ProcessInfo.processInfo.systemUptime < deadline,
                  node.pid() == pid || node.fake != nil && node.pid() == nil,
                  !links.contains(where: { $0.node.same(node) }) else { return nil }
            let facts = try node.attributes(keys, request: request, strict: true, optionalErrors: ["AXExpanded"], before: deadline)
            guard let role = facts[kAXRoleAttribute] as? String, !role.isEmpty,
                  facts[kAXSubroleAttribute] == nil || facts[kAXSubroleAttribute] is String,
                  facts["AXModal"] == nil || driverBoolean(facts["AXModal"]) != nil else { return nil }
            links.append(Link(node: node, role: role, subrole: facts[kAXSubroleAttribute] as? String ?? "", facts: facts))
            if node.same(root) || protectionOnly && links.last?.secure == true { return links }
            if let parent = facts[kAXParentAttribute], node.fake == nil,
               CFGetTypeID(parent as CFTypeRef) == AXUIElementGetTypeID() {
                node = DriverNode(parent as! AXUIElement)
            } else if let parent = facts[kAXParentAttribute] as? DriverObject, node.fake != nil {
                let parentPath = node.path.split(separator: "/").dropLast().joined(separator: "/")
                node = DriverNode(fake: parent, path: parentPath)
            } else if node.fake != nil, facts[kAXParentAttribute] == nil,
                      let parent = retained?.elements.values.first(where: { $0.node.same(node) })?.parent {
                node = parent
            } else {
                return protectionOnly ? links : nil
            }
        }
        return nil
    }

    var isSecure: Bool { links.contains(where: \.secure) }

}

struct DriverGatePointerLocation {
    let frame: CGRect
    let screen: CGPoint
    let local: CGPoint

    init?(screen: CGPoint, frame: CGRect) {
        guard [screen.x, screen.y, frame.minX, frame.minY, frame.width, frame.height].allSatisfy(\.isFinite),
              frame.width > 0, frame.height > 0 else { return nil }
        self.frame = frame
        self.screen = screen
        local = CGPoint(x: screen.x - frame.minX, y: screen.y - frame.minY)
    }
}

enum DriverGateInputPolicy {
    static func plainLeftClick(_ args: [Any]) -> Bool {
        args.count == 1 || singleClickOptions(args, button: "left")
    }

    static func singleRightClick(_ operation: String, args: [Any]) -> Bool {
        if operation == "rightClick" { return args.count == 1 }
        return operation == "click" && singleClickOptions(args, button: "right")
    }

    private static func singleClickOptions(_ args: [Any], button: String) -> Bool {
        guard args.count == 2, let options = args[1] as? DriverObject,
              Set(options.keys).isSubset(of: ["mouseButton", "clickCount"]) else { return false }
        let chosen = options["mouseButton"] == nil ? "left" : options["mouseButton"] as? String
        return chosen == button &&
            (options["clickCount"] == nil || driverInteger(options["clickCount"]) == 1)
    }

    static func nonPrintingKeyCodes(_ named: [String: Int]) -> Set<Int> {
        Set(named.filter { $0.key != "Space" && (!$0.key.hasPrefix("KP_") || $0.key == "KP_Enter") }.values)
            .union([71, 114])
    }
}
