import ApplicationServices
import AppKit
import CoreGraphics
import Foundation

struct DriverGateSelectionProof {
    let window: DriverBoundWindow
    let process: DriverGateHoldBank.Process
}

extension DriverCore {
    func gateSelectionForeground() -> DriverGateHoldBank.Process? {
        if let fixture = inventory.fixture {
            guard let pid = driverInteger(fixture["frontmostPID"]).flatMap(pid_t.init(exactly:)), pid > 0,
                  let start = fixture["frontmostProcessStart"] as? String else { return nil }
            return .init(pid: pid, start: start)
        }
        guard let app = NSWorkspace.shared.frontmostApplication, !app.isTerminated,
              let start = driverStart(app.processIdentifier) else { return nil }
        return .init(pid: app.processIdentifier, start: start)
    }

    func proveGateLocalSelection(_ node: DriverNode, purpose: DriverGateScopedPurpose, parameters: DriverObject,
                                 request: DriverRequest, before deadline: Double) throws -> DriverGateSelectionProof? {
        guard var query = (parameters["args"] as? [Any])?.last as? DriverObject else { return nil }
        if purpose == .openDocument {
            guard let app = query["appId"] as? String, let path = query["path"] as? String, path.hasPrefix("/") else { return nil }
            let boundProcess = query["boundProcess"]
            query = ["app": app, "expectedAppId": app, "url": URL(fileURLWithPath: path).absoluteString]
            query["boundProcess"] = boundProcess
        }
        guard let selector = query["app"] as? String, !selector.isEmpty else { return nil }

        let probe = DriverRequest(copying: request, method: request.operation, params: request.params)
        probe.walkDeadline = deadline
        probe.axCache = nil
        let io = DriverLocalIO(probe, fixture: inventory.fixture.map { $0["localTools"] as? DriverObject ?? [:] })
        let apps = io.matches(selector)
        guard apps.count == 1, let app = apps.first, !io.own(app),
              let bundle = app["appId"] as? String, !bundle.isEmpty,
              query["expectedAppId"] == nil || query["expectedAppId"] as? String == bundle,
              let pid = driverInteger(app["pid"]).flatMap(pid_t.init(exactly:)), pid > 0, node.pid() == pid else { return nil }
        do { try io.verifyBoundProcess(query, app) } catch { return nil }
        let start = inventory.fixture == nil ? driverStart(pid) : (query["boundProcess"] as? DriverObject)?["processStart"] as? String
        guard let start else { return nil }
        var window: DriverObject = ["pid": Int(pid), "processStart": start, "bundleId": bundle]
        if inventory.fixture == nil {
            // The selection route may set AXMain only on the active desktop.
            let attrs = try node.attributes(["AXWindowNumber"], request: probe, strict: true, before: deadline)
            let number = driverInteger(attrs["AXWindowNumber"])
            let frame = try node.frame(probe, before: deadline)
            let rows = (inventory.state()["windows"] as? [DriverObject] ?? []).filter {
                guard driverInteger($0["pid"]) == Int(pid), $0["processStart"] as? String == start else { return false }
                if let number { return $0["windowId"] as? String == String(number) }
                return driverRect($0["bounds"]).map { driverSameBounds($0, frame) } == true
            }
            guard rows.count == 1, driverBoolean(rows[0]["onScreen"]) == true else { return nil }
            window = rows[0]
        }

        let bound = DriverBoundWindow(window: window, root: node, menu: nil)
        return DriverGateSelectionProof(window: bound, process: .init(pid: pid, start: start))
    }
}
