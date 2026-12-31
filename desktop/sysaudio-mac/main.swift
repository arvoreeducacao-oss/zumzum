import AVFoundation
import AppKit
import AudioToolbox
import CoreAudio
import CoreMedia
import Foundation
import ScreenCaptureKit

let sampleRate = 16000
let outputLock = NSLock()
let standardOutput = FileHandle.standardOutput

func say(_ message: String) {
  FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
}

func fail(_ message: String) -> Never {
  say(message)
  exit(1)
}

func writePcm(_ bytes: Data) {
  outputLock.lock()
  standardOutput.write(bytes)
  outputLock.unlock()
}

struct CaptureError: Error, CustomStringConvertible {
  let description: String
  init(_ step: String, _ status: OSStatus) {
    description = "\(step) falhou (\(status))"
  }
  init(_ message: String) {
    description = message
  }
}

func globalAddress(_ selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
  AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
}

func defaultOutputDevice() throws -> AudioObjectID {
  var address = globalAddress(kAudioHardwarePropertyDefaultOutputDevice)
  var device = AudioObjectID(kAudioObjectUnknown)
  var size = UInt32(MemoryLayout<AudioObjectID>.size)
  let status = AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &device)
  guard status == noErr, device != kAudioObjectUnknown else { throw CaptureError("ler a saída de som padrão", status) }
  return device
}

func deviceUID(_ device: AudioObjectID) throws -> String {
  var address = globalAddress(kAudioDevicePropertyDeviceUID)
  var uid: Unmanaged<CFString>?
  var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
  let status = AudioObjectGetPropertyData(device, &address, 0, nil, &size, &uid)
  guard status == noErr, let value = uid?.takeRetainedValue() else { throw CaptureError("ler o identificador da saída de som", status) }
  return value as String
}

@available(macOS 14.2, *)
func processObject(of pid: pid_t) -> AudioObjectID? {
  var address = globalAddress(kAudioHardwarePropertyTranslatePIDToProcessObject)
  var input = pid
  var object = AudioObjectID(kAudioObjectUnknown)
  var size = UInt32(MemoryLayout<AudioObjectID>.size)
  let status = AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, UInt32(MemoryLayout<pid_t>.size), &input, &size, &object)
  guard status == noErr, object != kAudioObjectUnknown else { return nil }
  return object
}

@available(macOS 14.2, *)
func otherProcessIsPlaying(excluding own: Set<pid_t>) -> Bool {
  var listAddress = globalAddress(kAudioHardwarePropertyProcessObjectList)
  var size: UInt32 = 0
  guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &listAddress, 0, nil, &size) == noErr, size > 0 else { return false }
  var objects = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
  guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &listAddress, 0, nil, &size, &objects) == noErr else { return false }
  for object in objects {
    var pidAddress = globalAddress(kAudioProcessPropertyPID)
    var pid: pid_t = 0
    var pidSize = UInt32(MemoryLayout<pid_t>.size)
    guard AudioObjectGetPropertyData(object, &pidAddress, 0, nil, &pidSize, &pid) == noErr, !own.contains(pid) else { continue }
    var runningAddress = globalAddress(kAudioProcessPropertyIsRunningOutput)
    var running: UInt32 = 0
    var runningSize = UInt32(MemoryLayout<UInt32>.size)
    if AudioObjectGetPropertyData(object, &runningAddress, 0, nil, &runningSize, &running) == noErr, running != 0 { return true }
  }
  return false
}

@available(macOS 14.2, *)
final class SilentTapWatch {
  private let lock = NSLock()
  private var heardSound = false
  private var mutedSeconds = 0
  private var checkedSeconds = 0
  private let own: Set<pid_t> = [getpid(), getppid()]
  private var timer: DispatchSourceTimer?

  func sawSamples(_ samples: UnsafePointer<Int16>, count: Int) {
    lock.lock()
    defer { lock.unlock() }
    if heardSound { return }
    for index in 0..<count where samples[index] != 0 {
      heardSound = true
      return
    }
  }

  func watch(onDenied: @escaping () -> Void) {
    let source = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "aveia.sysaudio.tap.watch"))
    source.schedule(deadline: .now() + 1, repeating: 1)
    source.setEventHandler { [weak self] in
      guard let self else { return }
      self.lock.lock()
      let heard = self.heardSound
      self.lock.unlock()
      self.checkedSeconds += 1
      if heard || self.checkedSeconds > 120 {
        self.timer?.cancel()
        return
      }
      self.mutedSeconds = otherProcessIsPlaying(excluding: self.own) ? self.mutedSeconds + 1 : 0
      if self.mutedSeconds >= 5 {
        self.timer?.cancel()
        onDenied()
      }
    }
    timer = source
    source.resume()
  }
}

