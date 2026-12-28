import Foundation

public enum LauncherState: Equatable {
    case idle
    case needsAPIKey(message: String?)
    case starting(port: UInt16)
    case running(port: UInt16, hasAPIKey: Bool)
    case portConflict(port: UInt16, existingIsMyPersonalTutor: Bool)
    case stopping
    case failed(title: String, detail: String, canRetry: Bool)
}

public protocol BrowserOpening {
    @MainActor func open(url: URL) -> Bool
}

public struct SupervisorTiming: Sendable {
    public let readinessTimeoutSeconds: TimeInterval
    public let pollIntervalNanoseconds: UInt64
    public let shutdownTimeoutSeconds: TimeInterval

    public init(
        readinessTimeoutSeconds: TimeInterval = 15.0,
        pollIntervalNanoseconds: UInt64 = 150_000_000,
        shutdownTimeoutSeconds: TimeInterval = 5.0
    ) {
        self.readinessTimeoutSeconds = readinessTimeoutSeconds
        self.pollIntervalNanoseconds = pollIntervalNanoseconds
        self.shutdownTimeoutSeconds = shutdownTimeoutSeconds
    }
}

/// Coordinates bundle validation, macOS Keychain retrieval, port checks, owned
/// Node.js backend process supervision, readiness confirmation, browser launch,
/// and clean shutdown without ever spawning duplicate backend processes.
@MainActor
public final class BackendSupervisor: ObservableObject {
    public static let defaultPort: UInt16 = 3000

    @Published public private(set) var state: LauncherState = .idle
    @Published public private(set) var activePort: UInt16 = BackendSupervisor.defaultPort
    @Published public private(set) var hasStoredAPIKey: Bool = false
    @Published public private(set) var diagnosticsText: String = ""
    @Published public var isAPIKeySheetPresented: Bool = false

    public let layout: BundleLayout
    private let credentialStore: CredentialStore
    private let portProbe: PortProbing
    private let readinessClient: ReadinessChecking
    private let processFactory: BackendProcessFactory
    private let browserOpener: BrowserOpening
    private let timing: SupervisorTiming
    private let fileManager: FileManager
    private let diagnostics = DiagnosticsBuffer()

    private var ownedProcess: ManagedBackendProcess?
    private var ownedProcessGeneration: UInt64?
    private var launchGeneration: UInt64 = 0
    private var intentionalStopGenerations: Set<UInt64> = []
    private var activeTerminationTask: Task<Void, Never>?
    private var inFlightStartCount: Int = 0
    private var isShutdownRequested: Bool = false

    public init(
        layout: BundleLayout,
        credentialStore: CredentialStore,
        portProbe: PortProbing,
        readinessClient: ReadinessChecking,
        processFactory: BackendProcessFactory,
        browserOpener: BrowserOpening,
        timing: SupervisorTiming = SupervisorTiming(),
        fileManager: FileManager = .default
    ) {
        self.layout = layout
        self.credentialStore = credentialStore
        self.portProbe = portProbe
        self.readinessClient = readinessClient
        self.processFactory = processFactory
        self.browserOpener = browserOpener
        self.timing = timing
        self.fileManager = fileManager
    }

    public var localAppURL: URL {
        URL(string: "http://127.0.0.1:\(activePort)")!
    }

    public var isBackendOwnedAndRunning: Bool {
        ownedProcess?.isRunning == true
    }

    /// True whenever the launcher owns a child process, is stopping one, or has
    /// a startup sequence in flight that must be cancelled cleanly before app exit.
    public var needsGracefulShutdown: Bool {
        ownedProcess != nil || activeTerminationTask != nil || inFlightStartCount > 0 || state == .stopping
    }

    /// Initial launch flow triggered when the macOS app starts.
    public func startOnLaunch() async {
        await startBackend(
            port: activePort,
            allowWithoutAPIKey: false,
            openBrowserOnReady: true
        )
    }

