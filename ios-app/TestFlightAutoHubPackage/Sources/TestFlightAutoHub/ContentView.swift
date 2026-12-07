import SwiftUI

struct ContentView: View {
    @StateObject private var vm = TestFlightHubViewModel()

    var body: some View {
        TabView {
            TestFlightScannerTab(vm: vm)
                .tabItem {
                    Label("Săn TestFlight", systemImage: "airplane")
                }

            SandboxLedgerTab(vm: vm)
                .tabItem {
                    Label("Gói Sandbox", systemImage: "creditcard.and.123")
                }

            StationSettingsTab(vm: vm)
                .tabItem {
                    Label("Trạm PC", systemImage: "desktopcomputer")
                }
        }
        .task {
            vm.requestNotificationPermission()
            await vm.scanAllLinks()
        }
    }
}

// MARK: - Tab 1: Săn & Tự Động Tham Gia 8 Link TestFlight

private struct TestFlightScannerTab: View {
    @ObservedObject var vm: TestFlightHubViewModel
    @Environment(\.openURL) private var openURL

    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack(spacing: 12) {
                        StatBadge(
                            title: "Mở slot",
                            value: "\(vm.targets.filter { $0.status == .open }.count)",
                            color: .green
                        )
                        StatBadge(
                            title: "Đang đầy",
                            value: "\(vm.targets.filter { $0.status == .full }.count)",
                            color: .orange
                        )
                        StatBadge(
                            title: "Tổng link",
                            value: "\(vm.targets.count)",
                            color: .blue
                        )
                    }
                    .padding(.vertical, 4)

                    Text(vm.statusBanner)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }

                Section("Danh sách 8 bản beta") {
                    ForEach(vm.targets) { item in
                        HStack(spacing: 12) {
                            Image(systemName: item.status.iconName)
                                .foregroundStyle(item.status.badgeColor)
                                .font(.title3)

                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.appName)
                                    .font(.headline)
                                    .lineLimit(1)
                                Text("Mã: \(item.id) · \(item.status.label)")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }

                            Spacer()

                            if let itmsURL = item.itmsBetaURL {
                                Button(item.status == .open ? "Tham gia" : "Mở") {
                                    openURL(itmsURL)
                                }
                                .buttonStyle(.borderedProminent)
                                .tint(item.status == .open ? .green : .gray)
                                .controlSize(.small)
                            }
                        }
                        .padding(.vertical, 2)
                    }
                }
            }
            .navigationTitle("Săn TestFlight")
            .refreshable {
                await vm.scanAllLinks()
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        Task { await vm.scanAllLinks() }
                    } label: {
                        if vm.isScanning {
                            ProgressView()
                        } else {
                            Label("Quét lại", systemImage: "arrow.clockwise")
                        }
                    }
                    .disabled(vm.isScanning)
                }
            }
        }
    }
}

// MARK: - Tab 2: Sổ Cái Gói Đăng Ký Sandbox Theo Từng Apple ID (DSID)

private struct SandboxLedgerTab: View {
    @ObservedObject var vm: TestFlightHubViewModel
    @Environment(\.openURL) private var openURL
    @State private var showAddSheet = false

    private var groupedByDsid: [(String, [SandboxSubscriptionRecord])] {
        let dict = Dictionary(grouping: vm.subscriptions, by: \.dsid)
        return dict.keys.sorted().map { ($0, dict[$0] ?? []) }
    }

    var body: some View {
        NavigationStack {
            TimelineView(.periodic(from: .now, by: 15)) { context in
                List {
                    Section {
                        HStack {
                            Button {
                                openURL(TestFlightHubViewModel.subscriptionManageURL)
                            } label: {
                                Label("Mở Quản lý Thuê bao iOS", systemImage: "arrow.up.forward.app")
                            }
                            .buttonStyle(.borderedProminent)
                            .controlSize(.small)

                            Spacer()

                            Button {
                                Task { await vm.triggerStationAutoRenew() }
                            } label: {
                                Label("Tự gia hạn (WDA)", systemImage: "bolt.fill")
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                            .disabled(!vm.stationOnline || vm.isSyncing)
                        }
                    }

                    if groupedByDsid.isEmpty {
                        Section {
                            VStack(alignment: .leading, spacing: 8) {
                                Text("Chưa có gói Sandbox nào trong sổ cái")
                                    .font(.headline)
                                Text("Kết nối Trạm Windows chạy `npm run capture-har` để tự tách biên lai StoreKit 1/2 theo DSID (không cần MITM), hoặc bấm dấu `+` để theo dõi thủ công theo chu kỳ rút ngắn Apple.")
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                            }
                            .padding(.vertical, 6)
                        }
                    } else {
                        ForEach(groupedByDsid, id: \.0) { dsid, items in
                            Section("Apple ID / DSID: \(dsid)") {
                                ForEach(items) { rec in
                                    let needsRenew = rec.needsRenewal(at: context.date)
                                    let remainSec = rec.remainingSeconds(at: context.date)
                                    HStack {
                                        VStack(alignment: .leading, spacing: 4) {
                                            HStack(spacing: 6) {
                                                Text(rec.productId)
                                                    .font(.subheadline.bold())
                                                    .lineLimit(1)
                                                Text(rec.storeKitVersion)
                                                    .font(.caption2.bold())
                                                    .padding(.horizontal, 6)
                                                    .padding(.vertical, 2)
                                                    .background(Color.blue.opacity(0.15))
                                                    .clipShape(Capsule())
                                            }
                                            Text(
                                                rec.autoRenewStatus == "0"
                                                    ? "Đã tắt tự gia hạn (autoRenew=0)"
                                                    : remainSec == 0
                                                        ? "Đã hết hạn chu kỳ Sandbox"
                                                        : "Còn lại: \(remainSec / 60) phút \(remainSec % 60) giây"
                                            )
                                            .font(.caption)
                                            .foregroundStyle(needsRenew ? .red : .secondary)
                                        }

                                        Spacer()

                                        Button {
                                            Task { await vm.togglePinned(for: rec) }
                                        } label: {
                                            Image(systemName: rec.pinnedRenew ? "pin.fill" : "pin.slash")
                                                .foregroundStyle(rec.pinnedRenew ? .orange : .gray)
                                        }
                                        .buttonStyle(.plain)
                                    }
                                    .padding(.vertical, 2)
                                }
                            }
                        }
                    }
                }
            }
            .navigationTitle("Gói Sandbox")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        Task { await vm.syncWithStation() }
                    } label: {
                        Label("Đồng bộ", systemImage: "arrow.triangle.2.circlepath")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        showAddSheet = true
                    } label: {
                        Label("Thêm gói", systemImage: "plus")
                    }
                }
            }
            .sheet(isPresented: $showAddSheet) {
                AddManualSandboxSheet(vm: vm)
            }
        }
    }
}

