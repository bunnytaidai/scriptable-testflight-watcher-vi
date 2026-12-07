import Foundation
import SwiftUI

enum BetaSlotStatus: String, Codable {
    case open = "OPEN"
    case full = "FULL"
    case closed = "CLOSED"
    case error = "ERROR"
    case unknown = "UNKNOWN"
    case checking = "CHECKING"

    var label: String {
        switch self {
        case .open: return "Mở slot"
        case .full: return "Đầy"
        case .closed: return "Đóng"
        case .error: return "Lỗi mạng"
        case .unknown: return "Chưa rõ"
        case .checking: return "Đang quét..."
        }
    }

    var badgeColor: Color {
        switch self {
        case .open: return .green
        case .full: return .orange
        case .closed: return .red
        case .error, .unknown: return .gray
        case .checking: return .blue
        }
    }

    var iconName: String {
        switch self {
        case .open: return "checkmark.circle.fill"
        case .full: return "person.3.fill"
        case .closed: return "xmark.octagon.fill"
        case .error: return "wifi.exclamationmark"
        case .unknown: return "questionmark.circle"
        case .checking: return "arrow.triangle.2.circlepath"
        }
    }
}

struct TestFlightTarget: Identifiable, Codable, Hashable {
    let id: String
    var appName: String
    var status: BetaSlotStatus = .unknown
    var statusDetail: String = ""
    var checkedAt: Date? = nil

    var webURL: URL? {
        URL(string: "https://testflight.apple.com/join/\(id)")
    }

    var itmsBetaURL: URL? {
        URL(string: "itms-beta://testflight.apple.com/join/\(id)")
    }

    static let defaultTargets: [TestFlightTarget] = [
        TestFlightTarget(id: "LPQmtkUs", appName: "Google Chrome"),
        TestFlightTarget(id: "C1a3MRG4", appName: "Facebook"),
        TestFlightTarget(id: "Xh9VNQoA", appName: "Aloha Browser – Private VPN"),
        TestFlightTarget(id: "2mcx1R3I", appName: "VilaNet"),
        TestFlightTarget(id: "YSo8aVCS", appName: "Notion: Notes, Tasks, AI"),
        TestFlightTarget(id: "m2kxP5cw", appName: "Notion Agents"),
        TestFlightTarget(id: "CzpZHGuS", appName: "Notion Calendar Next"),
        TestFlightTarget(id: "NLskzwi5", appName: "GitHub")
    ]
}

enum SandboxShortenedCycle: String, CaseIterable, Identifiable {
    case oneWeek = "1 tuần → 3 phút"
    case oneMonth = "1 tháng → 5 phút"
    case twoMonths = "2 tháng → 10 phút"
    case threeMonths = "3 tháng → 15 phút"
    case sixMonths = "6 tháng → 30 phút"
    case oneYear = "1 năm → 1 giờ"

    var id: String { rawValue }

    var durationSeconds: TimeInterval {
        switch self {
        case .oneWeek: return 3 * 60
        case .oneMonth: return 5 * 60
        case .twoMonths: return 10 * 60
        case .threeMonths: return 15 * 60
        case .sixMonths: return 30 * 60
        case .oneYear: return 60 * 60
        }
    }
}

struct SandboxSubscriptionRecord: Identifiable, Codable, Hashable {
    var dsid: String
    var productId: String
    var originalTxId: String
    var expiresMs: Double
    var autoRenewStatus: String
    var environment: String
    var storeKitVersion: String
    var pinnedRenew: Bool

    var id: String { "\(dsid)::\(productId)" }

    var expiresDate: Date {
        Date(timeIntervalSince1970: expiresMs / 1000.0)
    }

    func remainingSeconds(at now: Date) -> Int {
        max(0, Int(expiresDate.timeIntervalSince(now)))
    }

    func needsRenewal(at now: Date, thresholdMinutes: Int = 5) -> Bool {
        guard pinnedRenew else { return false }
        let remain = expiresDate.timeIntervalSince(now)
        return autoRenewStatus == "0" || remain <= TimeInterval(thresholdMinutes * 60)
    }
}

struct StationAccountSummary: Identifiable, Codable, Hashable {
    var ownerKey: String
    var accountIdMasked: String
    var status: String
    var updatedAt: Double?

    var id: String { ownerKey }
}

struct StationStatusResponse: Codable {
    var ok: Bool
    var stationVersion: String?
    var wdaOnline: Bool
    var accountsCount: Int
    var validAccountsCount: Int
    var trackedLinksCount: Int
    var expiringPinnedCount: Int
    var pinnedProducts: [String]
}

struct StationLedgerResponse: Codable {
    var ok: Bool
    var accounts: [StationAccountSummary]
    var subsLedger: [String: [String: SandboxSubscriptionRecord]]
    var pinnedProducts: [String]
}
