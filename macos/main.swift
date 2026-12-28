import AppKit
import WebKit

final class Studio: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    private var window: NSWindow!
    private var web: WKWebView!
    private var workspace: URL!
    private var server: Process?
    private let home = URL(string: "http://127.0.0.1:18310/")!
    private var readyAttempts = 0

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        workspace = Bundle.main.bundleURL.deletingLastPathComponent()
        let config = WKWebViewConfiguration()
        config.applicationNameForUserAgent = "XianjianStudio/1.0"
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.allowsAirPlayForMediaPlayback = true
        if #available(macOS 12.3, *) {
            config.preferences.isElementFullscreenEnabled = true
        }
        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = true
        web.setValue(false, forKey: "drawsBackground")
        let visible = NSScreen.main?.visibleFrame.size ?? NSSize(width: 1440, height: 980)
        let size = NSSize(width: min(1440, visible.width - 32), height: min(940, visible.height - 70))
        window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = "弦间 · 小提琴练习室"
        window.contentView = web
        window.center()
        window.setFrameAutosaveName("ViolinStudioWindow")
        if let screen = window.screen ?? NSScreen.main {
            let usable = screen.visibleFrame
            var frame = window.frame
            frame.size.width = min(frame.width, usable.width)
            frame.size.height = min(frame.height, usable.height)
            frame.origin.x = max(usable.minX, min(frame.minX, usable.maxX - frame.width))
            frame.origin.y = max(usable.minY, min(frame.minY, usable.maxY - frame.height))
            window.setFrame(frame, display: false)
        }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        installMenu()
        showLoading("正在打开小提琴练习室…")
        if !FileManager.default.fileExists(atPath: workspace.appendingPathComponent("server.py").path) {
            showError("找不到课程项目。请把“弦间.app”放回 ViolinVideo 项目目录。")
            return
        }
        ensureServer()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    private func ensureServer() {
        if isReady() { web.load(URLRequest(url: home)); return }
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/bin/zsh")
        task.arguments = [workspace.appendingPathComponent("launch.sh").path, "--no-open"]
        task.currentDirectoryURL = workspace
        task.standardOutput = Pipe()
        task.standardError = Pipe()
        do { try task.run(); server = task }
        catch { showError("本地服务启动失败：\(error.localizedDescription)"); return }
        pollServer()
    }

    private func isReady() -> Bool {
        var request = URLRequest(url: URL(string: "http://127.0.0.1:18310/init")!)
        request.timeoutInterval = 2
        let semaphore = DispatchSemaphore(value: 0)
        var okay = false
        URLSession.shared.dataTask(with: request) { data, response, _ in
            if let response = response as? HTTPURLResponse, response.statusCode == 200,
               let data = data, let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let courses = obj["library"] as? [[String: Any]], courses.count == 310 { okay = true }
            semaphore.signal()
        }.resume()
        _ = semaphore.wait(timeout: .now() + 2.5)
        return okay
    }

    private func pollServer() {
        DispatchQueue.global(qos: .userInitiated).async {
            let okay = self.isReady()
            DispatchQueue.main.async {
                if okay { self.web.load(URLRequest(url: self.home)); return }
                self.readyAttempts += 1
                if self.readyAttempts < 40 {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { self.pollServer() }
                } else {
                    self.showError("本地服务没有启动。请查看项目中的 data/server.log。")
                }
            }
        }
    }

    private func showLoading(_ message: String) {
        web.loadHTMLString("<html><meta charset='utf-8'><style>body{background:#101014;color:#e9ddff;font:18px system-ui;display:grid;place-items:center;height:100vh;margin:0}</style>\(message)</html>", baseURL: nil)
    }
    private func showError(_ message: String) {
        showLoading(message)
        let alert = NSAlert()
        alert.messageText = "弦间无法打开"
        alert.informativeText = message
        alert.addButton(withTitle: "好")
        alert.beginSheetModal(for: window)
    }

    private func installMenu() {
        let main = NSMenu()
        let appMenu = NSMenu()
        let appItem = NSMenuItem()
        appItem.submenu = appMenu
        main.addItem(appItem)
        appMenu.addItem(withTitle: "关于弦间", action: #selector(about), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "退出弦间", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let viewItem = NSMenuItem()
        let viewMenu = NSMenu(title: "显示")
        viewItem.submenu = viewMenu
        main.addItem(viewItem)
        viewMenu.addItem(withTitle: "重新载入", action: #selector(reload), keyEquivalent: "r")
        viewMenu.addItem(withTitle: "后退", action: #selector(back), keyEquivalent: "[")
        viewMenu.addItem(withTitle: "前进", action: #selector(forward), keyEquivalent: "]")
        viewMenu.addItem(withTitle: "进入全屏", action: #selector(fullscreen), keyEquivalent: "f")
        let editItem = NSMenuItem()
        let editMenu = NSMenu(title: "编辑")
        editItem.submenu = editMenu
        main.addItem(editItem)
        editMenu.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "复制", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        let practice = NSMenu(title: "练习工具")
        let practiceItem = NSMenuItem()
        practiceItem.submenu = practice
        main.addItem(practiceItem)
        for (index, entry) in [("记笔记", "note"), ("节拍器", "met"), ("定音", "pitch"), ("音准台", "tuner"), ("声音趋势", "monitor")].enumerated() {
            let item = practice.addItem(withTitle: entry.0, action: #selector(practiceCommand(_:)), keyEquivalent: String(index + 1))
            item.target = self
            item.keyEquivalentModifierMask = [.command, .option]
            item.representedObject = entry.1
        }
        NSApp.mainMenu = main
    }
    @objc private func practiceCommand(_ item: NSMenuItem) {
        guard let command = item.representedObject as? String else { return }
        web.evaluateJavaScript("if (!document.querySelector('dialog[open]')) document.getElementById('\(command)')?.click()")
    }
    @objc private func reload() { web.reload() }
    @objc private func back() { if web.canGoBack { web.goBack() } }
    @objc private func forward() { if web.canGoForward { web.goForward() } }
    @objc private func fullscreen() { window.toggleFullScreen(nil) }
    @objc private func about() {
        let a = NSAlert(); a.messageText = "弦间"; a.informativeText = "本机小提琴练习室 · 310 节课程"; a.runModal()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        showError("页面载入失败：\(error.localizedDescription)")
    }
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
        if url.scheme == "about" || url.scheme == "blob" ||
           (url.host == "127.0.0.1" && url.port == 18310) {
            decisionHandler(navigationAction.shouldPerformDownload ? .download : .allow)
        } else {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
        }
    }
    @available(macOS 12.0, *)
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        let local = origin.protocol == "http" && origin.host == "127.0.0.1" && origin.port == 18310
        decisionHandler(local && frame.isMainFrame && type == .microphone ? .prompt : .deny)
    }

    // On macOS WebKit cancels HTML file inputs unless its UI delegate presents
    // a native open panel and returns the chosen URLs.
    private func isLocalFrame(_ frame: WKFrameInfo) -> Bool {
        let origin = frame.securityOrigin
        return frame.isMainFrame && origin.protocol == "http" && origin.host == "127.0.0.1" && origin.port == 18310
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard isLocalFrame(frame) else { completionHandler(nil); return }
        let panel = NSOpenPanel()
        panel.title = "选择文件"
        panel.prompt = "打开"
        panel.canChooseFiles = true
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.resolvesAliases = true
        panel.beginSheetModal(for: window) { result in
            completionHandler(result == .OK ? panel.urls : nil)
        }
    }

    // The score editor uses confirm() before replacing a draft. Native WebKit
    // also needs these delegates or confirmations are silently cancelled.
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard isLocalFrame(frame) else { completionHandler(false); return }
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "确认")
        alert.addButton(withTitle: "取消")
        alert.beginSheetModal(for: window) { result in
            completionHandler(result == .alertFirstButtonReturn)
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        guard isLocalFrame(frame) else { completionHandler(); return }
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "好")
        alert.beginSheetModal(for: window) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction,
                 didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse,
                 didBecome download: WKDownload) { download.delegate = self }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel(); panel.nameFieldStringValue = suggestedFilename
        panel.begin { result in completionHandler(result == .OK ? panel.url : nil) }
    }
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url { NSWorkspace.shared.open(url) }
        return nil
    }
}

let app = NSApplication.shared
let delegate = Studio()
app.delegate = delegate
app.run()