struct RateWatch {
  static let standardRates: [Double] = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000, 88200, 96000, 176400, 192000]
  static let windowSeconds = 4.0
  static let tolerance = 0.05
  static let longestPauseSeconds = 0.5
  private var startedAt: Double?
  private var lastAt: Double?
  private var frames = 0.0

  mutating func reset() {
    startedAt = nil
    lastAt = nil
    frames = 0
  }

  mutating func heard(frames count: Int, at seconds: Double, declaredRate: Double) -> Double? {
    if let lastAt, seconds < lastAt || seconds - lastAt > Self.longestPauseSeconds {
      startedAt = nil
    }
    lastAt = seconds
    guard let startedAt else {
      self.startedAt = seconds
      frames = 0
      return nil
    }
    frames += Double(count)
    let elapsed = seconds - startedAt
    guard elapsed >= Self.windowSeconds else { return nil }
    let measured = frames / elapsed
    self.startedAt = seconds
    frames = 0
    guard abs(measured / declaredRate - 1) > Self.tolerance else { return nil }
    guard let nearest = Self.standardRates.min(by: { abs($0 - measured) < abs($1 - measured) }), abs(nearest / measured - 1) <= Self.tolerance else { return nil }
    return nearest
  }
}

func hostSeconds(_ time: AudioTimeStamp) -> Double {
  if time.mFlags.contains(.hostTimeValid) {
    return Double(AudioConvertHostTimeToNanos(time.mHostTime)) / 1_000_000_000
  }
  return Double(DispatchTime.now().uptimeNanoseconds) / 1_000_000_000
}

