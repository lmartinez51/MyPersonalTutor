import AppKit
import MyPersonalTutorCore
import SwiftUI

@main
struct MyPersonalTutorApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate

    var body: some Scene {
        Window("MyPersonalTutor", id: "launcher") {
            LauncherStatusView(supervisor: appDelegate.supervisor)
                .frame(minWidth: 460, idealWidth: 500, minHeight: 340)
        }
        .windowResizability(.contentSize)

        MenuBarExtra("MyPersonalTutor", systemImage: "waveform.circle") {
            MenuBarContentView(supervisor: appDelegate.supervisor)
        }
    }
}

private struct MenuBarContentView: View {
    @ObservedObject var supervisor: BackendSupervisor
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        Text(statusLabel)
            .font(.caption)

        Divider()

        if case .running = supervisor.state {
            Button("Open MyPersonalTutor in Browser") {
                supervisor.openInBrowser()
            }
        }

        Button("Show Status Window") {
            openWindow(id: "launcher")
            NSApp.activate(ignoringOtherApps: true)
        }

        Button(supervisor.hasStoredAPIKey ? "Update OpenAI API Key…" : "Set OpenAI API Key…") {
            openWindow(id: "launcher")
            NSApp.activate(ignoringOtherApps: true)
            supervisor.isAPIKeySheetPresented = true
        }

        Button("Restart Backend") {
            Task {
                await supervisor.startBackend(
                    port: supervisor.activePort,
                    allowWithoutAPIKey: !supervisor.hasStoredAPIKey,
                    openBrowserOnReady: false
                )
            }
        }

        Divider()

        Button("Quit MyPersonalTutor") {
            NSApp.terminate(nil)
        }
        .keyboardShortcut("q")
    }

    private var statusLabel: String {
        switch supervisor.state {
        case .idle:
            return "Status: Idle"
        case .needsAPIKey:
            return "Status: API key required"
        case .starting(let port):
            return "Status: Starting on 127.0.0.1:\(port)…"
        case .running(let port, let hasKey):
            return hasKey
                ? "Running at http://127.0.0.1:\(port)"
                : "Running (no API key) at http://127.0.0.1:\(port)"
        case .portConflict(let port, _):
            return "Port \(port) already in use"
        case .stopping:
            return "Status: Stopping…"
        case .failed(let title, _, _):
            return "Error: \(title)"
        }
    }
}

