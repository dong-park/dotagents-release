// pi linked-images 확장이 띄우는 이미지 뷰어.
// 사용법: image-viewer <시작 번호> <보일 파일...> [-- <원본...>]
// ←/→로 넘기고 양 끝에서 멈춘다. Esc·Space·q 로 닫는다.
// 큰 이미지는 창에 맞게 줄여 연다. 핀치나 ⌘+/⌘−로 키우고 줄이며, 키운 뒤에는 스크롤로 움직인다.
// ⌘0 이나 두 번 클릭은 창 맞춤과 실제 크기를 오간다. 세로로 긴 이미지는 맨 위부터 보인다.
// 오른쪽 위 「이미지 복사」 단추나 ⌘C 로 지금 이미지의 원본을 클립보드에 넣는다.
// 원본이 없으면 보이는 파일을 넣는다. 이미지 데이터와 파일 URL을 함께 넣어 슬랙·Finder 모두 붙는다.
import AppKit

/** 원본 파일을 클립보드에 넣는다. PNG·JPEG 는 파일 바이트 그대로, 그 밖은 PNG 로 바꿔 넣는다. */
func copyImage(_ path: String) -> Bool {
  let url = URL(fileURLWithPath: path)
  guard let data = try? Data(contentsOf: url) else { return false }
  let item = NSPasteboardItem()
  switch url.pathExtension.lowercased() {
  case "png": item.setData(data, forType: .png)
  case "jpg", "jpeg": item.setData(data, forType: NSPasteboard.PasteboardType("public.jpeg"))
  default:
    guard let rep = NSBitmapImageRep(data: data), let png = rep.representation(using: .png, properties: [:]) else { return false }
    item.setData(png, forType: .png)
  }
  item.setString(url.absoluteString, forType: .fileURL)
  let pb = NSPasteboard.general
  pb.clearContents()
  return pb.writeObjects([item])
}

/** 이미지가 창보다 작을 때 가운데에 둔다. */
final class CenterClip: NSClipView {
  override func constrainBoundsRect(_ proposed: NSRect) -> NSRect {
    var r = super.constrainBoundsRect(proposed)
    guard let doc = documentView else { return r }
    if r.width > doc.frame.width { r.origin.x = (doc.frame.width - r.width) / 2 }
    if r.height > doc.frame.height { r.origin.y = (doc.frame.height - r.height) / 2 }
    return r
  }
}

final class ViewerWindow: NSWindow {
  var files: [String] = []
  var originals: [String] = []
  var index = 0
  let scrollView = NSScrollView()
  let imageView = NSImageView()
  var fitted = true
  let toast = NSView()
  let toastLabel = NSTextField(labelWithString: "복사했습니다")
  var hideToast: DispatchWorkItem?

  override var canBecomeKey: Bool { true }

  func show(_ i: Int) {
    index = max(0, min(files.count - 1, i))
    let path = files[index]
    let image = NSImage(contentsOfFile: path)
    imageView.image = image
    // 실제 크기(배율 1)는 이미지 픽셀 하나가 화면 픽셀 하나가 되는 크기다.
    let rep = image?.representations.first
    let scale = backingScaleFactor
    let px = NSSize(width: CGFloat(rep?.pixelsWide ?? 0), height: CGFloat(rep?.pixelsHigh ?? 0))
    let size = px.width > 0 ? NSSize(width: px.width / scale, height: px.height / scale) : (image?.size ?? .zero)
    imageView.frame = NSRect(origin: .zero, size: size)
    fit()
    let name = (originalPath as NSString).lastPathComponent
    title = files.count > 1 ? "\(index + 1) / \(files.count)  ·  \(name)" : name
  }

  /** 창 안에 이미지 전체가 들어오게 줄인다. 창보다 작은 이미지는 키우지 않는다. */
  func fit() {
    let doc = imageView.frame.size, view = scrollView.contentSize
    guard doc.width > 0, doc.height > 0 else { return }
    scrollView.magnification = min(1, view.width / doc.width, view.height / doc.height)
    fitted = true
    scrollTop()
  }

  func actual() {
    scrollView.magnification = 1
    fitted = false
    scrollTop()
  }

  func zoom(_ factor: CGFloat) {
    let clip = scrollView.contentView
    let center = NSPoint(x: clip.bounds.midX, y: clip.bounds.midY)
    scrollView.setMagnification(scrollView.magnification * factor, centeredAt: center)
    fitted = false
  }

  func scrollTop() {
    let clip = scrollView.contentView
    let doc = imageView.frame
    clip.scroll(to: NSPoint(x: (doc.width - clip.bounds.width) / 2 > 0 ? 0 : clip.bounds.origin.x, y: doc.height - clip.bounds.height))
    scrollView.reflectScrolledClipView(clip)
  }

  @objc func toggleFit() { fitted ? actual() : fit() }

  var originalPath: String { index < originals.count ? originals[index] : files[index] }

  @objc func copyCurrent() {
    toastLabel.stringValue = copyImage(originalPath) ? "복사했습니다" : "복사하지 못했습니다"
    toast.isHidden = false
    hideToast?.cancel()
    let work = DispatchWorkItem { [weak self] in self?.toast.isHidden = true }
    hideToast = work
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5, execute: work)
  }

  override func keyDown(with event: NSEvent) {
    switch event.keyCode {
    case 24: return zoom(1.25)
    case 27: return zoom(0.8)
    case 29: return toggleFit()
    default: break
    }
    if event.modifierFlags.contains(.command) { return super.keyDown(with: event) }
    switch event.keyCode {
    case 123, 126: show(index - 1)
    case 124, 125: show(index + 1)
    case 53, 49, 12: NSApp.terminate(nil)
    default: super.keyDown(with: event)
    }
  }
}

