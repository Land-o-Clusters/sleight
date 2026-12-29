// GLF2 self-test entry, compiled with ../plugins/sleight/lib/mac-driver/native/DriverProcessFacts.swift
// only. Prints one JSON line per running app with the kernel chain the helper
// would return. Reads process facts; never activates, reads or drives an app.
import AppKit

// Extra pids on the command line (the self-test's own spoofed children) are read too.
func json(_ value: Any?) -> Any { value ?? NSNull() }
let extra = CommandLine.arguments.dropFirst().compactMap { Int32($0) }.map { ($0, "child") }
let apps = NSWorkspace.shared.runningApplications.filter { $0.processIdentifier > 1 }
    .map { ($0.processIdentifier, $0.bundleIdentifier ?? "") }
for (pid, name) in apps + extra {
    let chain = driverProcessChain(pid)?.map { row -> [String: Any] in
        ["pid": Int(row.pid), "ppid": Int(row.ppid), "uid": Int(row.uid), "path": json(row.path), "command": json(row.command)]
    }
    let line: [String: Any] = ["pid": Int(pid), "bundleId": name, "chain": json(chain)]
    if let data = try? JSONSerialization.data(withJSONObject: line), let text = String(data: data, encoding: .utf8) { print(text) }
}
