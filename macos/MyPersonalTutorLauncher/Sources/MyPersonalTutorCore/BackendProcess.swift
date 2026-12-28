import Darwin
import Foundation

public struct BackendLaunchConfiguration: Equatable, Sendable {
    public let nodeBinaryURL: URL
    public let backendEntryURL: URL
    public let workingDirectoryURL: URL
    public let userDataDirectoryURL: URL
    public let port: UInt16
    public let openAIAPIKey: String?

    public init(
        layout: BundleLayout,
        port: UInt16,
        openAIAPIKey: String?
    ) {
        self.nodeBinaryURL = layout.nodeBinaryURL
        self.backendEntryURL = layout.backendEntryURL
        self.workingDirectoryURL = layout.appRootURL
        self.userDataDirectoryURL = layout.userDataDirectoryURL
        self.port = port
        self.openAIAPIKey = openAIAPIKey
    }

    /// Build a minimal, deterministic production environment for the child Node process.
    /// Secrets are passed strictly through process environment, never CLI arguments or files.
    public func buildProcessEnvironment(
        homeDirectoryPath: String = NSHomeDirectory()
    ) -> [String: String] {
        var env: [String: String] = [
            "NODE_ENV": "production",
            "HOST": "127.0.0.1",
            "PORT": String(port),
            "APP_ORIGIN": "http://127.0.0.1:\(port)",
            "APP_DATA_DIR": userDataDirectoryURL.path,
            "HOME": homeDirectoryPath,
            "PATH": "/usr/bin:/bin",
        ]
        if let apiKey = openAIAPIKey, !apiKey.isEmpty {
            env["OPENAI_API_KEY"] = apiKey
        }
        return env
    }
}

public protocol ManagedBackendProcess: AnyObject {
    var processIdentifier: Int32 { get }
    var isRunning: Bool { get }
    var terminationStatus: Int32 { get }
    func start() throws
    func terminateGracefully(timeoutSeconds: TimeInterval) async
}

public protocol BackendProcessFactory {
    func makeProcess(
        configuration: BackendLaunchConfiguration,
        diagnostics: DiagnosticsBuffer,
        onTermination: @escaping @Sendable (Int32) -> Void
    ) -> ManagedBackendProcess
}

/// Real Foundation `Process` supervisor owning exactly one child Node process.
public final class FoundationBackendProcess: ManagedBackendProcess {
    private let process = Process()
    private let stdoutPipe = Pipe()
    private let stderrPipe = Pipe()
    private let diagnostics: DiagnosticsBuffer
    private let onTermination: @Sendable (Int32) -> Void

    public init(
        configuration: BackendLaunchConfiguration,
        diagnostics: DiagnosticsBuffer,
        onTermination: @escaping @Sendable (Int32) -> Void
    ) {
        self.diagnostics = diagnostics
        self.onTermination = onTermination

        process.executableURL = configuration.nodeBinaryURL
        // Never pass OPENAI_API_KEY or secrets via command-line arguments.
        process.arguments = [configuration.backendEntryURL.path]
        process.currentDirectoryURL = configuration.workingDirectoryURL
        process.environment = configuration.buildProcessEnvironment()
        process.standardOutput = stdoutPipe
        process.standardError = stderrPipe
    }

    public var processIdentifier: Int32 {
        process.processIdentifier
    }

    public var isRunning: Bool {
        process.isRunning
    }

    public var terminationStatus: Int32 {
        process.terminationStatus
    }

    public func start() throws {
        stdoutPipe.fileHandleForReading.readabilityHandler = { [diagnostics] handle in
            let data = handle.availableData
            if data.isEmpty {
                handle.readabilityHandler = nil
                return
            }
            if let text = String(data: data, encoding: .utf8) {
                diagnostics.append(chunk: text)
            }
        }

        stderrPipe.fileHandleForReading.readabilityHandler = { [diagnostics] handle in
            let data = handle.availableData
            if data.isEmpty {
                handle.readabilityHandler = nil
                return
            }
            if let text = String(data: data, encoding: .utf8) {
                diagnostics.append(chunk: text)
            }
        }

        process.terminationHandler = { [weak self] terminated in
            self?.cleanupPipes()
            self?.onTermination(terminated.terminationStatus)
        }

        try process.run()
    }

    public func terminateGracefully(timeoutSeconds: TimeInterval = 5.0) async {
        guard process.isRunning else {
            cleanupPipes()
            return
        }

        let ownedPID = process.processIdentifier
        process.terminate() // Sends SIGTERM to owned child process.

        let deadline = Date().addingTimeInterval(max(0.2, timeoutSeconds))
        while process.isRunning && Date() < deadline {
            try? await Task.sleep(nanoseconds: 50_000_000)
        }

        // Escalate strictly on our owned child PID if graceful shutdown timed out.
        if process.isRunning && ownedPID > 0 {
            _ = Darwin.kill(ownedPID, SIGKILL)
            let killDeadline = Date().addingTimeInterval(1.0)
            while process.isRunning && Date() < killDeadline {
                try? await Task.sleep(nanoseconds: 25_000_000)
            }
        }

        cleanupPipes()
    }

    private func cleanupPipes() {
        stdoutPipe.fileHandleForReading.readabilityHandler = nil
        stderrPipe.fileHandleForReading.readabilityHandler = nil
    }
}

public struct DefaultBackendProcessFactory: BackendProcessFactory {
    public init() {}

    public func makeProcess(
        configuration: BackendLaunchConfiguration,
        diagnostics: DiagnosticsBuffer,
        onTermination: @escaping @Sendable (Int32) -> Void
    ) -> ManagedBackendProcess {
        FoundationBackendProcess(
            configuration: configuration,
            diagnostics: diagnostics,
            onTermination: onTermination
        )
    }
}
