let nonce = String(repeating: "a", count: 64)
let request = try DriverRequest(["protocol": driverProtocol, "platform": "darwin", "nonce": nonce, "id": 1,
    "method": "pressKey", "params": [:], "deadline": Int(Date().timeIntervalSince1970 * 1000) + 5000], nonce: nonce, previous: 0)
let root = DriverNode(fake: ["AXRole": "AXWindow", "pid": 42], path: "window")
let ancestor = DriverNode(fake: ["AXRole": "AXGroup", "AXSubrole": "AXSecureTextField", "pid": 42,
                                 "forbidReads": ["AXValue"]], path: "parent")
let child = DriverNode(fake: ["AXRole": "AXTextField", "pid": 42, "forbidReads": ["AXValue"]], path: "field")
let secure = driverFocusedSecureField(root: root, focused: child, request: request, parent: { node, _ in
    node.same(child) ? ancestor : root
})
// strip2 F5: names never make a field secure. Only the secure role or subrole
// (and a masked value) does, so none of these plain fields is reported secure.
var blocked = [String]()
for name in ["Password", "Passcode", "PIN", "Reference code"] {
    let field = DriverNode(fake: ["AXRole": "AXTextField", "pid": 42, "AXTitle": name, "AXValue": "plain"], path: "named")
    let named = driverFocusedSecureField(root: root, focused: field, request: request, parent: { _, _ in root })
    if named?.secure != false { blocked.append(name) }
}
let result: DriverObject = ["names": blocked, "ancestor": secure?.secure == true]
print(String(decoding: try JSONSerialization.data(withJSONObject: result), as: UTF8.self))
