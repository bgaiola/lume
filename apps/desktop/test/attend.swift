// Stands in for the person in front of a Mac where there is nobody: `swift attend.swift <seconds>`.
//
// It says yes when the system asks about the local network, because the page of the test connects with
// itself. And it writes down who is in front and which windows there are, because the one of Lume does not
// appear in the pictures while it shares.
import AppKit
import ApplicationServices

func read(_ attribute: String, of element: AXUIElement) -> CFTypeRef? {
    var value: CFTypeRef?
    AXUIElementCopyAttributeValue(element, attribute as CFString, &value)
    return value
}
func find(_ title: String, in element: AXUIElement, depth: Int = 0) -> AXUIElement? {
    if read(kAXTitleAttribute, of: element) as? String == title { return element }
    guard depth < 6 else { return nil }
    let children = read(kAXChildrenAttribute, of: element) as? [AXUIElement] ?? []
    return children.lazy.compactMap { find(title, in: $0, depth: depth + 1) }.first
}

struct Window: CustomStringConvertible {
    let pid: pid_t, app: String, layer: Int, place: CGRect
    init?(_ entry: [String: Any]) {
        guard let pid = entry[kCGWindowOwnerPID as String] as? pid_t,
            let layer = entry[kCGWindowLayer as String] as? Int,
            let bounds = entry[kCGWindowBounds as String] as? NSDictionary,
            let place = CGRect(dictionaryRepresentation: bounds)
        else { return nil }
        self.pid = pid
        self.layer = layer
        self.place = place
        app = entry[kCGWindowOwnerName as String] as? String ?? ""
    }
    var description: String {
        let numbers = [place.minX, place.minY, place.width, place.height].map { String(Int($0)) }
        return "\(app) at \(numbers.joined(separator: " ")) on \(layer)"
    }
}

setlinebuf(stdout)
AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 1)
let clock = DateFormatter()
clock.dateFormat = "HH:mm:ss.SSS"
clock.timeZone = TimeZone(identifier: "UTC")
func say(_ what: String) { print("[\(clock.string(from: Date()))] \(what)") }

var last = ""
let end = Date().addingTimeInterval(Double(CommandLine.arguments[1])!)
while Date() < end {
    // Also so that the system can tell it who is in front.
    RunLoop.main.run(until: Date().addingTimeInterval(0.1))
    usleep(100_000)
    let list = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []
    // Neither the bars of the system nor what is under every window.
    let windows = list.compactMap(Window.init).filter { (0..<20).contains($0.layer) }
    let front = NSWorkspace.shared.frontmostApplication?.localizedName ?? "nobody"
    let now = "In front, \(front). \(windows.map(\.description).joined(separator: ", "))"
    if now != last { say(now) }
    last = now
    for owner in Set(windows.map(\.pid)) {
        // What asks belongs to the system.
        if NSRunningApplication(processIdentifier: owner)?.activationPolicy == .regular { continue }
        guard let button = find("Allow", in: AXUIElementCreateApplication(owner)) else { continue }
        say("Allowed: \(AXUIElementPerformAction(button, kAXPressAction as CFString) == .success)")
    }
}
