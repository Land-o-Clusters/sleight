import Foundation
import CoreGraphics
import ImageIO
import ScreenCaptureKit
import CryptoKit

// Clean-room window capture. No display/region fallback: selecting exactly one
// window also excludes separate hand, ring and character panels, even when those
// panels are shareable. The parent still owns app admission and own-host refusal.
struct DriverCaptureTarget {
    let window: DriverObject
    let id: UInt32
    let pid: Int
    let processStart: String
    let bounds: CGRect

    init(_ window: DriverObject) throws {
        guard let text = window["windowId"] as? String, let id = UInt32(text), id > 0,
              String(id) == text, let pid = driverInteger(window["pid"]), pid > 0,
              let start = window["processStart"] as? String, !start.isEmpty,
              window["identityVerified"] as? Bool == true,
              window["minimized"] as? Bool != true,
              let b = window["bounds"] as? DriverObject,
              let x = Self.number(b["x"]), let y = Self.number(b["y"]),
              let w = Self.number(b["width"]), let h = Self.number(b["height"]),
              w > 0, h > 0, w <= 16384, h <= 16384 else {
            throw DriverFault("CAPTURE_TARGET_INVALID", site: .captureCaptureTargetInvalid)
        }
        self.window = window; self.id = id; self.pid = pid; processStart = start
        bounds = CGRect(x: x, y: y, width: w, height: h)
    }
    static func number(_ value: Any?) -> Double? {
        guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), n.doubleValue.isFinite else { return nil }
        return n.doubleValue
    }
    var host: DriverCaptureTarget? {
        guard let host = window["dialogHost"] as? DriverObject else { return nil }
        var row = window
        row["dialogHost"] = nil
        row["windowId"] = host["windowId"]; row["bounds"] = host["bounds"]
        return try? DriverCaptureTarget(row)
    }
    func matches(_ other: DriverCaptureTarget) -> Bool {
        id == other.id && pid == other.pid && processStart == other.processStart && bounds == other.bounds &&
            host?.id == other.host?.id && host?.bounds == other.host?.bounds
    }
    var cacheKey: String { "\(id):\(pid):\(processStart)" }
}

struct DriverCapturedImage {
    let image: CGImage
    let target: DriverCaptureTarget
}

// Defaults follow turbo's browser screenshots (direct-browser/screenshot.mjs):
// JPEG at quality 0.8, about one pixel per point. Turbo caps the long edge at
// 1,000 px, but its reads also carry DOM text; a Glide image is the only text
// source for a textless document (compact-reads TEXTLESS_NOTE, readDocumentTree).
// The cap is the API's documented downscale limit for models before Opus 4.7
// and Sonnet 5 (1,568 px long edge, about 1,600 image tokens, so ~1.15 MP);
// newer models accept 2,576 px and map coordinates 1:1. Within it every model
// sees this frame unresized, so a point in the image is a point in this frame.
// PNG and Retina pixels stay available on request and are never capped.
struct DriverCaptureOptions {
    static let defaultFormat = "jpeg", defaultScale = "point"
    static let jpegQuality = 0.8, pointLongEdge = 1568.0, pointArea = 1_150_000.0
    let format: String
    let scale: String
    init(_ params: DriverObject) throws {
        guard params["format"] == nil || ["png", "jpeg"].contains(params["format"] as? String ?? ""),
              params["scale"] == nil || ["point", "pixel"].contains(params["scale"] as? String ?? "") else {
            throw DriverFault("INVALID_PARAMS", site: .captureInvalidParams)
        }
        format = params["format"] as? String ?? Self.defaultFormat
        scale = params["scale"] as? String ?? Self.defaultScale
    }
    // Point output size: one pixel per point, shrunk uniformly to the caps.
    // A shrunk frame rounds down so it never lands just over a cap.
    static func pointSize(_ bounds: CGRect) -> (Int, Int) {
        let factor = min(1, pointLongEdge / max(bounds.width, bounds.height),
                         (pointArea / (bounds.width * bounds.height)).squareRoot())
        let fit: (Double) -> Int = { max(1, Int(factor < 1 ? ($0 * factor).rounded(.down) : $0.rounded())) }
        return (fit(bounds.width), fit(bounds.height))
    }
}

