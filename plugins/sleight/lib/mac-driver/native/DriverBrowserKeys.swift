import Foundation

struct DriverKeyboardCompletion {
    let token = UUID().uuidString
    let target: CFTypeRef
    let digest: Data
    let sequence: UInt64
    static func hash(_ text: String) -> Data { Array(text.utf16).withUnsafeBytes { Data(SHA256.hash(data: Data($0))) } }
}

enum DriverBrowserKeys {
    static let textRoles: Set<String> = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField", "AXSecureTextField"]

    static func isWebListReceiver(_ target: DriverKeyboardTarget?) -> Bool {
        guard let chain = target?.chain, chain.contains(where: { $0.role == "AXWebArea" }) else { return false }
        return chain.prefix(2).contains { ["AXList", "AXOutline", "AXTable"].contains($0.role) }
    }

    static func flagRows(_ map: DriverReadMap) -> [DriverElement] {
        map.elements.values.filter { textRoles.contains($0.role) }
    }

    static func mapFocusMatches(_ map: DriverReadMap, target: DriverNode, alsoFocused: [DriverNode] = []) -> Bool {
        let focused = map.elements.values.filter { row in row.focused && !alsoFocused.contains { $0.same(row.node) } }
        return focused.count == 1 && focused[0].node.same(target)
    }

    // D43 (owner, 2026-12-08): the field's own web area (its nearest web-area ancestor in the read) and the scroll
    // area that directly holds that web area. Their focus flags count as the field's focus; no other row does.
    static func ownDocumentRows(_ field: DriverElement, in map: DriverReadMap) -> [DriverNode] {
        let rows = Array(map.elements.values)
        func row(_ node: DriverNode?) -> DriverElement? { node.flatMap { node in rows.first { $0.node.same(node) } } }
        // G12.1 (gsafe12): walk up from the field's own row in this fresh map, never the earlier read's parent link. A
        // field the fresh map does not hold, or holds without a parent, has no own document rows (fail closed).
        guard let fresh = row(field.node) else { return [] }
        var at = row(fresh.parent)
        for _ in 0..<64 {
            guard let current = at, !current.node.same(field.node), !current.node.same(map.root) else { return [] }
            if current.role == "AXWebArea" {
                guard let holder = row(current.parent), holder.role == "AXScrollArea", !holder.node.same(map.root) else { return [current.node] }
                return [current.node, holder.node]
            }
            at = row(current.parent)
        }
        return []
    }

    static func isModalSurface(_ row: DriverElement) -> Bool {
        ["AXDialog", "AXSystemDialog"].contains(row.subrole) ||
        ["AXSheet", "AXDialog", "AXAlert"].contains(row.role)
    }

    static func readWitness(_ map: DriverReadMap, keyboardBaseline: Bool = false) -> DriverReadMap {
        let elements = map.elements.mapValues { row in
            var witness = DriverElement(number: row.number, node: row.node, role: row.role, identifier: row.identifier,
                label: "", secure: row.secure, root: row.root, secondary: [:], frame: row.frame, depth: row.depth,
                parent: row.parent, subrole: row.subrole)
            if keyboardBaseline {
                witness.focused = row.focused
                if !row.secure {
                    for key in [kAXIdentifierAttribute, kAXTitleAttribute, kAXDescriptionAttribute] {
                        witness.coordinateIdentity[key] = row.coordinateIdentity[key]
                    }
                    witness.menuIdentity[kAXHelpAttribute] = row.menuIdentity[kAXHelpAttribute]
                }
            }
            return witness
        }
        var result = DriverReadMap(id: map.id, processStart: map.processStart, root: map.root, elements: elements, truncated: map.truncated)
        result.inputLineage = map.inputLineage
        result.personSequence = map.personSequence
        result.textInputEpoch = map.textInputEpoch
        result.repeatAliases = map.repeatAliases
        return result
    }
    static func reference(_ node: DriverNode) -> CFTypeRef { node.ax.map { $0 as CFTypeRef } ?? node.path as CFString }
}