    /// Explicit start/retry on a chosen loopback port.
    public func startBackend(
        port: UInt16? = nil,
        allowWithoutAPIKey: Bool = false,
        openBrowserOnReady: Bool = true
    ) async {
        guard !isShutdownRequested else { return }

        // Advance launchGeneration FIRST so any overlapping startup or readiness loop
        // immediately observes cancellation before we stop the prior owned process.
        launchGeneration &+= 1
        let generation = launchGeneration
        inFlightStartCount += 1
        defer { inFlightStartCount = max(0, inFlightStartCount - 1) }

        let targetPort = port ?? activePort
        activePort = targetPort

        // Stop any existing process owned by this launcher and wait for any
        // already in-flight termination before starting anew.
        await stopOwnedProcessIfNeeded()
        guard generation == launchGeneration && !isShutdownRequested else { return }

        diagnostics.clear()
        diagnosticsText = ""

        // 1. Validate bundled Node runtime, compiled backend, and web assets.
        do {
            try layout.validate(fileManager: fileManager)
        } catch {
            state = .failed(
                title: "Application bundle is incomplete",
                detail: error.localizedDescription,
                canRetry: false
            )
            return
        }

        // 2. Retrieve OpenAI API key from macOS login Keychain.
        let apiKey: String?
        do {
            apiKey = try credentialStore.loadAPIKey()
            hasStoredAPIKey = apiKey != nil
        } catch {
            hasStoredAPIKey = false
            state = .failed(
                title: "Unable to access macOS Keychain",
                detail: error.localizedDescription,
                canRetry: true
            )
            return
        }

        if apiKey == nil && !allowWithoutAPIKey {
            state = .needsAPIKey(
                message: "Enter your OpenAI API key to enable live voice tutoring. It will be saved in your local macOS login Keychain."
            )
            isAPIKeySheetPresented = true
            return
        }

        // 3. Pre-flight check that the target loopback port is free.
        let portStatus = await portProbe.inspectLoopbackPort(targetPort)
        guard generation == launchGeneration && !isShutdownRequested else { return }

        switch portStatus {
        case .occupiedByMyPersonalTutor:
            state = .portConflict(port: targetPort, existingIsMyPersonalTutor: true)
            return
        case .occupiedByOtherProcess:
            state = .portConflict(port: targetPort, existingIsMyPersonalTutor: false)
            return
        case .available:
            break
        }

        // 4. Launch owned Node production backend.
        state = .starting(port: targetPort)

        let config = BackendLaunchConfiguration(
            layout: layout,
            port: targetPort,
            openAIAPIKey: apiKey
        )

        let child = processFactory.makeProcess(
            configuration: config,
            diagnostics: diagnostics,
            onTermination: { [weak self] exitCode in
                Task { @MainActor [weak self] in
                    self?.handleOwnedProcessExit(
                        generation: generation,
                        port: targetPort,
                        exitCode: exitCode
                    )
                }
            }
        )

        ownedProcess = child
        ownedProcessGeneration = generation
        do {
            try child.start()
        } catch {
            ownedProcess = nil
            ownedProcessGeneration = nil
            diagnosticsText = diagnostics.joinedText()
            state = .failed(
                title: "Failed to start local server",
                detail: "Could not launch the bundled Node.js runtime: \(error.localizedDescription)",
                canRetry: true
            )
            return
        }

        // 5. Wait for genuine readiness from GET /api/ready while confirming our child stays alive.
        let waitResult = await waitForOwnedBackendReadiness(
            child: child,
            generation: generation,
            port: targetPort
        )

        // If shutdown or a newer start arrived while waiting, ensure this child cannot be orphaned.
        if generation != launchGeneration || isShutdownRequested {
            if ownedProcess === child {
                await stopOwnedProcessIfNeeded()
            }
            return
        }

        diagnosticsText = diagnostics.joinedText()

        switch waitResult {
        case .ready:
            state = .running(port: targetPort, hasAPIKey: apiKey != nil)
            // 6. Open the system default browser only after readiness is confirmed.
            if openBrowserOnReady {
                _ = browserOpener.open(url: localAppURL)
            }

        case .cancelled:
            if ownedProcess === child {
                await stopOwnedProcessIfNeeded()
            }
            return

        case .exitedEarly(let exitCode):
            if ownedProcess === child {
                ownedProcess = nil
                ownedProcessGeneration = nil
            }
            if diagnosticsText.localizedCaseInsensitiveContains("already in use")
                || diagnosticsText.contains("EADDRINUSE") {
                state = .portConflict(port: targetPort, existingIsMyPersonalTutor: false)
            } else {
                state = .failed(
                    title: "Local server stopped unexpectedly",
                    detail: "The MyPersonalTutor backend exited before becoming ready (status \(exitCode)). Inspect the diagnostics below and click Retry.",
                    canRetry: true
                )
            }

        case .timedOut:
            await stopOwnedProcessIfNeeded()
            diagnosticsText = diagnostics.joinedText()

            if diagnosticsText.localizedCaseInsensitiveContains("already in use")
                || diagnosticsText.contains("EADDRINUSE") {
                state = .portConflict(port: targetPort, existingIsMyPersonalTutor: false)
            } else {
                state = .failed(
                    title: "Local server did not become ready",
                    detail: "MyPersonalTutor did not confirm readiness at http://127.0.0.1:\(targetPort)/api/ready within \(Int(timing.readinessTimeoutSeconds)) seconds. Check diagnostics below and try restarting.",
                    canRetry: true
                )
            }
        }
    }

