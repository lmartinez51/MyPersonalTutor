import Foundation
import Security
import XCTest
@testable import MyPersonalTutorCore

private final class MockCredentialStore: CredentialStore, @unchecked Sendable {
    var storedKey: String?
    var loadError: Error?
    var saveError: Error?
    var deleteError: Error?

    func loadAPIKey() throws -> String? {
        if let loadError { throw loadError }
        return storedKey
    }

    func saveAPIKey(_ rawKey: String) throws {
        if let saveError { throw saveError }
        storedKey = try APIKeyValidator.normalize(rawKey)
    }

    func deleteAPIKey() throws {
        if let deleteError { throw deleteError }
        storedKey = nil
    }
}

private final class MockPortProbe: PortProbing, @unchecked Sendable {
    var statusByPort: [UInt16: PortStatus] = [:]
    var delayNanoseconds: UInt64 = 0

    func inspectLoopbackPort(_ port: UInt16) async -> PortStatus {
        if delayNanoseconds > 0 {
            try? await Task.sleep(nanoseconds: delayNanoseconds)
        }
        return statusByPort[port] ?? .available
    }
}

private final class MockReadinessClient: ReadinessChecking, @unchecked Sendable {
    var readyChecksBeforeSuccess: Int = 1
    var alwaysFail: Bool = false
    var calls: Int = 0

    func checkReady(port: UInt16) async -> Bool {
        calls += 1
        if alwaysFail { return false }
        return calls >= readyChecksBeforeSuccess
    }

    func checkIsMyPersonalTutor(port: UInt16) async -> Bool {
        !alwaysFail
    }
}

private final class MockManagedProcess: ManagedBackendProcess {
    let configuration: BackendLaunchConfiguration
    let diagnostics: DiagnosticsBuffer
    let onTermination: @Sendable (Int32) -> Void

    var processIdentifier: Int32 = 4242
    var isRunning: Bool = false
    var terminationStatus: Int32 = 0
    var startCount: Int = 0
    var terminateCount: Int = 0
    var crashOnStartWithExitCode: Int32?
    var stderrOnStart: String?
    var terminateDelayNanoseconds: UInt64 = 0

    init(
        configuration: BackendLaunchConfiguration,
        diagnostics: DiagnosticsBuffer,
        onTermination: @escaping @Sendable (Int32) -> Void
    ) {
        self.configuration = configuration
        self.diagnostics = diagnostics
        self.onTermination = onTermination
    }

    func start() throws {
        startCount += 1
        isRunning = true
        if let stderrOnStart {
            diagnostics.append(chunk: stderrOnStart)
        }
        if let code = crashOnStartWithExitCode {
            isRunning = false
            terminationStatus = code
            onTermination(code)
        }
    }

    func terminateGracefully(timeoutSeconds: TimeInterval) async {
        terminateCount += 1
        if terminateDelayNanoseconds > 0 {
            try? await Task.sleep(nanoseconds: terminateDelayNanoseconds)
        }
        if isRunning {
            isRunning = false
            terminationStatus = 0
            onTermination(0)
        }
    }
}

private final class MockProcessFactory: BackendProcessFactory {
    var createdProcesses: [MockManagedProcess] = []
    var nextCrashCode: Int32?
    var nextStderr: String?
    var defaultTerminateDelayNanoseconds: UInt64 = 0

    func makeProcess(
        configuration: BackendLaunchConfiguration,
        diagnostics: DiagnosticsBuffer,
        onTermination: @escaping @Sendable (Int32) -> Void
    ) -> ManagedBackendProcess {
        let proc = MockManagedProcess(
            configuration: configuration,
            diagnostics: diagnostics,
            onTermination: onTermination
        )
        proc.crashOnStartWithExitCode = nextCrashCode
        proc.stderrOnStart = nextStderr
        proc.terminateDelayNanoseconds = defaultTerminateDelayNanoseconds
        nextCrashCode = nil
        nextStderr = nil
        createdProcesses.append(proc)
        return proc
    }
}

@MainActor
private final class MockBrowserOpener: BrowserOpening {
    var openedURLs: [URL] = []

    func open(url: URL) -> Bool {
        openedURLs.append(url)
        return true
    }
}

