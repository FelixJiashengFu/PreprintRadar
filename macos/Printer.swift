import AppKit
import WebKit

/// The service serializes these jobs. Use WebKit's paged print layout, including CSS page breaks.
@MainActor
final class Printer: NSObject, WKNavigationDelegate {
    private let host = NSWindow(contentRect: .zero, styleMask: .borderless, backing: .buffered, defer: true)
    private var operation: NSPrintOperation?
    private var view: WKWebView?
    private var destination: URL?
    private var completion: ((Bool) -> Void)?

    func render(_ source: URL, to output: URL, done: @escaping (Bool) -> Void) {
        guard view == nil else { done(false); return }
        let config = WKWebViewConfiguration()
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        config.websiteDataStore = .nonPersistent()
        let page = WKWebView(frame: NSRect(x: 0, y: 0, width: 794, height: 1123), configuration: config)
        view = page
        destination = output
        completion = done
        page.navigationDelegate = self
        page.loadFileURL(source, allowingReadAccessTo: source)
        DispatchQueue.main.asyncAfter(deadline: .now() + 90) { [weak self, weak page] in
            if let page, self?.view === page { self?.finish(false) }
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let destination, view === webView else { return }
        let info = NSPrintInfo()
        info.paperSize = NSSize(width: 595.28, height: 841.89)
        info.leftMargin = 45
        info.rightMargin = 45
        info.topMargin = 45
        info.bottomMargin = 48
        info.horizontalPagination = .fit
        info.verticalPagination = .automatic
        info.jobDisposition = .save
        info.dictionary()[NSPrintInfo.AttributeKey.jobSavingURL] = destination
        let op = webView.printOperation(with: info)
        op.showsPrintPanel = false
        op.showsProgressPanel = false
        // WKPrintingView starts with a zero frame. WebKit must answer pagination requests asynchronously.
        op.view?.frame = webView.bounds
        op.canSpawnSeparateThread = true
        operation = op
        op.runModal(for: host, delegate: self, didRun: #selector(printed(_:success:context:)), contextInfo: nil)
    }

    @objc private func printed(_ op: NSPrintOperation, success: Bool, context: UnsafeMutableRawPointer?) {
        guard op === operation, let destination else { return }
        finish(success && FileManager.default.fileExists(atPath: destination.path))
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { finish(false) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        finish(false)
    }

    private func finish(_ ok: Bool) {
        let callback = completion
        completion = nil
        if !ok { operation?.cleanUp() }
        operation = nil
        view?.navigationDelegate = nil
        view = nil
        callback?(ok)
    }
}