private struct AddManualSandboxSheet: View {
    @ObservedObject var vm: TestFlightHubViewModel
    @Environment(\.dismiss) private var dismiss

    @State private var dsid: String = ""
    @State private var productId: String = ""
    @State private var selectedCycle: SandboxShortenedCycle = .oneMonth
    @State private var autoRenewOn: Bool = true

    var body: some View {
        NavigationStack {
            Form {
                Section("Thông tin gói Sandbox") {
                    TextField("DSID hoặc Email Apple ID Sandbox", text: $dsid)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    TextField("Mã gói (Product ID)", text: $productId)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    Picker("Chu kỳ rút ngắn Apple", selection: $selectedCycle) {
                        ForEach(SandboxShortenedCycle.allCases) { cycle in
                            Text(cycle.rawValue).tag(cycle)
                        }
                    }
                    Toggle("Đang bật tự gia hạn", isOn: $autoRenewOn)
                }
            }
            .navigationTitle("Theo dõi gói Sandbox")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Hủy") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Lưu") {
                        vm.addManualSandboxRecord(
                            dsid: dsid,
                            productId: productId,
                            cycle: selectedCycle,
                            autoRenewOn: autoRenewOn
                        )
                        dismiss()
                    }
                    .disabled(dsid.trimmingCharacters(in: .whitespaces).isEmpty || productId.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
    }
}

// MARK: - Tab 3: Kết Nối Trạm Windows (`kxdevice` + WDA)

private struct StationSettingsTab: View {
    @ObservedObject var vm: TestFlightHubViewModel

    var body: some View {
        NavigationStack {
            Form {
                Section("Trạm Tự Động Windows (Không cần MITM)") {
                    TextField("URL Trạm PC (vd: http://192.168.1.10:8765)", text: $vm.stationURLString)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)

                    HStack {
                        Text("Trạng thái Trạm PC")
                        Spacer()
                        Text(vm.stationOnline ? "Đang kết nối" : "Ngoại tuyến")
                            .foregroundStyle(vm.stationOnline ? .green : .secondary)
                    }

                    HStack {
                        Text("WebDriverAgent (WDA)")
                        Spacer()
                        Text(vm.wdaOnline ? "Sẵn sàng tự bấm" : "Chưa bật runwda")
                            .foregroundStyle(vm.wdaOnline ? .green : .orange)
                    }

                    Button {
                        Task { await vm.syncWithStation() }
                    } label: {
                        Label("Đồng bộ sổ cái từ Trạm PC", systemImage: "arrow.triangle.2.circlepath")
                    }
                    .disabled(vm.isSyncing)

                    Button {
                        Task { await vm.triggerStationAutoJoin() }
                    } label: {
                        Label("Kích hoạt săn & tự tham gia qua PC", systemImage: "play.fill")
                    }
                    .disabled(!vm.stationOnline || vm.isSyncing)
                }

                if !vm.stationAccounts.isEmpty {
                    Section("Kho tài khoản TestFlight đã bắt (HAR)") {
                        ForEach(vm.stationAccounts) { acc in
                            HStack {
                                Text(acc.accountIdMasked)
                                    .font(.footnote.monospaced())
                                Spacer()
                                Text(acc.status)
                                    .font(.caption.bold())
                                    .foregroundStyle(acc.status == "VALID" ? .green : .red)
                            }
                        }
                    }
                }

                Section("Ghi chú vận hành trên iPhone zin") {
                    Text("1. Cắm cáp USB vào PC Windows và bật `kxdevice test runwda` để tự bấm Chấp nhận & Gia hạn.")
                        .font(.footnote)
                    Text("2. Chạy `npm run capture-har` trong `windows-station` để đọc phiên TestFlight & biên lai StoreKit 1/2 trực tiếp từ Instruments mà không đụng chứng chỉ Apple.")
                        .font(.footnote)
                    Text("3. Chạy `npm start` trong `windows-station` để đồng bộ sổ cái hai chiều với ứng dụng này.")
                        .font(.footnote)
                }
            }
            .navigationTitle("Trạm PC")
        }
    }
}

private struct StatBadge: View {
    let title: String
    let value: String
    let color: Color

    var body: some View {
        VStack(spacing: 4) {
            Text(value)
                .font(.title2.bold())
                .foregroundStyle(color)
            Text(title)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 8)
        .background(color.opacity(0.1))
        .clipShape(RoundedRectangle(cornerRadius: 10))
    }
}
