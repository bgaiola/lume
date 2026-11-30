import AppKit
import CoreGraphics
import Foundation

guard CommandLine.arguments.count == 3 else { exit(2) }
let token = CommandLine.arguments[1]
let work = URL(fileURLWithPath: CommandLine.arguments[2])
let marker = work.appendingPathComponent(token + ".active")
let state = work.appendingPathComponent(token + ".state")
let app = NSApplication.shared
app.setActivationPolicy(.regular)
var window: NSWindow! = NSWindow(contentRect: NSRect(x: 90, y: 120, width: 560, height: 330),
                      styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
guard let screen = NSScreen.main,
      let screenID = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber else { exit(2) }
window.setFrame(screen.frame, display: true)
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
let identity = "\(window.windowNumber) \(screenID.uint32Value)"
try! Data(identity.utf8).write(to: work.appendingPathComponent(token + ".ids"), options: .atomic)
var focusTimer: Timer?
focusTimer = Timer.scheduledTimer(withTimeInterval: 0.12, repeats: true) { _ in
    let replacement = work.appendingPathComponent(token + ".replacement")
    if FileManager.default.fileExists(atPath: replacement.path) {
        try? FileManager.default.removeItem(at: replacement)
        app.activate(ignoringOtherApps: true)
        sibling.makeKeyAndOrderFront(nil)
        try? Data(String(sibling.windowNumber).utf8)
            .write(to: work.appendingPathComponent(token + ".replacement-id"), options: .atomic)
    }
    guard window != nil else { return }
    let close = work.appendingPathComponent(token + ".close")
    if FileManager.default.fileExists(atPath: close.path) {
        try? FileManager.default.removeItem(at: close)
        window.close()
        window = nil
        try? Data("closed".utf8).write(to: state, options: .atomic)
        return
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
