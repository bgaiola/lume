import Foundation
import CoreGraphics
import Vision
let imageURL = URL(fileURLWithPath: CommandLine.arguments[1])
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["en-US", "es-ES"]
try VNImageRequestHandler(url: imageURL).perform([request])
let rows = (request.results ?? []).compactMap { item in item.topCandidates(1).first.map { ($0.string, item.boundingBox) } }
let text = rows.map(\.0).joined(separator:" ").lowercased()
print("Screen on fresh Mac: " + text)
if text.contains("from the internet") && text.contains("want to open") && text.contains("lume"),
   let button = rows.first(where: { $0.0.lowercased() == "open" }) {
    let b = CGDisplayBounds(CGMainDisplayID())
    let p = CGPoint(x: b.minX + button.1.midX * b.width, y: b.minY + (1 - button.1.midY) * b.height)
    print("Accepting normal first-launch Open button")
    for type in [CGEventType.mouseMoved, CGEventType.leftMouseDown, CGEventType.leftMouseUp] {
        CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.1)
    }
}
