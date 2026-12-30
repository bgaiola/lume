// Answers yes to what macOS asks about the local network, where nobody else can: `swift allow.swift <seconds>`.
// The page of the test connects with itself, and for the system that is the local network too.
import ApplicationServices
import CoreGraphics
import Foundation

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
func visible() -> [[String: Any]] {
    CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []
}

AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 1)
let end = Date().addingTimeInterval(Double(CommandLine.arguments[1])!)
while Date() < end {
    for owner in Set(visible().compactMap { $0[kCGWindowOwnerPID as String] as? pid_t }) {
        guard let button = find("Allow", in: AXUIElementCreateApplication(owner)) else { continue }
        print("Allowed:", AXUIElementPerformAction(button, kAXPressAction as CFString) == .success)
    }
    usleep(500_000)
}
