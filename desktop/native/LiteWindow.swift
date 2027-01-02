// A short-lived, single-window ScreenCaptureKit session. JSON lines on stdout, exit on stdin EOF.
import AppKit
import CoreImage
import ScreenCaptureKit

private typealias JSON = [String: Any]
private let outputLock = NSLock()
private let screenPermission = "请在系统设置的隐私与安全性中允许屏幕录制，然后重启 Gludens。"
private enum WindowError: String, LocalizedError {
    case missing = "应用窗口已关闭或最小化，请重新选择窗口。"
    case resized = "应用窗口尺寸已改变，请重新开始任务。"
    var errorDescription: String? { rawValue }
}

private struct Failure: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

// Video and audio originate on different queues.
private func send(_ value: Any) {
    guard var bytes = try? JSONSerialization.data(withJSONObject: value) else { return }
    bytes.append(10)
    outputLock.lock()
    defer { outputLock.unlock() }
    try? FileHandle.standardOutput.write(contentsOf: bytes)
}

// Edge uses the same native window transport as other browsers on macOS.
private let browserBundles: Set<String> = [
    "com.apple.safari", "com.apple.safaritechnologypreview",
    "com.google.chrome", "com.google.chrome.beta", "com.google.chrome.dev", "com.google.chrome.canary",
    "org.chromium.chromium", "org.mozilla.firefox", "org.mozilla.firefoxdeveloperedition", "org.mozilla.nightly",
    "com.microsoft.edgemac", "com.microsoft.edgemac.beta", "com.microsoft.edgemac.dev", "com.microsoft.edgemac.canary",
    "com.brave.browser", "com.brave.browser.beta", "com.brave.browser.nightly", "com.vivaldi.vivaldi",
    "com.operasoftware.opera", "com.operasoftware.operagx", "company.thebrowser.browser",
    "com.duckduckgo.macos.browser", "org.mozilla.waterfox", "app.zen-browser.zen"
]

// Enumeration needs window metadata only. Do not start a ScreenCaptureKit
// session or install the stream's graceful termination handlers for this command.
private func listWindows(excluding excluded: pid_t) throws {
    guard let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                                               kCGNullWindowID) as? [JSON]
    else { throw Failure("无法获取应用窗口，请刷新重试。") }
    let windows = rows.compactMap { row -> [String: String]? in
        guard row[kCGWindowLayer as String] as? Int == 0,
              let id = row[kCGWindowNumber as String] as? CGWindowID,
              let pid = row[kCGWindowOwnerPID as String] as? pid_t, pid != excluded, pid != getpid(),
              let bounds = row[kCGWindowBounds as String] as? JSON,
              let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary),
              rect.width >= 100, rect.height >= 100,
              let app = NSRunningApplication(processIdentifier: pid),
              app.activationPolicy == .regular, !app.isHidden, !app.isTerminated,
              let name = app.localizedName ?? (row[kCGWindowOwnerName as String] as? String)
        else { return nil }
        let title = (row[kCGWindowName as String] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        var item = ["id": "\(pid):\(id)", "name": title.isEmpty || title == name ? name : "\(name) — \(title)"]
        if let bundle = app.bundleIdentifier, browserBundles.contains(bundle.lowercased()) {
            item["kind"] = "browser-window"
        }
        return item
    }
    // A successful exit must always carry a complete JSON array, even when empty.
    var bytes = try JSONSerialization.data(withJSONObject: windows)
    bytes.append(10)
    try FileHandle.standardOutput.write(contentsOf: bytes)
}

