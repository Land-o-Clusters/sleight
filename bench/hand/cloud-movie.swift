import AppKit
import ScreenCaptureKit
import AVFoundation
import Darwin

func emit(_ row: [String: Any]) {
    let data = try! JSONSerialization.data(withJSONObject: row)
    FileHandle.standardOutput.write(data + Data([10]))
}
func fail(_ reason: String) -> Never {
    FileHandle.standardError.write(Data((reason + "\n").utf8))
    exit(2)
}

// An application inclusion filter follows replacement panels through size changes and hides.
// Include the three verified synthetic windows so grip contact is visible.
// No display-only filter, cursor, menu bar, desktop, window titles or audio.
final class Movie: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    let queue = DispatchQueue(label: "sleight.cloud.movie")
    let writer: AVAssetWriter
    let input: AVAssetWriterInput
    let adaptor: AVAssetWriterInputPixelBufferAdaptor
    var first: CMTime?
    var lastPTS = CMTime.zero
    var count = 0, dropped = 0
    init(url: URL, width: Int, height: Int) throws {
        writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height,
            AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 4000000, AVVideoAllowFrameReorderingKey: false]])
        input.expectsMediaDataInRealTime = true
        adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: nil)
        super.init()
        guard writer.canAdd(input) else { fail("video input") }
        writer.add(input)
        guard writer.startWriting() else { fail("start writing") }
        writer.startSession(atSourceTime: .zero)
    }
    func stream(_ stream: SCStream, didStopWithError error: Error) { fail("stream: \(error)") }
    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        let info = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]]
        guard type == .screen, sample.isValid, info?.first?[.status] as? Int == SCFrameStatus.complete.rawValue,
              let image = sample.imageBuffer else { return }
        guard input.isReadyForMoreMediaData else { dropped += 1; return }
        let pts = sample.presentationTimeStamp
        if first == nil { first = pts }
        let relative = CMTimeSubtract(pts, first!)
        guard adaptor.append(image, withPresentationTime: relative) else { fail("append: \(String(describing: writer.error))") }
        lastPTS = relative
        count += 1
        emit(["frame": count, "hostMs": pts.seconds * 1000, "ptsMs": relative.seconds * 1000])
    }
}

func record(_ args: [String]) async throws {
    guard args.count == 7, FileManager.default.currentDirectoryPath == NSHomeDirectory() + "/agent/repos/sleight-dev",
          CGPreflightScreenCaptureAccess(),
          let pid = Int32(args[1]), pid > 1 else { fail("cloud preflight") }
    let ids = Set(args[4...].compactMap { UInt32($0) })
    var path = [CChar](repeating: 0, count: 4096)
    guard ids.count == 3, proc_pidpath(pid, &path, 4096) > 0, String(cString: path) == args[2],
          args[2].hasSuffix("/StageCost.app/Contents/MacOS/consent-host") else { fail("wrong host") }
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
    let fixtures = content.windows.filter { ids.contains($0.windowID) }
    guard fixtures.count == 3, fixtures.allSatisfy({ $0.owningApplication?.processID == pid && $0.isOnScreen }),
          let app = fixtures.first?.owningApplication, content.displays.count == 1,
          let display = content.displays.first else { fail("fixture identity or display mismatch") }
    let filter = SCContentFilter(display: display, including: [app], exceptingWindows: [])
    if #available(macOS 14.2, *) { filter.includeMenuBar = false }
    let config = SCStreamConfiguration()
    config.width = display.width; config.height = display.height
    config.sourceRect = CGRect(x: 0, y: 0, width: display.width, height: display.height)
    config.showsCursor = false; config.capturesAudio = false; config.ignoreShadowsDisplay = true
    let neutral = CGColor(gray: 0.87, alpha: 1)
    defer { withExtendedLifetime(neutral) {} } // SCStreamConfiguration does not retain this color.
    config.backgroundColor = neutral
    config.pixelFormat = kCVPixelFormatType_32BGRA
    config.minimumFrameInterval = CMTime(value: 1, timescale: 60)
    let movie = try Movie(url: URL(fileURLWithPath: args[3]), width: config.width, height: config.height)
    let stream = SCStream(filter: filter, configuration: config, delegate: movie)
    try stream.addStreamOutput(movie, type: .screen, sampleHandlerQueue: movie.queue)
    try await stream.startCapture()
    emit(["ready": true, "pid": pid, "includedFixtures": ids.sorted(), "width": config.width, "height": config.height])
    guard readLine() == "stop" else { fail("aborted") }
    try await stream.stopCapture()
    movie.queue.sync {
        guard let first = movie.first, movie.count > 1 else { fail("empty stream") }
        // A display PTS can lead the callback clock. Ending before that sample leaves it
        // encoded but discarded by players that honor the MP4 edit list.
        let stopped = CMTimeSubtract(CMClockGetTime(CMClockGetHostTimeClock()), first)
        let minimum = CMTimeAdd(movie.lastPTS, CMTime(value: 1, timescale: 60))
        movie.writer.endSession(atSourceTime: CMTimeMaximum(stopped, minimum))
        movie.input.markAsFinished()
    }
    await movie.writer.finishWriting()
    guard movie.writer.status == .completed else { fail("finish: \(String(describing: movie.writer.error))") }
    emit(["finished": true, "frames": movie.count, "dropped": movie.dropped])
}

_ = CGMainDisplayID()
Task.detached {
    do { try await record(CommandLine.arguments); exit(0) }
    catch { fail(String(describing: error)) }
}
dispatchMain()
