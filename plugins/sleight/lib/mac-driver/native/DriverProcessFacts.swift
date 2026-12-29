import Darwin

// GLF2: the process facts the parent's safety check used to spawn ps and lsof
// for, read from the kernel once per verifyWindowIdentity. Each row mirrors one
// former call: `ppid` is `ps -o ppid=` (kinfo_proc, as ps reads it), `command`
// is `ps -o comm=` (argv[0] when this user may read it, otherwise the
// executable path) and `path` is the executable lsof listed first among txt
// entries (proc_pidpath). This file uses only Darwin so the read-only self-test
// compiles it alone.
struct DriverProcessRow {
    let pid: Int32
    let ppid: Int32
    // The effective uid. lsof read no path for another user's process; the
    // parent refuses that path the same way.
    let uid: UInt32
    let path: String?
    let command: String?
}

func driverProcessPath(_ pid: Int32) -> String? {
    var buffer = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
    guard proc_pidpath(pid, &buffer, UInt32(buffer.count)) > 0 else { return nil }
    let path = String(cString: buffer)
    return path.isEmpty ? nil : path
}

func driverProcessInfo(_ pid: Int32) -> (ppid: Int32, uid: UInt32, start: String)? {
    var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
    var info = kinfo_proc()
    var size = MemoryLayout<kinfo_proc>.stride
    guard sysctl(&mib, 4, &info, &size, nil, 0) == 0, size == MemoryLayout<kinfo_proc>.stride,
          info.kp_proc.p_pid == pid else { return nil }
    let start = info.kp_proc.p_un.__p_starttime
    return (info.kp_eproc.e_ppid, info.kp_eproc.e_ucred.cr_uid, "\(start.tv_sec).\(start.tv_usec)")
}

// GANC1: host identity uses only kernel paths. Read the process identity on
// both sides of the path read so reuse, exit and reparenting refuse the chain.
struct DriverHostProcessRow {
    let pid: Int32
    let ppid: Int32
    let uid: UInt32
    let path: String
    let startBefore: String
    let startAfter: String
}

func driverHostProcessChain(_ pid: Int32,
    info: (Int32) -> (ppid: Int32, uid: UInt32, start: String)? = driverProcessInfo,
    path: (Int32) -> String? = driverProcessPath,
    check: () throws -> Void = {}) rethrows -> [DriverHostProcessRow]? {
    var rows = [DriverHostProcessRow](), seen = Set<Int32>(), current = pid
    guard current > 1 else { return nil }
    while current > 1 {
        try check()
        guard rows.count < 32, seen.insert(current).inserted,
              let before = info(current), before.ppid >= 1,
              let executable = path(current), !executable.isEmpty, executable.count <= 16384,
              let after = info(current), before.start == after.start, before.ppid == after.ppid else { return nil }
        rows.append(DriverHostProcessRow(pid: current, ppid: before.ppid, uid: before.uid, path: executable,
                                         startBefore: before.start, startAfter: after.start))
        current = before.ppid
    }
    try check()
    return current == 1 ? rows : nil
}

// KERN_PROCARGS2 is argc, the exec path, NUL padding, then argv. It is readable
// only for this user's processes; ps then prints the executable path instead.
func driverArgumentZero(_ pid: Int32) -> String? {
    var mib: [Int32] = [CTL_KERN, KERN_PROCARGS2, pid]
    var size = 0
    let header = MemoryLayout<Int32>.size
    guard sysctl(&mib, 3, nil, &size, nil, 0) == 0, size > header else { return nil }
    var bytes = [UInt8](repeating: 0, count: size)
    guard sysctl(&mib, 3, &bytes, &size, nil, 0) == 0, size > header, size <= bytes.count else { return nil }
    let argc = bytes.withUnsafeBytes { $0.loadUnaligned(as: Int32.self) }
    guard argc >= 1 else { return nil }
    var at = header
    while at < size && bytes[at] != 0 { at += 1 }
    while at < size && bytes[at] == 0 { at += 1 }
    let start = at
    while at < size && bytes[at] != 0 { at += 1 }
    guard at > start, at < size else { return nil }
    return String(decoding: bytes[start..<at], as: UTF8.self)
}

func driverProcessCommand(_ pid: Int32) -> String? { driverArgumentZero(pid) ?? driverProcessPath(pid) }

// The same walk as the parent's former ps loop: one row per pid above launchd,
// at most 32 rows, and nil for any unreadable, looping or orphaned level.
func driverProcessChain(_ pid: Int32) -> [DriverProcessRow]? {
    var rows = [DriverProcessRow](), seen = Set<Int32>(), current = pid
    guard current > 1 else { return nil }
    while current > 1 {
        guard rows.count < 32, seen.insert(current).inserted,
              let info = driverProcessInfo(current), info.ppid >= 1 else { return nil }
        rows.append(DriverProcessRow(pid: current, ppid: info.ppid, uid: info.uid, path: driverProcessPath(current),
                                     command: driverProcessCommand(current)))
        current = info.ppid
    }
    return current == 1 ? rows : nil
}
