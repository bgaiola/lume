import Foundation
import Vision
let image = URL(fileURLWithPath: CommandLine.arguments[1])
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["en-US", "es-ES"]
try VNImageRequestHandler(url: image).perform([request])
for item in request.results ?? [] {
    if let line = item.topCandidates(1).first?.string { print("Display: " + line) }
}