@available(macOS 14.2, *)
final class ProcessTapCapture {
  let silence = SilentTapWatch()
  private var tapID = AudioObjectID(kAudioObjectUnknown)
  private var aggregateID = AudioObjectID(kAudioObjectUnknown)
  private var procID: AudioDeviceIOProcID?
  private var converter: AVAudioConverter?
  private var inputFormat: AVAudioFormat?
  private var rateWatch = RateWatch()
  private let outputFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: Double(sampleRate), channels: 1, interleaved: true)!
  private let queue = DispatchQueue(label: "aveia.sysaudio.tap")
  private let controlQueue = DispatchQueue(label: "aveia.sysaudio.tap.control")
  private let stateLock = NSLock()
  private var listening = false
  private var active = false

  func start() throws {
    let excluded = [getpid(), getppid()].compactMap(processObject(of:))
    let description = CATapDescription(stereoGlobalTapButExcludeProcesses: excluded)
    description.name = "ZumZum"
    description.isPrivate = true
    description.muteBehavior = .unmuted
    var tap = AudioObjectID(kAudioObjectUnknown)
    var status = AudioHardwareCreateProcessTap(description, &tap)
    guard status == noErr else { throw CaptureError("criar o tap de áudio", status) }
    tapID = tap

    let outputUID = try deviceUID(try defaultOutputDevice())
    let settings: [String: Any] = [
      kAudioAggregateDeviceNameKey: "ZumZum",
      kAudioAggregateDeviceUIDKey: "\(Bundle.main.bundleIdentifier ?? "app.zumzum.desktop").sysaudio.\(UUID().uuidString)",
      kAudioAggregateDeviceMainSubDeviceKey: outputUID,
      kAudioAggregateDeviceIsPrivateKey: true,
      kAudioAggregateDeviceIsStackedKey: false,
      kAudioAggregateDeviceTapAutoStartKey: true,
      kAudioAggregateDeviceSubDeviceListKey: [[kAudioSubDeviceUIDKey: outputUID]],
      kAudioAggregateDeviceTapListKey: [[kAudioSubTapDriftCompensationKey: true, kAudioSubTapUIDKey: description.uuid.uuidString]],
    ]
    var aggregate = AudioObjectID(kAudioObjectUnknown)
    status = AudioHardwareCreateAggregateDevice(settings as CFDictionary, &aggregate)
    guard status == noErr else {
      stop()
      throw CaptureError("criar o dispositivo agregado", status)
    }
    aggregateID = aggregate

    var formatAddress = globalAddress(kAudioTapPropertyFormat)
    var streamDescription = AudioStreamBasicDescription()
    var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
    status = AudioObjectGetPropertyData(tapID, &formatAddress, 0, nil, &size, &streamDescription)
    guard status == noErr, let format = AVAudioFormat(streamDescription: &streamDescription) else {
      stop()
      throw CaptureError("ler o formato do tap", status)
    }
    guard let built = AVAudioConverter(from: format, to: outputFormat) else {
      stop()
      throw CaptureError("não consegui converter o som do tap para 16 kHz")
    }
    built.downmix = true
    stateLock.lock()
    inputFormat = format
    converter = built
    rateWatch.reset()
    stateLock.unlock()

    status = AudioDeviceCreateIOProcIDWithBlock(&procID, aggregateID, queue) { [weak self] _, input, inputTime, _, _ in
      self?.handle(input, at: inputTime.pointee)
    }
    guard status == noErr else {
      stop()
      throw CaptureError("ligar a leitura do tap", status)
    }
    status = AudioDeviceStart(aggregateID, procID)
    guard status == noErr else {
      stop()
      throw CaptureError("iniciar o tap", status)
    }
    active = true
    followDefaultOutput()
  }

  private func retune(_ declared: AVAudioFormat, to measuredRate: Double) {
    var description = declared.streamDescription.pointee
    description.mSampleRate = measuredRate
    guard let format = AVAudioFormat(streamDescription: &description), let built = AVAudioConverter(from: format, to: outputFormat) else { return }
    built.downmix = true
    say("mode core-audio-tap: o tap dizia \(Int(declared.sampleRate)) Hz e entrega \(Int(measuredRate)) Hz, conversor refeito")
    inputFormat = format
    converter = built
  }

  private func handle(_ input: UnsafePointer<AudioBufferList>, at time: AudioTimeStamp) {
    stateLock.lock()
    defer { stateLock.unlock() }
    guard let declared = inputFormat, let arrived = AVAudioPCMBuffer(pcmFormat: declared, bufferListNoCopy: input, deallocator: nil), arrived.frameLength > 0 else { return }
    if let measuredRate = rateWatch.heard(frames: Int(arrived.frameLength), at: hostSeconds(time), declaredRate: declared.sampleRate) {
      retune(declared, to: measuredRate)
    }
    guard let inputFormat, let converter else { return }
    guard let buffer = AVAudioPCMBuffer(pcmFormat: inputFormat, bufferListNoCopy: input, deallocator: nil), buffer.frameLength > 0 else { return }
    let capacity = AVAudioFrameCount(Double(buffer.frameLength) * outputFormat.sampleRate / inputFormat.sampleRate) + 32
    guard let converted = AVAudioPCMBuffer(pcmFormat: outputFormat, frameCapacity: capacity) else { return }
    var handed = false
    var error: NSError?
    converter.convert(to: converted, error: &error) { _, status in
      if handed {
        status.pointee = .noDataNow
        return nil
      }
      handed = true
      status.pointee = .haveData
      return buffer
    }
    guard error == nil, converted.frameLength > 0, let channels = converted.int16ChannelData else { return }
    silence.sawSamples(channels[0], count: Int(converted.frameLength))
    writePcm(Data(bytes: channels[0], count: Int(converted.frameLength) * MemoryLayout<Int16>.size))
  }

  private func followDefaultOutput() {
    guard !listening else { return }
    listening = true
    var address = globalAddress(kAudioHardwarePropertyDefaultOutputDevice)
    AudioObjectAddPropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &address, controlQueue) { [weak self] _, _ in
      guard let self, self.active else { return }
      say("mode core-audio-tap: saída padrão mudou, refazendo o tap")
      self.stop()
      do {
        try self.start()
      } catch {
        fail("não consegui refazer a captura depois da troca de saída: \(error)")
      }
    }
  }

  func stop() {
    active = false
    if aggregateID != kAudioObjectUnknown {
      if let procID {
        AudioDeviceStop(aggregateID, procID)
        AudioDeviceDestroyIOProcID(aggregateID, procID)
      }
      AudioHardwareDestroyAggregateDevice(aggregateID)
    }
    if tapID != kAudioObjectUnknown {
      AudioHardwareDestroyProcessTap(tapID)
    }
    procID = nil
    aggregateID = AudioObjectID(kAudioObjectUnknown)
    tapID = AudioObjectID(kAudioObjectUnknown)
    stateLock.lock()
    converter = nil
    inputFormat = nil
    stateLock.unlock()
  }
}

