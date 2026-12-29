import Foundation

// Pure kernel-boundary fixture for GANC1 case 5. No process reads or desktop
// APIs run: both syscall adapters are supplied to the production walk.
let control = CommandLine.arguments.dropFirst().first ?? "stable"
var reads = [Int32: Int](), paths = [Int32]()
let chain = driverHostProcessChain(900, info: { pid in
    reads[pid, default: 0] += 1
    if control == "gone" && pid == 899 { return nil }
    let second = reads[pid] == 2
    return (ppid: control == "ppid" && second ? 898 : pid == 900 ? 899 : 1,
            uid: pid == 899 ? 0 : 501,
            start: control == "start" && second ? "200.2" : "100.1")
}, path: { pid in
    paths.append(pid)
    if control == "pathless" && pid == 899 { return nil }
    return pid == 899 ? "/usr/bin/login" : "/fixture/server"
}, check: {})
let result: [String: Any] = ["resolved": chain != nil, "rows": chain?.count ?? 0,
                            "reads": reads.values.reduce(0, +), "paths": paths]
print(String(data: try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]), encoding: .utf8)!)
