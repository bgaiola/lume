import AppKit
import Foundation
guard CommandLine.arguments.count == 2,
      let bytes = FileManager.default.contents(atPath: CommandLine.arguments[1]),
      let pixels = NSBitmapImageRep(data: bytes),
      let rgb = pixels.colorAt(x: pixels.pixelsWide / 2, y: pixels.pixelsHigh / 2)?.usingColorSpace(.sRGB),
      rgb.redComponent > 0.65, rgb.greenComponent < 0.35, rgb.blueComponent < 0.4
else { exit(1) }
print("Decoded frame contains the red centre of the selected test window.")
