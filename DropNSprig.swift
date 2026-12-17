// DropNSprig: shows web/index.html as a live desktop wallpaper, one window per screen,
// sitting just below the desktop icons. Each screen runs its own simulation and renders at
// that screen's own refresh rate (no video, so no frame-rate mismatch).
//
// The host also feeds the pointer position to the page (the wallpaper never receives mouse
// events itself), pauses rendering while screens sleep or the session is locked, and rebuilds
// when displays change.
//
// It never traps anyone: the menu-bar droplet can turn the live wallpaper off (the normal desktop
// picture shows again), set a still DropNSprig picture, open the system Wallpaper settings, quit
// or uninstall. If the desktop picture is changed in System Settings, Finder or Photos while it runs,
// it steps aside on its own so the new picture shows.

import Cocoa
import WebKit
import ServiceManagement

let exeDir = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath().deletingLastPathComponent()
// Inside an app bundle the page is in Contents/Resources/web; in the source folder it sits beside the binary.
let webDir: URL = {
    if let r = Bundle.main.resourceURL?.appendingPathComponent("web"),
       FileManager.default.fileExists(atPath: r.appendingPathComponent("index.html").path) { return r }
    return exeDir.appendingPathComponent("web")
}()
let indexURL = webDir.appendingPathComponent("index.html")