private struct LauncherStatusView: View {
    @ObservedObject var supervisor: BackendSupervisor
    @State private var showDiagnostics = false
    @State private var removeKeyError: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            headerSection
            Divider()
            stateSection
            if !supervisor.diagnosticsText.isEmpty {
                diagnosticsDisclosure
            }
            if let removeKeyError {
                Text(removeKeyError)
                    .font(.caption)
                    .foregroundStyle(.red)
            }
            Spacer(minLength: 4)
            footerSection
        }
        .padding(20)
        .sheet(isPresented: $supervisor.isAPIKeySheetPresented) {
            APIKeyEntrySheet(supervisor: supervisor)
        }
    }

    private var headerSection: some View {
        HStack(spacing: 12) {
            Image(systemName: statusSymbol)
                .font(.system(size: 28))
                .foregroundStyle(statusColor)
            VStack(alignment: .leading, spacing: 2) {
                Text("MyPersonalTutor")
                    .font(.title2.weight(.semibold))
                Text("Local-first AI language tutor · Loopback only (127.0.0.1)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
        }
    }

    @ViewBuilder
    private var stateSection: some View {
        switch supervisor.state {
        case .idle:
            Text("Preparing local tutor runtime…")
                .foregroundStyle(.secondary)

        case .needsAPIKey(let message):
            VStack(alignment: .leading, spacing: 12) {
                Text("OpenAI API key required")
                    .font(.headline)
                Text(
                    message
                    ?? "Enter your OpenAI API key to start live voice tutoring. It is stored securely in your macOS login Keychain."
                )
                .foregroundStyle(.secondary)
                HStack(spacing: 10) {
                    Button("Enter OpenAI API Key…") {
                        supervisor.isAPIKeySheetPresented = true
                    }
                    .buttonStyle(.borderedProminent)

                    Button("Start Without Key (Review Only)") {
                        Task {
                            await supervisor.startBackend(
                                port: supervisor.activePort,
                                allowWithoutAPIKey: true,
                                openBrowserOnReady: true
                            )
                        }
                    }
                }
            }

        case .starting(let port):
            HStack(spacing: 10) {
                ProgressView()
                    .controlSize(.small)
                Text("Starting local backend on http://127.0.0.1:\(port) and waiting for readiness…")
            }

        case .running(let port, let hasAPIKey):
            VStack(alignment: .leading, spacing: 12) {
                Text("MyPersonalTutor is running at http://127.0.0.1:\(port)")
                    .font(.headline)
                if !hasAPIKey {
                    Text("No OpenAI API key is configured. Vocabulary review and history work locally, but voice sessions require an OpenAI API key.")
                        .font(.callout)
                        .foregroundStyle(.orange)
                } else {
                    Text("Your learning data is stored locally in ~/Library/Application Support/MyPersonalTutor. Closing this window keeps the tutor running; use Quit MyPersonalTutor (⌘Q) to stop the local server.")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                }
                HStack(spacing: 10) {
                    Button("Open in Browser") {
                        supervisor.openInBrowser()
                    }
                    .buttonStyle(.borderedProminent)

                    Button("Restart Backend") {
                        Task {
                            await supervisor.startBackend(
                                port: port,
                                allowWithoutAPIKey: !supervisor.hasStoredAPIKey,
                                openBrowserOnReady: false
                            )
                        }
                    }
                }
            }

        case .portConflict(let port, let existingIsMyPersonalTutor):
            VStack(alignment: .leading, spacing: 12) {
                Text("Port \(port) is already in use")
                    .font(.headline)
                if existingIsMyPersonalTutor {
                    Text("Another MyPersonalTutor server appears to be running on http://127.0.0.1:\(port). This launcher will not terminate it or silently attach to it.")
                        .foregroundStyle(.secondary)
                } else {
                    Text("Another local application is using http://127.0.0.1:\(port). MyPersonalTutor will not terminate that process or connect to an unrelated service.")
                        .foregroundStyle(.secondary)
                }
                HStack(spacing: 10) {
                    if existingIsMyPersonalTutor {
                        Button("Open Existing Instance") {
                            supervisor.openInBrowser()
                        }
                        .buttonStyle(.borderedProminent)
                    }
                    Button("Retry Port \(port)") {
                        Task {
                            await supervisor.startBackend(
                                port: port,
                                allowWithoutAPIKey: !supervisor.hasStoredAPIKey,
                                openBrowserOnReady: true
                            )
                        }
                    }
                    Button("Use Port \(port < 65000 ? port + 1 : 3001)") {
                        Task {
                            await supervisor.startOnNextAvailableRecoveryPort()
                        }
                    }
                }
            }

        case .stopping:
            HStack(spacing: 10) {
                ProgressView()
                    .controlSize(.small)
                Text("Stopping local backend and closing database cleanly…")
            }

        case .failed(let title, let detail, let canRetry):
            VStack(alignment: .leading, spacing: 12) {
                Text(title)
                    .font(.headline)
                    .foregroundStyle(.red)
                Text(detail)
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
                HStack(spacing: 10) {
                    if canRetry {
                        Button("Retry") {
                            Task {
                                await supervisor.startBackend(
                                    port: supervisor.activePort,
                                    allowWithoutAPIKey: !supervisor.hasStoredAPIKey,
                                    openBrowserOnReady: true
                                )
                            }
                        }
                        .buttonStyle(.borderedProminent)
                    }
                    Button("Update API Key…") {
                        supervisor.isAPIKeySheetPresented = true
                    }
                }
            }
        }
    }

    private var diagnosticsDisclosure: some View {
        DisclosureGroup("Backend Diagnostics (secrets redacted)", isExpanded: $showDiagnostics) {
            ScrollView {
                Text(supervisor.diagnosticsText)
                    .font(.system(.caption, design: .monospaced))
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .textSelection(.enabled)
                    .padding(8)
            }
            .frame(maxHeight: 140)
            .background(Color(nsColor: .textBackgroundColor))
            .clipShape(RoundedRectangle(cornerRadius: 6))
        }
    }

    private var footerSection: some View {
        HStack(spacing: 10) {
            Button(supervisor.hasStoredAPIKey ? "Replace API Key…" : "Set API Key…") {
                removeKeyError = nil
                supervisor.isAPIKeySheetPresented = true
            }
            if supervisor.hasStoredAPIKey {
                Button("Remove Key") {
                    removeKeyError = nil
                    Task {
                        do {
                            try await supervisor.deleteStoredAPIKey()
                        } catch {
                            removeKeyError = error.localizedDescription
                        }
                    }
                }
            }
            Spacer()
            Button("Quit") {
                NSApp.terminate(nil)
            }
        }
    }

    private var statusSymbol: String {
        switch supervisor.state {
        case .running:
            return "checkmark.circle.fill"
        case .starting, .stopping, .idle:
            return "clock.arrow.circlepath"
        case .needsAPIKey:
            return "key.fill"
        case .portConflict:
            return "exclamationmark.triangle.fill"
        case .failed:
            return "xmark.octagon.fill"
        }
    }

    private var statusColor: Color {
        switch supervisor.state {
        case .running:
            return .green
        case .starting, .stopping, .idle:
            return .accentColor
        case .needsAPIKey, .portConflict:
            return .orange
        case .failed:
            return .red
        }
    }
}

private struct APIKeyEntrySheet: View {
    @ObservedObject var supervisor: BackendSupervisor
    @Environment(\.dismiss) private var dismiss

    @State private var apiKeyInput = ""
    @State private var errorMessage: String?
    @State private var formatWarning: String?
    @State private var isSaving = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(supervisor.hasStoredAPIKey ? "Replace OpenAI API Key" : "Set Up OpenAI API Key")
                .font(.title3.weight(.semibold))

            Text("Your key is saved strictly in your macOS login Keychain and passed only to the local backend process environment. It is never written to files, SQLite, logs, or the browser.")
                .font(.callout)
                .foregroundStyle(.secondary)

            SecureField("sk-...", text: $apiKeyInput)
                .textFieldStyle(.roundedBorder)
                .onChange(of: apiKeyInput) { _, newValue in
                    errorMessage = nil
                    let trimmed = newValue.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !trimmed.isEmpty && !APIKeyValidator.looksLikeStandardOpenAIKey(trimmed) {
                        formatWarning = "OpenAI API keys normally start with \"sk-\". Double-check that you pasted the full key."
                    } else {
                        formatWarning = nil
                    }
                }

            if let formatWarning {
                Text(formatWarning)
                    .font(.caption)
                    .foregroundStyle(.orange)
            }

            if let errorMessage {
                Text(errorMessage)
                    .font(.caption)
                    .foregroundStyle(.red)
            }

            HStack {
                Spacer()
                Button("Cancel") {
                    dismiss()
                }
                .disabled(isSaving)

                Button("Save to Keychain & Start") {
                    isSaving = true
                    errorMessage = nil
                    let submitted = apiKeyInput
                    apiKeyInput = ""
                    Task {
                        do {
                            try await supervisor.saveAPIKeyAndRestart(submitted)
                            isSaving = false
                            dismiss()
                        } catch {
                            errorMessage = error.localizedDescription
                            isSaving = false
                        }
                    }
                }
                .buttonStyle(.borderedProminent)
                .disabled(isSaving)
            }
        }
        .padding(20)
        .frame(width: 440)
    }
}
