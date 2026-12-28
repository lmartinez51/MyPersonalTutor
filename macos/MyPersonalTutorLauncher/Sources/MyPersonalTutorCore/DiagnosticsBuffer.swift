import Foundation

/// Bounded in-memory diagnostic ring buffer that scrubs accidental secret patterns
/// before storing stderr/stdout lines for troubleshooting display.
public final class DiagnosticsBuffer: @unchecked Sendable {
    private let lock = NSLock()
    private let maxLines: Int
    private var lines: [String] = []

    public init(maxLines: Int = 80) {
        self.maxLines = max(1, maxLines)
    }

    public func append(chunk: String) {
        let splitLines = chunk
            .replacingOccurrences(of: "\r\n", with: "\n")
            .split(separator: "\n", omittingEmptySubsequences: true)
            .map { Self.redact(String($0)) }

        guard !splitLines.isEmpty else { return }

        lock.lock()
        defer { lock.unlock() }
        lines.append(contentsOf: splitLines)
        if lines.count > maxLines {
            lines.removeFirst(lines.count - maxLines)
        }
    }

    public func snapshot() -> [String] {
        lock.lock()
        defer { lock.unlock() }
        return lines
    }

    public func joinedText() -> String {
        snapshot().joined(separator: "\n")
    }

    public func clear() {
        lock.lock()
        defer { lock.unlock() }
        lines.removeAll(keepingCapacity: true)
    }

    /// Scrub OpenAI key prefixes, Bearer tokens, and explicit env assignments.
    public static func redact(_ input: String) -> String {
        var sanitized = input
        let patterns: [(String, String)] = [
            ("Bearer\\s+[A-Za-z0-9._\\-]+", "Bearer [REDACTED]"),
            ("sk-[A-Za-z0-9._\\-]{8,}", "[REDACTED_OPENAI_KEY]"),
            ("OPENAI_API_KEY\\s*=\\s*[^\\s\"']+", "OPENAI_API_KEY=[REDACTED]"),
        ]
        for (pattern, replacement) in patterns {
            if let regex = try? NSRegularExpression(pattern: pattern, options: []) {
                let range = NSRange(sanitized.startIndex..<sanitized.endIndex, in: sanitized)
                sanitized = regex.stringByReplacingMatches(
                    in: sanitized,
                    options: [],
                    range: range,
                    withTemplate: replacement
                )
            }
        }
        return sanitized
    }
}
