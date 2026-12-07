// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "TestFlightAutoHub",
    platforms: [
        .iOS(.v16)
    ],
    products: [
        .executable(
            name: "TestFlightAutoHub",
            targets: ["TestFlightAutoHub"]
        )
    ],
    targets: [
        .executableTarget(
            name: "TestFlightAutoHub",
            path: "Sources/TestFlightAutoHub"
        )
    ]
)
