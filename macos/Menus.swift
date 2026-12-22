import AppKit
import UserNotifications

extension RadarApp: NSMenuDelegate {
    func installMenus() {
        let bar = NSMenu()
        func menu(_ name: String) -> NSMenu {
            let sub = NSMenu(title: name)
            bar.addItem(withTitle: name, action: nil, keyEquivalent: "").submenu = sub
            return sub
        }
        let app = menu("预印本雷达")
        app.addItem(withTitle: "关于预印本雷达", action: #selector(NSApp.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(withTitle: "设置…", action: #selector(openPage(_:)), keyEquivalent: ",").representedObject = "settings"
        app.addItem(.separator())
        app.addItem(withTitle: "隐藏预印本雷达", action: #selector(NSApp.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "退出预印本雷达", action: #selector(NSApp.terminate(_:)), keyEquivalent: "q")
        let edit = menu("编辑")
        for (name, action, key) in [("撤销", "undo:", "z"), ("重做", "redo:", "Z"), ("剪切", "cut:", "x"),
                                    ("拷贝", "copy:", "c"), ("粘贴", "paste:", "v"), ("全选", "selectAll:", "a")] {
            edit.addItem(withTitle: name, action: Selector(action), keyEquivalent: key)
        }
        let pages = menu("前往")
        for (i, name) in ["推荐", "搜索", "兴趣主题", "收藏", "导出记录", "洞察"].enumerated() {
            pages.addItem(withTitle: name, action: #selector(openPage(_:)), keyEquivalent: String(i+1)).representedObject = routes[i]
        }
        let windows = menu("窗口")
        windows.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "关闭", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        NSApp.mainMenu = bar
        NSApp.windowsMenu = windows

        status = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        status.button?.image = NSImage(systemSymbolName: "dot.radiowaves.left.and.right", accessibilityDescription: "预印本雷达")
        let tray = NSMenu()
        tray.delegate = self
        tray.autoenablesItems = false
        tray.addItem(withTitle: "打开预印本雷达", action: #selector(openPage(_:)), keyEquivalent: "").target = self
        tray.addItem(.separator())
        for (title, path) in [("立即推荐一次", "run"), ("暂停自动推荐", "schedule/toggle")] {
            let item = tray.addItem(withTitle: title, action: #selector(performAction(_:)), keyEquivalent: "")
            item.representedObject = path
            item.target = self
        }
        tray.addItem(.separator())
        tray.addItem(withTitle: "退出预印本雷达", action: #selector(NSApp.terminate(_:)), keyEquivalent: "q").target = NSApp
        status.menu = tray
    }

    @objc func openPage(_ item: NSMenuItem) { show(item.representedObject as? String ?? "") }

    @objc func performAction(_ item: NSMenuItem) {
        guard let path = item.representedObject as? String else { return }
        Task {
            do { _ = try await service.post(path) }
            catch { failure("操作未完成，请检查本地服务。") }
            refreshStatus()
        }
    }

    func menuWillOpen(_ menu: NSMenu) { refreshStatus() }

    func refreshStatus() {
        Task {
            guard let state = try? await service.post("tray"),
                  let labels = state["labels"] as? [String: String] else { return }
            status.button?.toolTip = state["tooltip"] as? String
            status.menu?.item(at: 2)?.title = labels["run"] ?? "立即推荐一次"
            status.menu?.item(at: 2)?.isEnabled = state["running"] as? Bool == false
            status.menu?.item(at: 3)?.title = labels["pause"] ?? "暂停自动推荐"
            let unread = state["unread"] as? Int ?? 0
            NSApp.dockTile.badgeLabel = unread > 0 ? String(unread) : nil
        }
    }
}

extension RadarApp: UNUserNotificationCenterDelegate {
    func notify(id: Int, title: String, body: String, route: String) {
        Task {
            let center = UNUserNotificationCenter.current()
            do {
                guard try await center.requestAuthorization(options: [.alert, .sound]) else {
                    service.reply(id, false)
                    return
                }
                let content = UNMutableNotificationContent()
                content.title = title
                content.body = body
                content.sound = .default
                content.userInfo = ["route": route]
                try await center.add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
                service.reply(id, true)
            } catch { service.reply(id, false) }
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
        willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .sound]
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse) async {
        let route = response.notification.request.content.userInfo["route"] as? String ?? "feed"
        await show(route)
    }
}
