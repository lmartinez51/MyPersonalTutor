import Foundation

/// Resolves read-only paths inside `MyPersonalTutor.app` and the writable
/// per-user macOS Application Support directory outside the bundle.
public struct BundleLayout: Equatable, Sendable {
    public let resourcesURL: URL
    public let nodeBinaryURL: URL
    public let appRootURL: URL
    public let backendEntryURL: URL
    public let webIndexURL: URL
    public let userDataDirectoryURL: URL

    public init(
        resourcesURL: URL,
        userDataDirectoryURL: URL
    ) {
        let normalizedResources = resourcesURL.standardizedFileURL
        self.resourcesURL = normalizedResources
        self.nodeBinaryURL = normalizedResources
            .appendingPathComponent("runtime", isDirectory: true)
            .appendingPathComponent("node", isDirectory: true)
            .appendingPathComponent("bin", isDirectory: true)
            .appendingPathComponent("node", isDirectory: false)
        self.appRootURL = normalizedResources
            .appendingPathComponent("app", isDirectory: true)
        self.backendEntryURL = self.appRootURL
            .appendingPathComponent("apps", isDirectory: true)
            .appendingPathComponent("api", isDirectory: true)
            .appendingPathComponent("dist", isDirectory: true)
            .appendingPathComponent("start-production.js", isDirectory: false)
        self.webIndexURL = self.appRootURL
            .appendingPathComponent("apps", isDirectory: true)
            .appendingPathComponent("web", isDirectory: true)
            .appendingPathComponent("dist", isDirectory: true)
            .appendingPathComponent("index.html", isDirectory: false)
        self.userDataDirectoryURL = userDataDirectoryURL.standardizedFileURL
    }

    /// Standard macOS production bundle layout resolved from `Bundle.main` and
    /// `~/Library/Application Support/MyPersonalTutor`.
    public static func standard(
        bundle: Bundle = .main,
        homeDirectoryURL: URL = FileManager.default.homeDirectoryForCurrentUser
    ) -> BundleLayout {
        let resourcesURL = bundle.resourceURL ?? bundle.bundleURL
            .appendingPathComponent("Contents", isDirectory: true)
            .appendingPathComponent("Resources", isDirectory: true)
        let userDataURL = homeDirectoryURL
            .appendingPathComponent("Library", isDirectory: true)
            .appendingPathComponent("Application Support", isDirectory: true)
            .appendingPathComponent("MyPersonalTutor", isDirectory: true)
        return BundleLayout(
            resourcesURL: resourcesURL,
            userDataDirectoryURL: userDataURL
        )
    }

    /// Verify that required bundled runtime and application files exist and are readable/executable.
    public func validate(fileManager: FileManager = .default) throws {
        guard fileManager.fileExists(atPath: nodeBinaryURL.path) else {
            throw BundleValidationError.missingNodeRuntime(nodeBinaryURL.path)
        }
        guard fileManager.isExecutableFile(atPath: nodeBinaryURL.path) else {
            throw BundleValidationError.nonExecutableNodeRuntime(nodeBinaryURL.path)
        }
        guard fileManager.fileExists(atPath: backendEntryURL.path),
              fileManager.isReadableFile(atPath: backendEntryURL.path) else {
            throw BundleValidationError.missingBackendEntry(backendEntryURL.path)
        }
        guard fileManager.fileExists(atPath: webIndexURL.path),
              fileManager.isReadableFile(atPath: webIndexURL.path) else {
            throw BundleValidationError.missingWebAssets(webIndexURL.path)
        }
    }
}

public enum BundleValidationError: Error, LocalizedError, Equatable {
    case missingNodeRuntime(String)
    case nonExecutableNodeRuntime(String)
    case missingBackendEntry(String)
    case missingWebAssets(String)

    public var errorDescription: String? {
        switch self {
        case .missingNodeRuntime(let path):
            return "The bundled Node.js runtime is missing from MyPersonalTutor.app (\(path)). Reinstall or rebuild the application bundle."
        case .nonExecutableNodeRuntime(let path):
            return "The bundled Node.js runtime is not marked executable (\(path)). Rebuild the application bundle with preserved permissions."
        case .missingBackendEntry(let path):
            return "The compiled MyPersonalTutor backend entry point is missing (\(path)). Rebuild the application bundle."
        case .missingWebAssets(let path):
            return "The built MyPersonalTutor web assets are missing (\(path)). Rebuild the application bundle."
        }
    }
}
