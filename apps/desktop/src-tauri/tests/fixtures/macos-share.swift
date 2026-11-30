import AppKit
import CoreGraphics
import Foundation

guard CommandLine.arguments.count == 3 else { exit(2) }
let token = CommandLine.arguments[1]
let work = URL(fileURLWithPath: CommandLine.arguments[2])
let marker = work.appendingPathComponent(token + ".active")
let state = work.appendingPathComponent(token + ".state")
let harness = getppid()
let app = NSApplication.shared
app.setActivationPolicy(.regular)
var window: NSWindow! = NSWindow(contentRect: NSRect(x: 90, y: 120, width: 560, height: 330),
                      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
guard let screen = NSScreen.main,
      let screenID = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber else { exit(2) }
window.setFrame(screen.visibleFrame.insetBy(dx: 12, dy: 12), display: true)
window.collectionBehavior = [.fullScreenPrimary]
window.title = "LUME QA " + token
window.isReleasedWhenClosed = false
window.backgroundColor = token == "selected"
    ? NSColor(srgbRed: 0.83, green: 0.13, blue: 0.2, alpha: 1)
    : NSColor(srgbRed: 0.12, green: 0.36, blue: 0.84, alpha: 1)
// Two real AppKit controls, used only inside this disposable test application.
final class QAButton: NSObject {
    @objc func clicked(_ sender: Any) {
        try? Data("received".utf8).write(to: work.appendingPathComponent(token + ".click"), options: .atomic)
    }
}
let buttonHandler = QAButton()
let button = NSButton(title: "Test", target: buttonHandler, action: #selector(QAButton.clicked(_:)))
final class DrawingSurface: NSView {
    override func mouseDown(with event: NSEvent) {
        let local = convert(event.locationInWindow, from: nil)
        guard event.window === window,
              abs(local.x - bounds.midX) < 2, abs(local.y - bounds.midY) < 2 else { return }
        try? Data("received".utf8).write(to: work.appendingPathComponent(token + ".drawing"), options: .atomic)
    }
}
let drawing = DrawingSurface()
let windowObserver = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .leftMouseUp]) { event in
    if FileManager.default.fileExists(atPath: work.appendingPathComponent(token + ".expect-drawing").path),
       event.windowNumber != window.windowNumber {
        try? Data("received".utf8).write(to: work.appendingPathComponent(token + ".wrong-window"), options: .atomic)
    }
    return event
}
let field = NSTextField(string: "")
let otherField = NSTextField(string: "")
let content = window.contentView!
button.frame = NSRect(x: content.bounds.width * 0.22, y: content.bounds.height * 0.42, width: 90, height: 28)
field.frame = NSRect(x: content.bounds.width * 0.22, y: content.bounds.height * 0.60, width: 120, height: 28)
drawing.frame = NSRect(x: content.bounds.width * 0.48, y: content.bounds.height * 0.36, width: 96, height: 96)
otherField.frame = NSRect(x: content.bounds.width * 0.68, y: content.bounds.height * 0.60, width: 120, height: 28)
content.addSubview(otherField)
content.addSubview(drawing)
content.addSubview(button)
content.addSubview(field)
window.initialFirstResponder = otherField
let otherFieldObservation = NotificationCenter.default.addObserver(forName: NSControl.textDidChangeNotification, object: otherField, queue: nil) { _ in
    try? Data("received".utf8).write(to: work.appendingPathComponent(token + ".wrong-field"), options: .atomic)
}
let fieldObservation = NotificationCenter.default.addObserver(forName: NSControl.textDidChangeNotification, object: field, queue: nil) { _ in
    if field.stringValue.contains("x") {
        try? Data("received".utf8).write(to: work.appendingPathComponent(token + ".forbidden-key"), options: .atomic)
    }
    if field.stringValue == "q" {
        try? Data("received".utf8).write(to: work.appendingPathComponent(token + ".key"), options: .atomic)
    }
}
func onDisplay(_ view: NSView) -> String {
    let point = window.convertPoint(toScreen: view.convert(NSPoint(x: view.bounds.midX, y: view.bounds.midY), to: nil))
    return "\((point.x - screen.frame.minX) / (screen.frame.width - 1)) \((screen.frame.maxY - point.y) / (screen.frame.height - 1))"
}
func savePoints() {
    try? Data((onDisplay(button) + " " + onDisplay(field) + " " + onDisplay(drawing)).utf8)
        .write(to: work.appendingPathComponent(token + ".points"), options: .atomic)
}
savePoints()
let entered = NotificationCenter.default.addObserver(forName: NSWindow.didEnterFullScreenNotification, object: window, queue: nil) { _ in
    savePoints()
    try? Data("expanded".utf8).write(to: work.appendingPathComponent(token + ".fullscreen"), options: .atomic)
}
let exited = NotificationCenter.default.addObserver(forName: NSWindow.didExitFullScreenNotification, object: window, queue: nil) { _ in
    savePoints()
    try? FileManager.default.removeItem(at: work.appendingPathComponent(token + ".fullscreen"))
}
let sibling = NSWindow(contentRect: NSRect(x: 90, y: 120, width: 560, height: 330),
                       styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
sibling.title = "LUME QA sibling"
sibling.backgroundColor = .systemGreen
sibling.isReleasedWhenClosed = false
window.makeKeyAndOrderFront(nil)
let identity = "\(window.windowNumber) \(screenID.uint32Value)"
try! Data(identity.utf8).write(to: work.appendingPathComponent(token + ".ids"), options: .atomic)
var focusTimer: Timer?
focusTimer = Timer.scheduledTimer(withTimeInterval: 0.12, repeats: true) { _ in
    if getppid() != harness { app.terminate(nil); return }
    func consume(_ action: String) -> Bool {
        let signal = work.appendingPathComponent(token + "." + action)
        guard FileManager.default.fileExists(atPath: signal.path) else { return false }
        try? FileManager.default.removeItem(at: signal)
        return true
    }
    if consume("cursor") {
        let point = NSEvent.mouseLocation
        let fractions = "\((point.x - screen.frame.minX) / (screen.frame.width - 1)) \((screen.frame.maxY - point.y) / (screen.frame.height - 1))"
        try? Data(fractions.utf8).write(to: work.appendingPathComponent(token + ".pointer"), options: .atomic)
    }
    if consume("small"), let window {
        window.setFrame(NSRect(x: screen.frame.maxX - 260, y: screen.frame.minY + 105, width: 240, height: 190), display: true)
        app.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
    }
    if consume("large"), let window { window.setFrame(screen.visibleFrame.insetBy(dx: 12, dy: 12), display: true) }
    if consume("zoom"), let window {
        window.zoom(nil)
        savePoints()
        try? Data(String(window.isZoomed).utf8).write(to: work.appendingPathComponent(token + ".zoomed"), options: .atomic)
    }
    if consume("fullscreen-switch"), let window { window.toggleFullScreen(nil) }
    if consume("outside"), let window {
        var rect = screen.visibleFrame.insetBy(dx: 12, dy: 12)
        rect.origin.x = screen.frame.minX - rect.width * 0.65
        window.setFrame(rect, display: true)
        let focusedField = window.convertToScreen(field.convert(field.bounds, to: nil))
        let outside = !screen.frame.intersects(focusedField) && screen.frame.intersects(window.frame)
        try? Data((outside ? "outside" : "inside").utf8).write(to: work.appendingPathComponent(token + ".placement"), options: .atomic)
    }
    if consume("restore"), let window {
        window.setFrame(screen.visibleFrame.insetBy(dx: 12, dy: 12), display: true)
        try? FileManager.default.removeItem(at: work.appendingPathComponent(token + ".placement"))
    }
    if consume("sheet"), let window {
        let alert = NSAlert()
        alert.messageText = "Synthetic consent"
        alert.beginSheetModal(for: window) { _ in }
        try? Data("open".utf8).write(to: work.appendingPathComponent(token + ".sheet-open"), options: .atomic)
    }
    if consume("unsheet"), let window, let sheet = window.attachedSheet {
        window.endSheet(sheet)
        sheet.orderOut(nil)
        try? FileManager.default.removeItem(at: work.appendingPathComponent(token + ".sheet-open"))
    }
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
