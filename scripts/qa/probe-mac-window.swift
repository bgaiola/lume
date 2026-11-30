import AppKit
import CoreGraphics
import Foundation
import ScreenCaptureKit
let id = UInt32(CommandLine.arguments[1])!
let pid = Int32(CommandLine.arguments[2])!
func containsCG(_ rows: CFArray?) -> String {
    let rows = rows as? [[String:Any]] ?? []
    let row = rows.first {
        ($0[kCGWindowNumber as String] as? NSNumber)?.uint32Value == id &&
        ($0[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid
    }
    guard let row else { return "absent" }
    return (row[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue == true ? "onscreen" : "offscreen"
}
let relative = containsCG(CGWindowListCopyWindowInfo(.optionIncludingWindow, id))
let all = containsCG(CGWindowListCopyWindowInfo(.optionAll, 0))
let sck = try await SCShareableContent.excludingDesktopWindows(false,onScreenWindowsOnly:false)
let window = sck.windows.first { $0.windowID == id && $0.owningApplication?.processID == pid }
print("CG-selected=\(relative), CG-all=\(all), SCK=\(window == nil ? "absent" : (window!.isOnScreen ? "onscreen" : "offscreen"))")
