// Closes the window of a program with the keyboard, like a person: `swift close.swift <process>`.
import CoreGraphics
import Foundation

let process = pid_t(CommandLine.arguments[1])!
for down in [true, false] {
    let key = CGEvent(keyboardEventSource: nil, virtualKey: 13, keyDown: down)!
    key.flags = .maskCommand
    key.postToPid(process)
}
usleep(200_000)
