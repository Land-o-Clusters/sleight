// Private temporary filesystem only. Key-store methods must never execute.
final class Gint17NoKeyStore: KeyStore {
    func load() throws -> SettingsKeyRecord? { fatalError("unexpected key-store load") }
    func save(_ record: SettingsKeyRecord) throws { fatalError("unexpected key-store save") }
}
extension SealedSettings {
    func gint17Lock() throws -> Bool { try locked { true } }
}
let gint17Root = CommandLine.arguments[1], gint17Case = CommandLine.arguments[2]
var gint17Opens = 0, gint17FD: Int32 = -1, gint17Creates = 0
var gint18LockOpened = false
var gint17Flags = [Int32](), gint17Parents = [Int32](), gint17Modes = [UInt16]()
func gint17Open(_ dir: Int32, _ leaf: String, _ flags: Int32, _ mode: mode_t) -> Int32 {
    gint17Opens += 1; gint17Flags.append(flags); gint17Parents.append(dir); gint17Modes.append(mode)
    if gint17Opens == 1 {
        if gint17Case == "access-denied" { errno = EACCES; return -1 }
        if gint17Case == "interrupted" { errno = EINTR; return -1 }
        if gint17Case == "loop-error" { errno = ELOOP; return -1 }
        // Another creator completes on a separate thread before the first
        // open returns the recorded ENOENT. The retry uses the held directory.
        let ready = DispatchSemaphore(value: 0)
        let rivalDir = dup(dir)
        guard rivalDir >= 0 else { errno = EMFILE; return -1 }
        DispatchQueue.global().async {
            defer { close(rivalDir) }
            let rival = openat(rivalDir, leaf, O_RDWR | O_CREAT | O_NOFOLLOW | O_NONBLOCK, 0o600)
            if rival >= 0 { close(rival); gint17Creates += 1 }
            ready.signal()
        }
        guard ready.wait(timeout: .now() + 2) == .success else { errno = ETIMEDOUT; return -1 }
        errno = ENOENT; return -1
    }
    if gint17Case == "twice-enoent", gint17Opens == 2 { errno = ENOENT; return -1 }
    if gint17Opens == 2 {
        if ["symlink", "fifo"].contains(gint17Case) {
            _ = unlinkat(dir, leaf, 0)
            if gint17Case == "symlink" {
                let other = openat(dir, ".target", O_RDWR | O_CREAT, 0o600); if other >= 0 { close(other) }
                _ = symlinkat(".target", dir, leaf)
            } else { _ = mkfifo(gint17Root + "/" + leaf, 0o600) }
        }
        if gint17Case == "mode" { _ = fchmodat(dir, leaf, 0o644, 0) }
        if gint17Case == "hardlink" { _ = linkat(dir, leaf, dir, ".second-name", 0) }
    }
    gint17FD = openat(dir, leaf, flags, mode)
    gint18LockOpened = gint18LockOpened || gint17FD >= 0
    return gint17FD
}
func gint17Stat(_ fd: Int32, _ value: UnsafeMutablePointer<stat>) -> Int32 {
    let result = fstat(fd, value)
    if fd == gint17FD, gint17Case == "nonregular-metadata" { value.pointee.st_mode = (value.pointee.st_mode & ~mode_t(S_IFMT)) | mode_t(S_IFIFO) }
    if fd == gint17FD, gint17Case == "owner" { value.pointee.st_uid = getuid() + 1 }
    if fd == gint17FD, gint17Case == "stat-failed" { errno = EIO; return -1 }
    return result
}
func gint17Named(_ dir: Int32, _ leaf: String, _ value: UnsafeMutablePointer<stat>, _ flags: Int32) -> Int32 {
    if gint17Case == "planted-file" {
        _ = renameat(dir, leaf, dir, ".held")
        let planted = openat(dir, leaf, O_RDWR | O_CREAT | O_EXCL, 0o600); if planted >= 0 { close(planted) }
    }
    if gint17Case == "directory-replaced" {
        _ = rename(gint17Root, gint17Root + "-moved"); _ = mkdir(gint17Root, 0o700)
    }
    if gint17Case == "named-failed" { errno = ENOENT; return -1 }
    return fstatat(dir, leaf, value, flags)
}
func gint17Flock(_ fd: Int32, _ operation: Int32) -> Int32 {
    if operation == LOCK_EX, gint17Case == "flock-failed" { errno = EWOULDBLOCK; return -1 }
    return flock(fd, operation)
}
var gint17Entered = false, gint17Code = "ok"
do {
    let store = try SealedSettings(root: gint17Root, home: gint17Root, keyStore: Gint17NoKeyStore())
    gint17Entered = try store.gint17Lock()
} catch { gint17Code = String(describing: error) }
let gint17Row: [String: Any] = ["entered": gint17Entered, "code": gint17Code, "opens": gint17Opens,
    "creates": gint17Creates, "flags": gint17Flags, "parents": gint17Parents, "modes": gint17Modes,
    "lockOpened": gint18LockOpened]
print(String(data: try! JSONSerialization.data(withJSONObject: gint17Row), encoding: .utf8)!)
