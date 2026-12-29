import AppKit

let directory = URL(fileURLWithPath: CommandLine.arguments[1])
func marker(_ name: String) -> URL { directory.appendingPathComponent(name) }
func exists(_ name: String) -> Bool { FileManager.default.fileExists(atPath: marker(name).path) }
func note(_ name: String) {
    try! Data(String(ProcessInfo.processInfo.processIdentifier).utf8).write(to: marker(name), options: .atomic)
}

final class Target: NSObject, NSApplicationDelegate, NSMenuDelegate {
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    let root = NSMenu()
    var watchdog: Timer?

    func applicationDidFinishLaunching(_ notification: Notification) {
        let bar = NSMenu()
        bar.addItem(withTitle: "Fixture", action: nil, keyEquivalent: "").submenu = NSMenu()
        NSApp.mainMenu = bar
        let nested = NSMenu(title: "More")
        root.delegate = self
        nested.delegate = self
        root.addItem(withTitle: "Tally", action: #selector(tally), keyEquivalent: "").target = self
        root.addItem(withTitle: "More", action: nil, keyEquivalent: "").submenu = nested
        nested.addItem(withTitle: "Tally", action: #selector(child), keyEquivalent: "").target = self
        root.addItem(withTitle: "Remove icon", action: #selector(removeIcon), keyEquivalent: "").target = self
        item.button!.title = "M21"
        item.menu = root
        Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { _ in
            if exists("quit") { note("ended"); exit(0) }
        }
        note("ready")
    }

    func menuWillOpen(_ menu: NSMenu) {
        guard menu === root else { note("nested"); return }
        note("opened")
        let timer = Timer(timeInterval: 3, repeats: false) { _ in note("watchdog"); menu.cancelTracking() }
        watchdog = timer
        RunLoop.main.add(timer, forMode: .eventTracking)
    }
    func menuDidClose(_ menu: NSMenu) {
        if menu === root { watchdog?.invalidate(); note("closed") }
    }
    @objc func tally() { note(exists("tally") ? "repeated" : "tally") }
    @objc func child() { note(exists("child") ? "repeated" : "child") }
    @objc func removeIcon() {
        NSStatusBar.system.removeStatusItem(item)
        note("removed")
    }
}

let app = NSApplication.shared, target = Target()
app.setActivationPolicy(.accessory)
app.delegate = target
DispatchQueue.global().asyncAfter(deadline: .now() + 45) { exit(1) }
app.run()
