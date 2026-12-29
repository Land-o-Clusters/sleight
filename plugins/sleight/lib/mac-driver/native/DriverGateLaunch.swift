import AppKit
import Foundation

struct DriverGateLaunchProof {
    let identity: DriverAppIdentity
    let application: NSURL
    let document: URL?
    let boundProcess: DriverGateHoldBank.Process?
}

extension DriverCore {
    func prepareGateLaunch(_ disk: DiskIdentity, document: URL?, purpose: DriverGateScopedPurpose, parameters: DriverObject,
                           request: DriverRequest, before deadline: Double) throws -> DriverGateLaunchProof? {
        let identity: DriverAppIdentity
        let boundProcess: DriverGateHoldBank.Process?
        let approvedDocument: URL?
        switch purpose {
        case let .launch(approved):
            guard document == nil, disk.verifiedIdentity == approved else { return nil }
            identity = approved
            boundProcess = nil
            if let raw = parameters["openDocument"] {
                guard let path = raw as? String, path.hasPrefix("/"), path.utf8.count <= 4096 else { return nil }
                try driverCheckOpenDocument(path, appID: approved.bundleId)
                approvedDocument = URL(fileURLWithPath: path)
            } else { approvedDocument = nil }
        case .openDocument:
            guard let verified = disk.verifiedIdentity, let document, document.isFileURL,
                  let payload = (parameters["args"] as? [Any])?.last as? DriverObject,
                  let appID = payload["appId"] as? String, appID == verified.bundleId,
                  let path = payload["path"] as? String, path.hasPrefix("/"),
                  localEqual(document.path, URL(fileURLWithPath: path).path) else { return nil }
            do { _ = try driverOpenDocumentPath(path, appID: appID) } catch { return nil }
            if let raw = payload["boundProcess"] {
                guard let expected = raw as? DriverObject,
                      let pid = driverInteger(expected["pid"]).flatMap(pid_t.init(exactly:)), pid > 0,
                      let start = expected["processStart"] as? String, driverStart(pid) == start,
                      DriverAppIdentity.listed(pid, as: verified, before: deadline) else { return nil }
                boundProcess = .init(pid: pid, start: start)
            } else { boundProcess = nil }
            identity = verified
            approvedDocument = document
        default:
            return nil
        }
        guard disk.bundle == identity.bundleId, disk.location.isFileURL, disk.executable.isFileURL,
              localEqual(disk.location.path, identity.path), localEqual(disk.executable.path, identity.executablePath) else { return nil }
        let url = URL(fileURLWithPath: identity.path) as NSURL
        try request.check()
        guard ProcessInfo.processInfo.systemUptime < deadline else { return nil }
        return DriverGateLaunchProof(identity: identity, application: url, document: approvedDocument, boundProcess: boundProcess)
    }

    // macOS can confirm a launch a moment before its pid, start time and bundle ID can all be read here (2026-12-24, on a
    // busy Mac). Look again until they can, the app ends or the request does. Another app's bundle ID fails at once.
    func proveGateWorkspaceCompletion(_ result: DriverLaunchResult, identity: DriverAppIdentity,
                                      request: DriverRequest) throws -> DriverGateHoldBank.Process? {
        let began = ProcessInfo.processInfo.systemUptime
        var start: String?, bundle: String?
        while result.succeeded, !result.ended {
            start = result.pid.flatMap { driverStart($0) }
            bundle = result.pid.flatMap { NSRunningApplication(processIdentifier: $0)?.bundleIdentifier }
            if let bundle, bundle != identity.bundleId { break }
            if let pid = result.pid, let start, bundle != nil {
                try request.check()
                return .init(pid: pid, start: start)
            }
            guard request.remaining > 0.15 else { break }
            try request.pause(0.005)
        }
        // Which fact was missing, in numbers only. bundle: 0 unreadable, 1 the approved app's, 2 another's.
        driverInputDiagnostic(["event": "launch-proof", "version": 1, "call": request.id, "app": result.pid == nil ? 0 : 1,
            "error": result.failure?.code ?? 0, "ended": result.ended ? 1 : 0, "pid": (result.pid ?? 0) > 0 ? 1 : 0,
            "start": start == nil ? 0 : 1, "bundle": bundle.map { $0 == identity.bundleId ? 1 : 2 } ?? 0,
            "waitedMs": Int((ProcessInfo.processInfo.systemUptime - began) * 1000)])
        return nil
    }
}
