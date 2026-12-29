// Safari roles and ancestry come from form-checkout T:102. Inject secure
// transitions between two real snapshots of the same simulated field.
let input = try DriverJSON.decode(Data(readLine()!.utf8))
let nodes = input["nodes"] as! [String: DriverObject]
let web = input["web"] as! String
var result = DriverObject()
for scenario in ["address", "field", "secure", "secure-mid", "label-mid", "secure-ancestor", "name-unreadable"] {
    let target = input[scenario == "field" || scenario == "secure-ancestor" ? "field" : "address"] as! String
    var sensitive = !scenario.hasSuffix("-mid")
    var reads = 0
    let access = DriverTextAccess(application: { _ in "app" as CFString },
        isElement: { CFGetTypeID($0) == CFStringGetTypeID() }, pid: { _ in 42 }, copy: { raw, name, _ in
            let path = raw as! String, row = nodes[path]!
            if name == kAXRoleAttribute { return (row["role"] as? String).map { $0 as CFString } }
            if name == kAXParentAttribute { return (row["parent"] as? String).map { $0 as CFString } }
            if name == kAXEnabledAttribute { return kCFBooleanTrue }
            if name == kAXSubroleAttribute {
                if sensitive && ((scenario == "secure" || scenario == "secure-mid") && path == target ||
                                  scenario == "secure-ancestor" && path == web) { return "AXSecureTextField" as CFString }
                return (row["subrole"] as? String).map { $0 as CFString }
            }
            if sensitive && name == kAXDescriptionAttribute && scenario == "label-mid" { return "Password" as CFString }
            if name == kAXHelpAttribute && scenario == "name-unreadable" { throw DriverFault("AX_UNAVAILABLE") }
            if name == kAXValueAttribute { reads += 1; return "ordinary" as CFString }
            return (row["attributes"] as? DriverObject)?[name].map { $0 as CFTypeRef }
        })
    func snapshot() throws {
        _ = try DriverKeyboard.sampleTextSnapshot(42, "7", 1, true, root: "7" as CFString, access: access,
                                                  exactField: target as CFString)
    }
    if !sensitive {
        try snapshot()
        guard reads == 1 else { exit(2) }
        reads = 0
        sensitive = true
    }
    var code = "ok"
    do { try snapshot() } catch let fault as DriverFault { code = fault.code }
    result[scenario] = ["code": code, "reads": reads] as DriverObject
}
result["shown"] = (input["rows"] as! [DriverObject]).map { row -> Any in
    DriverTextDivergence.shownValue(row["value"] as? String, labels: row["labels"] as? [String]) ?? NSNull()
}
result["note"] = DriverTextDivergence.finalValueNote(input["note"] as? String)
print(String(decoding: try JSONSerialization.data(withJSONObject: result), as: UTF8.self))
