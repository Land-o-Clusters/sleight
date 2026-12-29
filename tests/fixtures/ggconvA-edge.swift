let edge = DriverKeyboardGateEdge(active: true)
let down = DriverKeyboardEvent(type: "keyDown", keyCode: 0, flags: 0)
let up = DriverKeyboardEvent(type: "keyUp", keyCode: 0, flags: 0)
guard let first = edge.plan(down), edge.plan(up) === first, let second = edge.plan(down),
      edge.plan(up) === second, first !== second else { exit(1) }
try edge.release(first, keyCode: 0)
guard edge.released == 0 else { exit(2) }
var blocked = [Int]()
for code in [8, 7, 9, 0] {
    let key = DriverKeyboardEvent(type: "keyDown", keyCode: code, flags: 0x100000)
    do { try DriverKeyboard.refuseClipboardKeys([key], layout: [:]) }
    catch let fault as DriverFault where fault.code == "ACTION_UNSUPPORTED" { blocked.append(code) }
}
print(String(decoding: try JSONEncoder().encode(blocked), as: UTF8.self))
