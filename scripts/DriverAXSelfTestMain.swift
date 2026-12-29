let args = Array(CommandLine.arguments.dropFirst())
guard let (pid, window) = DriverAXSelfTest.arguments(args) else { _exit(64) }
let rows = DriverAXSelfTest.run(pid: pid, windowID: window, word: args.first == "--diagnose-word")
guard var bytes = try? JSONSerialization.data(withJSONObject: rows) else { _exit(70) }
bytes.append(10); FileHandle.standardOutput.write(bytes); _exit(0)
