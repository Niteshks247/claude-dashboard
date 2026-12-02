// The floating bar: a small always-on-top panel that shows the dashboard's /bar page.
// It joins every Space, sits over fullscreen apps, and never takes keyboard focus from the app you are in.
import AppKit
import WebKit

let base = "http://127.0.0.1:" + (ProcessInfo.processInfo.environment["PORT"] ?? "4777")
let defaults = UserDefaults.standard

final class Panel: NSPanel {
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
}

/// Lies over the page and takes the mouse, so a click works without activating the bar and a drag moves it.
final class Overlay: NSView {
  weak var web: WKWebView?
  var makeMenu: (() -> NSMenu)?
  private var down: NSPoint?
  private var dragged = false

  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

  override func updateTrackingAreas() {
    trackingAreas.forEach(removeTrackingArea)
    addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self))
  }

  private func page(_ function: String, _ event: NSEvent) {
    let p = convert(event.locationInWindow, from: nil)
    web?.evaluateJavaScript("\(function)(\(p.x), \(bounds.height - p.y))")
  }

  override func mouseEntered(with event: NSEvent) { page("hover", event) }
  override func mouseMoved(with event: NSEvent) { page("hover", event) }
  override func mouseExited(with event: NSEvent) { web?.evaluateJavaScript("hover(-1, -1)") }
  /// Built at the moment of the right-click, for the chat the pointer is on.
  override func menu(for event: NSEvent) -> NSMenu? { makeMenu?() }

  override func mouseDown(with event: NSEvent) { down = event.locationInWindow; dragged = false }
  override func mouseDragged(with event: NSEvent) {
    guard let down, !dragged else { return }
    let p = event.locationInWindow
    if abs(p.x - down.x) + abs(p.y - down.y) > 3 { dragged = true; window?.performDrag(with: event) }
  }
  override func mouseUp(with event: NSEvent) { if !dragged { page("press", event) } }
}

