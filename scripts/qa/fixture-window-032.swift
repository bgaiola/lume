import AppKit
import CoreGraphics
import Foundation

if CommandLine.arguments.dropFirst().first == "permissions" {
    let granted = CGPreflightScreenCaptureAccess()
    print(granted ? "Screen Recording available." : "Screen Recording unavailable.")
    exit(granted ? 0 : 77)
}
if CommandLine.arguments.count == 4, CommandLine.arguments[1] == "exists",
   let id = UInt32(CommandLine.arguments[2]), let pid = Int(CommandLine.arguments[3]) {
    let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow, CGWindowID(id)) as? [[String: Any]]
    let row = rows?.first { row in
        (row[kCGWindowNumber as String] as? NSNumber)?.uint32Value == id &&
            (row[kCGWindowOwnerPID as String] as? NSNumber)?.intValue == pid
    }
    let visible = (row?[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue ?? false
    print(row != nil ? (visible ? "listed-visible" : "listed-offscreen") : "unlisted")
    exit(0)
}
guard CommandLine.arguments.count == 3 else { exit(2) }
let token = CommandLine.arguments[1]
let work = URL(fileURLWithPath: CommandLine.arguments[2])
let marker = work.appendingPathComponent(token + ".active")
let state = work.appendingPathComponent(token + ".state")
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let window = NSWindow(contentRect: NSRect(x: 90, y: 120, width: 560, height: 330),
                      styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
if let screen = NSScreen.main {
    window.setFrame(screen.frame, display: true)
}
window.title = "LUME QA " + token
window.isReleasedWhenClosed = false
window.backgroundColor = token == "selected"
    ? NSColor(srgbRed: 0.83, green: 0.13, blue: 0.2, alpha: 1)
    : NSColor(srgbRed: 0.12, green: 0.36, blue: 0.84, alpha: 1)
let sibling = NSWindow(contentRect: NSRect(x: 90, y: 120, width: 560, height: 330),
                       styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
sibling.title = "LUME QA sibling"
sibling.backgroundColor = .systemGreen
sibling.isReleasedWhenClosed = false
window.makeKeyAndOrderFront(nil)
try! Data(String(window.windowNumber).utf8).write(to: work.appendingPathComponent(token + ".id"), options: .atomic)
var focusTimer: Timer?
focusTimer = Timer.scheduledTimer(withTimeInterval: 0.12, repeats: true) { _ in
    let close = work.appendingPathComponent(token + ".close")
    if FileManager.default.fileExists(atPath: close.path) {
        try? FileManager.default.removeItem(at: close)
        window.close()
    }
    let minimise = work.appendingPathComponent(token + ".minimise")
    if FileManager.default.fileExists(atPath: minimise.path) {
        try? FileManager.default.removeItem(at: minimise)
        window.miniaturize(nil)
    }
    if FileManager.default.fileExists(atPath: marker.path) {
        if window.isMiniaturized { window.deminiaturize(nil) }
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
    let visible = window.isMiniaturized ? "minimised" : app.isActive ? (window.isKeyWindow ? "active" : (sibling.isKeyWindow ? "sibling" : "background")) : "background"
    try? Data(visible.utf8)
        .write(to: state, options: .atomic)
}
app.run()
