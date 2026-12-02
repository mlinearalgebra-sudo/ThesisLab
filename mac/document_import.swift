import Foundation
import PDFKit
import ImageIO
import Vision
import zlib

struct ImportError: Error {
    let message: String
    init(_ message: String) { self.message = message }
}

struct Line {
    let text: String
    let box: CGRect
    var breakBefore = false
    var backgroundInk = false
    var diagonal = false
}

let maxTextBytes = 1024 * 1024
let rasterEdge = 2600
let tileOverlap = 200
let ocrWarning = "请对照原件检查 OCR 数字、符号、单位和图表标签；曲线含义与表格对齐需人工判断。"

func recognize(_ image: CGImage) throws -> [VNRecognizedTextObservation] {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    let supported = try request.supportedRecognitionLanguages()
    request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"].filter(supported.contains)
    try VNImageRequestHandler(cgImage: image).perform([request])
    return request.results ?? []
}

// ImageIO may identify the same HEIF container as HEIC (and vice versa).
let heifTypes: Set<String> = ["public.heic", "public.heif", "public.heics", "public.heifs",
                             "public.heic-sequence", "public.heif-sequence"]
let imageTypes: [String: Set<String>] = [
    "png": ["public.png"], "jpg": ["public.jpeg"], "jpeg": ["public.jpeg"],
    "webp": ["org.webmproject.webp", "public.webp"], "gif": ["com.compuserve.gif"],
    "tif": ["public.tiff"], "tiff": ["public.tiff"],
    "heic": heifTypes, "heif": heifTypes
]

// ImageIO can return a partially decoded thumbnail with statusComplete after
// an interrupted upload from disk. Check the outer container before decoding.
func completeContainer(_ data: Data, uti: String) -> Bool {
    switch uti {
    case "public.png":
        // ImageIO can tolerate a missing chunk or a bad checksum in the IDAT stream.
        return data.withUnsafeBytes { raw in
            let bytes = raw.bindMemory(to: UInt8.self)
            var offset = 8
            while data.count - offset >= 12 {
                let length = bytes[offset..<offset+4].reduce(0) { ($0 << 8) | Int($1) }
                guard length <= data.count - offset - 12 else { return false }
                let check = offset + length + 8
                let expected = bytes[check..<check+4].reduce(UInt(0)) { ($0 << 8) | UInt($1) }
                guard crc32(0, bytes.baseAddress! + offset + 4, UInt32(length + 4)) == expected else { return false }
                if bytes[offset+4..<offset+8].elementsEqual("IEND".utf8) { return length == 0 }
                offset = check + 4
            }
            return false
        }
    case "com.compuserve.gif":
        return data.last == 0x3b
    case "public.jpeg":
        // An embedded EXIF thumbnail can have its own end marker before the main scan.
        guard let scan = data.range(of: Data([0xff, 0xda]), options: .backwards) else { return false }
        return data[scan.upperBound...].range(of: Data([0xff, 0xd9])) != nil
    case "org.webmproject.webp", "public.webp":
        guard data.count >= 12 else { return false }
        let bytes = data[4..<8].reversed().reduce(UInt64(0)) { ($0 << 8) | UInt64($1) }
        return bytes + 8 <= data.count
    default:
        if uti.hasPrefix("public.hei") {
            var offset = 0
            while offset < data.count {
                guard data.count - offset >= 8 else { return false }
                var size = data[offset..<offset+4].reduce(UInt64(0)) { ($0 << 8) | UInt64($1) }
                if size == 0 { return true } // Box extends to EOF.
                if size == 1 {
                    guard data.count - offset >= 16 else { return false }
                    size = data[offset+8..<offset+16].reduce(UInt64(0)) { ($0 << 8) | UInt64($1) }
                    guard size >= 16 else { return false }
                }
                guard size >= 8, size <= data.count - offset else { return false }
                offset += Int(size)
            }
        }
        return true
    }
}

func thumbnail(_ source: CGImageSource, edge: Int) throws -> CGImage {
    let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: edge,
        kCGImageSourceShouldCacheImmediately: true]
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
          CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete else { throw ImportError("图片无法完整解码。") }
    return image
}

// Browsers without TIFF/HEIF decoders can display this oriented first-frame JPEG.
// Bound the encoded preview independently of the UTF-8 text budget.
func previewJPEG(_ source: CGImageSource, image: CGImage) throws -> String {
    let edge = max(image.width, image.height)
    var frame = edge > 65500 ? try thumbnail(source, edge: 65500) : image
    while true {
        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil)
        else { throw ImportError("无法生成图片预览。") }
        CGImageDestinationAddImage(dest, frame, [kCGImageDestinationLossyCompressionQuality: 0.84] as CFDictionary)
        guard CGImageDestinationFinalize(dest) else { throw ImportError("无法生成图片预览。") }
        if data.length <= 1024 * 1024 { return data.base64EncodedString() }
        frame = try thumbnail(source, edge: max(frame.width, frame.height) * 2 / 3)
    }
}

