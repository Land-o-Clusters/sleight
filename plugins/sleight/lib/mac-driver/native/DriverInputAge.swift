import Foundation
import CoreGraphics
import IOKit

// A working witness already knows which app received the event. Without
// it, require both independent ages to contradict Quartz HID. Five seconds
// is a clock margin, not an idle threshold or a wait before pausing.
struct DriverInputAge {
    let witness: DriverInputWitness?
    var read: () -> (hid: Double, session: Double, device: Double?) = {
        let any = CGEventType(rawValue: UInt32.max)!
        return (CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: any),
                CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: any),
                deviceIdleSeconds())
    }

    func age() -> Double? {
        guard witness?.gateCheckpoint()?.up != true else { return nil }
        let (hid, session, device) = read()
        guard let device, hid > session + 5, hid > device + 5 else { return nil }
        // sleight's own posts restart the device clock but not the session, and other software's posts do the opposite
        // (live, 2026-12-22). Only the person restarts both.
        return max(device, session)
    }

    static func deviceIdleSeconds() -> Double? {
        let service = IOServiceGetMatchingService(0, IOServiceMatching("IOHIDSystem"))
        guard service != 0 else { return nil }
        defer { IOObjectRelease(service) }
        guard let value = IORegistryEntryCreateCFProperty(service, "HIDIdleTime" as CFString,
            kCFAllocatorDefault, 0)?.takeRetainedValue() as? NSNumber else { return nil }
        let seconds = value.doubleValue / 1e9
        return seconds.isFinite && seconds >= 0 ? seconds : nil
    }
}
