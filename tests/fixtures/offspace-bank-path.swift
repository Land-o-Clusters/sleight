// Non-drawing comparison of the two canonical-path APIs used by the runner.
import Foundation
import Darwin
let path = CommandLine.arguments[1]
guard let resolved = realpath(path, nil) else { exit(1) }
defer { free(resolved) }
let row = ["supplied": path, "foundation": URL(fileURLWithPath: path).resolvingSymlinksInPath().path,
           "posix": String(cString: resolved)]
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: row))
