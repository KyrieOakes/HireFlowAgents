// 用系统 Vision 识别单页岗位截图。图像和文字仅经标准流传递，不记录到磁盘。
import Foundation
import Vision
import ImageIO

let image = FileHandle.standardInput.readDataToEndOfFile()
guard let src = CGImageSourceCreateWithData(image as CFData, nil),
      let info = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any],
      let w = info[kCGImagePropertyPixelWidth] as? Int,
      let h = info[kCGImagePropertyPixelHeight] as? Int,
      w > 0, h > 0, w <= 24000000 / h else { exit(2) }

// 同时识别中文和技术词，减少中英混排时被拆成多个单词的情况。
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["zh-Hans", "en-US", "zh-Hant"]
request.usesLanguageCorrection = true
request.customWords = ["Python", "FastAPI", "PostgreSQL", "JavaScript", "TypeScript", "Kubernetes", "Docker", "React", "Golang"]
request.minimumTextHeight = 0.002
let orientation = CGImagePropertyOrientation(rawValue: info[kCGImagePropertyOrientation] as? UInt32 ?? 1) ?? .up
do {
    try VNImageRequestHandler(data: image, orientation: orientation, options: [:]).perform([request])
    for row in request.results ?? [] {
        if let text = row.topCandidates(1).first?.string { print(text) }
    }
} catch {
    exit(1)
}
