import AppKit
import Foundation
guard CommandLine.arguments.count == 3,
      let bytes = FileManager.default.contents(atPath: CommandLine.arguments[1]),
      let pixels = NSBitmapImageRep(data: bytes),
      let rgb = pixels.colorAt(x: pixels.pixelsWide / 2, y: pixels.pixelsHigh / 2)?.usingColorSpace(.sRGB)
else { exit(1) }
let expected = CommandLine.arguments[2]
let matches = expected == "red" ? (
      rgb.redComponent > 0.65, rgb.greenComponent < 0.35, rgb.blueComponent < 0.4)
    : (expected == "blue" && rgb.redComponent < 0.35 && rgb.greenComponent < 0.5 && rgb.blueComponent > 0.65)
guard matches else { exit(1) }
print("Decoded frame contains the expected " + expected + " centre.")
