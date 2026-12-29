import ApplicationServices
import Foundation

typealias DriverObject = [String: Any]
struct DriverRequest {
    var params: DriverObject = [:]
    func pause(_ interval: Double) throws {}
}
func driverBoolean(_ value: Any?) -> Bool? { value as? Bool }
func driverCoordinateIdentity(_ facts: DriverObject, attributes: [String] = [kAXValueAttribute]) -> [String: String] {
    Dictionary(uniqueKeysWithValues: attributes.map { ($0, facts[$0] as? String ?? "missing") })
}
final class DriverAXStatusSample {}

final class DriverNode {
    static var protectedQueries: [String] = []
    let path: String
    let fake: DriverObject?
    init(fake: DriverObject, path: String) { self.path = path; self.fake = fake }
    init(_ ax: AXUIElement) { path = ""; fake = nil }
    func same(_ other: DriverNode) -> Bool { path == other.path }
    func pid() -> pid_t? { fake?["pid"] as? pid_t }
    func attributes(_ keys: [String], request: DriverRequest, strict: Bool, optionalErrors: Set<String>,
                    sample: DriverAXStatusSample? = nil,
                    before deadline: Double) throws -> DriverObject {
        if fake?[kAXSubroleAttribute] as? String == "AXSecureTextField" {
            let protected = ["AXTitle", "AXDescription", "AXHelp", "AXPlaceholderValue", "AXValue", "AXSelectedText"]
            Self.protectedQueries += keys.filter(protected.contains)
        }
        var facts = fake?.filter { keys.contains($0.key) } ?? [:]
        if let flip = fake?["secureAtTitle"] as? String, keys.contains(kAXTitleAttribute), keys.contains(flip) {
            facts[flip] = "AXSecureTextField"
        }
        return facts
    }
    func sampledChildren(_ attributes: DriverObject, status: DriverAXStatusSample) -> Any? {
        attributes[kAXChildrenAttribute] ?? [DriverObject]()
    }
    func children(_ request: DriverRequest, limit: Int, cached: Any?) throws -> ([DriverNode], Bool) {
        let children = cached as? [DriverObject] ?? []
        let nodes = children.prefix(limit).enumerated().map { DriverNode(fake: $0.element, path: path + "/\($0.offset)") }
        return (nodes, children.count > limit)
    }
}
struct DriverSettleNodeKey: Hashable {
    let node: DriverNode
    static func == (a: Self, b: Self) -> Bool { a.node.same(b.node) }
    func hash(into hasher: inout Hasher) { hasher.combine(node.path) }
}
struct DriverElement {
    var number = 0
    let node: DriverNode
    let parent: DriverNode?
    let role: String
    var identifier = ""
    var subrole = ""
    var label = ""
    var secure = false
    var root: DriverNode { DriverNode(fake: [:], path: "7") }
    var coordinateIdentity: [String: String] {
        driverCoordinateIdentity(node.fake ?? [:], attributes: [kAXIdentifierAttribute, kAXTitleAttribute, kAXDescriptionAttribute])
    }
    // D126: the read's Help fingerprint, as DriverTree records it.
    var menuIdentity: [String: String] { driverCoordinateIdentity(node.fake ?? [:], attributes: [kAXHelpAttribute]) }
}
struct DriverReadMap {
    let root: DriverNode
    let elements: [Int: DriverElement]
    let processStart = "1.2"
    let truncated = false
    let subtreesComplete = true
    let seeded = false
}
@main enum PlacementFixture {
    static func main() throws {
        func row(_ path: String, _ role: String, parent: DriverNode?, subrole: String = "", id: String = "", facts: DriverObject = [:]) -> DriverElement {
            let attrs: DriverObject = [kAXRoleAttribute: role, kAXSubroleAttribute: subrole,
                                       kAXIdentifierAttribute: id, "pid": pid_t(42)]
            let node = DriverNode(fake: attrs.merging(facts) { _, new in new }, path: path)
            return DriverElement(node: node, parent: parent, role: role, identifier: id, subrole: subrole)
        }
        let window = row("7", "AXWindow", parent: nil)
        let root = window.node
        let web = row("7/1", "AXWebArea", parent: root)
        let field = row("7/1/0", "AXTextField", parent: web.node)
        let all = [window, web, field]
        func map(_ rows: [DriverElement]) -> DriverReadMap {
            DriverReadMap(root: root, elements: Dictionary(uniqueKeysWithValues: rows.enumerated().map {
                var row = $0.element; row.number = $0.offset; return ($0.offset, row)
            }))
        }
        let retained = map(all)
        func live(_ row: DriverElement) throws -> DriverGatePlacement {
            let result = try DriverGatePlacement.read(row.node, root: root, pid: 42, retained: map(all), request: DriverRequest(),
                                                       before: ProcessInfo.processInfo.systemUptime + 1)
            guard let result else { throw CocoaError(.fileReadCorruptFile) }
            return result
        }
        let oldField = row(field.node.path, "AXTextField", parent: web.node, subrole: "AXSecureTextField")
        guard try live(oldField).isSecure else { throw CocoaError(.fileReadCorruptFile) }
        print(String(decoding: try JSONEncoder().encode(DriverNode.protectedQueries), as: UTF8.self))
        let refused = try [kAXRoleAttribute, kAXSubroleAttribute].map { key in
            let changing = row(field.node.path, "AXTextField", parent: web.node, facts: ["secureAtTitle": key])
            return try DriverGatePlacement.read(changing.node, root: root, pid: 42, retained: retained,
                request: DriverRequest(), before: ProcessInfo.processInfo.systemUptime + 1) == nil
        }
        print(String(decoding: try JSONEncoder().encode(refused), as: UTF8.self))
    }
}