func comparableText(_ s: String) -> String {
    s.folding(options: [.widthInsensitive, .caseInsensitive], locale: nil)
        .filter { !$0.isWhitespace }
}

// A cut through the middle of glyphs can change *every* recognized character.
// Trust the complete view only if its box actually straddles the other tile's
// cut and includes the visible ink at that edge, in the same column.
func clipped(_ fragment: CGRect, by cut: CGFloat, full: CGRect) -> Bool {
    let area = fragment.intersection(full)
    return full.minY < cut && full.maxY > cut &&
        min(abs(fragment.minY - cut), abs(fragment.maxY - cut)) < 8 &&
        area.width * area.height >= fragment.width * fragment.height * 0.65
}

func matchingLine(_ previous: Line, _ current: Line, top: Int) -> Bool {
    let a = previous.box, b = current.box, overlap = a.intersection(b)
    guard !overlap.isNull, overlap.height > 0.28 * min(a.height, b.height),
          overlap.width > 0.55 * min(a.width, b.width) else { return false }
    if clipped(a, by: CGFloat(top + tileOverlap), full: b) || clipped(b, by: CGFloat(top), full: a) { return true }
    let left = comparableText(previous.text), right = comparableText(current.text)
    return !left.isEmpty && !right.isEmpty && (left.contains(right) || right.contains(left))
}

private func matches(_ text: String, _ pattern: String) -> Bool {
    text.range(of: pattern, options: .regularExpression) != nil
}

