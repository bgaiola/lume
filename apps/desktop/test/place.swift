// Says where the window of a program is, which on a Mac its page does not know: `swift place.swift <process>`.
import CoreGraphics
import Foundation

let process = pid_t(CommandLine.arguments[1])!
let list = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []
for window in list where window[kCGWindowOwnerPID as String] as? pid_t == process {
    guard let bounds = window[kCGWindowBounds as String] as? NSDictionary,
        let place = CGRect(dictionaryRepresentation: bounds)
    else { continue }
    print(Int(place.minX), Int(place.minY), Int(place.width), Int(place.height))
    break
}
