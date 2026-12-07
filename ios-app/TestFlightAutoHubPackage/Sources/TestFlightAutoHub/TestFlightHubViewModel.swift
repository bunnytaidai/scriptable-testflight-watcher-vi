import Foundation
import SwiftUI
import UserNotifications

@MainActor
final class TestFlightHubViewModel: ObservableObject {
    @Published var targets: [TestFlightTarget] = TestFlightTarget.defaultTargets
    @Published var subscriptions: [SandboxSubscriptionRecord] = []
    @Published var stationAccounts: [StationAccountSummary] = []
    @Published var stationURLString: String = "http://127.0.0.1:8765"
    @Published var stationOnline: Bool = false
    @Published var wdaOnline: Bool = false
    @Published var isScanning: Bool = false
    @Published var isSyncing: Bool = false
    @Published var statusBanner: String = "Sẵn sàng quét 8 link TestFlight không cần chứng chỉ MITM."

    private let ledgerStorageKey = "tf_autohub_cached_subs_v1"
    private let stationUrlStorageKey = "tf_autohub_station_url_v1"
    static let subscriptionManageURL = URL(string: "itms-apps://apps.apple.com/account/subscriptions")!

    init() {
        if let savedURL = UserDefaults.standard.string(forKey: stationUrlStorageKey), !savedURL.isEmpty {
            stationURLString = savedURL
        }
        loadCachedSubscriptions()
    }

    func requestNotificationPermission() {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
    }

    func saveStationURL() {
        let trimmed = stationURLString.trimmingCharacters(in: .whitespacesAndNewlines)
        stationURLString = trimmed
        UserDefaults.standard.set(trimmed, forKey: stationUrlStorageKey)
    }

    func loadCachedSubscriptions() {
        guard let data = UserDefaults.standard.data(forKey: ledgerStorageKey),
              let decoded = try? JSONDecoder().decode([SandboxSubscriptionRecord].self, from: data) else {
            return
        }
        subscriptions = decoded
    }

    func saveCachedSubscriptions() {
        if let data = try? JSONEncoder().encode(subscriptions) {
            UserDefaults.standard.set(data, forKey: ledgerStorageKey)
        }
    }

    // MARK: - Quét công khai 8 link TestFlight (Cách B — Bước 1, timeout 8s, chống báo mở giả)

    func scanAllLinks() async {
        isScanning = true
        statusBanner = "Đang quét trực tiếp 8 link TestFlight..."
        for idx in targets.indices {
            targets[idx].status = .checking
        }

        let currentTargets = targets
        var updated = currentTargets

        await withTaskGroup(of: (Int, TestFlightTarget).self) { group in
            for (idx, item) in currentTargets.enumerated() {
                group.addTask {
                    let result = await Self.checkSinglePublicLink(item)
                    return (idx, result)
                }
            }
            for await (idx, result) in group {
                updated[idx] = result
            }
        }

        targets = updated
        isScanning = false

        let openList = updated.filter { $0.status == .open }
        let fullCount = updated.filter { $0.status == .full }.count
        statusBanner = "Đã quét xong: \(openList.count) mở slot · \(fullCount) đầy."

        if !openList.isEmpty {
            let names = openList.prefix(3).map(\.appName).joined(separator: ", ")
            scheduleNotification(
                title: "Có \(openList.count) bản TestFlight đang mở slot!",
                body: "\(names). Mở ứng dụng để chạm tham gia ngay."
            )
        }
    }