protocol DriverCaptureBackend: AnyObject {
    // Preflight must be a query, never a request for a grant.
    func preflight() -> Bool
    func capture(_ target: DriverCaptureTarget, request: DriverRequest) throws -> DriverCapturedImage
    // The window's current native capture size without capturing, or nil when
    // the backend cannot tell (the input registrar then skips that guard).
    func currentPixelSize(_ target: DriverCaptureTarget, request: DriverRequest) throws -> (Int, Int)?
}

extension DriverCaptureBackend {
    func currentPixelSize(_ target: DriverCaptureTarget, request: DriverRequest) throws -> (Int, Int)? { nil }
}

// A callback that arrives after the request deadline cannot publish or mutate a
// later request. One slot belongs to one request, not to the persistent backend.
final class DriverCaptureSlot<Value> {
    private let lock = NSLock()
    private let ready = DispatchSemaphore(value: 0)
    private var value: Result<Value, Error>?
    private var closed = false
    func finish(_ result: Result<Value, Error>) {
        lock.lock()
        guard !closed && value == nil else { lock.unlock(); return }
        value = result; lock.unlock(); ready.signal()
    }
    func wait(_ request: DriverRequest) throws -> Value {
        try request.check()
        defer { lock.lock(); closed = true; value = nil; lock.unlock() }
        func check() throws -> Double {
            try request.check()
            guard request.focusBeliefActive, let end = request.walkDeadline else { return request.remaining }
            let left = end - ProcessInfo.processInfo.systemUptime
            guard left > 0 else { throw DriverFault("KEY_FOCUS_UNAVAILABLE", "KEY_FOCUS_UNAVAILABLE step=active-interval", site: .captureKeyFocusUnavailable) }
            return min(left, request.remaining)
        }
        while ready.wait(timeout: .now() + min(0.02, try check())) != .success {}
        let status = DispatchTimeoutResult.success
        lock.lock(); closed = true; let result = value; value = nil; lock.unlock()
        guard status == .success, let result = result else {
            throw DriverFault("DEADLINE_EXCEEDED", unhealthy: true, site: .captureDeadlineExceeded)
        }
        _ = try check()
        return try result.get()
    }
}

final class DriverWindowCaptureBackend: DriverCaptureBackend {
    private let lock = NSLock()
    private var windows: [String: SCWindow] = [:]
    func preflight() -> Bool { CGPreflightScreenCaptureAccess() }

    func currentPixelSize(_ target: DriverCaptureTarget, request: DriverRequest) throws -> (Int, Int)? {
        try pixelSize(target, request: request)
    }

    func pixelSize(_ target: DriverCaptureTarget, request: DriverRequest) throws -> (Int, Int) {
        guard #available(macOS 14.0, *) else { throw DriverFault("CAPTURE_UNSUPPORTED", site: .captureCaptureUnsupported) }
        let source = target.host ?? target
        let filter = SCContentFilter(desktopIndependentWindow: try find(source, request: request))
        let scale = Double(filter.pointPixelScale)
        guard scale.isFinite, scale >= 0.25, scale <= 4,
              abs(filter.contentRect.width - source.bounds.width) <= 1,
              abs(filter.contentRect.height - source.bounds.height) <= 1 else { throw DriverFault("CAPTURE_SCALE_INVALID", site: .captureCaptureScaleInvalid) }
        let size = (Int((target.bounds.width * scale).rounded()), Int((target.bounds.height * scale).rounded()))
        try DriverCaptureService.validatePixels(size.0, size.1)
        return size
    }

