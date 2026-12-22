import AppKit
import WebKit

extension RadarApp: WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandlerWithReply {
    func setupWebView(_ base: URL) {
        let config = WKWebViewConfiguration()
        config.userContentController.addUserScript(WKUserScript(source: service.bootstrap,
            injectionTime: .atDocumentStart, forMainFrameOnly: true))
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "saveRadarFile")
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "copyRadarText")
        web = WKWebView(frame: window.contentView!.bounds, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        window.contentView = web
        web.load(URLRequest(url: base))
    }

    // Never inject the session or our file handler into remote content.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if action.targetFrame?.isMainFrame == true, url.scheme == "http",
           url.host == "127.0.0.1", url.port == service.base?.port, url.path == "/" {
            decisionHandler(.allow)
            return
        }
        decisionHandler(.cancel)
        if action.navigationType == .linkActivated, ["http", "https"].contains(url.scheme ?? "") {
            NSWorkspace.shared.open(url)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        navigate()
        #if SMOKE_TEST
        smokeTest()
        #endif
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { failure(error.localizedDescription) }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "继续")
        alert.addButton(withTitle: "取消")
        alert.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn) }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.json]
        panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.host == "127.0.0.1",
              message.frameInfo.securityOrigin.port == service.base?.port,
              let fields = message.body as? [String: String], let body = fields["text"]
        else { replyHandler(nil, "无效的本地请求"); return }
        if message.name == "copyRadarText" {
            let pasteboard = NSPasteboard.general
            pasteboard.clearContents()
            replyHandler(pasteboard.setString(body, forType: .string), nil)
            return
        }
        guard let name = fields["name"], name == (name as NSString).lastPathComponent,
              ["bib", "ris", "csv", "md", "json"].contains((name as NSString).pathExtension)
        else { replyHandler(nil, "无法保存文件"); return }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = name
        panel.beginSheetModal(for: window) { response in
            guard response == .OK, let destination = panel.url else { replyHandler(false, nil); return }
            do {
                try body.write(to: destination, atomically: true, encoding: .utf8)
                replyHandler(true, nil)
            } catch { replyHandler(nil, error.localizedDescription) }
        }
    }
}