    private static func checkSinglePublicLink(_ item: TestFlightTarget) async -> TestFlightTarget {
        var copy = item
        copy.checkedAt = Date()
        guard let url = item.webURL else {
            copy.status = .error
            copy.statusDetail = "Liên kết không hợp lệ"
            return copy
        }

        var request = URLRequest(url: url)
        request.timeoutInterval = 8
        request.setValue("en-US,en;q=0.9", forHTTPHeaderField: "Accept-Language")
        request.setValue(
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
            forHTTPHeaderField: "User-Agent"
        )

        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard code == 200, let html = String(data: data, encoding: .utf8) else {
                copy.status = .error
                copy.statusDetail = "Lỗi HTTP \(code)"
                return copy
            }
            let parsed = parseTestFlightHTML(html)
            copy.status = parsed.status
            copy.statusDetail = parsed.detail
            return copy
        } catch {
            copy.status = .error
            copy.statusDetail = "Không thể kết nối máy chủ"
            return copy
        }
    }

    private static func parseTestFlightHTML(_ html: String) -> (status: BetaSlotStatus, detail: String) {
        let statusText = firstCapture(
            in: html,
            pattern: #"class=["'][^"']*beta-status[^"']*["'][\s\S]*?<span[^>]*>([\s\S]*?)</span>"#
        )
        let stButtonText = firstCapture(
            in: html,
            pattern: #"class=["'][^"']*st-button[^"']*["'][\s\S]*?<a[^>]*>([\s\S]*?)</a>"#
        )
        let step1Text = firstCapture(
            in: html,
            pattern: #"class=["'][^"']*step1[^"']*["'][^>]*>([\s\S]*?)</div>"#
        )

        let lower = statusText.lowercased()
        if lower.contains("this beta is full") || lower.contains("đã đầy") || lower.contains("已满") {
            return (.full, statusText)
        }
        if lower.contains("isn't accepting") || lower.contains("isn&#39;t accepting")
            || lower.contains("not accepting") || lower.contains("không chấp nhận")
            || lower.contains("không nhận thêm") || lower.contains("不接受任何新测试员") {
            return (.closed, statusText)
        }
        if !stButtonText.isEmpty || !step1Text.isEmpty
            || lower.contains("to join the") || lower.contains("để tham gia bản beta")
            || lower.contains("start testing") {
            return (.open, statusText)
        }
        return (.unknown, statusText)
    }

    private static func firstCapture(in text: String, pattern: String) -> String {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]),
              let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              match.numberOfRanges > 1,
              let range = Range(match.range(at: 1), in: text) else {
            return ""
        }
        let raw = String(text[range])
        let stripped = raw.replacingOccurrences(of: "<[^>]+>", with: " ", options: .regularExpression)
        return stripped
            .replacingOccurrences(of: "&#39;", with: "'")
            .replacingOccurrences(of: "&amp;", with: "&")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    // MARK: - Đồng bộ 2 chiều với Trạm Windows (`kxdevice instruments har` + WDA)

    private func buildStationURL(_ path: String) -> URL? {
        let base = stationURLString.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return URL(string: base + path)
    }

    func syncWithStation() async {
        saveStationURL()
        guard let statusURL = buildStationURL("/api/status"),
              let ledgerURL = buildStationURL("/api/ledger") else {
            statusBanner = "Địa chỉ Trạm Windows không hợp lệ."
            return
        }

        isSyncing = true
        defer { isSyncing = false }

        do {
            var reqStatus = URLRequest(url: statusURL)
            reqStatus.timeoutInterval = 6
            let (statusData, _) = try await URLSession.shared.data(for: reqStatus)
            let statusObj = try JSONDecoder().decode(StationStatusResponse.self, from: statusData)

            stationOnline = statusObj.ok
            wdaOnline = statusObj.wdaOnline

            var reqLedger = URLRequest(url: ledgerURL)
            reqLedger.timeoutInterval = 8
            let (ledgerData, _) = try await URLSession.shared.data(for: reqLedger)
            let ledgerObj = try JSONDecoder().decode(StationLedgerResponse.self, from: ledgerData)

            stationAccounts = ledgerObj.accounts
            var flattened: [SandboxSubscriptionRecord] = []
            for (_, products) in ledgerObj.subsLedger {
                for (_, item) in products {
                    flattened.append(item)
                }
            }
            flattened.sort { $0.expiresMs < $1.expiresMs }
            subscriptions = flattened
            saveCachedSubscriptions()

            statusBanner = "Đã đồng bộ Trạm PC: \(ledgerObj.accounts.count) nick · \(flattened.count) gói Sandbox."
        } catch {
            stationOnline = false
            wdaOnline = false
            statusBanner = "Không thể kết nối Trạm Windows tại \(stationURLString)."
        }
    }

    func triggerStationAutoJoin() async {
        guard let url = buildStationURL("/api/scan") else { return }
        isSyncing = true
        defer { isSyncing = false }

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 30
        do {
            let (_, resp) = try await URLSession.shared.data(for: req)
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            statusBanner = code == 200
                ? "Đã gửi lệnh săn & tự tham gia tới Trạm Windows."
                : "Trạm Windows trả lỗi HTTP \(code)."
            await syncWithStation()
        } catch {
            statusBanner = "Không thể gửi lệnh tự tham gia tới Trạm Windows."
        }
    }

    func triggerStationAutoRenew() async {
        guard let url = buildStationURL("/api/renew") else { return }
        isSyncing = true
        defer { isSyncing = false }

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 30
        do {
            let (_, resp) = try await URLSession.shared.data(for: req)
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            statusBanner = code == 200
                ? "Đã chạy chu kỳ gia hạn Cách C trên Trạm Windows."
                : "Trạm Windows trả lỗi HTTP \(code)."
        } catch {
            statusBanner = "Không thể kích hoạt gia hạn qua Trạm Windows."
        }
    }

    func togglePinned(for record: SandboxSubscriptionRecord) async {
        guard let idx = subscriptions.firstIndex(where: { $0.id == record.id }) else { return }
        subscriptions[idx].pinnedRenew.toggle()
        saveCachedSubscriptions()

        guard let url = buildStationURL("/api/pinned") else { return }
        let pinnedIds = Array(Set(subscriptions.filter(\.pinnedRenew).map(\.productId)))
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.timeoutInterval = 6
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["pinnedProducts": pinnedIds])
        _ = try? await URLSession.shared.data(for: req)
    }

    func addManualSandboxRecord(dsid: String, productId: String, cycle: SandboxShortenedCycle, autoRenewOn: Bool) {
        let cleanDsid = dsid.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanProduct = productId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanDsid.isEmpty, !cleanProduct.isEmpty else { return }

        let expires = Date().addingTimeInterval(cycle.durationSeconds)
        let item = SandboxSubscriptionRecord(
            dsid: cleanDsid,
            productId: cleanProduct,
            originalTxId: "manual-\(Int(Date().timeIntervalSince1970))",
            expiresMs: expires.timeIntervalSince1970 * 1000.0,
            autoRenewStatus: autoRenewOn ? "1" : "0",
            environment: "Sandbox",
            storeKitVersion: "Thủ công",
            pinnedRenew: true
        )

        subscriptions.removeAll { $0.id == item.id }
        subscriptions.insert(item, at: 0)
        saveCachedSubscriptions()

        // Lập lịch thông báo nhắc trước hết hạn (tối thiểu 15 giây nếu chu kỳ ngắn)
        let triggerDelay = max(15, cycle.durationSeconds - 60)
        scheduleNotification(
            title: "Sắp hết hạn gói Sandbox: \(cleanProduct)",
            body: "Tài khoản \(cleanDsid) sắp hết chu kỳ \(cycle.rawValue). Chạm để gia hạn lại.",
            afterSeconds: triggerDelay
        )
    }

    func scheduleNotification(title: String, body: String, afterSeconds: TimeInterval = 1) {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default

        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, afterSeconds), repeats: false)
        let req = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: trigger)
        UNUserNotificationCenter.current().add(req)
    }
}