final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKScriptMessageHandler {
  private let panel = Panel(contentRect: NSRect(x: 0, y: 0, width: 200, height: 32), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
  private var web: WKWebView!
  private var fitting = false
  // What the page last reported: the chat under the pointer (nil when none) and the settings the bar shares with the board.
  private var chat: [String: Any]?
  private var settings: [String: Any] = [:]
  private var dots: Bool { defaults.string(forKey: "mode") == "dots" }

  func applicationDidFinishLaunching(_ note: Notification) {
    panel.level = .statusBar
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = true
    panel.hidesOnDeactivate = false
    panel.delegate = self

    let glass = NSVisualEffectView(frame: panel.contentLayoutRect)
    glass.material = .hudWindow
    glass.blendingMode = .behindWindow
    glass.state = .active
    glass.appearance = NSAppearance(named: .vibrantDark)
    glass.wantsLayer = true
    glass.layer?.cornerRadius = 14
    glass.layer?.masksToBounds = true
    panel.contentView = glass

    let config = WKWebViewConfiguration()
    config.userContentController.add(self, name: "size")
    config.userContentController.add(self, name: "state")
    web = WKWebView(frame: glass.bounds, configuration: config)
    web.setValue(false, forKey: "drawsBackground")
    web.navigationDelegate = self
    let overlay = Overlay(frame: glass.bounds)
    overlay.web = web
    overlay.makeMenu = { [unowned self] in self.menu() }
    for view in [web!, overlay] { view.autoresizingMask = [.width, .height]; glass.addSubview(view) }
    load()
    // Another display, or a new resolution: the widest the bar may be has changed.
    NotificationCenter.default.addObserver(self, selector: #selector(load), name: NSApplication.didChangeScreenParametersNotification, object: nil)
  }

  /// The page is told how wide it may get (five sixths of the screen), so chats that do not fit wrap onto a further row.
  @objc private func load() {
    let width = Int((panel.screen ?? NSScreen.main)?.frame.width ?? 1500) * 5 / 6
    web.load(URLRequest(url: URL(string: base + "/bar?mode=" + (dots ? "dots" : "names") + "&max=\(width)")!))
  }

  // The server is not up yet (or went away while loading): try again shortly. The bar stays hidden until a page reports its size.
  private func retry() { panel.orderOut(nil); DispatchQueue.main.asyncAfter(deadline: .now() + 5) { self.load() } }
  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { retry() }
  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { retry() }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { retry() }
  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    decisionHandler(action.request.url?.absoluteString.hasPrefix(base + "/") == true ? .allow : .cancel) // only the dashboard's own page
  }

  /// The page says how big the chips are; the panel takes exactly that size, keeping its top edge and its middle where you put it.
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    if message.name == "state" {
      guard let text = message.body as? String, let state = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return }
      chat = state["chat"] as? [String: Any]
      settings = state["settings"] as? [String: Any] ?? [:]
      return
    }
    guard let size = message.body as? [String: Double], let w = size["w"], let h = size["h"], w > 0, h > 0,
          let screen = panel.screen ?? NSScreen.main else { return }
    let area = screen.visibleFrame
    let midX = defaults.object(forKey: "midX") as? Double ?? area.midX
    let top = defaults.object(forKey: "top") as? Double ?? area.maxY - 6
    let width = min(w, area.width - 16)
    let x = max(area.minX + 8, min(midX - width / 2, area.maxX - 8 - width))
    let y = min(top, area.maxY) - h // the top edge stays put: with very many chats the rows run off the bottom of the screen
    fitting = true
    panel.setFrame(NSRect(x: x, y: y, width: width, height: h), display: true)
    fitting = false
    panel.invalidateShadow()
    panel.orderFrontRegardless()
  }

  func windowDidMove(_ note: Notification) {
    if fitting { return } // only a drag by hand moves the remembered place
    defaults.set(panel.frame.midX, forKey: "midX")
    defaults.set(panel.frame.maxY, forKey: "top")
  }

  private func item(_ menu: NSMenu, _ title: String, _ action: Selector, checked: Bool = false, value: Any? = nil) {
    let item = menu.addItem(withTitle: title, action: action, keyEquivalent: "")
    item.target = self
    item.state = checked ? .on : .off
    item.representedObject = value
  }

  /// Right-click: what you can do to the chat under the pointer, then the settings shared with the board, then the bar's own.
  private func menu() -> NSMenu {
    let menu = NSMenu()
    if let chat, let id = chat["id"] as? String {
      menu.addItem(withTitle: chat["name"] as? String ?? "", action: nil, keyEquivalent: "") // a heading: no action, so greyed out
      let pinned = chat["pinned"] as? Bool ?? false
      item(menu, pinned ? "Unpin" : "Pin", #selector(patchChat(_:)), value: [id, ["pinned": !pinned]])
      let parked = chat["parked"] as? Bool ?? false
      item(menu, parked ? "Bring into play" : "Park", #selector(patchChat(_:)), value: [id, ["parked": !parked]])
      item(menu, "Rename…", #selector(rename(_:)), value: [id, chat["nickname"] as? String ?? "", chat["title"] as? String ?? ""])
      item(menu, "Hide", #selector(patchChat(_:)), value: [id, ["hidden": true]])
      menu.addItem(.separator())
    }
    let sort = settings["sort"] as? String ?? "status"
    let sorts = NSMenu()
    for (key, label) in [("status", "Status"), ("recent", "Recent"), ("name", "Name"), ("account", "Account"), ("manual", "My order")] {
      item(sorts, label, #selector(setting(_:)), checked: sort == key, value: ["sort": key])
    }
    menu.setSubmenu(sorts, for: menu.addItem(withTitle: "Sort by", action: nil, keyEquivalent: ""))
    for (key, label) in [("showIdle", "Show parked"), ("group", "Group by project"), ("notify", "Notify when a chat stops or needs you")] {
      let on = settings[key] as? Bool ?? false
      item(menu, label, #selector(setting(_:)), checked: on, value: [key: !on])
    }
    menu.addItem(.separator())
    item(menu, "Show names", #selector(toggleNames), checked: !dots)
    item(menu, "Open dashboard", #selector(openBoard))
    item(menu, "Reload", #selector(load))
    menu.addItem(.separator())
    menu.addItem(withTitle: "Quit floating bar", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "")
    return menu
  }

  /// Calls a function of the page; the arguments travel as JSON, so a chat's name can never run as script.
  private func call(_ function: String, _ args: Any...) {
    let json = args.compactMap { (try? JSONSerialization.data(withJSONObject: $0, options: [.fragmentsAllowed])).flatMap { String(data: $0, encoding: .utf8) } }
    if json.count == args.count { web.evaluateJavaScript("\(function)(\(json.joined(separator: ",")))") }
  }

  @objc private func patchChat(_ item: NSMenuItem) {
    if let v = item.representedObject as? [Any], v.count == 2 { call("patchChat", v[0], v[1]) }
  }

  @objc private func setting(_ item: NSMenuItem) {
    if let v = item.representedObject { call("setSetting", v) }
  }

  /// The bar never takes the keyboard, so the new name is asked for in a small dialog of its own.
  @objc private func rename(_ item: NSMenuItem) {
    guard let v = item.representedObject as? [String], v.count == 3 else { return }
    let alert = NSAlert()
    alert.messageText = "Rename chat"
    alert.informativeText = v[2] + "\nLeave empty to use this original name."
    let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 24))
    field.stringValue = v[1]
    field.placeholderString = v[2]
    alert.accessoryView = field
    alert.addButton(withTitle: "Save")
    alert.addButton(withTitle: "Cancel")
    alert.window.initialFirstResponder = field
    NSApp.activate(ignoringOtherApps: true)
    if alert.runModal() == .alertFirstButtonReturn { call("patchChat", v[0], ["nickname": String(field.stringValue.prefix(80))]) }
  }

  @objc private func toggleNames() {
    defaults.set(dots ? "names" : "dots", forKey: "mode")
    web.evaluateJavaScript("setMode('\(dots ? "dots" : "names")')")
  }

  @objc private func openBoard() { NSWorkspace.shared.open(URL(string: base)!) }
}

// One bar only. A plain executable has no bundle id as far as the system's list of running apps goes, so the copies are found by their file.
if let me = Bundle.main.executableURL, NSWorkspace.shared.runningApplications.contains(where: { $0.executableURL == me && $0.processIdentifier != getpid() }) { exit(0) }
let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
