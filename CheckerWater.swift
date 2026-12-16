// CheckerWater: shows web/index.html as a live desktop wallpaper, one window per screen,
// sitting just below the desktop icons. Each screen runs its own simulation and renders at
// that screen's own refresh rate (no video, so no frame-rate mismatch).
//
// The host also feeds the pointer position to the page (the wallpaper never receives mouse
// events itself), pauses rendering while screens sleep or the session is locked, and rebuilds
// when displays change.

import Cocoa
import WebKit

let exeDir = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath().deletingLastPathComponent()
// Inside an app bundle the page is in Contents/Resources/web; in the source folder it sits beside the binary.
let webDir: URL = {
    if let r = Bundle.main.resourceURL?.appendingPathComponent("web"),
       FileManager.default.fileExists(atPath: r.appendingPathComponent("index.html").path) { return r }
    return exeDir.appendingPathComponent("web")
}()
let indexURL = webDir.appendingPathComponent("index.html")

func log(_ s: String) {
    FileHandle.standardError.write(("\(Date()) " + s + "\n").data(using: .utf8)!)
}

final class LogHandler: NSObject, WKScriptMessageHandler {
    let tag: String
    init(tag: String) { self.tag = tag }
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        log("[\(tag)] \(m.body)")
    }
}

/// Turns WebKit feature flags on or off through WKPreferences' feature list (SPI on macOS;
/// used only for this local wallpaper). Unknown keys are ignored.
func setWebKitFeature(_ prefs: WKPreferences, key: String, enabled: Bool) {
    let featuresSel = NSSelectorFromString("_features")
    let setSel = NSSelectorFromString("_setEnabled:forFeature:")
    guard WKPreferences.responds(to: featuresSel), prefs.responds(to: setSel),
          let list = (WKPreferences.self as AnyObject).perform(featuresSel)?.takeUnretainedValue() as? [NSObject],
          let feature = list.first(where: { ($0.value(forKey: "key") as? String) == key }) else {
        log("feature \(key): not available"); return
    }
    typealias Fn = @convention(c) (AnyObject, Selector, Bool, AnyObject) -> Void
    let fn = unsafeBitCast(prefs.method(for: setSel), to: Fn.self)
    fn(prefs, setSel, enabled, feature)
    log("feature \(key) = \(enabled)")
}

/// Receives the droplet's messages from a page ("ready", "leave left/right") and hands them to the app.
final class DropletHandler: NSObject, WKScriptMessageHandler {
    weak var app: App?
    let index: Int
    init(app: App, index: Int) { self.app = app; self.index = index }
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        guard let body = m.body as? [String: Any] else { return }
        DispatchQueue.main.async { self.app?.dropletMessage(from: self.index, body) }
    }
}

final class WallWindow: NSWindow {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

final class Wall {
    let screen: NSScreen
    let window: WallWindow
    let web: WKWebView
    var lastPointer = CGPoint(x: -1, y: -1)
    var lastInside = false

    var visible = true
    var userPaused = false

    init(screen: NSScreen, index: Int, app: App) {
        self.screen = screen
        window = WallWindow(contentRect: screen.frame, styleMask: .borderless, backing: .buffered, defer: false, screen: screen)
        window.setFrame(screen.frame, display: false)
        window.level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.desktopIconWindow)) - 1)
        window.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle, .fullScreenNone]
        window.ignoresMouseEvents = true
        window.isOpaque = true
        window.hasShadow = false
        window.backgroundColor = NSColor(calibratedRed: 0.84, green: 0.87, blue: 0.89, alpha: 1)
        window.isReleasedWhenClosed = false

        let config = WKWebViewConfiguration()
        let hz = screen.maximumFramesPerSecond
        config.userContentController.add(LogHandler(tag: "screen \(index) \(hz)Hz"), name: "log")
        config.userContentController.add(DropletHandler(app: app, index: index), name: "droplet")
        // Render at the screen's own refresh rate instead of WebKit's default ~60fps cap,
        // and make sure WebGPU is on.
        setWebKitFeature(config.preferences, key: "PreferPageRenderingUpdatesNear60FPSEnabled", enabled: false)
        setWebKitFeature(config.preferences, key: "WebGPUEnabled", enabled: true)
        web = WKWebView(frame: NSRect(origin: .zero, size: screen.frame.size), configuration: config)
        web.autoresizingMask = [.width, .height]
        web.setValue(false, forKey: "drawsBackground")
        window.contentView = web
        web.loadFileURL(indexURL, allowingReadAccessTo: webDir)
        window.orderFront(nil)
        log("screen \(index): \(Int(screen.frame.width))x\(Int(screen.frame.height)) pt, scale \(screen.backingScaleFactor), \(hz)Hz, window \(window.windowNumber)")
    }

    /// Sends the pointer, in this screen's top-left CSS coordinates, only when it changed.
    func updatePointer(_ global: CGPoint) {
        let f = screen.frame
        let inside = f.contains(global)
        let p = CGPoint(x: global.x - f.minX, y: f.maxY - global.y)
        if inside == lastInside && (!inside || (abs(p.x - lastPointer.x) < 0.25 && abs(p.y - lastPointer.y) < 0.25)) { return }
        lastInside = inside
        lastPointer = p
        web.evaluateJavaScript("window.setPointer && window.setPointer(\(p.x), \(p.y), \(inside))")
    }

    /// Draws only while some of this screen's desktop is visible and the session is active.
    func applyPause() {
        web.evaluateJavaScript("window.setPaused && window.setPaused(\(userPaused || !visible))")
    }
    func setPaused(_ paused: Bool) { userPaused = paused; applyPause() }
    func js(_ code: String) { web.evaluateJavaScript(code) }

    deinit { }
    func close() {
        web.configuration.userContentController.removeScriptMessageHandler(forName: "log")
        web.configuration.userContentController.removeScriptMessageHandler(forName: "droplet")
        window.orderOut(nil)
        window.close()
    }
}