private func tableLine(_ text: String) -> Bool {
    text.contains("\t") || matches(text, #"^[\[［]Table_|\d[%％]|\d\s+[-+\d]|\d\s{2,}\S"#) && text.count < 75
}

// Coordinates for layout are always top-origin and have the same units on both axes.
func imageParagraphs(_ lines: [Line]) -> String {
    var rows = [[Line]]()
    for line in lines.sorted(by: { $0.box.midY < $1.box.midY }) {
        if let first = rows.last?.first,
           line.box.midY - first.box.midY <= 0.5 * min(first.box.height, line.box.height) {
            rows[rows.count - 1].append(line)
        } else { rows.append([line]) }
    }
    rows = rows.map { $0.sorted { $0.box.minX < $1.box.minX } }

    func layout(_ column: [Line]) -> String {
        var result = "", previous: Line?
        // Short section labels are common even when a PDF uses its body font for headings.
        func heading(_ text: String) -> Bool {
            matches(text, #"^(?:投资(?:要点|建议|摘要)|风险(?:因素|提示)|核心(?:结论|观点)|研究结论|盈利预测|目\s*录|摘要)[：:]?$"#) ||
                matches(text, #"^[A-Z][A-Z ]{3,35}$"#)
        }
        let marker = #"^(?:[一二三四五六七八九十]+、|[（(][一二三四五六七八九十0-9]+[）)]|\d+[、.]([^\d]|$)|[QqAa]\d*\s*[:：]|[问答]\s*[:：]|[•·*–—#-])"#
        func structured(_ s: String) -> Bool { tableLine(s) || matches(s, marker) }
        for line in column {
            let s = line.text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !s.isEmpty else { previous = nil; continue }
            var separator = result.isEmpty ? "" : "\n\n"
            if let p = previous {
                let a = p.box, b = line.box, height = min(a.height, b.height)
                let close = height > 0 && b.minY - a.maxY < 0.85 * height && !line.breakBefore
                if close && structured(p.text) && structured(s) { separator = "\n" }
                else if close && !structured(p.text) && !structured(s) &&
                    max(a.height, b.height) < 1.32 * height && abs(a.minX - b.minX) < 0.7 * height &&
                    !heading(p.text) && !heading(s) && !matches(p.text, #"[。！？；…!?.：:][”’」』）)"']*$"#) &&
                    (a.width >= 5.5 * height || matches(p.text, #"(?:的|于|[a-z]-)$"#)) {
                    if matches(p.text, #"[A-Za-z][-\u00ad]$"#) && matches(s, #"^[a-z]"#) {
                        result.removeLast()
                        separator = ""
                    } else {
                        let cjk = #"[\p{Han}\p{Hiragana}\p{Katakana}，。、：；（）《》「」]"#
                        separator = matches(p.text, cjk + "$") || matches(s, "^" + cjk) ? "" : " "
                    }
                }
            }
            result += separator + s
            previous = line
        }
        return result
    }

    // A sustained gutter defines a column band. Spanning lines end the band.
    // Numeric cells keep their row order, including repeated labels.
    var blocks = [String](), single = [Line](), index = 0
    func flush() {
        if !single.isEmpty { blocks.append(layout(single)); single.removeAll() }
    }
    while index < rows.count {
        let row = rows[index]
        // Vision may identify each numeric cell separately. Preserve row boundaries
        // and use tabs between cells, including on successive rows.
        if row.count > 1 && row.contains(where: { tableLine($0.text) || matches($0.text, #"^[-+\d,.%％]+$"#) }) {
            let box = row.reduce(CGRect.null) { $0.union($1.box) }
            single.append(Line(text: row.map(\.text).joined(separator: "\t"), box: box))
            index += 1
            continue
        }

        // Column baselines can be staggered. Look for a nearby line on the
        // opposite side, then require at least two lines in each column.
        var anchors = row
        if row.count == 1 && index + 1 < rows.count {
            let next = rows[index + 1][0]
            if abs(row[0].box.midY - next.box.midY) < 1.6 * row[0].box.height {
                anchors = [row[0], next].sorted { $0.box.minX < $1.box.minX }
            }
        }
        guard anchors.count == 2, anchors[1].box.minX - anchors[0].box.maxX >= anchors[0].box.height else {
            if row.count == 1 { single += row }
            else { flush(); blocks.append(row.map(\.text).joined(separator: "\n")) }
            index += 1
            continue
        }
        let gutter = anchors[1].box.minX - 0.5 * anchors[0].box.height
        var end = index, left = [Line](), right = [Line]()
        while end < rows.count && rows[end].count <= 2 {
            let next = rows[end]
            if end > index && next[0].box.minY - rows[end-1][0].box.maxY > 1.5 * next[0].box.height { break }
            if next.contains(where: { tableLine($0.text) || ($0.box.minX < gutter && $0.box.maxX > gutter) }) { break }
            let l = next.filter { $0.box.maxX <= gutter }, r = next.filter { $0.box.minX >= gutter }
            if l.count > 1 || r.count > 1 { break }
            left += l; right += r
            end += 1
        }
        if left.count >= 2 && right.count >= 2 {
            flush()
            blocks.append(contentsOf: [layout(left), layout(right)])
            index = end
        } else {
            if row.count == 1 { single += row }
            else { flush(); blocks.append(row.map(\.text).joined(separator: "\n")) }
            index += 1
        }
    }
    flush()
    return blocks.joined(separator: "\n\n")
}

func imageText(_ url: URL, _ format: String) throws -> [String: Any] {
    let bytes = try Data(contentsOf: url, options: .mappedIfSafe)
    guard let source = CGImageSourceCreateWithData(bytes as CFData, nil),
          let uti = CGImageSourceGetType(source) as String?, imageTypes[format]?.contains(uti) == true,
          completeContainer(bytes, uti: uti),
          let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let w = properties[kCGImagePropertyPixelWidth] as? Int,
          let h = properties[kCGImagePropertyPixelHeight] as? Int, w > 0, h > 0
    else { throw ImportError("图片格式或内容无效。") }
    guard w <= 50_000_000 / h else { throw ImportError("图片超过 5000 万像素，请裁切或分段上传。") }
    let rotated = (5...8).contains(properties[kCGImagePropertyOrientation] as? Int ?? 1)
    let (width, height) = rotated ? (h, w) : (w, h)
    let scale = min(1.0, Double(rasterEdge) / Double(width))
    let image = try thumbnail(source, edge: max(1, Int((Double(max(w, h)) * scale).rounded())))
    let tileHeight = height > 2800 ? min(2200, image.height) : image.height
    var lines = [Line](), previousTail = [Int](), size = 0, slices = 0, top = 0
    while top < image.height {
        let end = min(image.height, top + tileHeight)
        try autoreleasepool {
            let rect = CGRect(x: 0, y: top, width: image.width, height: end - top)
            guard let tile = image.cropping(to: rect) else { throw ImportError("图片切片失败，请分段上传。") }
            var nextTail = [Int]()
            for observation in try recognize(tile) {
                guard let text = observation.topCandidates(1).first?.string, !text.isEmpty else { continue }
                let box = observation.boundingBox
                // CGImage crops from the top. Vision reports bottom-origin normalized boxes.
                let global = CGRect(x: box.minX * rect.width, y: rect.minY + (1 - box.maxY) * rect.height,
                                    width: box.width * rect.width, height: box.height * rect.height)
                let line = Line(text: text, box: global)
                let index: Int
                if global.minY < CGFloat(top + tileOverlap),
                   let slot = previousTail.firstIndex(where: { matchingLine(lines[$0], line, top: top) }) {
                    index = previousTail.remove(at: slot)
                    let old = lines[index]
                    if clipped(old.box, by: CGFloat(top + tileOverlap), full: global) ||
                        (!clipped(global, by: CGFloat(top), full: old.box) && text.count > old.text.count) {
                        size += text.utf8.count - lines[index].text.utf8.count
                        lines[index] = line
                    }
                } else {
                    index = lines.count
                    size += text.utf8.count + (lines.isEmpty ? 0 : 1)
                    lines.append(line)
                }
                if global.maxY > CGFloat(end - tileOverlap) { nextTail.append(index) }
                guard size <= maxTextBytes else { throw ImportError("提取正文超过 1 MiB，请拆分后重试。") }
            }
            previousTail = nextTail
        }
        slices += 1
        if end == image.height { break }
        top = end - tileOverlap
    }
    let text = imageParagraphs(lines)
    guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
        throw ImportError("图片实际尺寸为 \(width)×\(height)，未识别到文字。聊天软件可能压缩了图片，请保存并上传或粘贴原图。")
    }
    let characters = text.filter { !$0.isNewline }.count
    var result: [String: Any] = ["text": text, "width": width, "height": height, "slices": slices, "characters": characters,
        "detail": "图片首帧 \(width)×\(height)，共 \(slices) 片，本机 OCR 识别 \(characters) 字。\(ocrWarning)"]
    if ["heif", "heic", "tif", "tiff"].contains(format) || CGImageSourceGetCount(source) > 1 {
        result["previewJPEG"] = try previewJPEG(source, image: image)
    }
    return result
}

// A mixed page can have selectable captions above an entire scanned body.
// Inspect paint operators, including inline images and external forms. Pure
// font pages keep PDFKit's text and need no rasterization or Vision call.
func mayPaintImages(_ page: CGPDFPage) -> Bool {
    guard let table = CGPDFOperatorTableCreate() else { return true }
    let mark: CGPDFOperatorCallback = { _, info in
        info?.assumingMemoryBound(to: Bool.self).pointee = true
    }
    for op in ["Do", "BI", "EI"] { CGPDFOperatorTableSetCallback(table, op, mark) }
    var found = false
    let scanned = withUnsafeMutablePointer(to: &found) { flag in
        let content = CGPDFContentStreamCreateWithPage(page)
        let scanner = CGPDFScannerCreate(content, table, flag)
        return CGPDFScannerScan(scanner)
    }
    return found || !scanned
}

// PDFKit exposes axis-aligned selection bounds. Associate isolated native glyphs with
// the baseline of an actual PDF text show at that location. If the content stream does
// not establish a baseline (e.g. inside an external form), preserve the glyph.
private struct TextBaselines {
    var transform = CGAffineTransform.identity
    var stack = [CGAffineTransform]()
    var lineMatrix: CGAffineTransform? = .identity
    var atLineOrigin = false
    var anchors = [(point: CGPoint, diagonal: Bool)]()

    static func matrix(_ scanner: CGPDFScannerRef) -> CGAffineTransform? {
        var v = Array(repeating: CGFloat.zero, count: 6)
        for i in v.indices.reversed() {
            guard CGPDFScannerPopNumber(scanner, &v[i]) else { return nil }
        }
        return CGAffineTransform(a: v[0], b: v[1], c: v[2], d: v[3], tx: v[4], ty: v[5])
    }

    init(_ page: CGPDFPage) {
        guard let table = CGPDFOperatorTableCreate() else { return }
        typealias State = UnsafeMutablePointer<TextBaselines>
        func on(_ op: String, _ callback: CGPDFOperatorCallback) {
            CGPDFOperatorTableSetCallback(table, op, callback)
        }
        on("q") { _, info in
            let s: State = info!.assumingMemoryBound(to: TextBaselines.self)
            s.pointee.stack.append(s.pointee.transform)
        }
        on("Q") { _, info in
            let s: State = info!.assumingMemoryBound(to: TextBaselines.self)
            s.pointee.transform = s.pointee.stack.popLast() ?? .identity
        }
        on("cm") { scanner, info in
            let s: State = info!.assumingMemoryBound(to: TextBaselines.self)
            if let m = TextBaselines.matrix(scanner) { s.pointee.transform = m.concatenating(s.pointee.transform) }
        }
        on("BT") { _, info in
            let s: State = info!.assumingMemoryBound(to: TextBaselines.self)
            s.pointee.lineMatrix = .identity
            s.pointee.atLineOrigin = true
        }
        on("Tm") { scanner, info in
            let s: State = info!.assumingMemoryBound(to: TextBaselines.self)
            s.pointee.lineMatrix = TextBaselines.matrix(scanner)
            s.pointee.atLineOrigin = s.pointee.lineMatrix != nil
        }
        for op in ["Td", "TD"] {
            on(op) { scanner, info in
                let s: State = info!.assumingMemoryBound(to: TextBaselines.self)
                var x: CGFloat = 0, y: CGFloat = 0
                if CGPDFScannerPopNumber(scanner, &y), CGPDFScannerPopNumber(scanner, &x) {
                    s.pointee.lineMatrix = s.pointee.lineMatrix?.translatedBy(x: x, y: y)
                    s.pointee.atLineOrigin = true
                }
            }
        }
        for op in ["T*", "'", "\""] {
            on(op) { _, info in
                let s: State = info!.assumingMemoryBound(to: TextBaselines.self)
                s.pointee.lineMatrix = nil
                s.pointee.atLineOrigin = false
            }
        }
        for op in ["TJ", "Tj"] {
            on(op) { _, info in
                let s: State = info!.assumingMemoryBound(to: TextBaselines.self)
                guard s.pointee.atLineOrigin, let line = s.pointee.lineMatrix else { return }
                let m = line.concatenating(s.pointee.transform)
                let ax = abs(m.a), ay = abs(m.b)
                // Rotation by a multiple of 90° preserves diagonal vs axis-aligned.
                let diagonal = min(ax,ay) > 0.16 * max(ax,ay)
                s.pointee.anchors.append((CGPoint(x: m.tx, y: m.ty), diagonal))
                s.pointee.atLineOrigin = false
            }
        }
        let stream = CGPDFContentStreamCreateWithPage(page)
        let scanned = withUnsafeMutablePointer(to: &self) { CGPDFScannerScan(CGPDFScannerCreate(stream, table, $0)) }
        if !scanned { anchors.removeAll() }
    }

    func diagonal(in box: CGRect) -> Bool {
        var found = false
        for anchor in anchors where box.contains(anchor.point) {
            if !anchor.diagonal { return false }
            found = true
        }
        return found
    }
}

// Keep original native line strings, including exact numbers. Only insert
// visible OCR words outside those native lines (Vision can join adjacent runs).
// Vision can report an axis-aligned rectangle for a single rotated glyph. Measure
// horizontal AND vertical stroke families in the cropped scan. If their orientations
// disagree, or horizontal strokes dominate, retain the glyph.
private func diagonalInk(_ image: CGImage, in box: CGRect) -> Bool {
    let w = CGFloat(image.width), h = CGFloat(image.height)
    let pixels = CGRect(x: box.minX*w, y: (1-box.maxY)*h, width: box.width*w, height: box.height*h).integral
    guard pixels.width >= 12, pixels.height >= 12, let crop = image.cropping(to: pixels) else { return false }
    let scale = min(1, 96 / max(pixels.width,pixels.height))
    let width = Int(pixels.width*scale), height = Int(pixels.height*scale)
    guard width >= 12, height >= 12 else { return false }
    var gray = [UInt8](repeating: 0, count: width*height)
    return gray.withUnsafeMutableBufferPointer { buffer in
        guard let ctx = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8,
                bytesPerRow: width, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
        else { return false }
        ctx.draw(crop, in: CGRect(x: 0, y: 0, width: width, height: height))
        var histogram = [CGFloat](repeating: 0, count: 36)
        for y in 1..<height-1 {
            for x in 1..<width-1 {
                let i = y*width+x
                func pixel(_ dx: Int, _ dy: Int) -> Int { Int(buffer[i+dy*width+dx]) }
                let gx = pixel(1,-1)+2*pixel(1,0)+pixel(1,1)-pixel(-1,-1)-2*pixel(-1,0)-pixel(-1,1)
                let gy = pixel(-1,1)+2*pixel(0,1)+pixel(1,1)-pixel(-1,-1)-2*pixel(0,-1)-pixel(1,-1)
                let weight = hypot(CGFloat(gx),CGFloat(gy))
                if weight >= 50 {
                    let bin = Int((atan2(CGFloat(gy),CGFloat(gx)) * 36 / .pi).rounded())
                    histogram[(bin+36)%36] += weight
                }
            }
        }
        func band(_ bin: Int) -> CGFloat {
            (-1...1).reduce(0) { $0+histogram[(bin+$1+36)%36] }
        }
        let total = histogram.reduce(0,+)
        guard total > 0 else { return false }
        for shift in [-6,-5,-4,-3,3,4,5,6] {
            let a = band(shift), b = band(18+shift)
            if min(a,b) > 0.09*total && a+b > 0.48*total &&
                a > 1.5*band(0) && b > 1.5*band(18) { return true }
        }
        return false
    }
}

func supplementalLines(_ observations: [VNRecognizedTextObservation], native: [Line], image: CGImage) -> [Line] {
    var lines = [Line]()
    for observation in observations {
        guard let candidate = observation.topCandidates(1).first else { continue }
        let box = observation.boundingBox
        let nearby = native.filter { $0.box.intersects(box) }
        func covered(_ rect: CGRect) -> Bool {
            nearby.contains { line in
                let overlap = line.box.intersection(rect)
                return !overlap.isNull && overlap.width * overlap.height > rect.width * rect.height * 0.5
            }
        }
        func supplement(_ text: String, _ rect: CGRect) -> Line {
            let angled = tilted(observation)
            let diagonal = matches(text, #"^\p{Han}$"#) && (angled || diagonalInk(image, in: rect))
            return Line(text: text, box: rect, backgroundInk: angled, diagonal: diagonal)
        }
        if nearby.isEmpty {
            lines.append(supplement(candidate.string,box))
        } else if !nearby.contains(where: { $0.box.contains(box) }) {
            var extra = ""
            var extraBox = CGRect.null
            let string = candidate.string
            // Vision's accurate recognizer often returns the same word box
            // for adjacent characters. Keep their original punctuation and spacing.
            string.enumerateSubstrings(in: string.startIndex..., options: .byComposedCharacterSequences) { part, range, _, _ in
                guard let part else { return }
                if part.allSatisfy(\.isWhitespace) {
                    extra.append(part)
                    return
                }
                guard let bounds = try? candidate.boundingBox(for: range)?.boundingBox, !covered(bounds) else { return }
                extra.append(part)
                extraBox = extraBox.union(bounds)
            }
            extra = extra.trimmingCharacters(in: .whitespacesAndNewlines)
            if !extra.isEmpty { lines.append(supplement(extra,extraBox)) }
        }
    }
    return lines
}

private func tilted(_ observation: VNRecognizedTextObservation) -> Bool {
    let left = observation.topLeft, right = observation.topRight
    let dx = abs(right.x - left.x), dy = abs(right.y - left.y)
    return min(dx,dy) > 0.18 * max(dx,dy)
}

struct PageLayout {
    let lines: [Line] // Normalized PDF coordinates, including Vision supplements.
    let width: CGFloat
    let height: CGFloat
    let mode: String

    func marginKey(_ line: Line) -> String? {
        let b = line.box
        guard lines.count >= 3, b.midY < 0.055 || b.midY > 0.945 else { return nil }
        let value = line.text.trimmingCharacters(in: .whitespaces)
        // Only explicit folios can contain digits. Preserve table headings next to data.
        let folio = matches(value, #"^(?:第\s*\d+\s*页|[Pp]age\s+\d+)$"#)
        guard folio || (!matches(value, #"[\d%％+−。！？；-]"#) && value.count >= 3) else { return nil }
        let separated = !lines.contains { other in
            other.box != b && abs(other.box.midY - b.midY) < max(2 * b.height, 0.035)
        }
        guard separated else { return nil }
        return "\(Int((b.midY*50).rounded()))/\(Int((b.midX*20).rounded()))/" + (folio ? "#folio" : value)
    }

    func watermarkKey(_ line: Line, bodyHeight: CGFloat) -> String? {
        let b = line.box
        guard line.diagonal, bodyHeight > 0, matches(line.text, #"^\p{Han}$"#),
              !matches(line.text, #"^[〇零一二两三四五六七八九十百千万亿兆元角分股手吨克升米斤倍成年月日季点张套桶磅亩瓦焦度秒时人辆户件笔台箱级期周天岁个美港欧圆厘毫基]$"#),
              b.midX > 0.12, b.midX < 0.92, b.midY > 0.08, b.midY < 0.92,
              b.height > 1.45 * bodyHeight || line.backgroundInk else { return nil }
        // Preserve column-aligned labels, marginal units and short table cells.
        let near = lines.filter { $0.box != b && abs($0.box.midY-b.midY) < max(0.16, 4*b.height) }
        guard near.contains(where: { $0.text.count >= 5 }),
              !near.contains(where: { abs($0.box.minX-b.minX) < bodyHeight ||
                  (abs($0.box.midY-b.midY) < bodyHeight && matches($0.text, #"[\d%％]"#)) }) else { return nil }
        return "\(line.text)/\(Int((b.midX*30).rounded()))/\(Int((b.midY*30).rounded()))"
    }

    var bodyHeight: CGFloat {
        let heights = lines.filter { $0.text.count >= 5 }.map { $0.box.height }.sorted()
        return heights.isEmpty ? 0 : heights[heights.count/2]
    }

    func paragraphs(removing margins: Set<String>, watermarks: Set<String>) -> String {
        let scale = bodyHeight
        return imageParagraphs(lines.compactMap { line in
            if let key = marginKey(line), margins.contains(key) { return nil }
            if let key = watermarkKey(line, bodyHeight: scale),
               line.backgroundInk || watermarks.contains(key) { return nil }
            let b = line.box
            return Line(text: line.text, box: CGRect(x: b.minX * width, y: (1-b.maxY) * height,
                width: b.width * width, height: b.height * height), breakBefore: line.breakBefore)
        })
    }
}

func readPage(_ page: PDFPage) throws -> PageLayout {
    guard let ref = page.pageRef else { throw ImportError("PDF 页面无法读取。") }
    let original = (page.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    guard original.utf8.count <= maxTextBytes else { throw ImportError("提取正文超过 1 MiB，请拆分后重试。") }
    let bounds = ref.getBoxRect(.cropBox)
    let rotated = Int(ref.rotationAngle) % 180 != 0
    let width = rotated ? bounds.height : bounds.width
    let height = rotated ? bounds.width : bounds.height
    guard width.isFinite, height.isFinite, width > 0, height > 0, min(width, height) >= 0.1
    else { throw ImportError("PDF 页面尺寸无效。") }
    let scale = min(3.5, CGFloat(rasterEdge) / max(width, height))
    let w = max(1, Int(ceil(width * scale))), h = max(1, Int(ceil(height * scale)))
    let canvas = CGRect(x: 0, y: 0, width: w, height: h)
    // Core Graphics may center a small PDF at 1:1 inside a larger destination.
    // Orient at page size first, then explicitly scale both text boxes and ink.
    let oriented = CGRect(x: 0, y: 0, width: width, height: height)
    let transform = ref.getDrawingTransform(.cropBox, rect: oriented, rotate: 0, preserveAspectRatio: true)
        .concatenating(CGAffineTransform(scaleX: canvas.width / width, y: canvas.height / height))
    let normalize = CGAffineTransform(scaleX: 1 / canvas.width, y: 1 / canvas.height)
    let source = (page.string ?? "") as NSString
    var lastEnd = 0
    let selections = page.selection(for: NSRange(location: 0, length: page.numberOfCharacters))?.selectionsByLine() ?? []
    var baselines: TextBaselines?
    let native = selections.compactMap { selection -> Line? in
        guard let text = selection.string?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
        let range = selection.range(at: 0, on: page)
        var blank = false
        if range.location >= lastEnd && NSMaxRange(range) <= source.length {
            let between = source.substring(with: NSRange(location: lastEnd, length: range.location - lastEnd))
            blank = matches(between, #"\n[ \t\r]*\n"#)
            lastEnd = NSMaxRange(range)
        }
        let box = selection.bounds(for: page)
        var diagonal = false
        if matches(text, #"^\p{Han}$"#) {
            if baselines == nil { baselines = TextBaselines(ref) }
            diagonal = baselines?.diagonal(in: box) == true
        }
        var pale = false
        if diagonal, let attr = selection.attributedString, attr.length > 0,
           let color = attr.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? NSColor,
           let gray = color.usingColorSpace(.deviceGray) {
            pale = gray.whiteComponent > 0.62 || gray.alphaComponent < 0.4
        }
        return Line(text: text, box: box.applying(transform).applying(normalize),
                    breakBefore: blank, backgroundInk: pale, diagonal: diagonal)
    }
    func layout(_ lines: [Line], _ mode: String) -> PageLayout {
        PageLayout(lines: lines, width: canvas.width, height: canvas.height, mode: mode)
    }
    if !native.isEmpty && !mayPaintImages(ref) { return layout(native, "文字层") }
    guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                              space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
    else { throw ImportError("无法生成 PDF 页面图像。") }
    ctx.setFillColor(gray: 1, alpha: 1)
    ctx.fill(canvas)
    ctx.concatenate(transform)
    ctx.drawPDFPage(ref)
    guard let image = ctx.makeImage() else { throw ImportError("无法生成 PDF 页面图像。") }
    let observations = try recognize(image)
    if original.isEmpty {
        let lines = supplementalLines(observations, native: [], image: image)
        return layout(lines, lines.isEmpty ? "无正文" : "OCR")
    }
    guard !native.isEmpty else { throw ImportError("无法定位 PDF 文字层，请分拆或转换页面后重试。") }
    // A background text layer may be covered by a scanned body. Do not use an oversized
    // isolated glyph as an OCR exclusion mask when Vision sees an intact line through it.
    let visible = observations.compactMap { observation -> Line? in
        guard let text = observation.topCandidates(1).first?.string else { return nil }
        return Line(text: text, box: observation.boundingBox)
    }
    let context = layout(native + visible, "")
    let bodyHeight = context.bodyHeight
    let foreground = native.filter { line in
        guard context.watermarkKey(line, bodyHeight: bodyHeight) != nil else { return true }
        if line.backgroundInk { return false }
        return !visible.contains { other in
            let b = line.box, v = other.box
            return v.intersects(b) && v.minX < b.minX && v.maxX > b.maxX &&
                other.text.count >= 5 && !other.text.contains(line.text) &&
                (line.backgroundInk || b.height > 1.45 * v.height)
        }
    }
    let extra = supplementalLines(observations, native: foreground, image: image)
    return layout(foreground + extra, extra.isEmpty ? "文字层" : "文字层＋OCR")
}

func pdfText(_ url: URL) throws -> [String: Any] {
    guard let doc = PDFDocument(url: url), !doc.isLocked else { throw ImportError("PDF 损坏或需要密码。") }
    guard (1...100).contains(doc.pageCount) else { throw ImportError("PDF 须为 1 至 100 页，请拆分后重试。") }
    var pages = [String](), modes = [String: [Int]](), size = 0, characters = 0
    var layouts = [PageLayout](), marginCounts = [String:Int](), watermarkCounts = [String:Int]()
    var rawBytes = 0
    for i in 0..<doc.pageCount {
        let layout = try autoreleasepool { () throws -> PageLayout in
            guard let page = doc.page(at: i) else { throw ImportError("PDF 页面无法读取。") }
            return try readPage(page)
        }
        rawBytes += layout.lines.reduce(0) { $0 + $1.text.utf8.count }
        guard rawBytes <= 2 * maxTextBytes else { throw ImportError("提取正文超过 1 MiB，请拆分后重试。") }
        layouts.append(layout)
        let scale = layout.bodyHeight
        for key in Set(layout.lines.compactMap(layout.marginKey)) { marginCounts[key, default: 0] += 1 }
        for key in Set(layout.lines.compactMap({ layout.watermarkKey($0, bodyHeight: scale) })) {
            watermarkCounts[key, default: 0] += 1
        }
    }
    let margins = Set(marginCounts.filter { $0.value >= 2 }.keys)
    let watermarks = Set(watermarkCounts.filter { $0.value >= 2 }.keys)
    for (i,layout) in layouts.enumerated() {
        let text = layout.paragraphs(removing: margins, watermarks: watermarks)
        let mode = text.isEmpty ? "无正文" : layout.mode
        modes[mode, default: []].append(i + 1)
        characters += text.filter { !$0.isWhitespace }.count
        let section = "【第 \(i + 1) 页】" + (text.isEmpty ? "" : "\n\n" + text)
        size += section.utf8.count + (i == 0 ? 0 : 2)
        guard size <= maxTextBytes else { throw ImportError("提取正文超过 1 MiB，请拆分后重试。") }
        pages.append(section)
    }
    guard (modes["无正文"] ?? []).count < pages.count else { throw ImportError("扫描 PDF 没有可用正文，请转为图片或核对原件。") }
    let detail = ["文字层", "OCR", "文字层＋OCR", "无正文"].compactMap { mode in
        modes[mode].map { mode + "页 " + $0.map(String.init).joined(separator: "、") }
    }.joined(separator: "；")
    let warning = modes["OCR"] != nil || modes["文字层＋OCR"] != nil
        ? ocrWarning : "图表含义和表格对齐需人工判断。"
    return ["text": pages.joined(separator: "\n\n"),
            "pages": doc.pageCount, "ocrPages": (modes["OCR"]?.count ?? 0) + (modes["文字层＋OCR"]?.count ?? 0),
            "characters": characters, "detail": "共 \(pages.count) 页（\(detail)）。多栏阅读顺序请对照原件。\(warning)"]
}

do {
    let url = URL(fileURLWithPath: CommandLine.arguments[2]), format = CommandLine.arguments[1]
    let result = try format == "pdf" ? pdfText(url) : imageText(url, format)
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result))
} catch {
    let message = (error as? ImportError)?.message ?? "本机 OCR 失败，请检查文件或将页面拆分后重试。"
    FileHandle.standardOutput.write(try JSONEncoder().encode(["error": message]))
}
