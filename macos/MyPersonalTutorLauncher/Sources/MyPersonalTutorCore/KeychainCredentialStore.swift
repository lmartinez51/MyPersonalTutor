import Foundation
import Security

public enum CredentialStoreError: Error, LocalizedError, Equatable {
    case emptyAPIKey
    case invalidAPIKeyCharacters
    case accessDenied
    case keychainLockedOrUnavailable
    case unexpectedKeychainStatus(Int32)

    public var errorDescription: String? {
        switch self {
        case .emptyAPIKey:
            return "Please enter your OpenAI API key before saving."
        case .invalidAPIKeyCharacters:
            return "The OpenAI API key cannot contain spaces, line breaks, or control characters."
        case .accessDenied:
            return "macOS Keychain denied access to your OpenAI API key. Choose Retry and allow Keychain access, or re-enter your API key."
        case .keychainLockedOrUnavailable:
            return "Your macOS login Keychain is locked or unavailable. Unlock your Mac login Keychain and try again."
        case .unexpectedKeychainStatus(let status):
            return "macOS Keychain returned an unexpected error (OSStatus \(status)). Try re-entering your OpenAI API key."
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

/// Native macOS Keychain Services implementation storing the OpenAI API key
/// as a local-only generic password in the user's login Keychain.
public final class KeychainCredentialStore: CredentialStore, Sendable {
    public static let defaultService = "com.mypersonaltutor.app"
    public static let defaultAccount = "openai-api-key"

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
                throw CredentialStoreError.unexpectedKeychainStatus(errSecDecode)
            }
            return try APIKeyValidator.normalize(decoded)
        case errSecItemNotFound:
            return nil
        default:
            throw mapKeychainStatus(status)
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
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        ]

        let updateStatus = SecItemUpdate(query as CFDictionary, updateAttributes as CFDictionary)
        if updateStatus == errSecSuccess {
            return
        }

        if updateStatus == errSecItemNotFound {
            var addQuery = query
            addQuery[kSecValueData as String] = encoded
            addQuery[kSecAttrLabel as String] = "MyPersonalTutor OpenAI API Key"
            addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly

            let addStatus = SecItemAdd(addQuery as CFDictionary, nil)
            if addStatus == errSecSuccess {
                return
            }
            throw mapKeychainStatus(addStatus)
        }

        throw mapKeychainStatus(updateStatus)
    }

    public func deleteAPIKey() throws {
        let status = SecItemDelete(baseQuery() as CFDictionary)
        if status == errSecSuccess || status == errSecItemNotFound {
            return
        }
        throw mapKeychainStatus(status)
    }

    private func mapKeychainStatus(_ status: OSStatus) -> CredentialStoreError {
        switch status {
        case errSecAuthFailed, errSecUserCanceled:
            return .accessDenied
        case errSecInteractionNotAllowed, errSecNotAvailable:
            return .keychainLockedOrUnavailable
        default:
            return .unexpectedKeychainStatus(status)
        }
    }
}
