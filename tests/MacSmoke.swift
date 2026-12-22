import AppKit
import PDFKit
import WebKit

// Compiled only for the integration test. Never opens the user's library or changes login items.
extension RadarApp {
    func smokeTest() {
        DispatchQueue.global().asyncAfter(deadline: .now() + 20) {
            fputs("Mac smoke timed out\n", stderr)
            exit(1)
        }
        Task { @MainActor in
            do { try await runSmoke() } catch { fatalError(String(describing: error)) }
        }
    }

    private func runSmoke() async throws {
        for route in ["feed", "search", "topics", "saved", "exports", "settings"] {
            show(route)
            let available = try await web.callAsyncJavaScript("""
                for (let i = 0; i < 100; i++) {
                  if (document.querySelector('[aria-current="page"]')?.dataset.route === route &&
                      document.querySelector('main h1')) return true;
                  await new Promise(done => setTimeout(done, 50));
                }
                return false;
                """, arguments: ["route": route], in: nil, contentWorld: .page)
            precondition(available as? Bool == true, "route \(route)")
        }
        let saved = try await web.callAsyncJavaScript("""
            if (document.querySelector('#s-browser') || document.body.innerText.includes('Windows')) return false;
            document.querySelector('#s-max').value = '42';
            document.querySelector('[data-act="save"]').click();
            for (let i = 0; i < 50; i++) {
              const s = await (await fetch('/api/state', {headers:{'X-Radar-Session':window.radarSession}})).json();
              if (s.settings.maxPerRun === 42) return true;
              await new Promise(done => setTimeout(done, 100));
            }
            return false;
            """, arguments: [:], in: nil, contentWorld: .page)
        precondition(saved as? Bool == true, "native settings did not save")
        let dir = URL(fileURLWithPath: ProcessInfo.processInfo.environment["PREPRINT_RADAR_HOME"]!)
        let path = try await web.callAsyncJavaScript("""
            const headers = {"X-Radar-Session":window.radarSession, "X-Radar":"1"};
            const {papers} = await (await fetch('/api/saved', {headers})).json();
            if (papers.length !== 1 || !papers[0].hasPdf) throw Error('Missing fixture');
            const body = JSON.stringify({mode:'merged',uids:[papers[0].uid],title:'中文目录'});
            const {id} = await (await fetch('/api/export', {method:'POST', headers, body})).json();
            for (let i = 0; i < 100; i++) {
              const job = await (await fetch('/api/jobs/'+id, {headers})).json();
              if (job.status === 'done') return job.output;
              if (job.status === 'error') throw Error(job.message);
              await new Promise(done => setTimeout(done, 100));
            }
            return null;
            """, arguments: [:], in: nil, contentWorld: .page)
        guard let file = path as? String, let merged = PDFDocument(url: URL(fileURLWithPath: file)) else {
            fatalError("Missing merged PDF")
        }
        precondition(merged.pageCount == 2 && merged.string?.contains("催化测试") == true &&
                     merged.string?.contains("Sample Body") == true && merged.outlineRoot != nil, "Native merge")
        let html = dir.appendingPathComponent("test.html")
        let pdf = dir.appendingPathComponent("test.pdf")
        try "<meta charset=utf-8><h1>测试 Radar</h1><p style='break-before:page'>第二页</p>"
            .write(to: html, atomically: true, encoding: .utf8)
        printer.render(html, to: pdf) { ok in
            let doc = PDFDocument(url: pdf)
            precondition(ok && doc?.pageCount == 2 && doc?.string?.contains("测试") == true, "PDF print")
            print("Mac smoke passed: routes, settings, PDF merge, bookmarks, two-page Chinese PDF")
            NSApp.terminate(nil)
        }
    }
}
