import AppKit
import CoreGraphics
import Foundation
import Vision

enum TestError: Error { case missingWindow, captureDenied, missingEntry }

let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
guard let window = list.first(where: {
    ($0[kCGWindowOwnerName as String] as? String)?.lowercased().contains("lume") == true &&
    ($0[kCGWindowLayer as String] as? Int) == 0
}), let id = window[kCGWindowNumber as String] as? Int else { throw TestError.missingWindow }
print("Installed Lume window displayed.")
let imageURL = URL(fileURLWithPath: "mac-customer-start.png")
let capture = Process()
capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
capture.arguments = ["-x", "-o", "-l", String(id), imageURL.path]
try capture.run()
capture.waitUntilExit()
guard capture.terminationStatus == 0 else { throw TestError.captureDenied }
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["es-ES", "en-US"]
try VNImageRequestHandler(url: imageURL).perform([request])
let text = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: " ").lowercased()
print("Application window: " + text)
guard text.contains("recibir asistencia") && text.contains("entrar") else { throw TestError.missingEntry }
print("Customer entry and join button visible in the installed application.")