final class Delegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
  let start: Int
  let files: [String]
  let originals: [String]
  var window: ViewerWindow!

  init(start: Int, files: [String], originals: [String]) {
    self.start = start
    self.files = files
    self.originals = originals
  }

  func applicationDidFinishLaunching(_ note: Notification) {
    let mouse = NSEvent.mouseLocation
    let screen = NSScreen.screens.first { $0.frame.contains(mouse) } ?? NSScreen.main!
    let area = screen.visibleFrame
    let size = NSSize(width: area.width * 0.9, height: area.height * 0.9)
    let rect = NSRect(x: area.midX - size.width / 2, y: area.midY - size.height / 2, width: size.width, height: size.height)
    window = ViewerWindow(contentRect: rect, styleMask: [.titled, .closable, .resizable, .miniaturizable], backing: .buffered, defer: false)
    window.files = files
    window.originals = originals
    window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    window.delegate = self
    window.backgroundColor = NSColor(white: 0.1, alpha: 1)
    window.appearance = NSAppearance(named: .darkAqua)

    let content = NSView()
    window.contentView = content
    let sv = window.scrollView
    sv.contentView = CenterClip()
    sv.drawsBackground = false
    sv.hasVerticalScroller = true
    sv.hasHorizontalScroller = true
    sv.autohidesScrollers = true
    sv.allowsMagnification = true
    sv.minMagnification = 0.05
    sv.maxMagnification = 8
    sv.translatesAutoresizingMaskIntoConstraints = false
    let iv = window.imageView
    iv.imageScaling = .scaleAxesIndependently
    sv.documentView = iv
    content.addSubview(sv)
    let twice = NSClickGestureRecognizer(target: window, action: #selector(ViewerWindow.toggleFit))
    twice.numberOfClicksRequired = 2
    sv.addGestureRecognizer(twice)

    // 단추는 포커스를 받지 않는다. Space 가 단추를 누르지 않고 창을 닫게 하려는 것이다.
    let button = NSButton(title: "이미지 복사", target: window, action: #selector(ViewerWindow.copyCurrent))
    button.bezelStyle = .rounded
    button.refusesFirstResponder = true
    button.keyEquivalent = "c"
    button.keyEquivalentModifierMask = .command
    button.toolTip = "원본 이미지를 클립보드에 넣는다 (⌘C)"
    button.translatesAutoresizingMaskIntoConstraints = false
    content.addSubview(button)

    let toast = window.toast
    let label = window.toastLabel
    label.font = .systemFont(ofSize: 15, weight: .medium)
    label.textColor = .white
    label.translatesAutoresizingMaskIntoConstraints = false
    toast.addSubview(label)
    toast.wantsLayer = true
    toast.layer?.backgroundColor = NSColor(white: 0, alpha: 0.75).cgColor
    toast.layer?.cornerRadius = 8
    toast.isHidden = true
    toast.translatesAutoresizingMaskIntoConstraints = false
    content.addSubview(toast)

    NSLayoutConstraint.activate([
      sv.leadingAnchor.constraint(equalTo: content.leadingAnchor),
      sv.trailingAnchor.constraint(equalTo: content.trailingAnchor),
      sv.topAnchor.constraint(equalTo: content.topAnchor),
      sv.bottomAnchor.constraint(equalTo: content.bottomAnchor),
      button.topAnchor.constraint(equalTo: content.topAnchor, constant: 12),
      button.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -12),
      toast.centerXAnchor.constraint(equalTo: content.centerXAnchor),
      toast.bottomAnchor.constraint(equalTo: content.bottomAnchor, constant: -24),
      label.centerYAnchor.constraint(equalTo: toast.centerYAnchor),
      label.leadingAnchor.constraint(equalTo: toast.leadingAnchor, constant: 20),
      label.trailingAnchor.constraint(equalTo: toast.trailingAnchor, constant: -20),
      toast.heightAnchor.constraint(equalToConstant: 38),
    ])

    content.layoutSubtreeIfNeeded()
    window.show(start)
    NSApp.activate(ignoringOtherApps: true)
    window.makeKeyAndOrderFront(nil)
    window.makeFirstResponder(window)
    window.orderFrontRegardless()
  }

  func windowWillClose(_ note: Notification) { NSApp.terminate(nil) }

  /** 맞춤 상태에서 창 크기를 바꾸면 다시 맞춘다. 키운 상태는 그대로 둔다. */
  func windowDidResize(_ note: Notification) { if window.fitted { window.fit() } }
}

var args = Array(CommandLine.arguments.dropFirst())
guard args.count >= 2, let start = Int(args[0]) else { exit(2) }
args.removeFirst()
var files = args
var originals: [String] = []
if let sep = args.firstIndex(of: "--") {
  files = Array(args[..<sep])
  originals = Array(args[(sep + 1)...])
  if originals.count != files.count { originals = [] }
}
guard !files.isEmpty else { exit(2) }
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = Delegate(start: start, files: files, originals: originals)
app.delegate = delegate
app.run()
