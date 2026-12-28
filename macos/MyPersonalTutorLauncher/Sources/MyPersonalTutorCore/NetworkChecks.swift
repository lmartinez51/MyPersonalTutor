import Darwin
import Foundation

public struct ReadinessPayload: Decodable, Equatable, Sendable {
    public struct Checks: Decodable, Equatable, Sendable {
        public let database: String
        public let migrationsApplied: Int?
    }

    public let status: String
    public let service: String
    public let version: String
    public let checks: Checks
}

public struct HealthPayload: Decodable, Equatable, Sendable {
    public let status: String
    public let service: String
    public let version: String
}

public enum PortStatus: Equatable, Sendable {
    case available
    case occupiedByMyPersonalTutor
    case occupiedByOtherProcess
}

public protocol PortProbing: Sendable {
    func inspectLoopbackPort(_ port: UInt16) async -> PortStatus
}

public protocol ReadinessChecking: Sendable {
    func checkReady(port: UInt16) async -> Bool
    func checkIsMyPersonalTutor(port: UInt16) async -> Bool
}

/// Non-destructive loopback TCP connect probe paired with a diagnostic `/api/health`
/// check so the launcher detects occupied ports before spawning Node without ever
/// binding over or killing another process.
public final class LoopbackPortProbe: PortProbing, Sendable {
    private let readinessClient: ReadinessChecking

    public init(readinessClient: ReadinessChecking) {
        self.readinessClient = readinessClient
    }

    public func inspectLoopbackPort(_ port: UInt16) async -> PortStatus {
        guard Self.isLoopbackPortAcceptingConnections(port) else {
            return .available
        }
        if await readinessClient.checkIsMyPersonalTutor(port: port) {
            return .occupiedByMyPersonalTutor
        }
        return .occupiedByOtherProcess
    }

    private static func isLoopbackPortAcceptingConnections(_ port: UInt16) -> Bool {
        let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { return false }
        defer { Darwin.close(fd) }

        let flags = Darwin.fcntl(fd, F_GETFL, 0)
        _ = Darwin.fcntl(fd, F_SETFL, flags | O_NONBLOCK)

        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = port.bigEndian
        _ = "127.0.0.1".withCString { cStr in
            Darwin.inet_pton(AF_INET, cStr, &addr.sin_addr)
        }

        let connectResult = withUnsafePointer(to: &addr) { ptr -> Int32 in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                Darwin.connect(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }

        if connectResult == 0 {
            return true
        }

        if errno != EINPROGRESS {
            return false
        }

        var pollFd = pollfd(fd: fd, events: Int16(POLLOUT), revents: 0)
        let pollResult = Darwin.poll(&pollFd, 1, 250)
        guard pollResult > 0 else {
            return false
        }

        var socketError: Int32 = 0
        var errorLen = socklen_t(MemoryLayout<Int32>.size)
        let optResult = Darwin.getsockopt(
            fd,
            SOL_SOCKET,
            SO_ERROR,
            &socketError,
            &errorLen
        )
        return optResult == 0 && socketError == 0
    }
}

/// Validates MyPersonalTutor readiness strictly via `GET http://127.0.0.1:<port>/api/ready`.
public final class HTTPReadinessClient: ReadinessChecking, Sendable {
    public static let expectedServiceName = "mypersonaltutor-api"

    private let session: URLSession

    public init() {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 1.5
        config.timeoutIntervalForResource = 2.0
        config.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        config.urlCache = nil
        config.httpCookieStorage = nil
        self.session = URLSession(configuration: config)
    }

    public func checkReady(port: UInt16) async -> Bool {
        guard let url = URL(string: "http://127.0.0.1:\(port)/api/ready") else {
            return false
        }
        do {
            let (data, response) = try await session.data(from: url)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
                return false
            }
            let payload = try JSONDecoder().decode(ReadinessPayload.self, from: data)
            return payload.status == "ready"
                && payload.service == Self.expectedServiceName
                && payload.checks.database == "ok"
        } catch {
            return false
        }
    }

    public func checkIsMyPersonalTutor(port: UInt16) async -> Bool {
        guard let url = URL(string: "http://127.0.0.1:\(port)/api/health") else {
            return false
        }
        do {
            let (data, response) = try await session.data(from: url)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
                return false
            }
            let payload = try JSONDecoder().decode(HealthPayload.self, from: data)
            return payload.status == "ok" && payload.service == Self.expectedServiceName
        } catch {
            return false
        }
    }
}
