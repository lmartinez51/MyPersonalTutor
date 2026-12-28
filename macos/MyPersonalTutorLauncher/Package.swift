// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "MyPersonalTutorLauncher",
    platforms: [
        .macOS(.v14),
    ],
    products: [
        .library(
            name: "MyPersonalTutorCore",
            targets: ["MyPersonalTutorCore"]
        ),
        .executable(
            name: "MyPersonalTutor",
            targets: ["MyPersonalTutor"]
        ),
    ],
    targets: [
        .target(
            name: "MyPersonalTutorCore",
            path: "Sources/MyPersonalTutorCore"
        ),
        .executableTarget(
            name: "MyPersonalTutor",
            dependencies: ["MyPersonalTutorCore"],
            path: "Sources/MyPersonalTutor"
        ),
        .testTarget(
            name: "MyPersonalTutorCoreTests",
            dependencies: ["MyPersonalTutorCore"],
            path: "Tests/MyPersonalTutorCoreTests"
        ),
    ]
)
