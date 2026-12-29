var blocked = [String]()
for title in ["Copy", "Cut", "Paste", "Equivalent", "Table…"] {
    var menu: DriverObject = [kAXRoleAttribute: kAXMenuItemRole, kAXTitleAttribute: title]
    if title == "Equivalent" { menu[kAXMenuItemCmdCharAttribute] = "c"; menu[kAXMenuItemCmdModifiersAttribute] = 0 }
    do { try DriverKeyboard.refuseClipboardMenu(menu, layout: [:]) }
    catch let fault as DriverFault where fault.code == "ACTION_UNSUPPORTED" { blocked.append(title) }
}
print(String(decoding: try JSONEncoder().encode(blocked), as: UTF8.self))