final class BackendSupervisorTests: XCTestCase {
    private func makeValidTempLayout() throws -> (URL, BundleLayout) {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("mpt-swift-tests-\(UUID().uuidString)", isDirectory: true)
        let resources = root.appendingPathComponent("Resources", isDirectory: true)
        let userData = root.appendingPathComponent("UserData", isDirectory: true)
        let layout = BundleLayout(resourcesURL: resources, userDataDirectoryURL: userData)

        try FileManager.default.createDirectory(
            at: layout.nodeBinaryURL.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        try FileManager.default.createDirectory(
            at: layout.backendEntryURL.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        try FileManager.default.createDirectory(
            at: layout.webIndexURL.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        try "#!/bin/sh\n".write(to: layout.nodeBinaryURL, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes(
            [.posixPermissions: 0o555],
            ofItemAtPath: layout.nodeBinaryURL.path
        )
        try "// entry".write(to: layout.backendEntryURL, atomically: true, encoding: .utf8)
        try "<html></html>".write(to: layout.webIndexURL, atomically: true, encoding: .utf8)

        return (root, layout)
    }

    func testAPIKeyValidationDiagnosticsRedactionAndKeychainStatusMapping() throws {
        XCTAssertEqual(try APIKeyValidator.normalize("  sk-test-1234567890abcdef  "), "sk-test-1234567890abcdef")
        XCTAssertThrowsError(try APIKeyValidator.normalize("   "))
        XCTAssertThrowsError(try APIKeyValidator.normalize("sk-abc def"))
        XCTAssertThrowsError(try APIKeyValidator.normalize("sk-abc\ndef"))

        XCTAssertEqual(KeychainCredentialStore.mapKeychainStatus(errSecAuthFailed), .accessDenied)
        XCTAssertEqual(KeychainCredentialStore.mapKeychainStatus(errSecUserCanceled), .accessDenied)
        XCTAssertEqual(KeychainCredentialStore.mapKeychainStatus(errSecInteractionNotAllowed), .keychainLockedOrUnavailable)
        XCTAssertEqual(KeychainCredentialStore.mapKeychainStatus(errSecNotAvailable), .keychainLockedOrUnavailable)
        XCTAssertEqual(KeychainCredentialStore.mapKeychainStatus(errSecDuplicateItem), .duplicateItem)
        XCTAssertEqual(KeychainCredentialStore.mapKeychainStatus(errSecDecode), .invalidStoredData)
        XCTAssertEqual(KeychainCredentialStore.mapKeychainStatus(-99999), .unexpectedKeychainStatus(-99999))

        let buffer = DiagnosticsBuffer(maxLines: 10)
        buffer.append(chunk: "Authorization: Bearer sk-secret-token-1234567890\nOPENAI_API_KEY=sk-another-9999999999")
        let output = buffer.joinedText()
        XCTAssertFalse(output.contains("sk-secret-token"))
        XCTAssertFalse(output.contains("sk-another"))
        XCTAssertTrue(output.contains("[REDACTED]"))
    }

    @MainActor
    func testFirstRunPromptsForAPIKeyAndStartsAfterSave() async throws {
        let (root, layout) = try makeValidTempLayout()
        defer { try? FileManager.default.removeItem(at: root) }

        let creds = MockCredentialStore()
        let probe = MockPortProbe()
        let readiness = MockReadinessClient()
        let factory = MockProcessFactory()
        let browser = MockBrowserOpener()

        let supervisor = BackendSupervisor(
            layout: layout,
            credentialStore: creds,
            portProbe: probe,
            readinessClient: readiness,
            processFactory: factory,
            browserOpener: browser,
            timing: SupervisorTiming(readinessTimeoutSeconds: 2, pollIntervalNanoseconds: 10_000_000, shutdownTimeoutSeconds: 1)
        )

        await supervisor.startOnLaunch()
        guard case .needsAPIKey = supervisor.state else {
            return XCTFail("Expected .needsAPIKey, got \(supervisor.state)")
        }
        XCTAssertTrue(supervisor.isAPIKeySheetPresented)
        XCTAssertEqual(factory.createdProcesses.count, 0)
        XCTAssertEqual(browser.openedURLs.count, 0)

        try await supervisor.saveAPIKeyAndRestart("sk-test-valid-12345678901234567890")
        XCTAssertEqual(supervisor.state, .running(port: 3000, hasAPIKey: true))
        XCTAssertEqual(factory.createdProcesses.count, 1)
        XCTAssertEqual(browser.openedURLs, [URL(string: "http://127.0.0.1:3000")!])

        let env = factory.createdProcesses[0].configuration.buildProcessEnvironment(homeDirectoryPath: "/Users/test")
        XCTAssertEqual(env["NODE_ENV"], "production")
        XCTAssertEqual(env["HOST"], "127.0.0.1")
        XCTAssertEqual(env["PORT"], "3000")
        XCTAssertEqual(env["APP_ORIGIN"], "http://127.0.0.1:3000")
        XCTAssertEqual(env["APP_DATA_DIR"], layout.userDataDirectoryURL.path)
        XCTAssertEqual(env["OPENAI_API_KEY"], "sk-test-valid-12345678901234567890")

        await supervisor.shutdownForQuit()
        XCTAssertEqual(factory.createdProcesses[0].terminateCount, 1)
        XCTAssertEqual(supervisor.state, .idle)
    }

    @MainActor
    func testPortConflictDoesNotSpawnNodeOrSilentlyAttach() async throws {
        let (root, layout) = try makeValidTempLayout()
        defer { try? FileManager.default.removeItem(at: root) }

        let creds = MockCredentialStore()
        creds.storedKey = "sk-test-valid-12345678901234567890"
        let probe = MockPortProbe()
        probe.statusByPort[3000] = .occupiedByOtherProcess
        let readiness = MockReadinessClient()
        let factory = MockProcessFactory()
        let browser = MockBrowserOpener()

        let supervisor = BackendSupervisor(
            layout: layout,
            credentialStore: creds,
            portProbe: probe,
            readinessClient: readiness,
            processFactory: factory,
            browserOpener: browser,
            timing: SupervisorTiming(readinessTimeoutSeconds: 2, pollIntervalNanoseconds: 10_000_000, shutdownTimeoutSeconds: 1)
        )

        await supervisor.startOnLaunch()
        XCTAssertEqual(supervisor.state, .portConflict(port: 3000, existingIsMyPersonalTutor: false))
        XCTAssertEqual(factory.createdProcesses.count, 0)
        XCTAssertEqual(browser.openedURLs.count, 0)

        // Explicit user-triggered recovery to port 3001 starts cleanly.
        await supervisor.startOnNextAvailableRecoveryPort()
        XCTAssertEqual(supervisor.state, .running(port: 3001, hasAPIKey: true))
        XCTAssertEqual(factory.createdProcesses.count, 1)
        XCTAssertEqual(browser.openedURLs, [URL(string: "http://127.0.0.1:3001")!])
    }

    @MainActor
    func testExistingMyPersonalTutorOnPortRequiresExplicitUserActionToOpenBrowser() async throws {
        let (root, layout) = try makeValidTempLayout()
        defer { try? FileManager.default.removeItem(at: root) }

        let creds = MockCredentialStore()
        creds.storedKey = "sk-test-valid-12345678901234567890"
        let probe = MockPortProbe()
        probe.statusByPort[3000] = .occupiedByMyPersonalTutor
        let factory = MockProcessFactory()
        let browser = MockBrowserOpener()

        let supervisor = BackendSupervisor(
            layout: layout,
            credentialStore: creds,
            portProbe: probe,
            readinessClient: MockReadinessClient(),
            processFactory: factory,
            browserOpener: browser
        )

        await supervisor.startOnLaunch()
        XCTAssertEqual(supervisor.state, .portConflict(port: 3000, existingIsMyPersonalTutor: true))
        XCTAssertEqual(factory.createdProcesses.count, 0)
        XCTAssertEqual(browser.openedURLs.count, 0)

        // Only explicit user action opens the existing instance URL.
        supervisor.openInBrowser()
        XCTAssertEqual(browser.openedURLs, [URL(string: "http://127.0.0.1:3000")!])
    }

    @MainActor
    func testEarlyCrashPreventsBrowserOpenAndReportsFailure() async throws {
        let (root, layout) = try makeValidTempLayout()
        defer { try? FileManager.default.removeItem(at: root) }

        let creds = MockCredentialStore()
        creds.storedKey = "sk-test-valid-12345678901234567890"
        let probe = MockPortProbe()
        let readiness = MockReadinessClient()
        let factory = MockProcessFactory()
        factory.nextCrashCode = 1
        factory.nextStderr = "Fatal startup error"
        let browser = MockBrowserOpener()

        let supervisor = BackendSupervisor(
            layout: layout,
            credentialStore: creds,
            portProbe: probe,
            readinessClient: readiness,
            processFactory: factory,
            browserOpener: browser,
            timing: SupervisorTiming(readinessTimeoutSeconds: 2, pollIntervalNanoseconds: 10_000_000, shutdownTimeoutSeconds: 1)
        )

        await supervisor.startOnLaunch()
        guard case .failed = supervisor.state else {
            return XCTFail("Expected .failed on early crash, got \(supervisor.state)")
        }
        XCTAssertEqual(browser.openedURLs.count, 0)
    }

    @MainActor
    func testStartupTimeoutCleansUpOwnedProcessAndDoesNotOpenBrowser() async throws {
        let (root, layout) = try makeValidTempLayout()
        defer { try? FileManager.default.removeItem(at: root) }

        let creds = MockCredentialStore()
        creds.storedKey = "sk-test-valid-12345678901234567890"
        let readiness = MockReadinessClient()
        readiness.alwaysFail = true
        let factory = MockProcessFactory()
        let browser = MockBrowserOpener()

        let supervisor = BackendSupervisor(
            layout: layout,
            credentialStore: creds,
            portProbe: MockPortProbe(),
            readinessClient: readiness,
            processFactory: factory,
            browserOpener: browser,
            timing: SupervisorTiming(readinessTimeoutSeconds: 0.12, pollIntervalNanoseconds: 15_000_000, shutdownTimeoutSeconds: 1)
        )

        await supervisor.startOnLaunch()
        guard case .failed(let title, _, let canRetry) = supervisor.state else {
            return XCTFail("Expected .failed on timeout, got \(supervisor.state)")
        }
        XCTAssertEqual(title, "Local server did not become ready")
        XCTAssertTrue(canRetry)
        XCTAssertEqual(factory.createdProcesses.count, 1)
        XCTAssertEqual(factory.createdProcesses[0].terminateCount, 1)
        XCTAssertFalse(factory.createdProcesses[0].isRunning)
        XCTAssertEqual(browser.openedURLs.count, 0)
    }

    @MainActor
    func testShutdownWhileStartupIsPendingLeavesNoOrphanedProcess() async throws {
        let (root, layout) = try makeValidTempLayout()
        defer { try? FileManager.default.removeItem(at: root) }

        let creds = MockCredentialStore()
        creds.storedKey = "sk-test-valid-12345678901234567890"
        let readiness = MockReadinessClient()
        readiness.alwaysFail = true
        let factory = MockProcessFactory()
        let browser = MockBrowserOpener()

        let supervisor = BackendSupervisor(
            layout: layout,
            credentialStore: creds,
            portProbe: MockPortProbe(),
            readinessClient: readiness,
            processFactory: factory,
            browserOpener: browser,
            timing: SupervisorTiming(readinessTimeoutSeconds: 5.0, pollIntervalNanoseconds: 25_000_000, shutdownTimeoutSeconds: 1)
        )

        let launchTask = Task { @MainActor in
            await supervisor.startOnLaunch()
        }

        // Wait briefly until startup is actively polling readiness with a running child.
        try? await Task.sleep(nanoseconds: 60_000_000)
        XCTAssertTrue(supervisor.needsGracefulShutdown)

        await supervisor.shutdownForQuit()
        await launchTask.value

        XCTAssertEqual(supervisor.state, .idle)
        XCTAssertFalse(supervisor.isBackendOwnedAndRunning)
        XCTAssertEqual(browser.openedURLs.count, 0)
        for process in factory.createdProcesses {
            XCTAssertFalse(process.isRunning)
            XCTAssertGreaterThanOrEqual(process.terminateCount, 1)
        }
    }

    @MainActor
    func testMissingBundledNodeRuntimeFailsBeforeKeychainOrSpawn() async throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("mpt-missing-\(UUID().uuidString)", isDirectory: true)
        let layout = BundleLayout(
            resourcesURL: root.appendingPathComponent("Resources", isDirectory: true),
            userDataDirectoryURL: root.appendingPathComponent("UserData", isDirectory: true)
        )

        let creds = MockCredentialStore()
        creds.storedKey = "sk-test-valid-12345678901234567890"
        let supervisor = BackendSupervisor(
            layout: layout,
            credentialStore: creds,
            portProbe: MockPortProbe(),
            readinessClient: MockReadinessClient(),
            processFactory: MockProcessFactory(),
            browserOpener: MockBrowserOpener()
        )

        await supervisor.startOnLaunch()
        guard case .failed(let title, let detail, let canRetry) = supervisor.state else {
            return XCTFail("Expected .failed, got \(supervisor.state)")
        }
        XCTAssertEqual(title, "Application bundle is incomplete")
        XCTAssertTrue(detail.contains("Node.js runtime"))
        XCTAssertFalse(canRetry)
    }

    @MainActor
    func testRepeatedStartAndShutdownCyclesTerminatePriorOwnedProcess() async throws {
        let (root, layout) = try makeValidTempLayout()
        defer { try? FileManager.default.removeItem(at: root) }

        let creds = MockCredentialStore()
        creds.storedKey = "sk-test-valid-12345678901234567890"
        let factory = MockProcessFactory()
        factory.defaultTerminateDelayNanoseconds = 20_000_000
        let supervisor = BackendSupervisor(
            layout: layout,
            credentialStore: creds,
            portProbe: MockPortProbe(),
            readinessClient: MockReadinessClient(),
            processFactory: factory,
            browserOpener: MockBrowserOpener(),
            timing: SupervisorTiming(readinessTimeoutSeconds: 2, pollIntervalNanoseconds: 10_000_000, shutdownTimeoutSeconds: 1)
        )

        await supervisor.startOnLaunch()
        await supervisor.startBackend(port: 3000, allowWithoutAPIKey: false, openBrowserOnReady: false)
        await supervisor.shutdownForQuit()

        XCTAssertEqual(factory.createdProcesses.count, 2)
        XCTAssertEqual(factory.createdProcesses[0].terminateCount, 1)
        XCTAssertEqual(factory.createdProcesses[1].terminateCount, 1)
        XCTAssertFalse(supervisor.isBackendOwnedAndRunning)
    }
}
