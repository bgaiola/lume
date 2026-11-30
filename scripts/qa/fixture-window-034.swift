import AppKit
import CoreGraphics
import Foundation

if CommandLine.arguments.dropFirst().first == "permissions" {
    let granted = CGPreflightScreenCaptureAccess()
    print(granted ? "Screen Recording available." : "Screen Recording unavailable.")
    exit(granted ? 0 : 77)
}
guard CommandLine.arguments.count == 3 else { exit(2) }
let token = CommandLine.arguments[1]
let work = URL(fileURLWithPath: CommandLine.arguments[2])
let marker = work.appendingPathComponent(token + ".active")
let state = work.appendingPathComponent(token + ".state")
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let window = NSWindow(contentRect: NSRect(x: 90, y: 120, width: 560, height: 330),
                      styleMask: [.titled, .closable], backing: .buffered, defer: false)
window.title = "LUME QA " + token
window.isReleasedWhenClosed = false
window.backgroundColor = token == "selected"
    ? NSColor(srgbRed: 0.83, green: 0.13, blue: 0.2, alpha: 1)
    : NSColor(srgbRed: 0.12, green: 0.36, blue: 0.84, alpha: 1)
let sibling = NSWindow(contentRect: NSRect(x: 90, y: 120, width: 560, height: 330),
                       styleMask: [.titled, .closable], backing: .buffered, defer: false)
sibling.title = "LUME QA sibling"
sibling.backgroundColor = .systemGreen
sibling.isReleasedWhenClosed = false
window.center()
sibling.center()
window.makeKeyAndOrderFront(nil)
var focusTimer: Timer?
focusTimer = Timer.scheduledTimer(withTimeInterval: 0.12, repeats: true) { _ in
    if FileManager.default.fileExists(atPath: marker.path) {
        try? FileManager.default.removeItem(at: marker)
        app.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
    }
    let siblingMarker = work.appendingPathComponent(token + ".sibling")
    if FileManager.default.fileExists(atPath: siblingMarker.path) {
        try? FileManager.default.removeItem(at: siblingMarker)
        app.activate(ignoringOtherApps: true)
        sibling.makeKeyAndOrderFront(nil)
    }
    let visible = app.isActive ? (window.isKeyWindow ? "active" : (sibling.isKeyWindow ? "sibling" : "background")) : "background"
    try? Data(visible.utf8)
        .write(to: state, options: .atomic)
}
app.run()
