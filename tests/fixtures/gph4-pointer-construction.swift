// Construct-only. The fixture build has no native post providers.
import Foundation
import AppKit
import CoreGraphics

@main struct ConstructionProbe {
    static func main() throws {
        guard CommandLine.arguments.count == 1, let line = readLine(),
              let input = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any],
              input["mode"] as? String == "construct-only", input.count == 1 else { exit(64) }
        let bounds = CGRect(x: -200, y: 100, width: 400, height: 300)
        let entered = CGEventType(rawValue: 8)!
        var rows: [[String: Any]] = []
        for (name, type) in [("click", CGEventType.leftMouseDown), ("move", .mouseMoved),
                             ("entered", entered)] {
            let native = type == entered
                ? NSEvent.enterExitEvent(with: .mouseEntered, location: NSPoint(x: 40, y: 240),
                    modifierFlags: [], timestamp: 1, windowNumber: 42, context: nil,
                    eventNumber: 1, trackingNumber: 1, userData: nil)
                : NSEvent.mouseEvent(with: NSEvent.EventType(rawValue: UInt(type.rawValue))!,
                    location: NSPoint(x: 40, y: 240), modifierFlags: [], timestamp: 1,
                    windowNumber: 42, context: nil, eventNumber: 1, clickCount: 1, pressure: 1)
            guard let native = native, let event = native.cgEvent?.copy() else { exit(65) }
            func sample(_ stage: String) {
                rows.append(["name": name, "stage": stage, "nsWindow": native.windowNumber,
                    "type": event.type.rawValue,
                    "window91": event.getIntegerValueField(CGEventField(rawValue: 91)!),
                    "window92": event.getIntegerValueField(CGEventField(rawValue: 92)!)])
            }
            sample("constructor")
            for raw: UInt32 in [91, 92] { event.setIntegerValueField(CGEventField(rawValue: raw)!, value: 42) }
            sample("explicit")
            // Determine whether field support follows the current Quartz type.
            event.type = .leftMouseDown
            for raw: UInt32 in [91, 92] { event.setIntegerValueField(CGEventField(rawValue: raw)!, value: 42) }
            sample("as-click")
            event.type = type
            sample("back-to-type")
        }
        let location = DriverGatePointerLocation(screen: CGPoint(x: -160, y: 160), frame: bounds)!
        let click = try DriverGate.constructionClick(location: location, window: 42, pid: 321).map { event in
            ["type": Int64(event.type.rawValue), "targetPID": event.getIntegerValueField(.eventTargetUnixProcessID),
             "window91": event.getIntegerValueField(CGEventField(rawValue: 91)!),
             "window92": event.getIntegerValueField(CGEventField(rawValue: 92)!)]
        }
        let wheel = try DriverGate.constructionWheel(location: location, window: 42, pid: 321)
        let gatedWheel: [String: Any] = ["type": wheel.type.rawValue, "targetPID": wheel.getIntegerValueField(.eventTargetUnixProcessID),
            "nsWindow": NSEvent(cgEvent: wheel)?.windowNumber ?? -1, "vertical": wheel.getIntegerValueField(.scrollWheelEventPointDeltaAxis1)]
        let posts = DriverGateFixtureCounter.shared.drain().count
        let data = try JSONSerialization.data(withJSONObject: ["rows": rows, "gatedClick": click, "gatedWheel": gatedWheel, "posts": posts], options: [.sortedKeys])
        print(String(decoding: data, as: UTF8.self))
    }
}
