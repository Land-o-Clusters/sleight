import ApplicationServices
import Foundation

struct DriverGateTextMoveProof {
    let source: DriverBoundWindow
    let destination: DriverBoundWindow
    let effect: DriverBoundWindow
    let process: DriverGateHoldBank.Process
}

extension DriverCore {
    func proveGateTextMove(_ plan: TextMovePlan, sameWindow: Bool, effectStep: TextMoveWindowStep,
                           parameters: DriverObject, request: DriverRequest, before deadline: Double) throws -> DriverGateTextMoveProof? {
        guard let args = (parameters["args"] as? [Any])?.last as? DriverObject,
              let sourceIdentity = args["source"] as? DriverObject,
              let destinationIdentity = sameWindow ? sourceIdentity : args["destination"] as? DriverObject else { return nil }
        func rebind(_ old: DriverBoundWindow, _ expected: DriverObject) throws -> DriverBoundWindow? {
            guard let id = expected["windowId"] as? String, old.window["windowId"] as? String == id,
                  let bundle = expected["bundleId"] as? String, old.window["bundleId"] as? String == bundle,
                  driverBoolean(old.window["onScreen"]) == true, driverBoolean(old.window["minimized"]) != true else { return nil }
            let raw = try inventory.bound(expected)
            guard raw["bundleId"] as? String == bundle, driverInteger(raw["pid"]) == driverInteger(expected["pid"]),
                  driverBoolean(raw["onScreen"]) == true else { return nil }
            let fresh = try identifyWindow(raw, request: request, retained: old.root)
            guard fresh.root.same(old.root), driverBoolean(fresh.window["identityVerified"]) == true else { return nil }
            return fresh
        }
        guard let source = try rebind(plan.source, sourceIdentity),
              let destination = try rebind(plan.destination, destinationIdentity),
              source.root.same(destination.root) == sameWindow else { return nil }
        guard let pid = driverInteger(sourceIdentity["pid"]).flatMap(pid_t.init(exactly:)), pid > 0,
              let start = sourceIdentity["processStart"] as? String,
              [source.window, destination.window, destinationIdentity].allSatisfy({
                  driverInteger($0["pid"]) == Int(pid) && $0["processStart"] as? String == start
              }), plan.field.pid() == pid else { return nil }
        try inventory.checkProcess(pid, start: start)
        let effect = sameWindow || effectStep == .cut ? source : destination
        guard try plan.field.belongs(to: effect.root, pid: Int(pid), request: request, before: deadline) else { return nil }
        return .init(source: source, destination: destination, effect: effect, process: .init(pid: pid, start: start))
    }
}
