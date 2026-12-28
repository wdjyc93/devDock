import Cocoa
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandler {
    private var window: NSWindow!
    private var webView: WKWebView!
    private var unifiedToolbar: NSToolbar?
    private var serverProcess: Process?
    private var outputPipe: Pipe?
    private var outputBuffer = ""
    private var didLoadApp = false
    private var webContentReady = false
    private var pendingOpenURLs: [URL] = []
    private var sigtermSource: DispatchSourceSignal?
    private var sigintSource: DispatchSourceSignal?
    private let themeDefaultsKey = "DevDockPreferredTheme"
    private let themePresetDefaultsKey = "DevDockPreferredThemePreset"

    func applicationDidFinishLaunching(_ notification: Notification) {
        sanitizeTempDirEnvironment()
        setupSignalHandlers()
        setupMenu()
        setupWindow()
        startBackendAndLoad()
    }

    private func sanitizeTempDirEnvironment() {
        guard let tmpDir = ProcessInfo.processInfo.environment["TMPDIR"], !tmpDir.isEmpty else {
            return
        }
        var isDir: ObjCBool = false
        let exists = FileManager.default.fileExists(atPath: tmpDir, isDirectory: &isDir) && isDir.boolValue
        let isStaleUpdaterDir = (tmpDir as NSString).lastPathComponent.hasPrefix("devdock-update-")
        if exists && !isStaleUpdaterDir {
            return
        }
        var buf = [CChar](repeating: 0, count: Int(PATH_MAX))
        if confstr(_CS_DARWIN_USER_TEMP_DIR, &buf, buf.count) > 0 {
            setenv("TMPDIR", String(cString: buf), 1)
        } else {
            unsetenv("TMPDIR")
        }
    }

    private func setupSignalHandlers() {
        signal(SIGTERM, SIG_IGN)
        let term = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
        term.setEventHandler {
            NSApp.terminate(nil)
        }
        term.resume()
        self.sigtermSource = term

        signal(SIGINT, SIG_IGN)
        let intr = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
        intr.setEventHandler {
            NSApp.terminate(nil)
        }
        intr.resume()
        self.sigintSource = intr
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        if let proc = serverProcess, proc.isRunning {
            proc.terminate()
            proc.waitUntilExit()
        }
    }

    // Handle files opened via Finder ("Open With DevDock" / double-click / drag onto Dock icon)
    func application(_ sender: NSApplication, open urls: [URL]) {
        if webContentReady {
            deliverFilesToWeb(urls)
        } else {
            pendingOpenURLs.append(contentsOf: urls)
        }
    }

    private func deliverFilesToWeb(_ urls: [URL]) {
        var payload: [[String: String]] = []
        for url in urls {
            guard url.isFileURL else { continue }
            guard let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
                  let size = attrs[.size] as? NSNumber,
                  size.int64Value <= 5 * 1024 * 1024 else {
                continue
            }
            if let data = try? Data(contentsOf: url),
               let content = String(data: data, encoding: .utf8) {
                payload.append([
                    "name": url.lastPathComponent,
                    "path": url.path,
                    "content": content,
                ])
            }
        }
        guard !payload.isEmpty,
              let jsonData = try? JSONSerialization.data(withJSONObject: payload, options: []),
              let jsonStr = String(data: jsonData, encoding: .utf8) else {
            return
        }
        let js = """
        (function() {
          var files = \(jsonStr);
          window.__devdockPendingFiles = (window.__devdockPendingFiles || []).concat(files);
          window.dispatchEvent(new CustomEvent('devdock:open-files', { detail: files }));
        })();
        """
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript(js, completionHandler: nil)
            self?.window?.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
        }
    }

    private func setupMenu() {
        let mainMenu = NSMenu()

        // App menu
        let appItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "关于 DevDock", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "隐藏 DevDock", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "退出 DevDock", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        mainMenu.addItem(appItem)

        // Edit menu (required for Cmd+C/V/X/A/Z to work inside WKWebView & Monaco Editor)
        let editItem = NSMenuItem()
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(NSMenuItem.separator())
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = editMenu
        mainMenu.addItem(editItem)

        // View menu
        let viewItem = NSMenuItem()
        let viewMenu = NSMenu(title: "视图")
        viewMenu.addItem(withTitle: "刷新页面", action: #selector(reloadPage), keyEquivalent: "r")
        viewMenu.addItem(NSMenuItem.separator())
        viewMenu.addItem(withTitle: "切换全屏", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
        viewItem.submenu = viewMenu
        mainMenu.addItem(viewItem)

        // Window menu
        let windowItem = NSMenuItem()
        let windowMenu = NSMenu(title: "窗口")
        windowMenu.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowMenu.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        windowItem.submenu = windowMenu
        mainMenu.addItem(windowItem)

        NSApplication.shared.mainMenu = mainMenu
    }

    private func setupWindow() {
        let config = WKWebViewConfiguration()
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")
        config.defaultWebpagePreferences.allowsContentJavaScript = true

        // Mark native macOS integrated titlebar before React mounts to avoid layout flash
        let platformScript = WKUserScript(
            source: """
            window.__DEVDOCK_MACOS_NATIVE__ = true;
            document.documentElement.dataset.devdockNative = 'macos';
            """,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        config.userContentController.addUserScript(platformScript)
        config.userContentController.add(self, name: "devdockWindow")

        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.setValue(false, forKey: "drawsBackground")

        let savedTheme = UserDefaults.standard.string(forKey: themeDefaultsKey) ?? "dark"
        let savedPreset = UserDefaults.standard.string(forKey: themePresetDefaultsKey) ?? (savedTheme == "light" ? "daylight" : "obsidian")
        let isLight = savedTheme == "light" || savedPreset == "daylight"

        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1380, height: 860),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.title = "DevDock"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.isMovableByWindowBackground = false
        let toolbar = NSToolbar(identifier: "DevDockUnifiedToolbar")
        self.unifiedToolbar = toolbar
        window.toolbar = toolbar
        if #available(macOS 11.0, *) {
            window.toolbarStyle = .unifiedCompact
            window.titlebarSeparatorStyle = .none
        }
        window.minSize = NSSize(width: 960, height: 640)
        applyWindowTheme(isLight ? "light" : "dark", preset: savedPreset)
        window.delegate = self
        window.contentView = webView
        window.center()
        window.setFrameAutosaveName("DevDockMainWindow")
        window.makeKeyAndOrderFront(nil)

        // Show clean branded loading screen matching the last selected theme
        let splashBg: String
        let splashCard: String
        let splashText: String
        let splashBorder: String
        switch savedPreset {
        case "daylight":
            splashBg = "#eceef2"; splashCard = "#ffffff"; splashText = "#475569"; splashBorder = "#e2e5ec"
        case "graphite":
            splashBg = "#1e2024"; splashCard = "#23252a"; splashText = "#adb3be"; splashBorder = "#2e3138"
        case "telemetry":
            splashBg = "#070b14"; splashCard = "#101726"; splashText = "#a8b9d0"; splashBorder = "#1f2e47"
        case "aurora":
            splashBg = "#0c1320"; splashCard = "#101929"; splashText = "#95a8c4"; splashBorder = "#1b283f"
        default:
            splashBg = "#0e0e11"; splashCard = "#131317"; splashText = "#a1a1aa"; splashBorder = "#22222a"
        }
        let loadingHTML = """
        <!doctype html>
        <html>
        <head><meta charset="utf-8"><style>
          body { margin:0; height:100vh; display:flex; align-items:center; justify-content:center;
                 background:\(splashBg); color:\(splashText); font-family:-apple-system,BlinkMacSystemFont,sans-serif; font-size:13px; }
          .wrap { display:flex; flex-direction:column; align-items:center; gap:12px; }
          .logo { width:44px; height:44px; border-radius:12px; background:linear-gradient(135deg,#3b82f6,#1d4ed8);
                  display:flex; align-items:center; justify-content:center; box-shadow:0 8px 24px rgba(37,99,235,0.28);
                  animation:pulse 1.8s ease-in-out infinite; }
          .label { padding:4px 10px; border-radius:999px; background:\(splashCard); border:1px solid \(splashBorder); font-size:12px; }
          @keyframes pulse { 0%,100% { transform:scale(1); opacity:1; } 50% { transform:scale(0.95); opacity:0.86; } }
        </style></head>
        <body>
          <div class="wrap">
            <div class="logo">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
                <polygon points="12 2 2 7 12 12 22 7 12 2"></polygon>
                <polyline points="2 17 12 22 22 17"></polyline>
                <polyline points="2 12 12 17 22 12"></polyline>
              </svg>
            </div>
            <div class="label">正在启动 DevDock...</div>
          </div>
        </body>
        </html>
        """
        webView.loadHTMLString(loadingHTML, baseURL: nil)
    }

    private func applyWindowTheme(_ theme: String, preset: String? = nil) {
        let resolvedPreset = preset ?? (theme == "light" ? "daylight" : "obsidian")
        let isLight = resolvedPreset == "daylight" || theme == "light"
        UserDefaults.standard.set(isLight ? "light" : "dark", forKey: themeDefaultsKey)
        UserDefaults.standard.set(resolvedPreset, forKey: themePresetDefaultsKey)
        window.appearance = NSAppearance(named: isLight ? .aqua : .darkAqua)
        switch resolvedPreset {
        case "daylight":
            window.backgroundColor = NSColor(srgbRed: 236.0/255.0, green: 238.0/255.0, blue: 242.0/255.0, alpha: 1.0)
        case "graphite":
            window.backgroundColor = NSColor(srgbRed: 30.0/255.0, green: 32.0/255.0, blue: 36.0/255.0, alpha: 1.0)
        case "telemetry":
            window.backgroundColor = NSColor(srgbRed: 7.0/255.0, green: 11.0/255.0, blue: 20.0/255.0, alpha: 1.0)
        case "aurora":
            window.backgroundColor = NSColor(srgbRed: 12.0/255.0, green: 19.0/255.0, blue: 32.0/255.0, alpha: 1.0)
        default:
            window.backgroundColor = NSColor(srgbRed: 14.0/255.0, green: 14.0/255.0, blue: 17.0/255.0, alpha: 1.0)
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "devdockWindow",
              let body = message.body as? [String: Any],
              let action = body["action"] as? String else {
            return
        }
        switch action {
        case "drag":
            if let evt = NSApp.currentEvent, evt.type == .leftMouseDown || evt.type == .leftMouseDragged {
                window.performDrag(with: evt)
            } else if (NSEvent.pressedMouseButtons & 1) != 0 {
                let pt = window.convertPoint(fromScreen: NSEvent.mouseLocation)
                if let synthetic = NSEvent.mouseEvent(
                    with: .leftMouseDown,
                    location: pt,
                    modifierFlags: [],
                    timestamp: ProcessInfo.processInfo.systemUptime,
                    windowNumber: window.windowNumber,
                    context: nil,
                    eventNumber: 0,
                    clickCount: 1,
                    pressure: 1.0
                ) {
                    window.performDrag(with: synthetic)
                }
            }
        case "toggleMaximize":
            window.zoom(nil)
        case "setTheme":
            if let theme = body["theme"] as? String {
                let preset = body["preset"] as? String
                applyWindowTheme(theme, preset: preset)
            }
        default:
            break
        }
    }

    @objc private func reloadPage() {
        webView.reload()
    }

    private func isPortBindable(_ port: Int) -> Bool {
        let sock = socket(AF_INET, SOCK_STREAM, 0)
        if sock < 0 { return false }
        var reuse: Int32 = 1
        setsockopt(sock, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))
        var addr = sockaddr_in()
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = in_port_t(port).bigEndian
        addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))
        let bindResult = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.bind(sock, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        close(sock)
        return bindResult == 0
    }

    private func findFreePort(start: Int = 19820) -> Int {
        // Wait briefly (up to ~1.5s) for preferred port 19820 to be released during restart/update
        // so we stay on the same origin instead of drifting to 19821.
        for attempt in 0..<15 {
            if isPortBindable(start) {
                return start
            }
            if attempt < 14 {
                Thread.sleep(forTimeInterval: 0.1)
            }
        }
        for port in (start + 1)..<(start + 100) {
            if isPortBindable(port) {
                return port
            }
        }
        return start
    }

    private func startBackendAndLoad() {
        guard let binURL = Bundle.main.url(forResource: "devdock", withExtension: nil) else {
            showAlert("启动失败", "找不到内嵌的 devdock 后端二进制文件。")
            return
        }

        let port = findFreePort(start: 19820)
        let proc = Process()
        proc.executableURL = binURL
        proc.arguments = [
            "--port", String(port),
            "--parent-pid", String(ProcessInfo.processInfo.processIdentifier),
        ]

        let pipe = Pipe()
        proc.standardOutput = pipe
        proc.standardError = pipe
        self.outputPipe = pipe
        self.serverProcess = proc

        pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            guard !data.isEmpty, let chunk = String(data: data, encoding: .utf8) else { return }
            DispatchQueue.main.async {
                self?.consumeLog(chunk)
            }
        }

        proc.terminationHandler = { [weak self] p in
            DispatchQueue.main.async {
                guard let self = self, !self.didLoadApp else { return }
                self.showAlert("DevDock 启动失败", "后端进程异常退出（exit code: \(p.terminationStatus)）。")
            }
        }

        do {
            try proc.run()
        } catch {
            showAlert("启动失败", error.localizedDescription)
        }
    }

    private func consumeLog(_ chunk: String) {
        outputBuffer += chunk
        guard !didLoadApp else { return }
        if let range = outputBuffer.range(of: #"http://127\.0\.0\.1:[0-9]+/auth\?token=[a-f0-9]+"#, options: .regularExpression) {
            let urlString = String(outputBuffer[range])
            if let url = URL(string: urlString) {
                didLoadApp = true
                webView.load(URLRequest(url: url))
            }
        }
    }

    private func showAlert(_ title: String, _ message: String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = message
        alert.alertStyle = .critical
        alert.runModal()
    }

    // Remove NSToolbar in macOS fullscreen so AppKit does not draw an empty titlebar strip over EnvTopBar
    func windowWillEnterFullScreen(_ notification: Notification) {
        window.toolbar = nil
        webView.evaluateJavaScript("document.documentElement.dataset.devdockFullscreen = 'true';", completionHandler: nil)
    }

    func windowDidEnterFullScreen(_ notification: Notification) {
        webView.evaluateJavaScript("document.documentElement.dataset.devdockFullscreen = 'true';", completionHandler: nil)
    }

    func windowDidExitFullScreen(_ notification: Notification) {
        if window.toolbar == nil, let toolbar = unifiedToolbar {
            window.toolbar = toolbar
            if #available(macOS 11.0, *) {
                window.toolbarStyle = .unifiedCompact
                window.titlebarSeparatorStyle = .none
            }
        }
        webView.evaluateJavaScript("document.documentElement.dataset.devdockFullscreen = 'false';", completionHandler: nil)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard didLoadApp,
              let host = webView.url?.host,
              host == "127.0.0.1" || host == "localhost" else {
            return
        }
        webContentReady = true
        if !pendingOpenURLs.isEmpty {
            let urls = pendingOpenURLs
            pendingOpenURLs.removeAll()
            deliverFilesToWeb(urls)
        }
    }

    // Enable <input type="file"> (Text Editor "打开文件" & SFTP "上传") inside WKWebView
    func webView(
        _ webView: WKWebView,
        runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping ([URL]?) -> Void
    ) {
        DispatchQueue.main.async { [weak self] in
            let panel = NSOpenPanel()
            panel.allowsMultipleSelection = parameters.allowsMultipleSelection
            panel.canChooseDirectories = parameters.allowsDirectories
            panel.canChooseFiles = !parameters.allowsDirectories
            panel.resolvesAliases = true

            if let win = self?.window {
                panel.beginSheetModal(for: win) { response in
                    completionHandler(response == .OK ? panel.urls : nil)
                }
            } else {
                let response = panel.runModal()
                completionHandler(response == .OK ? panel.urls : nil)
            }
        }
    }

    // Open external http/https links in default browser, and route download links to WKDownload
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let url = navigationAction.request.url,
           let scheme = url.scheme?.lowercased(),
           (scheme == "http" || scheme == "https"),
           let host = url.host?.lowercased(),
           host != "127.0.0.1" && host != "localhost" {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        if navigationAction.shouldPerformDownload {
            decisionHandler(.download)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if let httpResp = navigationResponse.response as? HTTPURLResponse {
            let disposition = (httpResp.value(forHTTPHeaderField: "Content-Disposition") ?? "").lowercased()
            if disposition.contains("attachment") {
                decisionHandler(.download)
                return
            }
        }
        if !navigationResponse.canShowMIMEType {
            decisionHandler(.download)
            return
        }
        decisionHandler(.allow)
    }

    // Handle CSV / Text / SFTP exports inside WKWebView
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        DispatchQueue.main.async { [weak self] in
            let panel = NSSavePanel()
            panel.nameFieldStringValue = suggestedFilename
            panel.canCreateDirectories = true
            panel.isExtensionHidden = false

            if let lastDir = UserDefaults.standard.string(forKey: "DevDockLastSaveDir"),
               FileManager.default.fileExists(atPath: lastDir) {
                panel.directoryURL = URL(fileURLWithPath: lastDir)
            } else if let downloadsDir = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first {
                panel.directoryURL = downloadsDir
            }

            let finish: (NSApplication.ModalResponse) -> Void = { resp in
                if resp == .OK, let dest = panel.url {
                    UserDefaults.standard.set(dest.deletingLastPathComponent().path, forKey: "DevDockLastSaveDir")
                    try? FileManager.default.removeItem(at: dest)
                    completionHandler(dest)
                } else {
                    completionHandler(nil)
                }
            }

            if let win = self?.window {
                panel.beginSheetModal(for: win, completionHandler: finish)
            } else {
                finish(panel.runModal())
            }
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        // Saved to user-selected path
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = AppDelegate()
app.delegate = delegate
app.activate(ignoringOtherApps: true)
app.run()
