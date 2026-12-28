import AppKit
import Foundation
import MyPersonalTutorCore

public struct WorkspaceBrowserOpener: BrowserOpening {
    public init() {}

    @MainActor
    public func open(url: URL) -> Bool {
        NSWorkspace.shared.open(url)
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    let supervisor: BackendSupervisor

    override init() {
        let layout = BundleLayout.standard()
        let readiness = HTTPReadinessClient()
        let portProbe = LoopbackPortProbe(readinessClient: readiness)
        let keychain = KeychainCredentialStore()

        self.supervisor = BackendSupervisor(
            layout: layout,
            credentialStore: keychain,
            portProbe: portProbe,
            readinessClient: readiness,
            processFactory: DefaultBackendProcessFactory(),
            browserOpener: WorkspaceBrowserOpener()
        )
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        Task { @MainActor [supervisor] in
            await supervisor.startOnLaunch()
        }
    }

    func applicationShouldHandleReopen(
        _ sender: NSApplication,
        hasVisibleWindows flag: Bool
    ) -> Bool {
        if !flag {
            for window in sender.windows where window.canBecomeMain {
                window.makeKeyAndOrderFront(nil)
                break
            }
        }
        sender.activate(ignoringOtherApps: true)
        return true
    }

    func applicationShouldTerminate(
        _ sender: NSApplication
    ) -> NSApplication.TerminateReply {
        guard supervisor.isBackendOwnedAndRunning else {
            return .terminateNow
        }

        Task { @MainActor [supervisor] in
            await supervisor.shutdownForQuit()
            sender.reply(toApplicationShouldTerminate: true)
        }
        return .terminateLater
    }
}
