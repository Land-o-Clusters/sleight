
// Adapter for trees that read the HID onset counters with assistive strict mode (gpx2b's rule).
// Counters, ages, scope and assistive state come from the world; the HID-tap post ledger runs on
// the fake clock.
import CoreAudio
let personAPI = "hid-counters"
func hidPosts(_ w: PersonWorld) -> DriverHIDPosts {
    if let posts = w.extra as? DriverHIDPosts { return posts }
    let posts = DriverHIDPosts(now: { w.now }); w.extra = posts; return posts
}
func hidCounters(_ w: PersonWorld) -> [UInt32: UInt64]? {
    w.countersFail ? nil : Dictionary(uniqueKeysWithValues: DriverHIDOnsets.all.map { ($0, w.counters[$0] ?? 0) })
}
func hidAges(_ w: PersonWorld) -> [UInt32: Double] {
    Dictionary(uniqueKeysWithValues: DriverHIDOnsets.all.map { ($0, w.lastAt[$0].map { max(0, w.now - $0) } ?? 3600) })
}
func makeProviders(_ w: PersonWorld) -> DriverPersonProviders {
    var providers = DriverPersonProviders(sample: {
        if w.sampleFails { throw DriverFault("DRIVER_INTERNAL", "fixture sample failure") }
        w.pulseKey = false; w.pulseButton = false
        var sample = DriverPersonSample(at: w.clockBack ? w.now - 5 : w.now, quietAge: w.invalidQuiet ? .nan : 10,
            frontmostPID: w.front, pointerPID: w.pointer, held: w.keyHeld || w.buttonHeld,
            keyboardHeld: w.keyHeld, pointerHeld: w.buttonHeld)
        sample.counters = hidCounters(w); sample.ages = hidAges(w)
        sample.assistive = DriverAssistiveState(voiceOver: w.assist.0, switchControl: w.assist.1, speech: w.assist.2)
        return sample
    })
    providers.now = { w.now }
    providers.wait = { w.advance($0) }
    providers.hidCounters = { hidCounters(w) }
    providers.hidAges = { hidAges(w) }
    providers.assistive = { DriverAssistiveState(voiceOver: w.assist.0, switchControl: w.assist.1, speech: w.assist.2) }
    providers.hidPosts = hidPosts(w)
    return providers
}

// The audio world behind the candidate's own CoreAudio reads. These module-level functions shadow
// CoreAudio's and libproc's, so the candidate's DriverAssistive code runs unchanged against them.
struct FakeAudioProcess { let id: AudioObjectID; var input: UInt32; let bundle: String; let pid: pid_t; let name: String }
struct FakeAudio {
    var deviceRunning: UInt32 = 0
    var processes: [FakeAudioProcess] = []
    var listFails = false, inputFails = false
}
var fakeAudio = FakeAudio()
func AudioObjectGetPropertyDataSize(_ object: AudioObjectID, _ address: UnsafePointer<AudioObjectPropertyAddress>,
                                    _ qualifierSize: UInt32, _ qualifier: UnsafeRawPointer?, _ size: UnsafeMutablePointer<UInt32>) -> OSStatus {
    guard address.pointee.mSelector == kAudioHardwarePropertyProcessObjectList, !fakeAudio.listFails else { return -1 }
    size.pointee = UInt32(fakeAudio.processes.count * MemoryLayout<AudioObjectID>.size); return noErr
}
func AudioObjectGetPropertyData(_ object: AudioObjectID, _ address: UnsafePointer<AudioObjectPropertyAddress>,
                                _ qualifierSize: UInt32, _ qualifier: UnsafeRawPointer?, _ size: UnsafeMutablePointer<UInt32>,
                                _ out: UnsafeMutableRawPointer) -> OSStatus {
    let process = fakeAudio.processes.first { $0.id == object }
    switch address.pointee.mSelector {
    case kAudioHardwarePropertyDefaultInputDevice:
        out.storeBytes(of: AudioObjectID(10), as: AudioObjectID.self); size.pointee = 4
    case kAudioDevicePropertyDeviceIsRunningSomewhere:
        out.storeBytes(of: fakeAudio.deviceRunning, as: UInt32.self); size.pointee = 4
    case kAudioHardwarePropertyProcessObjectList:
        guard !fakeAudio.listFails else { return -1 }
        let ids = out.assumingMemoryBound(to: AudioObjectID.self)
        let room = Int(size.pointee) / MemoryLayout<AudioObjectID>.size
        for (index, process) in fakeAudio.processes.prefix(room).enumerated() { ids[index] = process.id }
        size.pointee = UInt32(min(room, fakeAudio.processes.count) * MemoryLayout<AudioObjectID>.size)
    case kAudioProcessPropertyIsRunningInput:
        guard let process = process, !fakeAudio.inputFails else { return -1 }
        out.storeBytes(of: process.input, as: UInt32.self); size.pointee = 4
    case kAudioProcessPropertyBundleID:
        guard let process = process else { return -1 }
        out.assumingMemoryBound(to: Unmanaged<CFString>?.self).pointee = Unmanaged.passRetained(process.bundle as CFString)
        size.pointee = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
    case kAudioProcessPropertyPID:
        guard let process = process else { return -1 }
        out.storeBytes(of: process.pid, as: pid_t.self); size.pointee = 4
    default: return -1
    }
    return noErr
}
func proc_name(_ pid: Int32, _ buffer: UnsafeMutableRawPointer!, _ size: UInt32) -> Int32 {
    guard let process = fakeAudio.processes.first(where: { $0.pid == pid }) else { return 0 }
    let bytes = Array(process.name.utf8.prefix(Int(size) - 1)) + [0]
    buffer.copyMemory(from: bytes, byteCount: bytes.count)
    return Int32(bytes.count - 1)
}

