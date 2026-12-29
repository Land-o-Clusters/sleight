import Foundation
import Carbon

// Design 3.3: "none before the process exists" applies to acquisition.
// A readless route still gets its own proof of process, surface and effect.
// A missing retained read never turns an ordinary action into one of these routes.
enum DriverGateScopedPurpose: Equatable {
    enum StatusOperation: String {
        case openMenu = "open", choose, close
    }

    case selectWindow
    case statusItem(StatusOperation)
    case notification
    case openDocument
    case escape
    case restoreFront
    case textMove(sameWindow: Bool)
    case launch(DriverAppIdentity)
    case renderer(DriverRendererWireLease)

    static func from(operation: String, parameters: DriverObject) throws -> Self? {
        switch operation {
        case "localTool":
            guard let args = parameters["args"] as? [Any], args.count == 2,
                  let script = args[0] as? String, let payload = args[1] as? DriverObject else { return nil }
            return localTool(script, payload: payload)
        case "resolveApp", "getApp":
            // A3 finding 4: "resolveApp(launch:false)" stays read-only. A window
            // selector is also a lookup, even when the request allows launch.
            let launch = parameters["launch"].map { driverBoolean($0) == true } ?? (operation == "getApp")
            guard launch, let name = parameters["selector"] as? String,
                  !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  name.utf8.count <= 4096 else { return nil }
            return .launch(try DriverAppIdentity(parameters["approvedIdentity"]))
        // A separate rendererRestore request inventories records. Attribute
        // writes and their owned undo are confined to the allocating read.
        case "getAXState", "getAXStateAndScreenshot":
            guard parameters["args"] != nil else { return nil }
            let envelope = try DriverRendererWireLease.envelope(parameters, read: true)
            return .renderer(try DriverRendererWireLease(envelope["lease"]))
        // gopen5 (sleight-arch ruling 1): Firefox's open holds enhanced UI from before Cmd+T through Return. The begin
        // request enables it and the end request restores it, under the same parent lease (DriverRendererHold).
        #if !SLEIGHT_DRIVER_GATE_MINIMAL
        case "rendererHold":
            return .renderer(try DriverRendererHold.envelope(parameters).lease)
        #endif
        default:
            return nil
        }
    }

    private static func localTool(_ script: String, payload: DriverObject) -> Self? {
        switch script {
        case "select-window.js": return .selectWindow
        case "menubar.js":
            guard let op = payload["op"] as? String else { return nil }
            if payload["caller"] as? String == "menu_bar", let stage = StatusOperation(rawValue: op) { return .statusItem(stage) }
            return payload["caller"] as? String == "notifications" && op == "notify-press" ? .notification : nil
        case "open-file-window.js": return payload["op"] as? String == "open" ? .openDocument : nil
        case "stuck-escape.js":
            // The route's dry check never acquires Escape authority. Delivery
            // also requires the parent's exact native driverIdentity binding.
            return payload["op"] as? String != "check" && payload["driverIdentity"] is DriverObject ? .escape : nil
        case "front-restore.js":
            return payload["action"] as? String == "finish" && driverBoolean(payload["success"]) == true ? .restoreFront : nil
        case "gxw1-text-move":
            if payload["mode"] == nil { return .textMove(sameWindow: false) }
            return payload["mode"] as? String == "same" ? .textMove(sameWindow: true) : nil
        default: return nil
        }
    }

    // This only selects the effect profile. Permission to invoke it still
    // needs the route's original operands and live proofs for that stage.
    func accepts(_ intent: Intent) -> Bool {
        switch (self, intent) {
        case (.selectWindow, .ax(_, .raise)), (.selectWindow, .ax(_, .setMain)),
             (.openDocument, .ax(_, .raise)), (.openDocument, .ax(_, .setMain)), (.openDocument, .openDocument),
             (.statusItem(.openMenu), .ax(_, .press)), (.statusItem(.openMenu), .ax(_, .cancel)), (.statusItem(.openMenu), .statusItem),
             (.statusItem(.choose), .ax(_, .press)), (.statusItem(.choose), .ax(_, .cancel)), (.statusItem(.choose), .statusItem),
             (.statusItem(.close), .ax(_, .press)),
             (.notification, .ax(_, .secondary)),
             (.restoreFront, .restoreFront), (.textMove, .textMove), (.launch, .launch),
             (.renderer, .rendererMode):
            return true
        case let (.escape, .key(stroke)):
            guard case .unsampled = stroke.receiver else { return false }
            return stroke.keyCode == 53 && stroke.flags == 0
        default:
            return false
        }
    }
}

struct DriverGateEscapeProof {
    let window: DriverBoundWindow
    let process: DriverGateHoldBank.Process
}

extension DriverCore {
    func proveGateEscape(_ parameters: DriverObject, request: DriverRequest, before deadline: Double) throws -> DriverGateEscapeProof? {
        guard let payload = (parameters["args"] as? [Any])?.last as? DriverObject,
              let expected = payload["driverIdentity"] as? DriverObject, driverBoolean(expected["identityVerified"]) == true,
              let pid = driverInteger(expected["pid"]).flatMap(pid_t.init(exactly:)), pid > 0,
              driverInteger(payload["pid"]) == Int(pid), let bundle = expected["bundleId"] as? String,
              bundle == payload["appId"] as? String, let start = expected["processStart"] as? String,
              start == payload["processStart"] as? String, let id = expected["windowId"] as? String,
              let title = expected["title"] as? String else { return nil }
        let probe = DriverRequest(copying: request, method: request.operation, params: request.params)
        probe.walkDeadline = deadline
        probe.axCache = nil
        let bound = try boundWindow(["windowId": id, "processStart": start], request: probe)
        guard driverBoolean(bound.window["identityVerified"]) == true,
              driverInteger(bound.window["pid"]) == Int(pid), bound.window["bundleId"] as? String == bundle,
              bound.window["windowId"] as? String == id, bound.window["processStart"] as? String == start,
              bound.window["title"] as? String == title else { return nil }
        let io = DriverLocalIO(probe, fixture: inventory.fixture.map { $0["localTools"] as? DriverObject ?? [:] })
        do { try io.checkInputLease(payload["lease"] as? DriverObject, appID: bundle, pid: Int(pid), identity: expected) }
        catch { return nil }
        return DriverGateEscapeProof(window: bound, process: .init(pid: pid, start: start))
    }
}
