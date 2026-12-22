import AppKit
import ServiceManagement
import UserNotifications
import WebKit

@main
@MainActor
final class RadarApp: NSObject, NSApplicationDelegate, NSWindowDelegate {
    static func main() {
        let application = NSApplication.shared
        let delegate = RadarApp()
        application.delegate = delegate
        withExtendedLifetime(delegate) { application.run() }
    }

    let service = Service()
    let printer = Printer()
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1180, height: 800),
                          styleMask: [.titled, .resizable, .closable, .miniaturizable],
                          backing: .buffered, defer: true)
    var web: WKWebView!
    var status: NSStatusItem!
    var quitting = false
    var background = false
    var pendingRoute = ""
    let routes = ["feed", "search", "topics", "saved", "exports", "insights", "settings"]
    var login: Bool { SMAppService.mainApp.status == .enabled }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let event = NSAppleEventManager.shared().currentAppleEvent
        background = event?.paramDescriptor(forKeyword: keyAEPropData)?.enumCodeValue == keyAELaunchedAsLogInItem
        window.title = "预印本雷达"
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.minSize = NSSize(width: 750, height: 530)
        window.center()
        window.setFrameAutosaveName("PreprintRadar")
        installMenus()
        UNUserNotificationCenter.current().delegate = self
        do {
            try service.start(login: login, receive: receive) { [weak self] code in
                guard let self, !quitting else { return }
                if code != 0 { failure("本地服务启动失败或已停止。请检查是否已打开另一份预印本雷达，以及资料库是否可写。") }
                NSApp.terminate(nil)
            }
        } catch {
            failure(error.localizedDescription)
            NSApp.terminate(nil)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [self] in
            if web == nil && !quitting {
                failure("等待本地服务超时。请重新打开预印本雷达。")
                NSApp.terminate(nil)
            }
        }
    }

    func receive(_ message: [String: Any]) {
        let id = message["id"] as? Int ?? 0
        func text(_ key: String) -> String { message[key] as? String ?? "" }
        switch text("action") {
        case "ready":
            guard let base = service.base else { return }
            setupWebView(base)
            if !background { show(pendingRoute) }
            refreshStatus()
            Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [weak self] _ in
                Task { @MainActor in self?.refreshStatus() }
            }
        case "login":
            let enabled = message["enabled"] as? Bool == true
            do {
                if enabled { try SMAppService.mainApp.register() }
                else { try SMAppService.mainApp.unregister() }
            } catch { NSLog("Login item: %@", error.localizedDescription) }
            service.reply(0, login)
            service.reply(id, login == enabled)
        case "folder":
            show()
            let panel = NSOpenPanel()
            panel.canChooseFiles = false
            panel.canChooseDirectories = true
            panel.canCreateDirectories = true
            panel.message = text("title")
            panel.directoryURL = URL(fileURLWithPath: text("initial"))
            panel.beginSheetModal(for: window) { [self] response in
                if response == .OK, let url = panel.url { service.reply(id, url.path) }
                else { service.reply(id, NSNull()) }
            }
        case "window":
            show(text("route"))
            service.reply(id, true)
        case "print":
            printer.render(URL(fileURLWithPath: text("htmlPath")), to: URL(fileURLWithPath: text("pdfPath"))) {
                [self] ok in service.reply(id, ok)
            }
        case "notify":
            notify(id: id, title: text("title"), body: text("body"), route: text("route"))
        default: break
        }
    }

    func show(_ route: String = "") {
        background = false
        pendingRoute = routes.contains(route) ? route : ""
        guard let web else { return }
        if !web.isLoading { navigate() }
        NSApp.setActivationPolicy(.regular)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func navigate() {
        if routes.contains(pendingRoute) {
            web.evaluateJavaScript("location.hash = '#/\(pendingRoute)'")
            pendingRoute = ""
        }
    }

    func windowWillClose(_ notification: Notification) {
        if !quitting { NSApp.setActivationPolicy(.accessory) }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        show()
        return true
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        if service.base != nil { service.reply(0, login) }
    }

    func applicationWillTerminate(_ notification: Notification) {
        quitting = true
        service.stop()
    }

    func failure(_ text: String) {
        #if SMOKE_TEST
        fatalError(text)
        #else
        let alert = NSAlert()
        alert.messageText = "预印本雷达"
        alert.informativeText = text
        alert.runModal()
        #endif
    }
}