final class AudioSink: NSObject, SCStreamOutput, SCStreamDelegate {
  func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .audio, sampleBuffer.isValid, let format = sampleBuffer.formatDescription else { return }
    guard let description = format.audioStreamBasicDescription else { return }
    var bufferList = AudioBufferList()
    var blockBuffer: CMBlockBuffer?
    let status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
      sampleBuffer,
      bufferListSizeNeededOut: nil,
      bufferListOut: &bufferList,
      bufferListSize: MemoryLayout<AudioBufferList>.size,
      blockBufferAllocator: nil,
      blockBufferMemoryAllocator: nil,
      flags: 0,
      blockBufferOut: &blockBuffer
    )
    guard status == noErr else { return }
    let buffers = UnsafeMutableAudioBufferListPointer(&bufferList)
    guard let first = buffers.first, let data = first.mData else { return }
    let isFloat = description.mFormatFlags & kAudioFormatFlagIsFloat != 0
    let channels = Int(description.mChannelsPerFrame)
    let interleaved = description.mFormatFlags & kAudioFormatFlagIsNonInterleaved == 0
    var out = Data()
    if isFloat {
      let frames = Int(first.mDataByteSize) / MemoryLayout<Float>.size / (interleaved ? max(channels, 1) : 1)
      out.reserveCapacity(frames * 2)
      let samples = data.bindMemory(to: Float.self, capacity: frames * (interleaved ? channels : 1))
      for frame in 0..<frames {
        var mixed: Float = 0
        if interleaved && channels > 1 {
          for channel in 0..<channels { mixed += samples[frame * channels + channel] }
          mixed /= Float(channels)
        } else {
          mixed = samples[frame]
        }
        let clamped = max(-1, min(1, mixed))
        var value = Int16(clamped * 32767)
        withUnsafeBytes(of: &value) { out.append(contentsOf: $0) }
      }
    } else {
      let frames = Int(first.mDataByteSize) / MemoryLayout<Int16>.size / (interleaved ? max(channels, 1) : 1)
      out.reserveCapacity(frames * 2)
      let samples = data.bindMemory(to: Int16.self, capacity: frames * (interleaved ? channels : 1))
      for frame in 0..<frames {
        var value: Int16
        if interleaved && channels > 1 {
          var sum = 0
          for channel in 0..<channels { sum += Int(samples[frame * channels + channel]) }
          value = Int16(sum / channels)
        } else {
          value = samples[frame]
        }
        withUnsafeBytes(of: &value) { out.append(contentsOf: $0) }
      }
    }
    if !out.isEmpty { writePcm(out) }
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) {
    fail("captura parou: \(error.localizedDescription)")
  }
}

let sink = AudioSink()
var activeStream: SCStream?
var activeTap: AnyObject?

func startScreenCaptureKit(fallingBack: Bool = false) async {
  do {
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
    guard let display = content.displays.first else { fail("nenhuma tela disponível para capturar o som do sistema") }
    let filter = SCContentFilter(display: display, excludingWindows: [])
    let configuration = SCStreamConfiguration()
    configuration.capturesAudio = true
    configuration.excludesCurrentProcessAudio = true
    configuration.sampleRate = sampleRate
    configuration.channelCount = 1
    configuration.width = 2
    configuration.height = 2
    configuration.minimumFrameInterval = CMTime(value: 1, timescale: 1)
    configuration.showsCursor = false
    let stream = SCStream(filter: filter, configuration: configuration, delegate: sink)
    try stream.addStreamOutput(sink, type: .audio, sampleHandlerQueue: DispatchQueue(label: "aveia.sysaudio"))
    try await stream.startCapture()
    activeStream = stream
    say("mode screencapturekit")
    if !fallingBack { say("ready") }
  } catch {
    if fallingBack {
      say("mode core-audio-tap mantido: o ScreenCaptureKit também falhou (\(error.localizedDescription))")
      return
    }
    fail("não consegui capturar o som do sistema: \(error.localizedDescription)")
  }
}

func start() async {
  let forced = ProcessInfo.processInfo.environment["AVEIA_SYSAUDIO_MODE"]
  if forced != "screencapturekit", #available(macOS 14.2, *) {
    let tap = ProcessTapCapture()
    do {
      try tap.start()
      activeTap = tap
      say("mode core-audio-tap")
      say("ready")
      tap.silence.watch {
        say("mode core-audio-tap mudo: a permissão de gravar o som do sistema parece negada, tentando o ScreenCaptureKit")
        tap.stop()
        Task {
          await startScreenCaptureKit(fallingBack: true)
          if activeStream == nil {
            do {
              try tap.start()
            } catch {
              fail("não consegui voltar ao tap de áudio: \(error)")
            }
          } else {
            activeTap = nil
          }
        }
      }
      return
    } catch {
      say("mode core-audio-tap indisponível (\(error)), usando ScreenCaptureKit")
    }
  }
  await startScreenCaptureKit()
}

func shutdown() -> Never {
  if #available(macOS 14.2, *), let tap = activeTap as? ProcessTapCapture {
    tap.stop()
  }
  exit(0)
}

signal(SIGTERM) { _ in exit(0) }
signal(SIGINT) { _ in exit(0) }

NSApplication.shared.setActivationPolicy(.accessory)

Task { await start() }

DispatchQueue.global().async {
  while let line = readLine() {
    if line == "stop" { DispatchQueue.main.async { shutdown() } }
  }
  DispatchQueue.main.async { shutdown() }
}

RunLoop.main.run()
