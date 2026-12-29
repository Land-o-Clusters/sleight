import AppKit
import CoreAudio

// Assistive input that produces no hardware event. Strict mode turns on while
// VoiceOver or Switch Control is enabled, or macOS dictation or Voice Control is
// capturing audio, and the target is frontmost (owner, 2026-11-21: named speech
// processes only, never another app using the microphone). Nothing here opens
// an input stream, reads audio, or records which control an assistive user
// touched. A read that fails or has not arrived yet counts as on.
struct DriverAssistiveState {
    var voiceOver: Bool?
    var switchControl: Bool?
    var speech: Bool?
    static let off = DriverAssistiveState(voiceOver: false, switchControl: false, speech: false)
    var active: Bool { voiceOver != false || switchControl != false || speech != false }
    var cause: String? {
        if voiceOver != false { return voiceOver == nil ? "voiceover-unknown" : "voiceover" }
        if switchControl != false { return switchControl == nil ? "switch-control-unknown" : "switch-control" }
        if speech != false { return speech == nil ? "speech-unknown" : "speech" }
        return nil
    }
    var json: DriverObject {
        ["voiceOver": voiceOver as Any? ?? NSNull(), "switchControl": switchControl as Any? ?? NSNull(),
         "speechInput": speech as Any? ?? NSNull(), "active": active]
    }
}

// One process that has an audio input running, by its bundle id and name.
struct DriverSpeechCapture {
    let running: Bool
    let names: [String]
}

final class DriverAssistive {
    static let shared = DriverAssistive()
    private let lock = NSLock()
    private var voiceOver: Bool?
    private var switchControl: Bool?
    private var speech: Bool?
    private var speechAt = -Double.infinity
    private var speechReading = false
    private let speechQueue = DispatchQueue(label: "sleight.assistive-speech", qos: .userInitiated)
    private let speechGroup = DispatchGroup()
    private var observers: [NSKeyValueObservation] = []
    private var refresh: Timer?
    private init() {
        // NSWorkspace's flags are read and observed on the main thread only.
        // Samples read this cache under the lock, with no main-thread hop.
        let start = { [weak self] in
            guard let self = self else { return }
            let workspace = NSWorkspace.shared
            self.store(workspace.isVoiceOverEnabled, workspace.isSwitchControlEnabled)
            self.observers = [
                workspace.observe(\.isVoiceOverEnabled, options: [.new]) { [weak self] value, _ in
                    self?.store(value.isVoiceOverEnabled, nil) },
                workspace.observe(\.isSwitchControlEnabled, options: [.new]) { [weak self] value, _ in
                    self?.store(nil, value.isSwitchControlEnabled) },
            ]
            // KVO delivery is unmeasured here, so re-read both flags every second too.
            self.refresh = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
                self?.store(NSWorkspace.shared.isVoiceOverEnabled, NSWorkspace.shared.isSwitchControlEnabled)
            }
        }
        if Thread.isMainThread { start() } else { DispatchQueue.main.async(execute: start) }
    }
    private func store(_ voice: Bool?, _ switches: Bool?) {
        lock.lock(); defer { lock.unlock() }
        if let voice = voice { voiceOver = voice }
        if let switches = switches { switchControl = switches }
    }
    // Samples read the cached speech answer. It is refreshed at most every 250 ms
    // on its own queue, so a slow audio server never stalls a sample, and it is
    // nil (counted as capturing) until the first read answers.
    // An answer older than 0.5 s is unknown (counted as capturing), so a hung
    // audio server can never leave an old "not capturing" in force. A stale read
    // waits up to 50 ms for the refresh it starts.
    func state() -> DriverAssistiveState {
        lock.lock()
        let voice = voiceOver, switches = switchControl
        let started = ProcessInfo.processInfo.systemUptime
        let stale = started - speechAt > 0.5
        let due = !speechReading && started - speechAt >= 0.250
        if due { speechReading = true; speechGroup.enter() }
        lock.unlock()
        if due {
            speechQueue.async { [weak self] in
                let answer = Self.speechCapturing(processes: { Self.captureList() })
                guard let self = self else { return }
                self.lock.lock(); self.speech = answer; self.speechAt = ProcessInfo.processInfo.systemUptime
                self.speechReading = false; self.lock.unlock()
                self.speechGroup.leave()
            }
        }
        if stale { _ = speechGroup.wait(timeout: .now() + 0.05) }
        lock.lock()
        let spoken = Self.cached(speech, at: speechAt, now: ProcessInfo.processInfo.systemUptime)
        lock.unlock()
        return DriverAssistiveState(voiceOver: voice, switchControl: switches, speech: spoken)
    }
    static func cached(_ answer: Bool?, at: Double, now: Double) -> Bool? {
        now >= at && now - at <= 0.5 ? answer : nil
    }

    // Executable names and bundle identifiers of macOS dictation and Voice
    // Control. Unmeasured on this Mac (M4 not run): the list is matched by prefix
    // so a renamed helper inside the same family still counts.
    static let speechNames = ["com.apple.inputmethod.ironwood", "com.apple.DictationIM", "com.apple.SpeechRecognitionCore",
        "com.apple.speech.", "com.apple.corespeech", "com.apple.VoiceControl", "com.apple.voicecontrol",
        "com.apple.accessibility.VoiceControl", "com.apple.accessibility.voicecontrol",
        "DictationIM", "corespeechd", "localspeechrecognition", "speechrecognitiond", "VoiceControl", "voicecontrol"]
    static func speechProcess(_ name: String) -> Bool {
        !name.isEmpty && speechNames.contains { name.hasPrefix($0) }
    }

    // nil means the read failed, which counts as capturing. Dictation and Voice
    // Control each pick their own microphone, so the decision rests on the
    // per-process capture list alone, never on the default input device.
    static func speechCapturing(processes: () -> [DriverSpeechCapture]?) -> Bool? {
        guard let list = processes() else { return nil }
        return list.contains { capture in capture.running && capture.names.contains(where: speechProcess) }
    }
    // Every audio process object with its input state, bundle id and executable name.
    // The reader is the CoreAudio boundary; tests inject a fake one.
    static func captureList(_ audio: DriverAudioReader = .system) -> [DriverSpeechCapture]? {
        guard let objects = audio.objects() else { return nil }
        var out: [DriverSpeechCapture] = []
        for object in objects {
            // A failed input read is unknown, so the whole list is unknown (counts as capturing).
            guard let input = audio.runningInput(object) else { return nil }
            guard input else { out.append(DriverSpeechCapture(running: false, names: [])); continue }
            var names: [String] = []
            if let bundle = audio.bundle(object), !bundle.isEmpty { names.append(bundle) }
            guard let pid = audio.pid(object) else { return nil }
            if pid > 0, let name = audio.name(pid), !name.isEmpty { names.append(name) }
            out.append(DriverSpeechCapture(running: true, names: names))
        }
        return out
    }
}