func adapterP2() {
    // The assistive truth table: strict mode with the target frontmost, for every flag on, off or unknown.
    let values: [Bool?] = [false, true, nil]
    var wrong: [String] = []
    for voice in values { for switches in values { for speech in values {
        let w = nextWorld(); w.assist = (voice, switches, speech)
        guard let watch = try? newWatch(w) else { wrong.append("\(voice as Any)/\(switches as Any)/\(speech as Any): no watch"); continue }
        let due = voice != false || switches != false || speech != false
        if watch.strictMode != due { wrong.append("VoiceOver \(voice as Any), Switch Control \(switches as Any), speech \(speech as Any): strict \(watch.strictMode)") }
    } } }
    personEmit("P2", "assistive truth table (27 rows)", wrong.isEmpty, wrong.joined(separator: "; "))
    // Speech capture: the default device idle or busy, each capturing process on or off, and failed reads.
    let voiceControl = FakeAudioProcess(id: 101, input: 0, bundle: "com.apple.VoiceControl", pid: 7101, name: "VoiceControl")
    let dictation = FakeAudioProcess(id: 102, input: 0, bundle: "com.apple.inputmethod.ironwood", pid: 7102, name: "DictationIM")
    let call = FakeAudioProcess(id: 103, input: 0, bundle: "us.zoom.xos", pid: 7103, name: "zoom.us")
    for device in [UInt32(0), 1] { for vc in [false, true] { for dict in [false, true] { for other in [false, true] {
        var processes = [voiceControl, dictation, call]
        processes[0].input = vc ? 1 : 0; processes[1].input = dict ? 1 : 0; processes[2].input = other ? 1 : 0
        fakeAudio = FakeAudio(deviceRunning: device, processes: processes)
        let answer = speechAnswer(), due = vc || dict
        let name = "speech: default device \(device == 1 ? "busy" : "idle"), Voice Control \(vc ? "on" : "off"), dictation \(dict ? "on" : "off"), another app \(other ? "on" : "off")"
        let block = device == 0 && (vc || dict) && !other ? 1 : nil
        personEmit("P2", (block != nil ? "gpx2b-1 " : "") + name, due ? answer != false : answer == false,
            "speech = \(String(describing: answer))", block: block)
    } } } }
    for (failure, label) in [("list", "the process list read fails"), ("input", "a process input read fails")] {
        fakeAudio = FakeAudio(deviceRunning: 0, processes: [voiceControl, call], listFails: failure == "list", inputFails: failure == "input")
        let answer = speechAnswer()
        personEmit("P2", "speech: \(label) with the default device idle", answer != false, "speech = \(String(describing: answer))")
    }
    // A post check whose counter read returns nothing.
    let w = nextWorld()
    if let watch = try? newWatch(w) {
        w.advance(0.01); _ = tick(watch); w.onset(10); w.countersFail = true
        personEmit("P2", "the post check's counter read returns nil after a key onset", refuses { try watch.checkPostLatch() })
    } else { personEmit("P2", "the post check's counter read returns nil after a key onset", false, "watch did not start") }
}

func adapterP3() {
    // One registered HID-tap click explains one down; a second down inside the allowance is a person.
    for (downs, label, expectPerson) in [(1, "own HID-tap click is excused", false), (2, "a second down beside an own HID-tap click is a person", true)] {
        let w = nextWorld()
        guard let watch = try? newWatch(w) else { personEmit("P3", label, false, "watch did not start"); continue }
        w.advance(0.01)
        hidPosts(w).register(type: 1)
        for _ in 0..<downs { w.counters[1, default: 0] += 1 }
        w.lastAt[1] = w.now
        w.advance(0.01)
        let state = tick(watch)
        personEmit("P3", label, state.map { ($0 != nil) == expectPerson } == true, "check \(String(describing: state))")
    }
}