/// The installed app logs to ~/Library/Logs/DropNSprig.log; the development binary to stderr.
let logFile: FileHandle? = {
    guard Bundle.main.bundleIdentifier != nil else { return nil }
    let url = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/DropNSprig.log")
    if let a = try? FileManager.default.attributesOfItem(atPath: url.path), (a[.size] as? Int ?? 0) > 2_000_000 {
        try? FileManager.default.removeItem(at: url)
    }
    if !FileManager.default.fileExists(atPath: url.path) { FileManager.default.createFile(atPath: url.path, contents: nil) }
    let h = try? FileHandle(forWritingTo: url); h?.seekToEndOfFile(); return h
}()
func log(_ s: String) {
    let line = ("\(Date()) " + s + "\n").data(using: .utf8)!
    if let f = logFile { f.write(line) } else { FileHandle.standardError.write(line) }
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
    var homeItems: [NSMenuItem] = []
    var pointerTimer: Timer?
    var rebuildWork: DispatchWorkItem?
    let liveItem = NSMenuItem(title: "Live Wallpaper", action: #selector(toggleLive), keyEquivalent: "")
    let loginItem = NSMenuItem(title: "Open at Login", action: #selector(toggleLogin), keyEquivalent: "")
    var petItems: [NSMenuItem] = []
    var wallpaperTimer: Timer?
    var pictureBaseline: [String: String] = [:]
    var recentPickerApp = Date.distantPast
    let defaults = UserDefaults.standard
    var live: Bool {
        get { defaults.object(forKey: "live") as? Bool ?? true }
        set { defaults.set(newValue, forKey: "live") }
    }
    /// Set when this copy was started by the 1.x launch agent (it restarts the app if it simply exits).
    let legacyLabel = "local.checker-water"
    var fromLegacyAgent: Bool { ProcessInfo.processInfo.environment["XPC_SERVICE_NAME"] == legacyLabel }

    func applicationDidFinishLaunching(_ n: Notification) {
        migrateOldSettings()
        retireLegacyAgent()
        registerLoginOnce()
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
        watchDesktopPicture()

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
            } else if i == dropletAt, petState.isEmpty {
                walls[i].js("window.petFresh && window.petFresh()")   // a new owner: a random home form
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
        item.button?.image = NSImage(systemSymbolName: "drop.fill", accessibilityDescription: "DropNSprig")
        let menu = NSMenu()
        menu.delegate = self
        liveItem.target = self; menu.addItem(liveItem)
        for (title, sel) in [("Use Still DropNSprig Picture", #selector(useStill)),
                             ("Choose Another Wallpaper…", #selector(openWallpaperSettings))] {
            let m = NSMenuItem(title: title, action: sel, keyEquivalent: ""); m.target = self; menu.addItem(m)
        }
        menu.addItem(.separator())
        for i in [hungerItem, moodItem, messItem] { i.isEnabled = false; menu.addItem(i) }
        menu.addItem(.separator())
        for (title, sel, sym) in [("Feed", #selector(petFeed), "fork.knife"), ("Pet", #selector(petPet), "hand.raised.fill")] {
            let m = NSMenuItem(title: title, action: sel, keyEquivalent: "")
            m.image = NSImage(systemSymbolName: sym, accessibilityDescription: nil)
            m.target = self; menu.addItem(m); petItems.append(m)
        }
        cleanItem.image = NSImage(systemSymbolName: "sparkles", accessibilityDescription: nil)
        cleanItem.target = self; menu.addItem(cleanItem)
        let battle = NSMenuItem(title: "Battle!", action: #selector(petBattle), keyEquivalent: "")
        battle.image = NSImage(systemSymbolName: "bolt.fill", accessibilityDescription: nil)
        battle.target = self; menu.addItem(battle); petItems.append(battle)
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
        // The droplet's favourite (home) form: picked at random for a new droplet, and the owner can choose another.
        let favSub = NSMenu(), fav = NSMenuItem(title: "Favourite Form", action: nil, keyEquivalent: "")
        favSub.autoenablesItems = false
        for (key, name) in [("halo", "Angelic"), ("cube", "Cubey"), ("frost", "Frosty"), ("ghost", "Ghostly"), ("glow", "Glowing"), ("imp", "Impish"),
                            ("prickly", "Prickly"), ("rainbow", "Rainbow"), ("star", "Starry"), ("stormy", "Stormy"), ("sugar", "Sugar rush")] {
            let m = NSMenuItem(title: name, action: #selector(pickHome(_:)), keyEquivalent: "")
            m.representedObject = key; m.target = self; favSub.addItem(m); homeItems.append(m)
        }
        fav.submenu = favSub; menu.addItem(fav)
        menu.addItem(.separator())
        loginItem.target = self; menu.addItem(loginItem)
        let un = NSMenuItem(title: "Uninstall DropNSprig…", action: #selector(uninstall), keyEquivalent: "")
        un.target = self; menu.addItem(un)
        let q = NSMenuItem(title: "Quit DropNSprig", action: #selector(quit), keyEquivalent: "q")
        q.target = self; menu.addItem(q)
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
        cleanItem.isEnabled = poops > 0 && live
        liveItem.state = live ? .on : .off
        petItems.forEach { $0.isEnabled = live }
        loginItem.state = loginOn ? .on : .off
        loginItem.isEnabled = Bundle.main.bundleIdentifier != nil
        let style = petState["style"] as? [String: String] ?? [:]
        let home = petState["home"] as? String
        for m in homeItems { m.state = (m.representedObject as? String) == home ? .on : .off; m.isEnabled = live }
        for m in styleItems { if let p = m.representedObject as? [String] { m.state = (style[p[0]] ?? (p[0] == "droplet" ? "ocean" : "elf")) == p[1] ? .on : .off } }
    }
    func toDroplet(_ code: String) { if dropletAt < walls.count { walls[dropletAt].js(code) } }
    @objc func petFeed() { toDroplet("window.petFeed && window.petFeed()") }
    @objc func petPet() { toDroplet("window.petPet && window.petPet()") }
    @objc func petClean() { toDroplet("window.petClean && window.petClean()") }
    @objc func petBattle() { toDroplet("window.petBattle && window.petBattle()") }
    @objc func pickHome(_ sender: NSMenuItem) {
        guard let k = sender.representedObject as? String else { return }
        toDroplet("window.petHome && window.petHome('\(k)')")
    }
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
        walls = []
        guard live else { log("live wallpaper off"); updateMenu(); return }
        walls = NSScreen.screens.enumerated().map { Wall(screen: $0.element, index: $0.offset, app: self) }
        // The droplet lives on the leftmost screen (with one screen, that screen).
        dropletAt = walls.indices.min { walls[$0].screen.frame.minX < walls[$1].screen.frame.minX } ?? 0
        for w in walls {
            NotificationCenter.default.addObserver(self, selector: #selector(occlusionChanged(_:)),
                                                   name: NSWindow.didChangeOcclusionStateNotification, object: w.window)
        }
        log("screens \(walls.count)")
        pictureBaseline = currentPictures()
        updateMenu()
    }

    // ---- Getting out of the way: the system wallpaper always stays reachable ----

    /// The desktop picture each screen is set to in System Settings (hidden behind us while live).
    func currentPictures() -> [String: String] {
        var d: [String: String] = [:]
        for s in NSScreen.screens { d[s.localizedName] = NSWorkspace.shared.desktopImageURL(for: s)?.path ?? "" }
        return d
    }
    /// A changed desktop picture means the person chose another wallpaper: step aside so it shows.
    /// Only changes made from the apps that set pictures count, so a rotating picture doesn't.
    func watchDesktopPicture() {
        let pickers: Set<String> = ["com.apple.systempreferences", "com.apple.finder", "com.apple.Photos",
                                    "com.apple.Preview", "com.apple.Safari", "com.apple.wallpaper"]
        wallpaperTimer = Timer(timeInterval: 1.0, repeats: true) { [weak self] _ in
            guard let self = self else { return }
            if let id = NSWorkspace.shared.frontmostApplication?.bundleIdentifier, pickers.contains(id) { self.recentPickerApp = Date() }
            guard self.live, !self.walls.isEmpty else { return }
            let now = self.currentPictures()
            guard now != self.pictureBaseline else { return }
            let byPerson = Date().timeIntervalSince(self.recentPickerApp) < 15
            log("desktop picture changed (by person: \(byPerson))")
            if byPerson { self.stepAside(tell: true) } else { self.pictureBaseline = now }
        }
        RunLoop.main.add(wallpaperTimer!, forMode: .common)
    }
    func stepAside(tell: Bool) {
        live = false
        rebuild()
        guard tell else { return }
        NSApp.activate(ignoringOtherApps: true)
        let a = NSAlert()
        a.messageText = "DropNSprig stepped aside"
        a.informativeText = "You picked a new desktop picture, so the live wallpaper is off and your picture shows. To bring DropNSprig back, click the droplet in the menu bar and turn on Live Wallpaper."
        a.addButton(withTitle: "OK")
        a.addButton(withTitle: "Quit DropNSprig")
        if a.runModal() == .alertSecondButtonReturn { quit() }
    }
    @objc func toggleLive() { live.toggle(); rebuild() }
    @objc func openWallpaperSettings() {
        if live { live = false; rebuild() }
        recentPickerApp = Date()
        NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.Wallpaper-Settings.extension")!)
    }
    /// Sets the still DropNSprig picture (it follows the time of day) as the normal desktop picture.
    @objc func useStill() {
        guard let src = Bundle.main.url(forResource: "DropNSprig", withExtension: "heic") else { return }
        let dir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Pictures/DropNSprig")
        let dst = dir.appendingPathComponent("DropNSprig.heic")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try? FileManager.default.removeItem(at: dst)
        do { try FileManager.default.copyItem(at: src, to: dst) } catch { log("still: \(error)"); return }
        live = false
        rebuild()
        for s in NSScreen.screens { try? NSWorkspace.shared.setDesktopImageURL(dst, for: s, options: [:]) }
        pictureBaseline = currentPictures()
    }

    // ---- Login item, quitting and uninstalling ----
    var loginOn: Bool { SMAppService.mainApp.status == .enabled }
    func registerLoginOnce() {
        guard Bundle.main.bundleIdentifier != nil, !defaults.bool(forKey: "loginAsked") else { return }
        defaults.set(true, forKey: "loginAsked")
        do { try SMAppService.mainApp.register(); log("login item on") } catch { log("login item: \(error)") }
    }
    @objc func toggleLogin() {
        do { if loginOn { try SMAppService.mainApp.unregister() } else { try SMAppService.mainApp.register() } }
        catch { log("login item: \(error)") }
        updateMenu()
    }
    func launchctl(_ args: [String]) {
        let p = Process(); p.executableURL = URL(fileURLWithPath: "/bin/launchctl"); p.arguments = args
        try? p.run(); p.waitUntilExit()
    }
    /// Version 1.x installed a launch agent that kept the wallpaper running. The app replaces it.
    func retireLegacyAgent() {
        guard Bundle.main.bundleIdentifier != nil else { return }   // the bare development binary may be that agent
        let plist = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/LaunchAgents/\(legacyLabel).plist")
        guard FileManager.default.fileExists(atPath: plist.path) else { return }
        try? FileManager.default.removeItem(at: plist)
        log("removed the old launch agent")
        if !fromLegacyAgent { launchctl(["bootout", "gui/\(getuid())/\(legacyLabel)"]) }
    }
    func migrateOldSettings() {
        guard defaults.string(forKey: "pet") == nil else { return }
        for domain in ["io.github.jclarkfolklore.checker-water", "local.checker-water", "CheckerWater"] {
            if let pet = UserDefaults(suiteName: domain)?.string(forKey: "pet") { defaults.set(pet, forKey: "pet"); log("pet moved from \(domain)"); return }
        }
    }
    @objc func quit() {
        walls.forEach { $0.close() }
        if fromLegacyAgent { launchctl(["bootout", "gui/\(getuid())/\(legacyLabel)"]) }   // or it would restart us
        NSApp.terminate(nil)
    }
    @objc func uninstall() {
        NSApp.activate(ignoringOtherApps: true)
        let a = NSAlert()
        a.messageText = "Uninstall DropNSprig?"
        a.informativeText = "This stops the live wallpaper, removes it from your login items and moves the app to the Trash. Your normal desktop picture shows again."
        a.addButton(withTitle: "Uninstall")
        a.addButton(withTitle: "Cancel")
        guard a.runModal() == .alertFirstButtonReturn else { return }
        try? SMAppService.mainApp.unregister()
        let home = FileManager.default.homeDirectoryForCurrentUser
        try? FileManager.default.removeItem(at: home.appendingPathComponent("Library/LaunchAgents/\(legacyLabel).plist"))
        if Bundle.main.bundleIdentifier != nil { NSWorkspace.shared.recycle([Bundle.main.bundleURL]) { _, _ in self.quit() } }
        else { quit() }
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
