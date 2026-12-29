import AppKit
import ApplicationServices
import Foundation

struct DriverGateRendererProof {
    let app: DriverNode
    let window: DriverBoundWindow
    let process: DriverGateHoldBank.Process
    let lease: DriverRendererWireLease
    let attribute: DriverGateRendererAttribute
}

extension DriverCore {
    func proveGateRendererEnable(_ attribute: DriverGateRendererAttribute, lease: DriverRendererWireLease,
                                 parameters: DriverObject, request: DriverRequest, before deadline: Double) throws -> DriverGateRendererProof? {
        let name = attribute.rawValue
        guard DriverRenderer.attributes.contains(name), let pid = pid_t(exactly: lease.pid), pid > 0,
              let id = parameters["windowId"] as? String, parameters["processStart"] as? String == lease.processStart else { return nil }
        let probe = DriverRequest(copying: request, method: request.operation, params: request.params)
        probe.walkDeadline = deadline
        probe.axCache = nil
        let bound = try boundWindow(["windowId": id, "processStart": lease.processStart], request: probe)
        guard driverInteger(bound.window["pid"]) == lease.pid, bound.window["bundleId"] as? String == lease.bundleID,
              bound.window["windowId"] as? String == id, bound.window["processStart"] as? String == lease.processStart else { return nil }
        let app: DriverNode
        if let fixture = inventory.fixture {
            guard let node = fixture["gateRendererApp"] as? DriverObject else { return nil }
            app = DriverNode(fake: node, path: "renderer/\(pid)")
        } else {
            guard driverStart(pid) == lease.processStart,
                  DriverAppIdentity.listed(pid, bundle: lease.bundleID, before: deadline) else { return nil }
            app = DriverNode(AXUIElementCreateApplication(pid))
        }
        guard app.pid() == pid else { return nil }
        let facts = try app.attributes([name], request: probe, strict: true, before: deadline)
        guard driverBoolean(facts[name]) == false, try app.settable(name, request: probe, strict: true, before: deadline) else { return nil }
        guard ProcessInfo.processInfo.systemUptime < deadline else { return nil }
        return .init(app: app, window: bound, process: .init(pid: pid, start: lease.processStart), lease: lease, attribute: attribute)
    }

    // gopen5: Firefox's enhanced-UI hold. The bound window and the lease name Firefox, and the attribute must not
    // already read true (an app that already shows its chrome needs no hold). Firefox reports neither a value nor
    // settability for it, so neither is required; the renderer service confirms the effect instead.
    func proveGateRendererHold(lease: DriverRendererWireLease, parameters: DriverObject, request: DriverRequest,
                               before deadline: Double) throws -> DriverGateRendererProof? {
        let attribute = DriverRendererHold.attribute, name = attribute.rawValue
        guard lease.bundleID == DriverRendererHold.bundle, let pid = pid_t(exactly: lease.pid), pid > 0,
              let id = parameters["windowId"] as? String, parameters["processStart"] as? String == lease.processStart else { return nil }
        let probe = DriverRequest(copying: request, method: request.operation, params: request.params)
        probe.walkDeadline = deadline
        probe.axCache = nil
        let bound = try boundWindow(["windowId": id, "processStart": lease.processStart], request: probe)
        guard driverInteger(bound.window["pid"]) == lease.pid, bound.window["bundleId"] as? String == DriverRendererHold.bundle,
              bound.window["windowId"] as? String == id, bound.window["processStart"] as? String == lease.processStart else { return nil }
        let app: DriverNode
        if let fixture = inventory.fixture {
            guard let node = fixture["gateRendererApp"] as? DriverObject else { return nil }
            app = DriverNode(fake: node, path: "renderer/\(pid)")
        } else {
            guard driverStart(pid) == lease.processStart,
                  DriverAppIdentity.listed(pid, bundle: lease.bundleID, before: deadline) else { return nil }
            app = DriverNode(AXUIElementCreateApplication(pid))
        }
        guard app.pid() == pid else { return nil }
        let facts = try app.attributes([name], request: probe, strict: true, before: deadline)
        guard driverBoolean(facts[name]) != true, ProcessInfo.processInfo.systemUptime < deadline else { return nil }
        return .init(app: app, window: bound, process: .init(pid: pid, start: lease.processStart), lease: lease, attribute: attribute)
    }

    // The held attribute belongs to the application, so its restore needs the same live process, not the window.
    func gateRendererHoldAlive(_ proof: DriverGateRendererProof, request: DriverRequest) throws -> Bool {
        try request.checkGateCleanupSession(allowSample: true)
        guard proof.app.pid() == proof.process.pid else { return false }
        if inventory.fixture != nil { return true }
        return driverStart(proof.process.pid) == proof.process.start &&
            DriverAppIdentity.listed(proof.process.pid, bundle: proof.lease.bundleID, before: DriverIdentityBudget.now + request.remaining)
    }

    func gateRendererCleanupValue(_ proof: DriverGateRendererProof, request: DriverRequest, before deadline: Double) throws -> Bool? {
        try request.checkGateCleanupSession(allowSample: true)
        let current = try inventory.recheck(proof.window.window)
        guard driverInteger(current["pid"]) == proof.lease.pid, current["processStart"] as? String == proof.process.start,
              current["bundleId"] as? String == proof.lease.bundleID, proof.app.pid() == proof.process.pid else { return nil }
        let name = proof.attribute.rawValue
        if let fixture = inventory.fixture {
            let sampled = try proof.app.attributes([name], request: request, strict: true, before: deadline)
            guard let current = driverBoolean(sampled[name]), !current || driverBoolean(fixture["gateRendererAssistive"]) == false else { return nil }
            return current
        }
        guard driverStart(proof.process.pid) == proof.process.start,
              DriverAppIdentity.listed(proof.process.pid, bundle: proof.lease.bundleID, before: deadline),
              let app = proof.app.ax else { return nil }
        var value: CFTypeRef?
        let remaining = deadline - ProcessInfo.processInfo.systemUptime
        guard remaining > 0, AXUIElementSetMessagingTimeout(app, Float(min(0.05, remaining))) == .success,
              AXUIElementCopyAttributeValue(app, name as CFString, &value) == .success,
              let enabled = driverBoolean(value) else { return nil }
        if !enabled { return false }
        guard DriverRendererAssistiveProviders.live.permitsCleanup() else { return nil }
        let left = deadline - ProcessInfo.processInfo.systemUptime
        guard left > 0, AXUIElementSetMessagingTimeout(app, Float(min(0.05, left))) == .success,
              driverStart(proof.process.pid) == proof.process.start else { return nil }
        return true
    }
}
