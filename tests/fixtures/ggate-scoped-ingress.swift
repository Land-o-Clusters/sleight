import Foundation

struct DriverRowWindowObservation {}
func driverInputDiagnostic(_ record: DriverObject) {}
func driverCheckOpenDocument(_ path: String, appID: String) throws {
    throw DriverFault("INVALID_PARAMS")
}

enum ScopeReceiver { case unsampled, supplied }
struct ScopeStroke { let keyCode: Int; let flags: UInt64; let receiver: ScopeReceiver }
enum ScopeAXEffect { case raise, setMain, press, cancel, secondary(String) }
struct ArmedRestore {
    var previousPID: Int32 = 10
    var previousStart = "1.1"
    var ownedPID: Int32 = 20
    var ownedStart = "2.2"
    var activationRevision: UInt64 = 3
    var spaceRevision: UInt64 = 5
    var armedAt: Double? = nil
}
enum Intent {
    case ax(Int, ScopeAXEffect), key(ScopeStroke), rendererMode(Bool, attribute: String? = nil)
    case openDocument, statusItem, textMove, launch
    case restoreFront(ArmedRestore)
}

struct DriverInputTicket {
    static func missing(_ stage: String) -> DriverFault { DriverFault("DRIVER_INTERNAL", stage) }
}

struct DriverRequest {
    final class InputState {
        let operation: String
        let parameters: DriverObject
        let gateFinished: Bool
        let lock = NSLock()
        init(operation: String, parameters: DriverObject, gateFinished: Bool) {
            self.operation = operation; self.parameters = parameters; self.gateFinished = gateFinished
        }
    }

    let inputState: InputState
    let operation: String
    let params: DriverObject
    init(_ operation: String, _ parameters: DriverObject, as changedOperation: String? = nil,
         parametersForCopy: DriverObject? = nil, sealed: Bool = false) {
        inputState = .init(operation: operation, parameters: parameters, gateFinished: sealed)
        self.operation = changedOperation ?? operation
        params = parametersForCopy ?? parameters
    }
}

@main struct ScopedIngressReplay {
    static func run(_ request: DriverRequest) -> String {
        do {
            guard let scoped = try request.gateScopedIngress() else { return "ordinary" }
            switch scoped.purpose {
            case .selectWindow: return "selectWindow"
            case let .statusItem(operation): return "status:\(operation.rawValue)"
            case .notification: return "notification"
            case .openDocument: return "openDocument"
            case .escape: return "escape"
            case .restoreFront: return "restoreFront"
            case let .textMove(sameWindow): return sameWindow ? "sameWindowMove" : "crossWindowMove"
            case let .launch(identity): return "launch:\(identity.bundleId)"
            case let .renderer(lease): return "renderer:\(lease.pid):\(lease.token)"
            }
        } catch let fault as DriverFault { return fault.code }
        catch { return "unexpected" }
    }

