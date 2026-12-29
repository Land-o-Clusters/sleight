// Only linked into the disposable cloud bench. These are inputs to the host, never posted HID events.
import AppKit
import QuartzCore

private var lastInput = CACurrentMediaTime() - 30
func cloudInputAge() -> Double { CACurrentMediaTime() - lastInput }
private var installed: (PerchPlan, Double, String?)?
private var coveringWindows = 0

// The cloud scene contains only the three fixtures. Keep the original ordering, PID,
// window IDs and measured bounds. Count foreign full-field obstructions without recording
// any foreign IDs, titles or pixels. This is never compiled into the product or cost run.
func cloudFixtureRows(_ rows: [[String: Any]]?) -> [[String: Any]]? {
    guard let rows = rows else { return nil }
    let own = rows.filter { row in
        guard (row[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == getpid(),
              let id = (row[kCGWindowNumber as String] as? NSNumber)?.uint32Value else { return false }
        return stageBenchFixtureWindowIDs.contains(id)
    }
    if let screen = NSScreen.screens.first {
        let r = screen.visibleFrame
        let usable = CGRect(x: r.minX, y: screen.frame.maxY - r.maxY, width: r.width, height: r.height)
        coveringWindows = rows.prefix { ($0[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value != getpid() }.filter {
            guard let layer = ($0[kCGWindowLayer as String] as? NSNumber)?.intValue, (0..<1000).contains(layer),
                  ($0[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1 > 0,
                  let raw = $0[kCGWindowBounds as String] as? NSDictionary,
                  let bounds = CGRect(dictionaryRepresentation: raw) else { return false }
            return bounds.contains(usable)
        }.count
    }
    return own
}

extension StageBench {
    func cloudSharing(_ value: String) {
        guard let mode = handCaptureModes[value] else { exit(65) }
        host.capture = value
        for panel in [host.panel as NSWindow?, host.pauseOverlay.panel, host.perch.panel, host.perch.bubble] {
            panel?.sharingType = mode
        }
    }

    func cloudCommand(_ row: [String: Any]) {
        guard FileManager.default.currentDirectoryPath == NSHomeDirectory() + "/agent/repos/sleight-dev",
              let terminal = person else { exit(65) }
        let browser = fixtures[0], editor = fixtures[1]
        if row["layout"] as? Bool == true {
            let r = screen.visibleFrame
            // A real neutral surface gives SCK content even before the first panel and during hides.
            backdrop?.setFrame(screen.frame, display: true)
            backdrop?.contentView?.layer?.backgroundColor = CGColor(gray: 0.87, alpha: 1)
            backdrop?.orderFrontRegardless()
            // StageBench normalizes these three raised fixture IDs for the product window lookup.
            for panel in [browser, editor, terminal] { panel.level = NSWindow.Level(rawValue: NSWindow.Level.normal.rawValue + 2) }
            var maximized = r
            maximized.size.height = min(r.height, screen.frame.maxY - max(24, NSStatusBar.system.thickness) - r.minY)
            browser.setFrame(maximized, display: true)
            editor.setFrame(CGRect(x: r.minX + 36, y: r.minY + 45, width: r.width * 0.46, height: r.height * 0.52).integral, display: true)
            terminal.setFrame(CGRect(x: r.midX + 30, y: r.minY + 70, width: r.width * 0.44, height: r.height * 0.43).integral, display: true)
            // Identify the measured edges without moving or resizing the fixtures.
            for (index, panel) in [browser, editor, terminal].enumerated() {
                panel.contentView?.wantsLayer = true
                let layer = panel.contentView?.layer
                layer?.backgroundColor = CGColor(gray: [0.96, 0.91, 0.83][index], alpha: 1)
                layer?.borderColor = CGColor(gray: 0.33, alpha: 1)
                layer?.borderWidth = 2
            }
            browser.orderFrontRegardless(); editor.orderFrontRegardless(); terminal.orderFrontRegardless()
            stageBenchPointerPosition = CGPoint(x: r.maxX - 20, y: r.maxY - 20)
            let prior = stageBenchInstalled
            stageBenchInstalled = { perch, plan, metrics, art, ms in
                prior?(perch, plan, metrics, art, ms)
                installed = (plan, CACurrentMediaTime(), art?.source)
            }
        }
        if let value = row["capture"] as? String { cloudSharing(value) }
        let perch = host.perch
        if let p = row["pointer"] as? [Double], p.count == 2 {
            stageBenchPointerPosition = CGPoint(x: p[0], y: p[1])
            lastInput = perch.now
            perch.stagePointerChanged(lastInput)
        }
        let now = perch.now, up = perch.stage.shown && perch.panel?.isVisible == true
        var result: [String: Any] = ["reply": "cloud", "hostMs": now * 1000, "inputAge": cloudInputAge(),
            "capture": host.capture, "pid": getpid(), "shown": up,
            "sharingVerified": [host.panel as NSWindow?, host.pauseOverlay.panel, perch.panel, perch.bubble]
                .compactMap { $0 }.allSatisfy { $0.sharingType == handCaptureModes[host.capture] },
            "panelID": perch.panel?.windowNumber as Any? ?? NSNull(),
            "hide": (perch.stage.hiddenReason ?? perch.lastHideReason) as Any? ?? NSNull(),
            "stageActive": perch.stageActive, "installs": installTimes.count, "wideCount": perch.stage.wideWindows.count,
            "receivedSeq": perch.stage.seq, "foreignCoverCount": coveringWindows]
        if let event = perch.stage.event, event.state == "type", event.detail == "setValue" {
            result["detail"] = "setValue"
        }
        if !up { result["exclusions"] = perch.stage.exclusions.prefix(20).map(stageBenchRect) }
        if let p = stageBenchPointerPosition { result["pointer"] = [p.x, p.y] }
        if row["geometry"] as? Bool == true {
            result["display"] = stageBenchRect(top(screen.frame))
            // Use the same observed WindowServer coordinates as ring admission. AppKit can
            // round a non-Retina frame outward by a point and trip stale-target protection.
            result["windows"] = [browser, editor, terminal].map { panel -> [String: Any] in
                let id = panel.windowNumber
                guard let bounds = handWindowBounds(UInt32(id), pid: getpid()) else { exit(65) }
                return ["id": id, "bounds": stageBenchRect(bounds)]
            }
        }
        if up, let draw = perch.stage.draw, let (plan, start, art) = installed {
            result["seat"] = draw.seat.kind; result["box"] = stageBenchRect(draw.seat.box)
            result["size"] = draw.seat.rung; result["height"] = draw.seat.height
            result["art"] = art as Any? ?? NSNull()
            if let cell = plan.cell(at: now - start) {
                result["pose"] = cell.state; result["column"] = cell.column
            }
        }
        stageBenchJSON(result)
    }
}
