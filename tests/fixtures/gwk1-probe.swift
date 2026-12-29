// The test sends the whole retained gfx3-live word-memo T:59 role/edge tree.
// Only the synthetic sibling used by the generic relation oracle is inserted.
// Geometry, CFString handles, focus changes and faults are inert controls.
let tree = try! DriverJSON.decode(Data(readLine()!.utf8))
var parents = tree["parents"] as! [String: String]
let roles = tree["roles"] as! [String: String]
let children = tree["children"] as! [String: [String]]
var valueReads = 0, copies = 0, badPID = false, parentFault = false
let access = DriverTextAccess(application: { _ in "app" as CFString }, isElement: { CFGetTypeID($0) == CFStringGetTypeID() },
    pid: { _ in badPID ? 43 : 42 }, copy: { raw, name, _ in
        copies += 1
        let key = raw as! String
        if name == kAXValueAttribute || name == kAXSelectedTextAttribute { valueReads += 1; return "PRIVATE" as CFString }
        if name == kAXParentAttribute { if parentFault { throw DriverFault("AX_UNAVAILABLE") }; return parents[key].map { $0 as CFString } }
        if name == kAXRoleAttribute { return roles[key].map { $0 as CFString } }
        if name == kAXSubroleAttribute { return nil }
        if name == kAXChildrenAttribute { return (children[key] ?? []) as CFArray }
        if name == kAXFocusedUIElementAttribute { return "pane" as CFString }
        if name == kAXPositionAttribute { var point = CGPoint(x: 188, y: 336); return AXValueCreate(.cgPoint, &point) }
        if name == kAXSizeAttribute { var size = CGSize(width: 1120, height: 548); return AXValueCreate(.cgSize, &size) }
        return nil
    })
func fields(_ e: String?, _ s: String?, budget: Double = 1) -> [Int] {
    DriverAXComparison.fields(e.map { $0 as CFString }, s.map { $0 as CFString }, root: "window" as CFString,
        pid: 42, budget: budget, access: access)
}
let relations = [fields("page", "page")[0], fields("text", "pane")[0], fields("page", "text")[0],
    fields("text", "sibling")[0], fields("text", "other")[0], fields("text", nil)[0]]
let pageParent = parents["page"]
parents["page"] = "text"
let cycle = fields("page", "pane")[0]
parents["page"] = pageParent
badPID = true; let foreign = fields("page", "text")[0]; badPID = false
parentFault = true; let unreadable = fields("page", "text")[0]; parentFault = false
let expired = fields("page", "text", budget: 0)[0]
func target(_ role: String, _ subrole: String = "", _ id: String? = "page", _ frame: CGRect? = .zero,
            empty: Bool = false) -> DriverKeyboardTarget {
    DriverKeyboardTarget(window: "window" as CFString, responder: "new" as CFString, modals: [], chain: empty ? [] :
        [DriverKeyboardResponder(element: "new" as CFString, role: role, subrole: subrole, identifier: id, frame: frame)])
}
let expected = DriverKeyboardTarget(window: "window" as CFString, responder: "old" as CFString, modals: [], chain:
    [DriverKeyboardResponder(element: "old" as CFString, role: "AXLayoutArea", subrole: "", identifier: "page", frame: .zero)])
let identity = [target("AXLayoutArea", empty: true), target("AXTextArea"), target("AXLayoutArea", "AXUnknown"),
    target("AXLayoutArea", "", nil), target("AXLayoutArea", "", "other"),
    target("AXLayoutArea", "", "page", CGRect(x: 1, y: 0, width: 1, height: 1))].map { DriverAXComparison.identity(expected, $0).0 }
let rows = DriverAXSelfTest.wordRows(root: "window" as CFString, pid: 42, budget: 1, access: access, hit: { _ in "text" as CFString })
let output: DriverObject = ["relations": relations, "bounds": [cycle, foreign, unreadable, expired],
    "valueReads": valueReads, "identity": identity, "rows": rows, "copies": copies]
print(String(data: try! JSONSerialization.data(withJSONObject: output), encoding: .utf8)!)
