// Prints the text macOS Vision finds in an image, one line each: swift plugin-desktop-ocr.swift <png>.
// Used by plugin-desktop-check.mjs to see whether the plugin's pane was drawn in the desktop app.
import AppKit
import Vision

guard CommandLine.arguments.count > 1,
  let image = NSImage(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])),
  let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil)
else {
  FileHandle.standardError.write(Data("cannot read the image\n".utf8))
  exit(2)
}
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
try VNImageRequestHandler(cgImage: cg).perform([request])
for observation in request.results ?? [] {
  if let text = observation.topCandidates(1).first?.string { print(text) }
}
