import Foundation

/// One local server per app instance. Closing stdin also shuts it down if AppKit exits abruptly.
@MainActor
final class Service {
    private let process = Process()
    private let input = Pipe()
    private var session = ""
    private(set) var base: URL?

    func start(login: Bool, receive: @escaping ([String: Any]) -> Void, stopped: @escaping (Int32) -> Void) throws {
        let output = Pipe()
        process.executableURL = Bundle.main.executableURL!.deletingLastPathComponent().appendingPathComponent("radar-service")
        process.arguments = ["--mac-host"] + (login ? ["--login-enabled"] : [])
        process.standardInput = input
        process.standardOutput = output
        process.terminationHandler = { child in
            DispatchQueue.main.async { stopped(child.terminationStatus) }
        }
        try process.run()
        Task {
            do {
                for try await line in output.fileHandleForReading.bytes.lines {
                    guard let message = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else { continue }
                    if message["action"] as? String == "ready", let port = message["port"] as? Int,
                       let token = message["session"] as? String, UUID(uuidString: token) != nil {
                        session = token
                        base = URL(string: "http://127.0.0.1:\(port)/")
                    }
                    receive(message)
                }
            } catch {
                stop()
            }
        }
    }

    var bootstrap: String { "window.radarSession = '\(session)';" }

    func reply(_ id: Int, _ result: Any) {
        guard process.isRunning else { return }
        do {
            var data = try JSONSerialization.data(withJSONObject: ["id": id, "result": result])
            data.append(10)
            try input.fileHandleForWriting.write(contentsOf: data)
        } catch {
            stop()
        }
    }

    func post(_ path: String) async throws -> [String: Any] {
        guard let base else { throw URLError(.cannotConnectToHost) }
        var req = URLRequest(url: base.appendingPathComponent("api/" + path), timeoutInterval: 5)
        req.setValue("1", forHTTPHeaderField: "X-Radar")
        req.setValue(session, forHTTPHeaderField: "X-Radar-Session")
        req.httpMethod = "POST"
        let (data, response) = try await URLSession.shared.data(for: req)
        guard (response as? HTTPURLResponse)?.statusCode == 200,
              let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw URLError(.badServerResponse)
        }
        return obj
    }

    func stop() {
        try? input.fileHandleForWriting.close()
    }
}