// The CoreAudio reads speech detection needs. nil is a failed read.
struct DriverAudioReader {
    var objects: () -> [AudioObjectID]?
    var runningInput: (AudioObjectID) -> Bool?
    var bundle: (AudioObjectID) -> String?
    var pid: (AudioObjectID) -> pid_t?
    var name: (pid_t) -> String?
    static var system: DriverAudioReader {
        func read<T>(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ value: inout T) -> Bool {
            var address = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal,
                mElement: kAudioObjectPropertyElementMain)
            var size = UInt32(MemoryLayout<T>.size)
            return AudioObjectGetPropertyData(object, &address, 0, nil, &size, &value) == noErr && size == UInt32(MemoryLayout<T>.size)
        }
        return DriverAudioReader(objects: {
            guard #available(macOS 14.0, *) else { return nil }
            var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyProcessObjectList,
                mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
            var size: UInt32 = 0
            guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size) == noErr else { return nil }
            let count = Int(size) / MemoryLayout<AudioObjectID>.size
            guard count <= 4096 else { return nil }
            if count == 0 { return [] }
            var objects = [AudioObjectID](repeating: 0, count: count)
            guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &objects) == noErr else { return nil }
            return Array(objects.prefix(Int(size) / MemoryLayout<AudioObjectID>.size))
        }, runningInput: { object in
            guard #available(macOS 14.0, *) else { return nil }
            var input: UInt32 = 0
            return read(object, kAudioProcessPropertyIsRunningInput, &input) ? input != 0 : nil
        }, bundle: { object in
            guard #available(macOS 14.0, *) else { return nil }
            var bundle: Unmanaged<CFString>? = nil
            return read(object, kAudioProcessPropertyBundleID, &bundle) ? bundle.map { $0.takeRetainedValue() as String } : nil
        }, pid: { object in
            guard #available(macOS 14.0, *) else { return nil }
            var pid: pid_t = 0
            return read(object, kAudioProcessPropertyPID, &pid) ? pid : nil
        }, name: { pid in
            var name = [CChar](repeating: 0, count: 256)
            return proc_name(pid, &name, UInt32(name.count)) > 0 ? String(cString: name) : nil
        })
    }
}