    @available(macOS 14.0, *)
    private func find(_ target: DriverCaptureTarget, request: DriverRequest) throws -> SCWindow {
        lock.lock(); let cached = windows[target.cacheKey]; lock.unlock()
        if let cached = cached, cached.frame == target.bounds { return cached }
        let slot = DriverCaptureSlot<SCWindow>()
        SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: false) { content, error in
            guard error == nil, let content = content else {
                slot.finish(.failure(DriverFault("CAPTURE_UNAVAILABLE", site: .captureCaptureUnavailable))); return
            }
            let matches = content.windows.filter {
                $0.windowID == target.id && Int($0.owningApplication?.processID ?? 0) == target.pid && $0.frame == target.bounds
            }
            guard matches.count == 1 else { slot.finish(.failure(DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=capture-window", site: .captureIdentityChanged))); return }
            slot.finish(.success(matches[0]))
        }
        let window = try slot.wait(request)
        lock.lock()
        if windows.count >= 16 { windows.removeAll() }
        windows[target.cacheKey] = window; lock.unlock()
        return window
    }

    func capture(_ target: DriverCaptureTarget, request: DriverRequest) throws -> DriverCapturedImage {
        try request.check()
        guard preflight() else { throw DriverFault("SCREEN_RECORDING_REQUIRED", site: .captureScreenRecordingRequired) }
        guard #available(macOS 14.0, *) else { throw DriverFault("CAPTURE_UNSUPPORTED", site: .captureCaptureUnsupported2) }
        let source = target.host ?? target
        let window = try find(source, request: request)
        try request.check()
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let scale = Double(filter.pointPixelScale)
        guard scale.isFinite, scale >= 0.25, scale <= 4,
              abs(filter.contentRect.width - source.bounds.width) <= 1,
              abs(filter.contentRect.height - source.bounds.height) <= 1 else {
            throw DriverFault("CAPTURE_GEOMETRY_CHANGED", site: .captureCaptureGeometryChanged)
        }
        let width = Int((source.bounds.width * scale).rounded())
        let height = Int((source.bounds.height * scale).rounded())
        try DriverCaptureService.validatePixels(width, height)
        let config = SCStreamConfiguration()
        config.width = width; config.height = height
        config.showsCursor = false
        config.ignoreShadowsSingleWindow = true
        config.captureResolution = .best
        config.shouldBeOpaque = true
        if #available(macOS 14.2, *) { config.includeChildWindows = false }
        if #available(macOS 15.0, *) { config.showMouseClicks = false }
        // A revoked grant must not fall through into an API that can prompt.
        guard preflight() else { throw DriverFault("SCREEN_RECORDING_REQUIRED", site: .captureScreenRecordingRequired2) }
        let slot = DriverCaptureSlot<CGImage>()
        SCScreenshotManager.captureImage(contentFilter: filter, configuration: config) { image, error in
            guard error == nil, let image = image else {
                slot.finish(.failure(DriverFault("CAPTURE_UNAVAILABLE", site: .captureCaptureUnavailable2))); return
            }
            slot.finish(.success(image))
        }
        do {
            let image = try slot.wait(request)
            let area = target.bounds.offsetBy(dx: -source.bounds.minX, dy: -source.bounds.minY)
            let pixels = CGRect(x: (area.minX * scale).rounded(), y: (area.minY * scale).rounded(),
                                width: (area.width * scale).rounded(), height: (area.height * scale).rounded())
            guard image.width == width, image.height == height,
                  let result = source.id == target.id ? image : image.cropping(to: pixels) else { throw DriverFault("CAPTURE_GEOMETRY_CHANGED", site: .captureCaptureGeometryChanged2) }
            return DriverCapturedImage(image: result, target: target)
        }
        catch {
            lock.lock(); windows.removeValue(forKey: source.cacheKey); lock.unlock()
            throw error
        }
    }
}

final class DriverCaptureService {
    let backend: DriverCaptureBackend
    init(backend: DriverCaptureBackend = DriverWindowCaptureBackend()) { self.backend = backend }

    static func validatePixels(_ width: Int, _ height: Int) throws {
        guard width > 0, height > 0, width <= 16384, height <= 16384,
              width <= 16_777_216 / height else { throw DriverFault("CAPTURE_SIZE_LIMIT", site: .captureCaptureSizeLimit) }
    }

    // Hash a fixed 48 point patch of an encoded image. Exact sRGB bytes: any
    // drift refuses. A lossy encoding hides small changes, so the input pixel
    // check hashes the capture's native pixels (the overload below) instead.
    static func regionHash(_ screenshot: DriverObject, bounds: CGRect, point: CGPoint) throws -> Data {
        guard let encoded = screenshot["data"] as? String, encoded.utf8.count <= 56 * 1024 * 1024,
              let bytes = Data(base64Encoded: encoded), bytes.count <= 40 * 1024 * 1024,
              let source = CGImageSourceCreateWithData(bytes as CFData, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { throw DriverFault("CAPTURE_ENCODING_FAILED", site: .captureCaptureEncodingFailed) }
        return try regionHash(image: image, bounds: bounds, point: point)
    }

    static func regionHash(image: CGImage, bounds: CGRect, point: CGPoint) throws -> Data {
        let width = image.width, height = image.height
        try validatePixels(width, height)
        guard bounds.width > 0, bounds.height > 0,
              point.x >= bounds.minX, point.x < bounds.maxX, point.y >= bounds.minY, point.y < bounds.maxY else { throw DriverFault("CAPTURE_TARGET_INVALID", site: .captureCaptureTargetInvalid2) }
        let sx = Double(width) / bounds.width, sy = Double(height) / bounds.height
        let rect = CGRect(x: floor(max(0, point.x - bounds.minX - 24) * sx),
                          y: floor(max(0, point.y - bounds.minY - 24) * sy),
                          width: 1, height: 1)
        let endX = ceil(min(bounds.width, point.x - bounds.minX + 24) * sx)
        let endY = ceil(min(bounds.height, point.y - bounds.minY + 24) * sy)
        let crop = CGRect(x: rect.minX, y: rect.minY, width: endX - rect.minX, height: endY - rect.minY)
        // Hash the image's own bytes for the patch rows: a colour conversion to
        // 8-bit sRGB can merge values a level or two apart. The pixel format is
        // hashed too, so differently stored images never compare equal.
        let x0 = max(0, Int(crop.minX)), y0 = max(0, Int(crop.minY))
        let x1 = min(width, Int(crop.maxX)), y1 = min(height, Int(crop.maxY))
        if image.bitsPerPixel % 8 == 0, x1 > x0, y1 > y0, let provider = image.dataProvider?.data,
           CFDataGetLength(provider) >= image.bytesPerRow * height {
            let bytesPerPixel = image.bitsPerPixel / 8, base = CFDataGetBytePtr(provider)!
            var hasher = SHA256()
            [UInt32(image.bitsPerPixel), image.bitmapInfo.rawValue, UInt32(image.alphaInfo.rawValue)].withUnsafeBytes { hasher.update(bufferPointer: $0) }
            for row in y0..<y1 {
                hasher.update(bufferPointer: UnsafeRawBufferPointer(start: base + row * image.bytesPerRow + x0 * bytesPerPixel,
                                                                    count: (x1 - x0) * bytesPerPixel))
            }
            return Data(hasher.finalize())
        }
        guard let patch = image.cropping(to: crop),
              let context = CGContext(data: nil, width: patch.width, height: patch.height, bitsPerComponent: 8,
                  bytesPerRow: patch.width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { throw DriverFault("CAPTURE_ENCODING_FAILED", site: .captureCaptureEncodingFailed2) }
        context.draw(patch, in: CGRect(x: 0, y: 0, width: patch.width, height: patch.height))
        guard let data = context.data else { throw DriverFault("CAPTURE_ENCODING_FAILED", site: .captureCaptureEncodingFailed3) }
        return Data(SHA256.hash(data: Data(bytes: data, count: context.bytesPerRow * context.height)))
    }

    // Private, numeric-only evidence that never returns pixels, hashes or provider
    // text. The GPW1 re-capture's cap uses repaintShape below instead.
    static func regionDifference(_ before: CGImage, _ after: CGImage, bounds: CGRect, point: CGPoint,
                                 toolbars: [CGRect] = [], webAreas: [CGRect] = []) throws -> DriverObject {
        try validatePixels(before.width, before.height)
        guard bounds.width > 0, bounds.height > 0, bounds.contains(point) else { return [:] }
        let sx = Double(before.width) / bounds.width, sy = Double(before.height) / bounds.height
        let x0 = max(0, Int(floor(max(0, point.x - bounds.minX - 24) * sx)))
        let y0 = max(0, Int(floor(max(0, point.y - bounds.minY - 24) * sy)))
        let x1 = min(before.width, Int(ceil(min(bounds.width, point.x - bounds.minX + 24) * sx)))
        let y1 = min(before.height, Int(ceil(min(bounds.height, point.y - bounds.minY + 24) * sy)))
        var result: DriverObject = ["regionWidth": x1 - x0, "regionHeight": y1 - y0, "formatEqual": 0,
            "changedPixels": -1, "maxByteDelta": -1, "minChangedX": -1, "minChangedY": -1,
            "maxChangedX": -1, "maxChangedY": -1, "nearestChangedPx": -1,
            "changedToolbarPixels": -1, "changedContentPixels": -1, "maxToolbarDelta": -1, "maxContentDelta": -1]
        guard before.width == after.width, before.height == after.height,
              before.bitsPerPixel == after.bitsPerPixel, before.bitmapInfo == after.bitmapInfo,
              before.alphaInfo == after.alphaInfo, before.bitsPerPixel > 0, before.bitsPerPixel <= 128,
              before.bitsPerPixel % 8 == 0, x1 > x0, y1 > y0,
              let a = before.dataProvider?.data, let b = after.dataProvider?.data,
              CFDataGetLength(a) >= before.bytesPerRow * before.height,
              CFDataGetLength(b) >= after.bytesPerRow * after.height else { return result }
        let aa = CFDataGetBytePtr(a)!, bb = CFDataGetBytePtr(b)!, bytes = before.bitsPerPixel / 8
        let px = floor((point.x - bounds.minX) * sx), py = floor((point.y - bounds.minY) * sy)
        var count = 0, delta = 0, minX = x1, minY = y1, maxX = -1, maxY = -1
        var nearest = Double.infinity
        var toolbarCount = 0, contentCount = 0, toolbarDelta = 0, contentDelta = 0
        for y in y0..<y1 {
            for x in x0..<x1 {
                var changed = false, pixelDelta = 0
                for channel in 0..<bytes {
                    let distance = abs(Int(aa[y * before.bytesPerRow + x * bytes + channel]) -
                                       Int(bb[y * after.bytesPerRow + x * bytes + channel]))
                    delta = max(delta, distance); changed = changed || distance != 0
                    pixelDelta = max(pixelDelta, distance)
                }
                if changed {
                    // A partial native pixel at either boundary is content.
                    let pixel = CGRect(x: bounds.minX + Double(x) / sx, y: bounds.minY + Double(y) / sy,
                        width: 1 / sx, height: 1 / sy)
                    let chrome = toolbars.contains { $0.contains(pixel) } && !webAreas.contains { $0.intersects(pixel) }
                    if chrome { toolbarCount += 1; toolbarDelta = max(toolbarDelta, pixelDelta) }
                    else { contentCount += 1; contentDelta = max(contentDelta, pixelDelta) }
                    count += 1; minX = min(minX, x); minY = min(minY, y); maxX = max(maxX, x); maxY = max(maxY, y)
                    nearest = min(nearest, hypot(Double(x) - px, Double(y) - py))
                }
            }
        }
        result.merge(["formatEqual": 1, "changedPixels": count, "maxByteDelta": delta,
            "minChangedX": count > 0 ? minX - x0 : -1, "minChangedY": count > 0 ? minY - y0 : -1,
            "maxChangedX": count > 0 ? maxX - x0 : -1, "maxChangedY": count > 0 ? maxY - y0 : -1,
            "nearestChangedPx": nearest.isFinite ? nearest : -1,
            "changedToolbarPixels": toolbarCount, "changedContentPixels": contentCount,
            "maxToolbarDelta": toolbarDelta, "maxContentDelta": contentDelta]) { _, new in new }
        return result
    }

    static func fields(_ captured: DriverCapturedImage, request: DriverRequest) throws -> DriverObject {
        try request.check()
        let options = try DriverCaptureOptions(request.params)
        var image = captured.image
        let bounds = captured.target.bounds
        try validatePixels(image.width, image.height)
        let sourceX = Double(image.width) / bounds.width, sourceY = Double(image.height) / bounds.height
        guard sourceX >= 0.25, sourceX <= 4, sourceY >= 0.25, sourceY <= 4,
              abs(sourceX - sourceY) <= max(0.03 * max(sourceX, sourceY), 1 / min(bounds.width, bounds.height)) else {
            throw DriverFault("CAPTURE_SCALE_INVALID", site: .captureCaptureScaleInvalid2)
        }
        // Capture still asks ScreenCaptureKit for the same best-resolution image.
        // Point normalization resamples the whole frame, never crops its origin.
        let encodeStart = ProcessInfo.processInfo.systemUptime
        if options.scale == "point" {
            let (width, height) = DriverCaptureOptions.pointSize(bounds)
            try validatePixels(width, height)
            if width != image.width || height != image.height {
                guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                    bytesPerRow: width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else {
                    throw DriverFault("CAPTURE_ENCODING_FAILED", site: .captureCaptureEncodingFailed4)
                }
                context.interpolationQuality = .high
                context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
                guard let scaled = context.makeImage() else { throw DriverFault("CAPTURE_ENCODING_FAILED", site: .captureCaptureEncodingFailed5) }
                image = scaled
            }
        }
        try request.check()
        let sx = Double(image.width) / bounds.width, sy = Double(image.height) / bounds.height
        let bytes = NSMutableData()
        let type = options.format == "jpeg" ? "public.jpeg" : "public.png"
        guard let destination = CGImageDestinationCreateWithData(bytes, type as CFString, 1, nil) else {
            throw DriverFault("CAPTURE_ENCODING_FAILED", site: .captureCaptureEncodingFailed6)
        }
        let properties: CFDictionary? = options.format == "jpeg"
            ? [kCGImageDestinationLossyCompressionQuality: DriverCaptureOptions.jpegQuality] as CFDictionary : nil
        CGImageDestinationAddImage(destination, image, properties)
        guard CGImageDestinationFinalize(destination) else { throw DriverFault("CAPTURE_ENCODING_FAILED", site: .captureCaptureEncodingFailed7) }
        let encodeMs = (ProcessInfo.processInfo.systemUptime - encodeStart) * 1000
        try request.check()
        // Leave room below the 64 MiB wire cap for base64 and the full AX tree.
        guard bytes.length <= 40 * 1024 * 1024 else { throw DriverFault("OUTPUT_LIMIT", site: .captureOutputLimit) }
        let rect: DriverObject = ["x": bounds.minX, "y": bounds.minY, "width": bounds.width, "height": bounds.height]
        let scaleX = String(format: "%.4f", locale: Locale(identifier: "en_US_POSIX"), sx)
        let scaleY = String(format: "%.4f", locale: Locale(identifier: "en_US_POSIX"), sy)
        // What a click takes comes first. The window's place is for the relay's reader, and Claude added it to clicks.
        let note = "Screenshot frame: click positions in this \(image.width)x\(image.height) window picture as they are, top left 0,0. Not for clicks: window on screen \(bounds.minX),\(bounds.minY) \(bounds.width)x\(bounds.height), scale \(scaleX)x\(scaleY)."
        // bytes is the encoded image before base64; encodeMs covers resampling and encoding.
        return ["capture": ["status": "ok", "note": note, "format": options.format, "scale": options.scale,
                    "bytes": bytes.length, "encodeMs": encodeMs,
                    "sourcePixelWidth": captured.image.width, "sourcePixelHeight": captured.image.height],
                "geometry": ["windowBounds": rect, "pixelWidth": image.width, "pixelHeight": image.height, "scaleX": sx, "scaleY": sy],
                "screenshot": ["data": (bytes as Data).base64EncodedString(), "mimeType": "image/\(options.format)"]]
    }

    // Closures keep all AX work on the runtime's serial request queue. Only the
    // screenshot provider and encoding run concurrently with the tree walk.
    // `native` receives the capture's lossless source image after success, on the
    // caller's queue, for identity checks that must not use the lossy encoding.
    func read(request: DriverRequest, combined: Bool,
              bind: () throws -> DriverObject, tree: () throws -> DriverObject,
              native: ((CGImage) -> Void)? = nil) throws -> DriverObject {
        try request.keys(["windowId", "processStart"], optional: combined ? ["depth", "budgetMs", "format", "scale", "reuseIfUnchanged", "menuRequests"] : ["format", "scale"])
        _ = try DriverCaptureOptions(request.params)
        if combined {
            for (key, range) in [("depth", 0...64), ("budgetMs", 1...30000)] {
                if let value = request.params[key] {
                    guard let n = driverInteger(value), range.contains(n) else { throw DriverFault("INVALID_PARAMS", site: .captureInvalidParams2) }
                }
            }
        }
        try request.check()
        let began = ProcessInfo.processInfo.systemUptime
        let before = try DriverCaptureTarget(bind())
        guard backend.preflight() else { throw DriverFault("SCREEN_RECORDING_REQUIRED", site: .captureScreenRecordingRequired3) }
        let slot = DriverCaptureSlot<(DriverObject, CGImage)>()
        DispatchQueue.global(qos: .utility).async { [backend] in
            do {
                let captured = try backend.capture(before, request: request)
                guard before.matches(captured.target) else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=capture-target", site: .captureIdentityChanged2) }
                slot.finish(.success((try Self.fields(captured, request: request), captured.image)))
            } catch { slot.finish(.failure(error)) }
        }
        var result: DriverObject
        do { result = combined ? try tree() : ["window": before.window] }
        catch {
            // Drain owned capture work before the serial queue admits another
            // request. A deadline while draining still retires the helper.
            let treeError = error
            _ = try slot.wait(request)
            throw treeError
        }
        let (capture, source) = try slot.wait(request)
        let after = try DriverCaptureTarget(bind())
        guard before.matches(after) else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=capture-target", site: .captureIdentityChanged3) }
        if combined {
            guard let treeWindow = result["window"] as? DriverObject,
                  before.matches(try DriverCaptureTarget(treeWindow)) else { throw DriverFault("IDENTITY_CHANGED", "IDENTITY_CHANGED step=capture-tree", site: .captureIdentityChanged4) }
        }
        try request.check()
        result["window"] = after.window
        // gshown1 (review round 2, Astra 5): the tree, its census and the window come from different binds here.
        result["combinedCapture"] = true
        for (key, value) in capture { result[key] = value }
        result["elapsedMs"] = (ProcessInfo.processInfo.systemUptime - began) * 1000
        native?(source)
        return result
    }
}

extension DriverRuntime {
    // DriverMain calls this explicitly at integration. Merely compiling this
    // file does not install handlers or query the host's permission state.
    func registerCapture(backend: DriverCaptureBackend? = nil) {
        let service = DriverCaptureService(backend: backend ?? DriverWindowCaptureBackend())
        for method in ["getScreenshot", "getAXStateAndScreenshot"] {
            register(method: method) { request, core in
                // RT2's inventory fixtures must never fall through to host APIs.
                if core.inventory.fixture != nil && backend == nil { throw DriverFault("SCREEN_RECORDING_REQUIRED", site: .captureScreenRecordingRequired4) }
                do {
                    return try service.read(request: request, combined: method == "getAXStateAndScreenshot",
                        bind: { try core.boundWindow(request.params, request: request).window },
                        tree: { try core.readTree(request.params, request: request) })
                } catch {
                    if let id = request.params["windowId"] as? String { core.maps.removeValue(forKey: id) }
                    throw error
                }
            }
        }
    }
}

extension DriverCaptureService {
    // GPW3: the one pixel format the re-capture cap reads bytes of. The capture
    // leaves SCStreamConfiguration.pixelFormat at its default, kCVPixelFormatType_32BGRA:
    // 8-bit integer samples, 32 bits per pixel, alpha (or padding) first in a
    // little-endian word, so B, G, R, A in memory. A byte delta of 8 means nothing
    // in a 16-bit or float sample, so any other format is not comparable.
    static func bgra8(_ image: CGImage) -> Bool {
        image.bitsPerComponent == 8 && image.bitsPerPixel == 32 && !image.bitmapInfo.contains(.floatComponents) &&
            image.bitmapInfo.intersection(.byteOrderMask) == .byteOrder32Little &&
            [CGImageAlphaInfo.premultipliedFirst, .noneSkipFirst, .first].contains(image.alphaInfo)
    }

    // Both images in that format, with the same size, row layout, bitmap info and
    // colour space. Anything else is not comparable and the re-capture refuses.
    static func sameCaptureFormat(_ a: CGImage, _ b: CGImage) -> Bool {
        guard bgra8(a), bgra8(b), a.width == b.width, a.height == b.height, a.bytesPerRow == b.bytesPerRow,
              a.bitmapInfo == b.bitmapInfo, let sa = a.colorSpace, let sb = b.colorSpace else { return false }
        return CFEqual(sa, sb)
    }

    // GPW3: the thin-tree chrome band. All 27 recorded Firefox activation tints
    // (GPW2's table) clicked at window y 64 in a 1280 by 854 pt window and changed
    // patch rows 0 to 87 of 96 at scale 2, which is window y 40 to 84; rows 88 to 95
    // (window y 84 to 88, the page) never changed. So the band is window y 0 to 84.
    static let thinChromeBand = 84.0

    // The band's bottom in window points: the lowest listed toolbar that starts
    // inside the thin band, or the thin band when the read lists none.
    static func chromeBandBottom(_ bounds: CGRect, toolbars: [CGRect]) -> Double {
        let bottoms = toolbars.filter { $0.minY - bounds.minY < thinChromeBand }.map { $0.maxY - bounds.minY }
        return min(120, bounds.height, max(0, bottoms.max() ?? thinChromeBand))
    }

    // GPW3: how the 48 point patch moved between two captures, for the re-capture
    // cap. nil unless sameCaptureFormat holds and the bytes are readable. Numbers only:
    // the changed box in window points, pixels outside the chrome band (below
    // bandBottom or on a listed web area), the largest byte change and the largest
    // change of a neighbour difference (a smooth tint moves neighbours together; an
    // edge, label or banner changes their difference by its contrast).
    struct RepaintShape {
        let changedPixels: Int, maxByteDelta: Int, outsideBand: Int, maxGradientDelta: Int
        let minX: Int, minY: Int, maxX: Int, maxY: Int
        var fields: DriverObject {
            ["changedPixels": changedPixels, "maxByteDelta": maxByteDelta, "outsideBandPixels": outsideBand,
             "maxGradientDelta": maxGradientDelta, "changedMinX": minX, "changedMinY": minY,
             "changedMaxX": maxX, "changedMaxY": maxY]
        }
    }
    static func repaintShape(_ before: CGImage, _ after: CGImage, bounds: CGRect, point: CGPoint,
                             bandBottom: Double, webAreas: [CGRect]) -> RepaintShape? {
        guard sameCaptureFormat(before, after), (try? validatePixels(before.width, before.height)) != nil,
              bounds.width > 0, bounds.height > 0, bounds.contains(point), before.bitsPerPixel % 8 == 0,
              let a = before.dataProvider?.data, let b = after.dataProvider?.data,
              before.bytesPerRow >= before.width * before.bitsPerPixel / 8, after.bytesPerRow >= after.width * after.bitsPerPixel / 8,
              CFDataGetLength(a) >= before.bytesPerRow * before.height,
              CFDataGetLength(b) >= after.bytesPerRow * after.height else { return nil }
        let sx = Double(before.width) / bounds.width, sy = Double(before.height) / bounds.height
        let x0 = max(0, Int(floor(max(0, point.x - bounds.minX - 24) * sx)))
        let y0 = max(0, Int(floor(max(0, point.y - bounds.minY - 24) * sy)))
        let x1 = min(before.width, Int(ceil(min(bounds.width, point.x - bounds.minX + 24) * sx)))
        let y1 = min(before.height, Int(ceil(min(bounds.height, point.y - bounds.minY + 24) * sy)))
        guard x1 > x0, y1 > y0 else { return nil }
        let aa = CFDataGetBytePtr(a)!, bb = CFDataGetBytePtr(b)!, bytes = before.bitsPerPixel / 8
        let strideA = before.bytesPerRow, strideB = after.bytesPerRow
        func was(_ x: Int, _ y: Int, _ c: Int) -> Int { Int(aa[y * strideA + x * bytes + c]) }
        func now(_ x: Int, _ y: Int, _ c: Int) -> Int { Int(bb[y * strideB + x * bytes + c]) }
        var count = 0, delta = 0, outside = 0, gradient = 0, minX = x1, minY = y1, maxX = -1, maxY = -1
        for y in y0..<y1 {
            for x in x0..<x1 {
                var changed = false
                for c in 0..<bytes {
                    let a0 = was(x, y, c), b0 = now(x, y, c), d = abs(a0 - b0)
                    delta = max(delta, d); changed = changed || d != 0
                    if x + 1 < x1 { gradient = max(gradient, abs((was(x + 1, y, c) - a0) - (now(x + 1, y, c) - b0))) }
                    if y + 1 < y1 { gradient = max(gradient, abs((was(x, y + 1, c) - a0) - (now(x, y + 1, c) - b0))) }
                }
                guard changed else { continue }
                count += 1; minX = min(minX, x); minY = min(minY, y); maxX = max(maxX, x); maxY = max(maxY, y)
                let pixel = CGRect(x: bounds.minX + Double(x) / sx, y: bounds.minY + Double(y) / sy, width: 1 / sx, height: 1 / sy)
                if Double(y + 1) / sy > bandBottom + 1e-9 || webAreas.contains(where: { $0.intersects(pixel) }) { outside += 1 }
            }
        }
        return RepaintShape(changedPixels: count, maxByteDelta: delta, outsideBand: outside, maxGradientDelta: gradient,
            minX: count > 0 ? Int(floor(Double(minX) / sx)) : -1, minY: count > 0 ? Int(floor(Double(minY) / sy)) : -1,
            maxX: count > 0 ? Int(ceil(Double(maxX + 1) / sx)) : -1, maxY: count > 0 ? Int(ceil(Double(maxY + 1) / sy)) : -1)
    }
}
