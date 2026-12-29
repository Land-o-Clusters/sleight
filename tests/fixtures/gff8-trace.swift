// Inert AX providers. Only the sampler is inserted, without its process or run loop.
import Foundation
import CoreFoundation
typealias AXUIElement = NSString
enum AXError { case success, noValue, attributeUnsupported, cannotComplete }
let pid: pid_t = 42, number: UInt32 = 7
let app: NSString = "app", root: NSString = "root", bar: NSString = "bar", box: NSString = "combo", web: NSString = "web"
let page: NSString = "page"
let roles = [root: "AXWindow", bar: "AXToolbar", box: "AXComboBox", web: "AXWebArea", page: "AXHTMLContent"]
let scenario = CommandLine.arguments[1]
var webProtectionReads = 0
func sameProcess() -> Bool { true }
func IsSecureEventInputEnabled() -> Bool { false }
func windowID(_ element: NSString, _ out: inout UInt32) -> AXError { out = number; return .success }
func AXUIElementGetPid(_ element: NSString, _ out: inout pid_t) -> AXError { out = pid; return .success }
func AXUIElementCopyAttributeValue(_ node: NSString, _ key: CFString, _ result: inout CFTypeRef?) -> AXError {
    let name = key as String
    if ["AXURL", "AXValue", "AXDescription", "AXChildren"].contains(name) { print(node, name) }
    switch name {
    case "AXWindows": result = [root] as NSArray
    case "AXRole": result = roles[node]! as NSString
    case "AXSubrole":
        if node == box && scenario == "subrole-fault" { return .cannotComplete }
        if node == box && scenario == "unsupported" { return .attributeUnsupported }
        let secure = (node == root && scenario == "ancestor") || (node == box && scenario == "secure")
        result = (secure ? "AXSecureTextField" : node == box ? "AXSearchField" : "AXUnknown") as NSString
    case "AXProtectedContent":
        if node == box && scenario == "protection-fault" { return .cannotComplete }
        if node == box && scenario == "missing" { return .noValue }
        // F3c: the same web area is listed twice and only its first protection read faults.
        if node == web && scenario == "repeat-fault" { webProtectionReads += 1; if webProtectionReads == 1 { return .cannotComplete } }
        result = (node == web && scenario == "protected-web" || node == bar && scenario == "protected-bar") ? kCFBooleanTrue : kCFBooleanFalse
    case "AXChildren":
        // F3a: a page-owned toolbar and combo sit under web content.
        if scenario == "page-combo" { result = (node == root ? [page] : node == page ? [bar] : node == bar ? [box] : []) as NSArray; break }
        if scenario == "repeat-fault" { result = (node == root ? [web, web] : []) as NSArray; break }
        result = (node == root ? [bar, web] : node == bar ? [box] : []) as NSArray
    case "AXParent": result = node == box ? bar : node == bar && scenario == "page-combo" ? page : root
    case "AXWindow": result = root
    case "AXDescription": result = (node == box && scenario != "other" ? "Search or enter address" : "Navigation") as NSString
    case "AXURL", "AXValue": result = "about:blank" as NSString
    default: return .noValue
    }
    return .success
}

// INSERT OBSERVER SAMPLE
_ = sample()