final class App: NSObject, NSApplicationDelegate, NSMenuDelegate {
    var walls: [Wall] = []
    var statusItem: NSStatusItem?
    var clickMonitor: Any?
    var petState: [String: Any] = [:]
    let hungerItem = NSMenuItem(title: "Hunger: …", action: nil, keyEquivalent: "")
    let moodItem = NSMenuItem(title: "Mood: …", action: nil, keyEquivalent: "")
    let messItem = NSMenuItem(title: "Plaza: clean", action: nil, keyEquivalent: "")
    let cleanItem = NSMenuItem(title: "Clean Up", action: #selector(petClean), keyEquivalent: "")
    var styleItems: [NSMenuItem] = []
    var pointerTimer: Timer?
    var rebuildWork: DispatchWorkItem?

    func applicationDidFinishLaunching(_ n: Notification) {
        if let saved = UserDefaults.standard.string(forKey: "pet"),
           let obj = try? JSONSerialization.jsonObject(with: Data(saved.utf8)) as? [String: Any] { petState = obj }
        setUpMenu()
        setUpClicks()
        rebuild()
        // The wallpaper never gets mouse events, so poll the pointer position (needs no permission).
        pointerTimer = Timer(timeInterval: 1.0 / 120.0, repeats: true) { [weak self] _ in
            let p = NSEvent.mouseLocation
            self?.walls.forEach { $0.updatePointer(p) }
        }
        RunLoop.main.add(pointerTimer!, forMode: .common)

        let nc = NSWorkspace.shared.notificationCenter
        nc.addObserver(self, selector: #selector(pause), name: NSWorkspace.screensDidSleepNotification, object: nil)
        nc.addObserver(self, selector: #selector(resume), name: NSWorkspace.screensDidWakeNotification, object: nil)
        nc.addObserver(self, selector: #selector(pause), name: NSWorkspace.sessionDidResignActiveNotification, object: nil)
        nc.addObserver(self, selector: #selector(resume), name: NSWorkspace.sessionDidBecomeActiveNotification, object: nil)
        nc.addObserver(self, selector: #selector(scheduleRebuild), name: NSWorkspace.activeSpaceDidChangeNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(scheduleRebuild),
                                               name: NSApplication.didChangeScreenParametersNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(powerChanged), name: .NSProcessInfoPowerStateDidChange, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(powerChanged), name: ProcessInfo.thermalStateDidChangeNotification, object: nil)
    }

    // ---- One droplet across all screens ----
    var dropletAt = 0

    /// The screen to the left or right of screen i, by how the displays are arranged.
    func neighbor(of i: Int, side: String) -> Int? {
        let f = walls[i].screen.frame
        let others = walls.indices.filter { $0 != i }.filter {
            let g = walls[$0].screen.frame
            let overlapsY = g.maxY > f.minY && g.minY < f.maxY
            return overlapsY && (side == "left" ? g.midX < f.midX : g.midX > f.midX)
        }
        return others.min { abs(walls[$0].screen.frame.midX - f.midX) < abs(walls[$1].screen.frame.midX - f.midX) }
    }

    func dropletMessage(from i: Int, _ body: [String: Any]) {
        guard i < walls.count else { return }
        if body["ready"] != nil {
            // It stays home: no neighbours are offered, so it never leaps off to another screen.
            // (Pass the real neighbours here to let it travel: see neighbor(of:side:).)
            walls[i].js("window.setNeighbors && window.setNeighbors(false, false)")
            walls[i].js("window.dropletHome && window.dropletHome(\(i == dropletAt))")
            if i == dropletAt, let data = try? JSONSerialization.data(withJSONObject: petState),
               let json = String(data: data, encoding: .utf8), !petState.isEmpty {
                walls[i].js("window.petRestore && window.petRestore(\(json))")
            }
            sendPower(to: walls[i])
        } else if let pet = body["pet"] as? [String: Any], i == dropletAt {
            petState = pet
            if let data = try? JSONSerialization.data(withJSONObject: pet), let json = String(data: data, encoding: .utf8) {
                UserDefaults.standard.set(json, forKey: "pet")
            }
            updateMenu()
        } else if let side = body["leave"] as? String, i == dropletAt {
            if let j = neighbor(of: i, side: side) {
                dropletAt = j
                let from = side == "left" ? "right" : "left"   // leaving left means entering the next screen from its right
                log("droplet: screen \(i) -> \(j)")
                walls[j].js("window.dropletArrive && window.dropletArrive('\(from)')")
            } else {
                walls[i].js("window.dropletArrive && window.dropletArrive('\(side)')")
            }
        }
    }

    // ---- The pet: a menu-bar menu, and clicks on the desktop ----
    func setUpMenu() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        item.button?.image = NSImage(systemSymbolName: "drop.fill", accessibilityDescription: "Checker Water droplet")
        let menu = NSMenu()
        menu.delegate = self
        for i in [hungerItem, moodItem, messItem] { i.isEnabled = false; menu.addItem(i) }
        menu.addItem(.separator())
        for (title, sel, sym) in [("Feed", #selector(petFeed), "fork.knife"), ("Pet", #selector(petPet), "hand.raised.fill")] {
            let m = NSMenuItem(title: title, action: sel, keyEquivalent: "")
            m.image = NSImage(systemSymbolName: sym, accessibilityDescription: nil)
            m.target = self; menu.addItem(m)
        }
        cleanItem.image = NSImage(systemSymbolName: "sparkles", accessibilityDescription: nil)
        cleanItem.target = self; menu.addItem(cleanItem)
        let battle = NSMenuItem(title: "Battle!", action: #selector(petBattle), keyEquivalent: "")
        battle.image = NSImage(systemSymbolName: "bolt.fill", accessibilityDescription: nil)
        battle.target = self; menu.addItem(battle)
        menu.addItem(.separator())
        // Looks for the two characters; the keys match web/styles.js.
        for (title, kind, options) in [("Droplet Style", "droplet", [("ocean", "Ocean"), ("mint", "Mint"), ("berry", "Berry"), ("sunny", "Sunny")]),
                                       ("Helper Style", "helper", [("elf", "Elf"), ("snowy", "Snowy"), ("gold", "Gold"), ("night", "Night")])] {
            let sub = NSMenu(), parent = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            sub.autoenablesItems = false
            for (key, name) in options {
                let m = NSMenuItem(title: name, action: #selector(pickStyle(_:)), keyEquivalent: "")
                m.representedObject = [kind, key]; m.target = self; sub.addItem(m); styleItems.append(m)
            }
            parent.submenu = sub; menu.addItem(parent)
        }
        menu.autoenablesItems = false
        item.menu = menu
        statusItem = item
        updateMenu()
    }
    func menuWillOpen(_ menu: NSMenu) { updateMenu() }
    func updateMenu() {
        let hunger = petState["hunger"] as? Double ?? 0.35
        let happy = petState["happy"] as? Double ?? 0.75
        let poops = (petState["poops"] as? [Any])?.count ?? 0
        hungerItem.title = "Hunger: " + (hunger < 0.3 ? "Full" : hunger < 0.6 ? "Peckish" : hunger < 0.8 ? "Hungry" : "Starving")
        moodItem.title = "Mood: " + (happy > 0.7 ? "Happy" : happy > 0.45 ? "Content" : happy > 0.25 ? "Grumpy" : "Sad")
        messItem.title = poops == 0 ? "Plaza: clean" : "Plaza: \(poops) mess\(poops == 1 ? "" : "es")"
        cleanItem.isEnabled = poops > 0
        let style = petState["style"] as? [String: String] ?? [:]
        for m in styleItems { if let p = m.representedObject as? [String] { m.state = (style[p[0]] ?? (p[0] == "droplet" ? "ocean" : "elf")) == p[1] ? .on : .off } }
    }
    func toDroplet(_ code: String) { if dropletAt < walls.count { walls[dropletAt].js(code) } }
    @objc func petFeed() { toDroplet("window.petFeed && window.petFeed()") }
    @objc func petPet() { toDroplet("window.petPet && window.petPet()") }
    @objc func petClean() { toDroplet("window.petClean && window.petClean()") }
    @objc func petBattle() { toDroplet("window.petBattle && window.petBattle()") }
    @objc func pickStyle(_ sender: NSMenuItem) {
        guard let p = sender.representedObject as? [String], p.count == 2 else { return }
        toDroplet("window.setStyle && window.setStyle('\(p[0])', '\(p[1])')")
    }

    /// A click on the bare desktop of the droplet's screen sends it there. Clicks on windows, the Dock
    /// or the menu bar are left alone. (A global mouse monitor needs no special permission.)
    func setUpClicks() {
        clickMonitor = NSEvent.addGlobalMonitorForEvents(matching: .leftMouseDown) { [weak self] _ in
            guard let self = self else { return }
            let p = NSEvent.mouseLocation
            guard self.dropletAt < self.walls.count else { return }
            let blocker = self.blockingWindow(at: p)
            let f = self.walls[self.dropletAt].screen.frame
            log("click at \(Int(p.x)),\(Int(p.y)) on droplet screen: \(f.contains(p)) blocked by: \(blocker ?? "nothing")")
            guard blocker == nil, f.contains(p) else { return }
            self.toDroplet("window.petGoto && window.petGoto(\(p.x - f.minX), \(f.maxY - p.y))")
        }
    }
    /// The window (owner and layer) covering a point, or nil if the point shows the bare desktop.
    func blockingWindow(at p: NSPoint) -> String? {
        guard let primary = NSScreen.screens.first else { return "no screen" }
        let cg = CGPoint(x: p.x, y: primary.frame.maxY - p.y)   // window bounds use a top-left origin
        let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        for w in list {
            guard let layer = w[kCGWindowLayer as String] as? Int, layer >= 0,
                  let alpha = w[kCGWindowAlpha as String] as? Double, alpha > 0.01,
                  let bd = w[kCGWindowBounds as String] as? [String: Any],
                  let r = CGRect(dictionaryRepresentation: bd as CFDictionary) else { continue }
            // The Dock keeps an invisible full-screen window over each display (for showing the desktop
            // and Mission Control). It is not something the user sees, so clicks pass it.
            let owner = w[kCGWindowOwnerName as String] as? String ?? ""
            if owner == "Dock", NSScreen.screens.contains(where: { r.width >= $0.frame.width - 1 && r.height >= $0.frame.height - 1 }) { continue }
            if r.contains(cg) { return "\(w[kCGWindowOwnerName as String] as? String ?? "?") layer \(layer) \(Int(r.width))x\(Int(r.height))" }
        }
        return nil
    }

    // ---- Power: hidden screens stop; Low Power Mode or heat halves the work ----
    @objc func occlusionChanged(_ n: Notification) {
        guard let win = n.object as? NSWindow, let w = walls.first(where: { $0.window === win }) else { return }
        let vis = win.occlusionState.contains(.visible)
        if vis != w.visible { w.visible = vis; w.applyPause(); log("screen \(w.screen.localizedName): \(vis ? "visible, drawing" : "covered, paused")") }
    }
    var saver: Bool {
        ProcessInfo.processInfo.isLowPowerModeEnabled || ProcessInfo.processInfo.thermalState.rawValue >= ProcessInfo.ThermalState.serious.rawValue
    }
    func sendPower(to w: Wall) { w.js("window.setSaver && window.setSaver(\(saver))") }
    @objc func powerChanged() { DispatchQueue.main.async { log("power saver: \(self.saver)"); self.walls.forEach { self.sendPower(to: $0) } } }

    @objc func pause() { log("pause"); walls.forEach { $0.setPaused(true) } }
    @objc func resume() { log("resume"); walls.forEach { $0.setPaused(false) } }

    @objc func scheduleRebuild() {
        rebuildWork?.cancel()
        let w = DispatchWorkItem { [weak self] in self?.rebuildIfScreensChanged() }
        rebuildWork = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.0, execute: w)
    }

    func rebuildIfScreensChanged() {
        let now = NSScreen.screens.map { "\($0.frame)\($0.backingScaleFactor)\($0.maximumFramesPerSecond)" }
        let had = walls.map { "\($0.screen.frame)\($0.screen.backingScaleFactor)\($0.screen.maximumFramesPerSecond)" }
        if now != had { rebuild() } else { walls.forEach { $0.window.orderFront(nil) } }
    }

    func rebuild() {
        walls.forEach { $0.close() }
        walls = NSScreen.screens.enumerated().map { Wall(screen: $0.element, index: $0.offset, app: self) }
        // The droplet lives on the leftmost screen (with one screen, that screen).
        dropletAt = walls.indices.min { walls[$0].screen.frame.minX < walls[$1].screen.frame.minX } ?? 0
        for w in walls {
            NotificationCenter.default.addObserver(self, selector: #selector(occlusionChanged(_:)),
                                                   name: NSWindow.didChangeOcclusionStateNotification, object: w.window)
        }
        log("screens \(walls.count)")
    }
}

guard FileManager.default.fileExists(atPath: indexURL.path) else {
    log("missing \(indexURL.path)"); exit(1)
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = App()
app.delegate = delegate
app.run()