private final class Capture: NSObject, SCStreamOutput, SCStreamDelegate {
    private let ci = CIContext(options: [.cacheIntermediates: false])
    private let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)!
    private var video: SCStream?
    private var audio: SCStream?
    var onStop: ((String) -> Void)?

    func start(window: SCWindow, display: SCDisplay?, width: Int, height: Int) async throws {
        let config = SCStreamConfiguration()
        config.width = width
        config.height = height
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.minimumFrameInterval = CMTime(value: 1, timescale: 15)
        config.queueDepth = 3
        config.showsCursor = false
        config.scalesToFit = true
        if #available(macOS 14.0, *) { config.ignoreShadowsSingleWindow = true }
        if #available(macOS 14.2, *) { config.includeChildWindows = false }
        let stream = SCStream(filter: SCContentFilter(desktopIndependentWindow: window),
                              configuration: config, delegate: self)
        video = stream
        try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: DispatchQueue(label: "lite.video"))
        try await stream.startCapture()

        // Audio is application-scoped. Never fall back to a full-display mix or microphone.
        guard let display, let owner = window.owningApplication else { return }
        let sound = SCStreamConfiguration()
        sound.capturesAudio = true
        sound.sampleRate = 48_000
        sound.channelCount = 2
        sound.width = 16
        sound.height = 16
        sound.minimumFrameInterval = CMTime(value: 1, timescale: 1)
        let filter = SCContentFilter(display: display, including: [owner], exceptingWindows: [])
        let soundStream = SCStream(filter: filter, configuration: sound, delegate: self)
        do {
            try soundStream.addStreamOutput(self, type: .audio, sampleHandlerQueue: DispatchQueue(label: "lite.audio"))
            try await soundStream.startCapture()
            audio = soundStream
        } catch {
            // Audio is optional for games and devices without an active sound output.
            try? await soundStream.stopCapture()
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        if stream === video { onStop?("应用窗口采集已中断。\(error.localizedDescription)") }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard sample.isValid else { return }
        if type == .audio {
            sendAudio(sample)
            return
        }
        guard type == .screen, let buffer = sample.imageBuffer,
              let details = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let status = details.first?[.status] as? Int, status == SCFrameStatus.complete.rawValue else { return }
        let image = CIImage(cvPixelBuffer: buffer)
        guard let bytes = ci.jpegRepresentation(of: image, colorSpace: colorSpace, options: [:]) else {
            onStop?("无法编码应用窗口画面。")
            return
        }
        send(["type": "frame", "width": CVPixelBufferGetWidth(buffer), "height": CVPixelBufferGetHeight(buffer),
              "dataBase64": bytes.base64EncodedString()])
    }

    private func sendAudio(_ sample: CMSampleBuffer) {
        guard let asbd = sample.formatDescription?.audioStreamBasicDescription,
              asbd.mFormatID == kAudioFormatLinearPCM, asbd.mFormatFlags & kAudioFormatFlagIsFloat != 0,
              asbd.mBitsPerChannel == 32, asbd.mChannelsPerFrame == 2, asbd.mSampleRate == 48_000 else { return }
        let count = sample.numSamples
        guard count > 0 else { return }
        try? sample.withAudioBufferList { buffers, _ in
            let planar = buffers.count == 2
            guard planar || buffers.count == 1,
                  buffers.allSatisfy({ $0.mData != nil && Int($0.mDataByteSize) >= count * (planar ? 4 : 8) }) else { return }
            var pcm = [Int16](repeating: 0, count: count * 2)
            for ch in 0..<2 {
                let data = buffers[planar ? ch : 0].mData!.assumingMemoryBound(to: Float.self)
                for i in 0..<count {
                    let value = data[planar ? i : i * 2 + ch]
                    pcm[i * 2 + ch] = value.isFinite ? Int16(max(-32768, min(32767, value * 32768))).littleEndian : 0
                }
            }
            let age = CMClockGetTime(CMClockGetHostTimeClock()).seconds - sample.presentationTimeStamp.seconds
            let time = Date().timeIntervalSince1970 - (age.isFinite && (0...5).contains(age) ? age : Double(count) / 48000)
            send(["type": "audio", "timestampMs": time * 1000,
                  "dataBase64": pcm.withUnsafeBytes { Data($0).base64EncodedString() }])
        }
    }
}

// Look up only the chosen window. Other windows may cover it or belong to
// the same process without changing the captured surface.
private func checkWindow(pid: pid_t, id: CGWindowID, size: CGSize) throws {
    guard let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow, id) as? [JSON],
          let row = rows.first,
          row[kCGWindowNumber as String] as? CGWindowID == id,
          row[kCGWindowOwnerPID as String] as? pid_t == pid,
          row[kCGWindowIsOnscreen as String] as? Bool == true,
          let bounds = row[kCGWindowBounds as String] as? [String: Any],
          let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary)
    else { throw WindowError.missing }
    guard rect.size == size else { throw WindowError.resized }
}

@main
private enum LiteWindow {
    static let capture = Capture()
    static var signals = [DispatchSourceSignal]()

    static func finish(_ error: String? = nil) -> Never {
        if let error { send(["type": "error", "message": error]) }
        exit(error == nil ? 0 : 1)
    }

    @MainActor
    static func start() async throws {
        let args = CommandLine.arguments
        guard args.count == 3, args[1] == "run" else { throw Failure("启动参数无效。") }
        DispatchQueue.global().async {
            while readLine() != nil {}
            DispatchQueue.main.async { finish() }
        }
        guard CGPreflightScreenCaptureAccess() else { throw Failure(screenPermission) }
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        guard let window = content.windows.first(where: { win in
            guard win.isOnScreen, win.windowLayer == 0, win.frame.width >= 100, win.frame.height >= 100,
                  let pid = win.owningApplication?.processID, "\(pid):\(win.windowID)" == args[2],
                  let app = NSRunningApplication(processIdentifier: pid) else { return false }
            return app.activationPolicy == .regular && !app.isHidden && !app.isTerminated
        }), let pid = window.owningApplication?.processID else { throw WindowError.missing }
        let id = window.windowID
        let size = window.frame.size
        try checkWindow(pid: pid, id: id, size: size)
        capture.onStop = { message in DispatchQueue.main.async { finish(message) } }
        Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { _ in
            do { try checkWindow(pid: pid, id: id, size: size) } catch { finish(error.localizedDescription) }
        }
        let scale = min(1, 1440 / size.width, 1000 / size.height)
        let width = Int((size.width * scale / 2).rounded()) * 2
        let height = Int((size.height * scale / 2).rounded()) * 2
        let display = content.displays.first(where: { $0.frame.intersects(window.frame) })
        try await capture.start(window: window, display: display, width: width, height: height)
    }

    static func main() {
        let args = CommandLine.arguments
        if args.count == 3, args[1] == "list", let pid = pid_t(args[2]) {
            do { try listWindows(excluding: pid) }
            catch {
                FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
                exit(1)
            }
            return
        }
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        for number in [SIGINT, SIGTERM, SIGPIPE, SIGHUP] {
            signal(number, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
            source.setEventHandler { finish() }
            source.resume()
            signals.append(source)
        }
        Task { @MainActor in
            do { try await start() }
            catch { finish(error.localizedDescription) }
        }
        app.run()
    }
}