    public func openInBrowser() {
        _ = browserOpener.open(url: localAppURL)
    }

    public func saveAPIKeyAndRestart(_ rawKey: String) async throws {
        try credentialStore.saveAPIKey(rawKey)
        hasStoredAPIKey = true
        isAPIKeySheetPresented = false
        await startBackend(
            port: activePort,
            allowWithoutAPIKey: false,
            openBrowserOnReady: true
        )
    }

    public func deleteStoredAPIKey() async throws {
        try credentialStore.deleteAPIKey()
        hasStoredAPIKey = false
        launchGeneration &+= 1
        await stopOwnedProcessIfNeeded()
        state = .needsAPIKey(
            message: "Your OpenAI API key was removed from macOS login Keychain. Enter a new key to restart voice tutoring."
        )
    }

    public func startOnNextAvailableRecoveryPort() async {
        let nextPort: UInt16 = activePort < 65000 ? activePort + 1 : 3001
        await startBackend(
            port: nextPort,
            allowWithoutAPIKey: !hasStoredAPIKey,
            openBrowserOnReady: true
        )
    }

    public func shutdownForQuit() async {
        isShutdownRequested = true
        launchGeneration &+= 1
        state = .stopping
        await stopOwnedProcessIfNeeded()
        state = .idle
    }

    private func stopOwnedProcessIfNeeded() async {
        // Wait for any prior termination task already in progress so restarts and quits
        // never return while an owned child process is still exiting.
        if let pendingTermination = activeTerminationTask {
            await pendingTermination.value
        }

        guard let process = ownedProcess else { return }
        if let procGeneration = ownedProcessGeneration {
            intentionalStopGenerations.insert(procGeneration)
        }
        ownedProcess = nil
        ownedProcessGeneration = nil

        let timeout = timing.shutdownTimeoutSeconds
        let terminationTask = Task {
            await process.terminateGracefully(timeoutSeconds: timeout)
        }
        activeTerminationTask = terminationTask
        await terminationTask.value
        if activeTerminationTask == terminationTask {
            activeTerminationTask = nil
        }
    }

    private enum ReadinessWaitResult {
        case ready
        case exitedEarly(exitCode: Int32)
        case timedOut
        case cancelled
    }

    private func waitForOwnedBackendReadiness(
        child: ManagedBackendProcess,
        generation: UInt64,
        port: UInt16
    ) async -> ReadinessWaitResult {
        let deadline = Date().addingTimeInterval(timing.readinessTimeoutSeconds)
        while Date() < deadline {
            guard generation == launchGeneration && !isShutdownRequested else { return .cancelled }
            guard child.isRunning else {
                return .exitedEarly(exitCode: child.terminationStatus)
            }

            if await readinessClient.checkReady(port: port) {
                // Re-verify child is still alive after the readiness response so a
                // racing EADDRINUSE exit can never be mistaken for readiness.
                guard generation == launchGeneration && !isShutdownRequested else { return .cancelled }
                guard child.isRunning else {
                    return .exitedEarly(exitCode: child.terminationStatus)
                }
                return .ready
            }

            try? await Task.sleep(nanoseconds: timing.pollIntervalNanoseconds)
        }
        guard generation == launchGeneration && !isShutdownRequested else { return .cancelled }
        return child.isRunning ? .timedOut : .exitedEarly(exitCode: child.terminationStatus)
    }

    private func handleOwnedProcessExit(
        generation: UInt64,
        port: UInt16,
        exitCode: Int32
    ) {
        diagnosticsText = diagnostics.joinedText()

        if intentionalStopGenerations.remove(generation) != nil
            || generation != launchGeneration
            || isShutdownRequested {
            return
        }

        if ownedProcessGeneration == generation {
            ownedProcess = nil
            ownedProcessGeneration = nil
        }

        if diagnosticsText.localizedCaseInsensitiveContains("already in use")
            || diagnosticsText.contains("EADDRINUSE") {
            state = .portConflict(port: port, existingIsMyPersonalTutor: false)
            return
        }

        state = .failed(
            title: "Local server stopped unexpectedly",
            detail: "The MyPersonalTutor backend exited with status \(exitCode). Inspect the diagnostics below and click Restart Backend.",
            canRetry: true
        )
    }
}
