// The person in front of a Mac where there is nobody. Reads the window of a program like a screen reader does,
// and uses the real mouse and the real keyboard: `swift person.swift <process>`, and then an order in each line.
//
//   sees <text>                         waits until it says that
//   press <name>                        a button, a box or a field, as soon as it can be pressed
//   type <text>                         for whoever has the keyboard
//   enter                               the key
//   put <process> <x> <y> <wide> <high> leaves the window of another program in a place
//   read                                everything that is written there
//
// Each one is answered with a line, which starts with "yes" or with "no".
import AppKit
import ApplicationServices

let program = AXUIElementCreateApplication(pid_t(CommandLine.arguments[1])!)

func read(_ attribute: String, of element: AXUIElement) -> CFTypeRef? {
    var value: CFTypeRef?
    AXUIElementCopyAttributeValue(element, attribute as CFString, &value)
    return value
}
func everything(in element: AXUIElement, depth: Int = 0) -> [AXUIElement] {
    let children = depth < 50 ? read(kAXChildrenAttribute, of: element) as? [AXUIElement] ?? [] : []
    return [element] + children.flatMap { everything(in: $0, depth: depth + 1) }
}
func words(of element: AXUIElement) -> [String] {
    [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute].compactMap { read($0, of: element) as? String }
}
func role(of element: AXUIElement) -> String { read(kAXRoleAttribute, of: element) as? String ?? "" }
func place(of element: AXUIElement) -> CGRect {
    var place = CGRect.zero
    if let corner = read(kAXPositionAttribute, of: element) {
        AXValueGetValue(corner as! AXValue, .cgPoint, &place.origin)
    }
    if let size = read(kAXSizeAttribute, of: element) {
        AXValueGetValue(size as! AXValue, .cgSize, &place.size)
    }
    return place
}

/// Until there is something, or it has been long enough. The first time that a Mac opens a program, it looks at
/// all of it before.
func waiting<T>(_ look: () -> T?) -> T? {
    let end = Date().addingTimeInterval(45)
    while Date() < end {
        if let found = look() { return found }
        usleep(100_000)
    }
    return nil
}
func sees(_ text: String) -> Bool {
    waiting { everything(in: program).contains { words(of: $0).contains { $0.contains(text) } } ? true : nil } ?? false
}

let pressable = [
    kAXButtonRole, kAXCheckBoxRole, kAXRadioButtonRole, kAXTextFieldRole, kAXTextAreaRole, "AXLink",
]
func press(_ name: String) -> CGPoint? {
    let found = waiting { () -> AXUIElement? in
        let all = everything(in: program).filter {
            pressable.contains(role(of: $0)) && read(kAXEnabledAttribute, of: $0) as? Bool != false
        }
        return all.first { words(of: $0).contains(name) } ?? all.first { words(of: $0).contains { $0.contains(name) } }
    }
    guard let found else { return nil }
    AXUIElementPerformAction(found, "AXScrollToVisible" as CFString)
    usleep(200_000)
    let place = place(of: found)
    let middle = CGPoint(x: place.midX, y: place.midY)
    for kind in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
        CGEvent(mouseEventSource: nil, mouseType: kind, mouseCursorPosition: middle, mouseButton: .left)!
            .post(tap: .cghidEventTap)
        usleep(60_000)
    }
    return middle
}

func type(_ text: String) {
    for letter in text {
        var units = Array(String(letter).utf16)
        for down in [true, false] {
            let key = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down)!
            key.keyboardSetUnicodeString(stringLength: units.count, unicodeString: &units)
            key.post(tap: .cghidEventTap)
            usleep(8_000)
        }
    }
}
func enter() {
    for down in [true, false] {
        CGEvent(keyboardEventSource: nil, virtualKey: 36, keyDown: down)!.post(tap: .cghidEventTap)
        usleep(30_000)
    }
}
func put(_ numbers: [Int]) -> Bool {
    let other = AXUIElementCreateApplication(pid_t(numbers[0]))
    guard let window = waiting({ (read(kAXWindowsAttribute, of: other) as? [AXUIElement])?.first }) else { return false }
    var (corner, size) = (CGPoint(x: numbers[1], y: numbers[2]), CGSize(width: numbers[3], height: numbers[4]))
    AXUIElementSetAttributeValue(window, kAXPositionAttribute as CFString, AXValueCreate(.cgPoint, &corner)!)
    AXUIElementSetAttributeValue(window, kAXSizeAttribute as CFString, AXValueCreate(.cgSize, &size)!)
    return true
}

setlinebuf(stdout)
AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 1)
while let line = readLine() {
    let parts = line.split(separator: " ", maxSplits: 1).map(String.init)
    let rest = parts.count > 1 ? parts[1] : ""
    switch parts[0] {
    case "sees": print(sees(rest) ? "yes" : "no")
    case "press": print(press(rest).map { "yes, at \(Int($0.x)) \(Int($0.y))" } ?? "no")
    case "type":
        type(rest)
        print("yes")
    case "enter":
        enter()
        print("yes")
    case "put": print(put(rest.split(separator: " ").map { Int($0)! }) ? "yes" : "no")
    default:
        let written = everything(in: program).map { "\(role(of: $0)) \(words(of: $0))" }
        print("yes: \(written.joined(separator: "; "))")
    }
}
