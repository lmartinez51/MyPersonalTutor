import Foundation
import Security

public enum CredentialStoreError: Error, LocalizedError, Equatable {
    case emptyAPIKey
    case invalidAPIKeyCharacters
    case invalidStoredData
    case duplicateItem
    case accessDenied
    case keychainLockedOrUnavailable
    case unexpectedKeychainStatus(Int32)

    public var errorDescription: String? {
        switch self {
        case .emptyAPIKey:
            return "Please enter your OpenAI API key before saving."
        case .invalidAPIKeyCharacters:
            return "The OpenAI API key cannot contain spaces, line breaks, or control characters."
        case .invalidStoredData:
            return "The OpenAI API key stored in your macOS login Keychain is unreadable or invalid. Please re-enter and save your key."
        case .duplicateItem:
            return "A conflicting MyPersonalTutor entry already exists in your macOS login Keychain. Remove the old item or try saving again."
        case .accessDenied:
            return "macOS login Keychain denied access to your OpenAI API key. Choose Retry and allow Keychain access, or re-enter your API key."
        case .keychainLockedOrUnavailable:
            return "Your macOS login Keychain is locked or unavailable. Unlock your Mac login Keychain and try again."
        case .unexpectedKeychainStatus(let status):
            return "macOS login Keychain returned an unexpected error (OSStatus \(status)). Try re-entering your OpenAI API key."
        }
    }
}

/// Validates and normalizes an OpenAI API key without ever logging or persisting it in plain text.
public enum APIKeyValidator {
    public static func normalize(_ raw: String) throws -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw CredentialStoreError.emptyAPIKey
        }
        let hasDisallowedCharacters = trimmed.unicodeScalars.contains { scalar in
            CharacterSet.whitespacesAndNewlines.contains(scalar) ||
            CharacterSet.controlCharacters.contains(scalar)
        }
        if hasDisallowedCharacters {
            throw CredentialStoreError.invalidAPIKeyCharacters
        }
        return trimmed
    }

    public static func looksLikeStandardOpenAIKey(_ normalized: String) -> Bool {
        normalized.hasPrefix("sk-") && normalized.count >= 20
    }
}

public protocol CredentialStore: Sendable {
    func loadAPIKey() throws -> String?
    func saveAPIKey(_ rawKey: String) throws
    func deleteAPIKey() throws
}

/// Native macOS file-based login Keychain (`SecItem`) implementation storing the OpenAI API key
/// as a non-synchronizable generic password (`kSecClassGenericPassword`).
///
/// Architectural rationale (ADR-0006):
/// This private-use app is distributed without Developer ID signing, an Apple Developer Program
/// Team ID, or provisioning profiles. On macOS, the Data Protection Keychain
/// (`kSecUseDataProtectionKeychain = true`) requires code-signing entitlements and a valid Team ID,
/// and `kSecAttrAccessible` only applies when Data Protection or iCloud synchronization is enabled.
/// Accordingly, this store uses the traditional local login Keychain directly without unsupported
/// `kSecAttrAccessible` attributes and with `kSecAttrSynchronizable = false` (no iCloud sync).
public final class KeychainCredentialStore: CredentialStore, Sendable {
    public static let defaultService = "com.mypersonaltutor.app"
    public static let defaultAccount = "openai-api-key"
    public static let itemLabel = "MyPersonalTutor OpenAI API Key"
    public static let itemDescription = "OpenAI API key for local MyPersonalTutor voice sessions"

    public let service: String
    public let account: String

    public init(
        service: String = KeychainCredentialStore.defaultService,
        account: String = KeychainCredentialStore.defaultAccount
    ) {
        self.service = service
        self.account = account
    }

    private func baseQuery() -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrSynchronizable as String: kCFBooleanFalse as Any,
        ]
    }

    public func loadAPIKey() throws -> String? {
        var query = baseQuery()
        query[kSecReturnData as String] = kCFBooleanTrue
        query[kSecMatchLimit as String] = kSecMatchLimitOne

        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)

        switch status {
        case errSecSuccess:
            guard let data = result as? Data,
                  let decoded = String(data: data, encoding: .utf8) else {
                throw CredentialStoreError.invalidStoredData
            }
            do {
                return try APIKeyValidator.normalize(decoded)
            } catch {
                throw CredentialStoreError.invalidStoredData
            }
        case errSecItemNotFound:
            return nil
        default:
            throw Self.mapKeychainStatus(status)
        }
    }

    public func saveAPIKey(_ rawKey: String) throws {
        let normalized = try APIKeyValidator.normalize(rawKey)
        guard let encoded = normalized.data(using: .utf8) else {
            throw CredentialStoreError.invalidAPIKeyCharacters
        }

        let query = baseQuery()
        let updateAttributes: [String: Any] = [
            kSecValueData as String: encoded,
            kSecAttrLabel as String: Self.itemLabel,
            kSecAttrDescription as String: Self.itemDescription,
        ]

        let updateStatus = SecItemUpdate(query as CFDictionary, updateAttributes as CFDictionary)
        if updateStatus == errSecSuccess {
            return
        }

        if updateStatus == errSecItemNotFound {
            var addQuery = query
            addQuery[kSecValueData as String] = encoded
            addQuery[kSecAttrLabel as String] = Self.itemLabel
            addQuery[kSecAttrDescription as String] = Self.itemDescription

            let addStatus = SecItemAdd(addQuery as CFDictionary, nil)
            if addStatus == errSecSuccess {
                return
            }

            // Handle concurrent-creation race cleanly by retrying update once.
            if addStatus == errSecDuplicateItem {
                let retryUpdateStatus = SecItemUpdate(
                    query as CFDictionary,
                    updateAttributes as CFDictionary
                )
                if retryUpdateStatus == errSecSuccess {
                    return
                }
                throw Self.mapKeychainStatus(retryUpdateStatus)
            }

            throw Self.mapKeychainStatus(addStatus)
        }

        throw Self.mapKeychainStatus(updateStatus)
    }

    public func deleteAPIKey() throws {
        let status = SecItemDelete(baseQuery() as CFDictionary)
        if status == errSecSuccess || status == errSecItemNotFound {
            return
        }
        throw Self.mapKeychainStatus(status)
    }

    public static func mapKeychainStatus(_ status: OSStatus) -> CredentialStoreError {
        switch status {
        case errSecAuthFailed, errSecUserCanceled, errSecVerifyFailed, errSecACLNotSimple:
            return .accessDenied
        case errSecInteractionNotAllowed, errSecNotAvailable, errSecNoSuchKeychain, errSecInvalidKeychain:
            return .keychainLockedOrUnavailable
        case errSecDuplicateItem:
            return .duplicateItem
        case errSecDecode:
            return .invalidStoredData
        default:
            return .unexpectedKeychainStatus(status)
        }
    }
}
