import Foundation
import ApplicationServices
import CryptoKit

// Tree records consume the walk's existing results. An absent attribute
// stays absent and a secure row carries no identifier.
struct DriverRecordNode {
    let pid: Int?
    let enabled: Bool?
    let selected: Bool?
    let expanded: Bool?
    let settable: [String]
    let actions: [String]?
    let pageURL: Data?
}

final class DriverRecord {
    static let shared = DriverRecord()
    private let output: FileHandle?
    let address: DriverAddressRecording
    private let openPopupOutput: (() -> FileHandle?)?
    private lazy var popupOutput = openPopupOutput?() // Accessed on the diagnostic worker.
    private var latestInput = 0
    private var lastWindowPost: (id: String, start: String, call: Int, uptime: Double)?
    private let openWindowCensusOutput: (() -> FileHandle?)?
    private lazy var windowCensusOutput = openWindowCensusOutput?() // Diagnostic worker only.
    var enabled: Bool { output != nil }

    init(directory: String? = ProcessInfo.processInfo.environment["SLEIGHT_GLIDE_RECORD_AX"]) {
        let folder = Self.privateFolder(directory)
        let suffix = "\(getpid())-\(UUID().uuidString).jsonl"
        func openRecord(_ name: String) -> FileHandle? {
            guard let folder = folder else { return nil }
            let fd = openat(folder.fileDescriptor, name, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
            return fd < 0 ? nil : FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        }
        output = openRecord("ax-\(suffix)")
        openPopupOutput = output == nil ? nil : { openRecord("popup-ax-\(suffix)") }
        openWindowCensusOutput = output == nil ? nil : { openRecord("window-census-ax-\(suffix)") }
        address = DriverAddressRecording(openOutput: output == nil ? nil : { openRecord("address-ax-\(suffix)") })
    }

    private static func privateFolder(_ directory: String?) -> FileHandle? {
        guard let path = directory, path.hasPrefix("/") else { return nil }
        let root = open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard root >= 0 else { return nil }
        let folder = FileHandle(fileDescriptor: root, closeOnDealloc: true)
        var info = stat()
        guard fstat(root, &info) == 0, info.st_uid == geteuid(), (info.st_mode & 0o077) == 0 else {
            return nil
        }
        return folder
    }

    func read(_ map: DriverReadMap, window: DriverObject, request: Int, result: inout DriverObject) {
        if address.afterReturn(map, window: window, request: request) { result["addressReturnMismatch"] = true }
        guard let output = output, let text = map.text, let id = window["windowId"] as? String,
              let pid = driverInteger(window["pid"]), let bounds = driverRect(window["bounds"]) else { return }
        func rect(_ frame: CGRect) -> DriverObject {
            ["x": frame.minX, "y": frame.minY, "width": frame.width, "height": frame.height]
        }
        let elements = map.elements.values.sorted { $0.number < $1.number }
        let indexes = Dictionary(elements.map { (DriverSettleNodeKey(node: $0.node), $0.number) },
            uniquingKeysWith: { first, _ in first })
        let nodes: [DriverObject] = elements.map { row in
            let metadata = row.recording
            var result: DriverObject = ["index": row.number, "role": row.role, "secure": row.secure,
                "parent": row.parent.flatMap { indexes[DriverSettleNodeKey(node: $0)] } as Any? ?? NSNull(),
                "focused": row.focused]
            if !row.subrole.isEmpty { result["subrole"] = row.subrole }
            if !row.secure && !row.identifier.isEmpty { result["identifier"] = row.identifier }
            if let frame = row.frame { result["frame"] = rect(frame) }
            if let metadata = metadata {
                result["pid"] = metadata.pid
                result["enabled"] = metadata.enabled
                result["selected"] = metadata.selected
                result["expanded"] = metadata.expanded
                if !row.secure {
                    result["settable"] = metadata.settable
                    result["actions"] = metadata.actions
                }
            }
            return result
        }
        let digest = SHA256.hash(data: Data(text.trimmingCharacters(in: .whitespacesAndNewlines).utf8))
            .map { String(format: "%02x", $0) }.joined()
        let record: DriverObject = ["version": 1, "readId": map.id, "request": request, "treeHash": digest,
            "windowId": id, "pid": pid, "bounds": rect(bounds), "truncated": map.truncated, "nodes": nodes]
        guard var data = try? JSONSerialization.data(withJSONObject: record, options: .sortedKeys) else { return }
        data.append(10)
        try? output.write(contentsOf: data)
    }

    func finishInput(request: DriverRequest, core: DriverCore) {
        guard enabled, let id = request.params["windowId"] as? String else { return }
        if let post = request.browserPostReceipt, let start = request.params["processStart"] as? String {
            lastWindowPost = (id, start, request.id, post.last)
        }
        input(request: request, map: core.maps[id])
    }

    func input(request: DriverRequest, map: DriverReadMap?, key: CFTypeRef? = nil, hit: DriverNode? = nil,
               claim: Int? = nil, hitPID: pid_t? = nil) {
        guard enabled, request.id != latestInput else { return }
        latestInput = request.id
        let rows = map?.elements.values
        let keyRow = key.flatMap { key in rows?.first { $0.node.ax.map { CFEqual($0, key) } == true }?.number }
        let hitRow = hit.flatMap { hit in rows?.first { $0.node.same(hit) }?.number }
        driverInputDiagnostic(["event": "recorded-input", "version": 1, "call": request.id,
            "readId": map?.id ?? 0, "key": keyRow ?? -1, "hit": hitRow ?? -1, "claim": claim ?? -1,
            "hitPID": hitPID.map(Int.init) ?? 0])
    }
}


extension DriverRecord {
    func windowCensus(_ window: DriverObject, request: DriverRequest, fixture: DriverObject?,
                      retained: () -> DriverNode?) -> DriverWindowCensus? {
        guard enabled, let id = window["windowId"] as? String, let number = UInt32(id), number > 0,
              let start = window["processStart"] as? String, let pid = driverInteger(window["pid"]).flatMap(pid_t.init(exactly:)),
              let bounds = driverRect(window["bounds"]) else { return nil }
        let post: (Int, Double)?
        if request.params["windowId"] as? String == id, request.params["processStart"] as? String == start,
           let receipt = request.browserPostReceipt { post = (request.id, receipt.last) }
        else if let prior = lastWindowPost, prior.id == id, prior.start == start { post = (prior.call, prior.uptime) }
        else { post = nil }
        return DriverWindowCensus(request: request, windowId: number, pid: pid, processStart: start, bounds: bounds,
            title: window["title"] as? String ?? "", hidden: driverBoolean(window["hidden"]),
            onScreen: driverBoolean(window["onScreen"]), retained: retained(), post: post, fixture: fixture)
    }

    func recordWindowCensus(_ census: DriverWindowCensus?) {
        guard let census = census, census.total >= 0 || census.windows.batch != 1 else { return }
        driverSamplePopupDiagnostic(to: { self.windowCensusOutput }) { census.record() }
    }
}
