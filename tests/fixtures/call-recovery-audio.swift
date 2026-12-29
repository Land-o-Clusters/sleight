// Fake only Core Audio metadata and OS callback delivery. Production owns pipes, worker, monitor and hide.
let testAudio = TestCallAudio()
let testAudioLock = NSLock()
var testListeners: [String: (DispatchQueue, AudioObjectPropertyListenerBlock)] = [:]
var testSource: DispatchSourceTimer?, testGeneration = 0
let testEventLock = NSLock()
var testPrefetchClock = 0.0, testLastSafetyClock = -1.0
func testSafetyNow() -> Double { testState()["safetyClock"] as? Double ?? 0 }
// Poll real control/invalidation pipes, but expire only at the virtual deadline.
func testSafetyPoll(_ fds: UnsafeMutablePointer<pollfd>, _ count: nfds_t, _ timeout: Int32) -> Int32 {
    let clock = testSafetyNow()
    if clock != testLastSafetyClock { testRecord("clock-seen:\(clock)"); testLastSafetyClock = clock }
    let result = poll(fds, count, min(timeout, 10))
    if result == 0 && timeout > 0 { errno = EINTR; return -1 }
    return result
}
func testEvents() -> [String] {
    ((try? String(contentsOfFile: CommandLine.arguments.last! + "/events", encoding: .utf8)) ?? "")
        .split(separator: "\n").map(String.init)
}
func testAwait(_ label: String, _ condition: () -> Bool) {
    let deadline = CACurrentMediaTime() + 10
    while !condition() {
        if CACurrentMediaTime() >= deadline {
            fputs("call-recovery fixture timed out after 10 s waiting for \(label); events=\(testEvents())\n", stderr)
            stageCallWorker.stop(); exit(70)
        }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.01))
    }
}
func testWakeWrite(_ fd: Int32, _ bytes: UnsafeRawPointer, _ count: Int) -> Int {
    if testState()["failWakeWrite"] as? Bool == true { testRecord("write-failed"); errno = EAGAIN; return -1 }
    return Darwin.write(fd, bytes, count)
}
func testState() -> [String: Any] {
    guard let bytes = try? Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments.last! + "/state.json")),
        let state = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any] else { return [:] }
    return state
}
func testRecord(_ value: String) {
    testEventLock.lock(); defer { testEventLock.unlock() }
    let path = CommandLine.arguments.last! + "/events"
    if !FileManager.default.fileExists(atPath: path) { FileManager.default.createFile(atPath: path, contents: nil) }
    let file = try! FileHandle(forWritingTo: URL(fileURLWithPath: path))
    file.seekToEndOfFile(); file.write(Data((value + "\n").utf8)); file.closeFile()
}
func testAdd(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ queue: DispatchQueue,
    _ block: @escaping AudioObjectPropertyListenerBlock) -> OSStatus {
    testAudioLock.lock(); defer { testAudioLock.unlock() }
    if testState()["failAdd"] as? Bool == true { testRecord("add-failed"); return -1 }
    testListeners["\(object):\(selector)"] = (queue, block); testRecord("add")
    if testSource == nil {
        // A generation persists until acknowledged, including writes before source registration.
        // This polls fake OS input only; the production safety timer uses the virtual clock.
        let source = DispatchSource.makeTimerSource(queue: queue)
        source.schedule(deadline: .now(), repeating: .milliseconds(10))
        source.setEventHandler {
            let state = testState()
            let generation = state["generation"] as? Int ?? 0
            testAudioLock.lock()
            guard generation > testGeneration else { testAudioLock.unlock(); return }
            testGeneration = generation
            let restart = state["event"] as? String == "restart"
            let selector = restart ? kAudioHardwarePropertyServiceRestarted : kAudioProcessPropertyIsRunningInput
            let object = restart ? AudioObjectID(kAudioObjectSystemObject) : 42
            let callback = testListeners["\(object):\(selector)"]
            if restart { testListeners.removeAll() }
            testAudioLock.unlock()
            if state["event"] as? String == "silent" { testRecord("silent:\(generation)"); return }
            if let (queue, block) = callback {
                queue.async {
                    var address = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal,
                        mElement: kAudioObjectPropertyElementMain)
                    block(1, &address)
                    testRecord("callback:\(generation)")
                }
            }
        }
        testSource = source; source.resume()
    }
    return noErr
}
func testRemove(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector) -> OSStatus {
    if testState()["hangRemove"] as? Bool == true { while true { _ = Darwin.pause() } }
    testAudioLock.lock(); defer { testAudioLock.unlock() }
    testListeners.removeValue(forKey: "\(object):\(selector)"); return noErr
}
struct TestCallAudio {
    func processes() -> [AudioObjectID]? { testState()["unavailable"] as? Bool == true ? nil : [42] }
    func word(_ object: AudioObjectID, _ selector: UInt32, _ scope: UInt32, _ element: UInt32) -> UInt32? {
        testState()["active"] as? Bool == true ? 1 : 0
    }
}
