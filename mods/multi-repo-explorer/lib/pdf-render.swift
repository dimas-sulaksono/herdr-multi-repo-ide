import Foundation
import PDFKit
import AppKit

// Usage: swift pdf-render.swift <input.pdf> <out_dir> [max_pages] [start_page]
// v3: extracts text for ALL pages once into meta.json ("texts"), while rendering PNGs incrementally.
let args = CommandLine.arguments
guard args.count >= 3 else {
    fputs("Usage: pdf-render.swift <input.pdf> <out_dir> [max_pages] [start_page]\n", stderr)
    exit(1)
}

let inputPath = args[1]
let outDir = args[2]
let maxPages = args.count >= 4 ? max(1, Int(args[3]) ?? 30) : 30
let startPage = args.count >= 5 ? max(1, Int(args[4]) ?? 1) : 1

let fm = FileManager.default
try? fm.createDirectory(atPath: outDir, withIntermediateDirectories: true)

guard let doc = PDFDocument(url: URL(fileURLWithPath: inputPath)) else {
    fputs("Failed to open PDF: \(inputPath)\n", stderr)
    exit(2)
}

let total = doc.pageCount
let metaPath = (outDir as NSString).appendingPathComponent("meta.json")

// Load existing v3 meta if available
var existingPages: [Int: [String: Any]] = [:]
var texts: [String]? = nil
if let raw = try? Data(contentsOf: URL(fileURLWithPath: metaPath)),
   let obj = (try? JSONSerialization.jsonObject(with: raw)) as? [String: Any],
   (obj["v"] as? Int) == 3 {
    if let oldPages = obj["pages"] as? [[String: Any]] {
        for pg in oldPages {
            if let num = pg["page"] as? Int { existingPages[num] = pg }
        }
    }
    if let oldTexts = obj["texts"] as? [String], oldTexts.count == total {
        texts = oldTexts
    }
}

// Extract searchable text for ALL pages once (even pages not rendered yet)
if texts == nil {
    var extracted: [String] = []
    extracted.reserveCapacity(total)
    for i in 0..<total {
        extracted.append(doc.page(at: i)?.string ?? "")
    }
    texts = extracted
}

// Render requested page range incrementally
let startIdx = min(total, startPage - 1)
let endIdx = min(total, startIdx + maxPages)
let scale: CGFloat = 1.5

for i in startIdx..<endIdx {
    let pageNum = i + 1
    guard let page = doc.page(at: i) else { continue }
    let bounds = page.bounds(for: .mediaBox)
    let w = max(1, Int(ceil(bounds.width * scale)))
    let h = max(1, Int(ceil(bounds.height * scale)))
    let fileName = String(format: "page-%03d.png", pageNum)
    let outPath = (outDir as NSString).appendingPathComponent(fileName)

    if !fm.fileExists(atPath: outPath) {
        let rep = NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: w,
            pixelsHigh: h,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        )
        if let rep = rep {
            NSGraphicsContext.saveGraphicsState()
            if let ctx = NSGraphicsContext(bitmapImageRep: rep) {
                NSGraphicsContext.current = ctx
                ctx.cgContext.setFillColor(NSColor.white.cgColor)
                ctx.cgContext.fill(CGRect(x: 0, y: 0, width: w, height: h))
                ctx.cgContext.scaleBy(x: scale, y: scale)
                page.draw(with: .mediaBox, to: ctx.cgContext)
            }
            NSGraphicsContext.restoreGraphicsState()
            if let data = rep.representation(using: .png, properties: [:]) {
                try? data.write(to: URL(fileURLWithPath: outPath))
            }
        }
    }

    existingPages[pageNum] = [
        "page": pageNum,
        "file": fileName,
        "w": Int(ceil(bounds.width)),
        "h": Int(ceil(bounds.height))
    ]
}

let mergedPages = existingPages.keys.sorted().compactMap { existingPages[$0] }
let result: [String: Any] = [
    "v": 3,
    "total": total,
    "rendered": mergedPages.count,
    "pages": mergedPages,
    "texts": texts ?? []
]

let json = try JSONSerialization.data(withJSONObject: result, options: [])
try? json.write(to: URL(fileURLWithPath: metaPath))
print(String(data: json, encoding: .utf8) ?? "{}")