    static func main() throws {
        func local(_ script: String, _ payload: DriverObject) -> DriverObject { ["args": [script, payload]] }
        let identity: DriverObject = ["bundleId": "test.helper", "path": "/Applications/Fixture.app",
            "executablePath": "/Applications/Fixture.app/Contents/MacOS/Fixture", "codeIdentifier": "test.helper",
            "teamIdentifier": "team", "cdHash": String(repeating: "f", count: 40)]
        let launch: DriverObject = ["selector": "Fixture", "launch": true, "approvedIdentity": identity]
        let lookupWindow = launch.merging(["selector": ["windowId": "7"]]) { _, new in new }
        let held: DriverObject = ["pid": 42, "processStart": "1.2", "bundleId": "test.helper", "token": "lease-1"]
        let renderer: DriverObject = ["args": [["lease": held, "renderer": true]]]
        let opening = local("menubar.js", ["op": "open", "caller": "menu_bar", "app": "Fixture"])
        let selection = local("select-window.js", ["app": "Fixture", "title": "Doc"])
        let escape = local("stuck-escape.js", ["op": "send", "driverIdentity": ["windowId": "7"]])
        let records: [(String, DriverRequest)] = [
            ("ordinary-action", .init("click", ["args": [70]])),
            ("ordinary-read", .init("getAXState", ["windowId": "7"])),
            ("native-select", .init("localTool", selection)),
            ("wrong-script", .init("localTool", local("other-script.js", ["op": "open"]))),
            ("status-open", .init("localTool", opening)),
            ("status-inventory", .init("localTool", local("menubar.js", ["op": "apps", "caller": "menu_bar"]))),
            ("wrong-status-caller", .init("localTool", local("menubar.js", ["op": "open", "caller": "notifications"]))),
            ("notification-press", .init("localTool", local("menubar.js", ["op": "notify-press", "caller": "notifications"]))),
            ("notification-list", .init("localTool", local("menubar.js", ["op": "notifications", "caller": "notifications"]))),
            ("document-open", .init("localTool", local("open-file-window.js", ["op": "open"]))),
            ("document-lookup", .init("localTool", local("open-file-window.js", [:]))),
            ("escape-send", .init("localTool", escape)),
            ("escape-dry-run", .init("localTool", local("stuck-escape.js", ["op": "check", "driverIdentity": ["windowId": "7"]]))),
            ("escape-no-identity", .init("localTool", local("stuck-escape.js", ["op": "send"]))),
            ("restore-finish", .init("localTool", local("front-restore.js", ["action": "finish", "success": true]))),
            ("restore-arm", .init("localTool", local("front-restore.js", ["action": "arm", "success": true]))),
            ("move-same", .init("localTool", local("gxw1-text-move", ["mode": "same"]))),
            ("move-cross", .init("localTool", local("gxw1-text-move", [:]))),
            ("move-unsupported", .init("localTool", local("gxw1-text-move", ["mode": "extra"]))),
            ("approved-launch", .init("resolveApp", launch)),
            ("lookup-only", .init("resolveApp", launch.merging(["launch": false]) { _, new in new })),
            ("lookup-by-window", .init("resolveApp", launch.merging(["selector": ["windowId": "7"]]) { _, new in new })),
            ("unapproved-launch", .init("resolveApp", ["launch": true, "selector": "Fixture"])),
            ("renderer-proved", .init("getAXState", renderer)),
            ("renderer-restore", .init("rendererRestore", ["args": [["lease": held]]])),
            ("renderer-invalid", .init("getAXState", ["args": [["lease": held]]])),
            ("renderer-copy-stripped", .init("getAXState", renderer, parametersForCopy: [:])),
            ("changed-payload", .init("localTool", escape, parametersForCopy: selection)),
            ("changed-operation", .init("localTool", selection, as: "getApp")),
            ("sealed-request", .init("localTool", selection, sealed: true)),
        ]
        var results = Dictionary(uniqueKeysWithValues: records.map { ($0.0, run($0.1)) })
        func check(_ name: String, _ request: DriverRequest, _ intent: Intent) throws {
            guard let bound = try request.gateScopedIngress() else { results[name] = "missing"; return }
            results[name] = bound.purpose.accepts(intent) ? "match" : "refuse"
        }
        let restore = DriverRequest("rendererRestore", ["args": [["lease": held]]])
        try check("restore-cannot-disable", restore, .rendererMode(false))
        try check("restore-cannot-enable", restore, .rendererMode(true))
        try check("escape-key", .init("localTool", escape), .key(.init(keyCode: 53, flags: 0, receiver: .unsampled)))
        try check("escape-wrong-key", .init("localTool", escape), .key(.init(keyCode: 36, flags: 0, receiver: .unsampled)))
        try check("escape-modified", .init("localTool", escape), .key(.init(keyCode: 53, flags: 0x100000, receiver: .unsampled)))
        try check("select-cannot-press", .init("localTool", selection), .ax(0, .press))
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: results))
    }
}
