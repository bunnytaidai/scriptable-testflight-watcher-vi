# Theo Dõi & Tự Động Tham Gia TestFlight (Bản Việt Hóa)

Bộ công cụ iOS hoàn chỉnh giúp theo dõi đồng thời **8 link TestFlight beta**, **tự động tham gia** khi có slot trống và **theo dõi/gia hạn gói Sandbox đa Apple ID**, hỗ trợ `4` môi trường:

- **Trạm Tự Động Windows (`kxdevice` + WDA) & App SwiftUI *(Khuyên dùng cho iPhone zin)*:** Không dùng chứng chỉ MITM, không bị TestFlight mới chặn SSL Pinning — tự bắt phiên & biên lai SK1/SK2 bằng `kxdevice instruments har`, tự bấm **Chấp nhận** & **Đăng ký lại** bằng `kxdevice test runwda`.
- **Scriptable (iOS Widget & Phím tắt Shortcuts):** Không cần MITM, chạy ngay trên mọi iPhone — tự mở thẳng ứng dụng TestFlight (`itms-beta://`), xoay vòng từng link mở và gửi thông báo 1 chạm.
- **Loon (`.plugin`) & Shadowrocket (`.module`) — Cách B + Cách C:** Quét link 2 bước, đọc biên lai StoreKit 1/2 theo `DSID` và chạy cron nhắc gia hạn gói `pinnedRenew` *(phù hợp app không bật SSL Pinning)*.

---

## Tương thích phiên bản iOS & Chip Apple A

| Thành phần sử dụng | Yêu cầu iOS tối thiểu | Chip Apple A tương thích | Dòng iPhone tiêu biểu | Ghi chú thực tế |
| :--- | :---: | :---: | :--- | :--- |
| **TestFlight bản mới (Apple)** | **iOS 16.0+** | **A11 Bionic trở lên** (`arm64` / `arm64e`) | iPhone 8 / 8 Plus / X → iPhone 16 / 17 | Yêu cầu chính thức của Apple trên trang `testflight.apple.com` |
| **Trạm Windows + WDA tự bấm (`kxdevice test runwda`)** | **iOS 17.0+** | **A12 Bionic trở lên** (`arm64e`) | iPhone XS / XS Max / XR / SE 2–3 / 11 → mới nhất | Tự mở `itms-beta://` bấm **Chấp nhận** & tự bấm **Đăng ký lại** trên iPhone zin |
| **Trạm Windows đọc HAR không MITM (`kxdevice instruments har`)** | **iOS 16.0+** | **A11 Bionic trở lên** (`arm64` / `arm64e`) | iPhone 8 / X → mới nhất | Cần bật **Chế độ Nhà phát triển (Developer Mode)** trên iPhone |
| **App Native SwiftUI (`TestFlightAutoHub`)** | **iOS 16.0+** | **A11 Bionic trở lên** (`arm64` / `arm64e`) | iPhone 8 / X → mới nhất | Build ngay trên Windows bằng `kxbuild` (hoặc Xcode trên Mac) |
| **Scriptable (`TestFlight Watcher`)** | **iOS 14.0+** | **A9 trở lên** (`arm64` / `arm64e`) | iPhone 6s / 7 / 8 / X → mới nhất | Riêng mở app TestFlight mới vẫn cần iOS 16+ |
| **Loon (`.plugin`) / Shadowrocket (`.module`)** | **iOS 15.0+** | **A9 trở lên** (`arm64` / `arm64e`) | iPhone 6s (iOS 15.8.8) → mới nhất | TestFlight bản mới đã bật SSL Pinning chặn chứng chỉ MITM |

> **Chốt chọn máy dễ hiểu cho người mới:**
> - Nếu dùng **iPhone zin chưa Jailbreak** muốn tự bấm **Chấp nhận** và **Đăng ký lại** hoàn toàn không cần MITM: cần **iPhone từ chip A12 trở lên (iPhone XS / XR / 11 → mới nhất) chạy iOS 17 trở lên**.
> - Nếu dùng **iPhone 8 / X (chip A11, tối đa iOS 16.7)**: vẫn chạy đầy đủ **App SwiftUI**, **Scriptable** và **đọc HAR không MITM**, chỉ không chạy được phần WDA tự bấm (`runwda` cần iOS 17+).
> - Nếu dùng **iPhone 6s / 7 (chip A9 / A10, tối đa iOS 15.8.8)**: nên dùng máy đã **Jailbreak Rootless** *(Dopamine / Palera1n)* thay vì hướng iPhone zin.

---

## Danh sách 8 link TestFlight đã tích hợp sẵn

| STT | Ứng dụng | Mã mời | Link tham gia |
| :---: | :--- | :---: | :--- |
| 1 | **Google Chrome** | `LPQmtkUs` | https://testflight.apple.com/join/LPQmtkUs |
| 2 | **Facebook** | `C1a3MRG4` | https://testflight.apple.com/join/C1a3MRG4 |
| 3 | **Aloha Browser – Private VPN** | `Xh9VNQoA` | https://testflight.apple.com/join/Xh9VNQoA |
| 4 | **VilaNet** | `2mcx1R3I` | https://testflight.apple.com/join/2mcx1R3I |
| 5 | **Notion: Notes, Tasks, AI** | `YSo8aVCS` | https://testflight.apple.com/join/YSo8aVCS |
| 6 | **Notion Agents** | `m2kxP5cw` | https://testflight.apple.com/join/m2kxP5cw |
| 7 | **Notion Calendar Next** | `CzpZHGuS` | https://testflight.apple.com/join/CzpZHGuS |
| 8 | **GitHub** | `NLskzwi5` | https://testflight.apple.com/join/NLskzwi5 |

---

## Cấu trúc mã nguồn

| Tệp | Chức năng |
| :--- | :--- |
| [`TestFlight Watcher.js`](./TestFlight%20Watcher.js) | Mã nguồn chính cho **Scriptable** *(100% tiếng Việt, quét HTTP song song không tràn RAM Widget, hỗ trợ tự mở `itms-beta://` và gọi API `/accept`)* |
| [`TestFlight Watcher.scriptable`](./TestFlight%20Watcher.scriptable) | Gói nhập nhanh 1 chạm vào ứng dụng **Scriptable** trên iPhone |
| [`config/testflight-autojoin.plugin`](./config/testflight-autojoin.plugin) | Cấu hình **Loon** kết hợp Cách B + Cách C *(đọc biên lai StoreKit 1/2 `max-size=524288, timeout=20`, ghi thẳng `hostname = ...` không dùng `%APPEND%`)* |
| [`config/testflight-autojoin.module`](./config/testflight-autojoin.module) | Cấu hình **Shadowrocket** kết hợp Cách B + Cách C *(đọc biên lai StoreKit 1/2 `max-size=524288, timeout=20`, bắt buộc `hostname = %APPEND% ...`)* |
| [`config/testflight-autojoin-proxy.js`](./config/testflight-autojoin-proxy.js) | Script lõi dùng chung cho Loon & Shadowrocket *(Cách B: săn slot 2 bước `timeout = 8s` + sổ cái đa `DSID` tại `tf_multi_account_subs_ledger_v1` đọc kép StoreKit 1 & JWS StoreKit 2; Cách C: cron kiểm tra `pinnedRenew` `< 5 phút` / `autoRenewStatus === "0"` đồng bộ Tầng 1 & bắn Deep Link Tầng 2)* |
| [`windows-station/`](./windows-station/package.json) | **Trạm Tự Động Windows (`Node.js ESM`):** Không cần Loon/Shadowrocket — bắt phiên & biên lai SK1/SK2 qua `kxdevice instruments har`, tự bấm Chấp nhận & Gia hạn bằng `kxdevice test runwda`, mở HTTP API cổng `8765` |
| [`ios-app/TestFlightAutoHubPackage/`](./ios-app/TestFlightAutoHubPackage/Package.swift) | **App iOS Native SwiftUI (`TestFlightAutoHub`):** Giao diện 3 tab 100% tiếng Việt *(Săn TestFlight, Gói Sandbox theo `DSID`, Trạm PC)* tương thích iOS 16+ / `kxbuild` |

---

## Hướng dẫn cài đặt trên iPhone

### Cách 1: Dùng Scriptable (đơn giản nhất, không cần MITM)

1. Cài ứng dụng **Scriptable** từ App Store.
2. Tải trực tiếp tệp nhập nhanh trên iPhone:
   - 👉 [Tải TestFlight Watcher.scriptable](https://raw.githubusercontent.com/bunnytaidai/scriptable-testflight-watcher-vi/main/TestFlight%20Watcher.scriptable)
3. Mở tệp vừa tải bằng **Scriptable** để thêm script **Theo Dõi TestFlight**.
4. Bấm chạy script để tự động mở lần lượt các ứng dụng đang có slot trống ngay trong TestFlight.
5. Thêm Widget **Scriptable** *(cỡ Trung bình hoặc Lớn)* ra màn hình chính để xem trạng thái cả 8 ứng dụng và chạm từng dòng mở đúng app.
6. *(Khuyên dùng)* Vào ứng dụng **Phím tắt (Shortcuts)** ➔ **Tự động hóa (Automation)** ➔ tạo lịch chạy `Run Script → Theo Dõi TestFlight` định kỳ để tự săn các app đang đầy như **Google Chrome**.

#### Tham số tùy chỉnh nhanh trong Scriptable

- **Ghi đè danh sách qua tham số Widget (`Widget Parameter`):**
  - 1 ứng dụng: `LPQmtkUs|Google Chrome`
  - Nhiều ứng dụng: `LPQmtkUs|Google Chrome, C1a3MRG4|Facebook`
- **Đặt lại trạng thái đã tham gia và lịch sử mở link:** chạy liên kết `scriptable:///run/Theo%20D%C3%B5i%20TestFlight?resetState=1`
- **Bật nhận slot ngầm ngay trong Scriptable *(tùy chọn)*:** điền `accountId`, `sessionId`, `sessionDigest` vào mục `prefs.testFlightAuth` trong [`TestFlight Watcher.js`](./TestFlight%20Watcher.js).

---

### Cách 2: Dùng Loon (Cách B + Cách C — săn slot 2 bước & theo dõi gia hạn Sandbox)

1. Mở **Loon** ➔ **Cấu hình (Config)** ➔ bật **MITM**, cài và tin cậy chứng chỉ CA *(Cài đặt iOS ➔ Cài đặt chung ➔ Giới thiệu ➔ Cài đặt tin cậy chứng chỉ)* cho các tên miền TestFlight và biên lai Apple Sandbox (`testflight.apple.com`, `buy.itunes.apple.com`, `sandbox.itunes.apple.com`, `mzstorekit-sb.itunes.apple.com`, `api.storekit-sandbox.itunes.apple.com`).
2. Nạp Plugin bằng link Raw sau (hoặc chỉnh danh sách mã gói ưu tiên trong `PINNED_PRODUCTS` tại [`config/testflight-autojoin-proxy.js`](./config/testflight-autojoin-proxy.js)):
   - Link Raw Plugin:
     ```text
     https://raw.githubusercontent.com/bunnytaidai/scriptable-testflight-watcher-vi/main/config/testflight-autojoin.plugin
     ```
   - Mở trực tiếp bằng Loon:
     `loon://import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2Fbunnytaidai%2Fscriptable-testflight-watcher-vi%2Fmain%2Fconfig%2Ftestflight-autojoin.plugin`
3. Mở ứng dụng **TestFlight** 1 lần để lưu phiên đa tài khoản, mở app beta có mua Sandbox để ghi sổ cái theo `DSID` (`tf_multi_account_subs_ledger_v1`), rồi **bấm chạy thử script Cron bằng tay** kiểm tra log/thông báo trước khi tin cậy lịch chạy định kỳ `*/3 * * * *`.

---

### Cách 3: Dùng Shadowrocket (Cách B + Cách C — săn slot 2 bước & theo dõi gia hạn Sandbox)

1. Mở **Shadowrocket** ➔ **Cấu hình (Config)** ➔ bật **Giải mã HTTPS (HTTPS Decryption)** và tin cậy chứng chỉ CA trong Cài đặt iOS.
2. Vào mục **Module** ➔ bấm dấu `+` ➔ dán link Raw Module bên dưới:
   ```text
   https://raw.githubusercontent.com/bunnytaidai/scriptable-testflight-watcher-vi/main/config/testflight-autojoin.module
   ```
3. Chỉnh danh sách mã gói cần ghim trong `PINNED_PRODUCTS` *(và tùy chọn endpoint đồng bộ Tầng 1 trong `RECEIPT_SYNC_ENDPOINTS`)* nếu muốn lọc theo từng ứng dụng.
4. Bật VPN Shadowrocket, mở **TestFlight** 1 lần để lưu phiên và mở app Sandbox để ghi sổ cái `DSID`, sau đó **chạy thử script Cron thủ công** để kiểm chứng trước khi để tự chạy nền.

---

## Cơ chế chống báo mở giả & bảo mật

- **Săn slot 2 bước:** Luôn xác nhận HTTP `200`, lọc sạch trạng thái đầy/đóng theo cả 3 ngôn ngữ *(Anh / Việt / Trung)* và đối chiếu nút `st-button` + khối `step1` trong HTML Apple trước khi gọi `POST /accept`.
- **Phân vùng đa tài khoản an toàn:** Sổ cái `$persistentStore` khóa riêng theo `X-Dsid` / `accountId` *(tuyệt đối không dùng `adam_id`)* nên hỗ trợ săn slot song song nhiều Apple ID mà không ghi đè lẫn nhau.
- **Không lưu khóa nhạy cảm trên GitHub:** Toàn bộ token phiên chỉ được lưu cục bộ trong thiết bị iPhone của bạn.

---

## Cách 4: Không dùng Loon / Shadowrocket (Cho iPhone zin — không bị TestFlight chặn chứng chỉ)

Do TestFlight mới và tiến trình StoreKit bật **SSL Pinning** từ chối chứng chỉ MITM của Loon/Shadowrocket, dự án tích hợp sẵn giải pháp **không cần chứng chỉ MITM** kết hợp **Trạm Tự Động Windows (`windows-station/`)** và **App iOS Native SwiftUI (`ios-app/TestFlightAutoHubPackage/`)**:

- **Lấy phiên TestFlight & biên lai StoreKit 1/2 không cần MITM:** Dùng `kxdevice instruments har` đọc lưu lượng trực tiếp từ tầng Instruments DTX sau giải mã TLS, tách phiên đa tài khoản và giải mã kép SK1 + JWS SK2 theo `DSID`.
- **Tự tham gia TestFlight & tự đăng ký lại Sandbox trên iPhone zin:** Dùng WebDriverAgent chính chủ (`kxdevice test runwda`) tự mở `itms-beta://` bấm **Chấp nhận (Accept)** và tự mở trang quản lý thuê bao iOS bấm **Đăng ký lại (Resubscribe)** cho gói `pinnedRenew` sắp hết hạn (`< 5 phút`) hoặc `autoRenewStatus === "0"`.
- **App SwiftUI `TestFlightAutoHub` trên iPhone zin:** Quét trực tiếp 8 link, xem sổ cái đa `DSID` đồng bộ hai chiều với Trạm PC qua cổng `8765`, bật/tắt ghim `pinnedRenew` và nhận thông báo nhắc gia hạn.

### Hướng dẫn từng bước cho người mới (Newbie — từ A đến Z)

#### Giải thích nhanh các thuật ngữ
- **SSL Pinning:** Cơ chế bảo mật khiến TestFlight mới từ chối các app giải mã mạng như Loon/Shadowrocket.
- **Instruments HAR (`kxdevice instruments har`):** Công cụ nhà phát triển chính chủ Apple cho phép đọc lưu lượng mạng bên trong iPhone **sau khi đã giải mã**, không cần cài chứng chỉ MITM.
- **WDA (`kxdevice test runwda`):** Công cụ tự động hóa giúp máy tính Windows tìm đúng nút **Chấp nhận** / **Đăng ký lại** và bấm hộ trên màn hình iPhone zin *(yêu cầu iOS 17+, chip A12+)*.
- **DSID:** Mã số định danh riêng của từng tài khoản Apple ID, giúp quản lý nhiều tài khoản TestFlight không bị ghi đè lẫn nhau.

#### Bước 1: Chuẩn bị trên iPhone zin
1. Đảm bảo iPhone đang chạy **iOS 17 trở lên *(chip A12+, từ iPhone XS/XR trở lên)*** và đã cài sẵn ứng dụng **TestFlight** từ App Store.
2. Bật **Chế độ Nhà phát triển (Developer Mode):** vào **Cài đặt ➔ Quyền riêng tư & Bảo mật ➔ Chế độ Nhà phát triển** ➔ bật lên và khởi động lại máy.
3. Cắm cáp USB nối iPhone vào máy tính Windows, bấm **Tin cậy (Trust)** trên màn hình iPhone và nhập mật mã màn hình.
4. Giữ màn hình iPhone **đang mở khóa** khi chạy tự động hóa.

#### Bước 2: Chuẩn bị trên máy tính Windows
1. Cài **Node.js 18+** *(tải tại https://nodejs.org)*.
2. Cài hoặc hoàn tất bộ công cụ **KXBuild / KXDevice** bằng PowerShell:
   ```powershell
   irm https://www.kxbuild.net/install.ps1 | iex
   ```
3. Tải dự án về máy tính và mở **PowerShell** ngay trong thư mục dự án, chạy kiểm tra kết nối iPhone:
   ```powershell
   node .\windows-station\src\station.mjs devices
   ```
   *(Nếu thấy hiện tên và mã UDID chiếc iPhone của bạn là đã kết nối thành công!)*

#### Bước 3: Chạy săn TestFlight & theo dõi gói Sandbox không cần MITM
1. **Mở cửa sổ PowerShell số 1** để bật bộ tự bấm WDA *(giữ cửa sổ này chạy nền)*:
   ```powershell
   kxdevice test runwda
   ```
2. **Mở cửa sổ PowerShell số 2** để thu phiên TestFlight & biên lai StoreKit 1/2 *(chạy lệnh xong thì cầm iPhone mở app **TestFlight** và mở app beta có mua gói Sandbox)*:
   ```powershell
   node .\windows-station\src\station.mjs capture-har
   ```
3. **Bật Trạm Tự Động chạy nền** *(quét 8 link mỗi 3 phút, tự nhận slot, tự gia hạn gói `pinnedRenew` sắp hết hạn `< 5 phút`, đồng thời mở cổng `8765` cho App SwiftUI)*:
   ```powershell
   node .\windows-station\src\station.mjs serve
   ```
   *(Muốn chạy quét thử 1 lần ngay lập tức mà không chờ 3 phút: chạy `node .\windows-station\src\station.mjs scan` hoặc kiểm thử hệ thống bằng `npm --prefix .\windows-station test`)*

#### Bước 4: Đóng gói & cài App SwiftUI `TestFlightAutoHub` lên iPhone zin *(tùy chọn)*
```powershell
kxbuild project spm2app .\ios-app\TestFlightAutoHubPackage -n TestFlightAutoHub -b com.bunnytaidai.testflightautohub -o .\ios-app
kxbuild build .\ios-app\TestFlightAutoHub\TestFlightAutoHub.xcodeproj -D KXBUILD_SWIFT_WHOLE_MODULE=all --install
```
Sau khi cài xong, mở **TestFlightAutoHub** ➔ sang tab **Trạm PC** ➔ nhập địa chỉ `http://<PC_IP>:8765` *(thay `<PC_IP>` bằng địa chỉ IP máy tính Windows cùng Wi-Fi)* hoặc `http://127.0.0.1:8765` *(nếu bật `kxdevice reverse 8765 8765` qua cáp USB)* ➔ bấm **Đồng bộ sổ cái từ Trạm PC**.

#### Xử lý 5 lỗi Newbie hay gặp nhất

| Lỗi thường gặp | Nguyên nhân | Cách sửa nhanh |
| :--- | :--- | :--- |
| `0 device(s) connected` | Chưa cắm cáp dữ liệu hoặc chưa bấm **Tin cậy** trên iPhone | Đổi cáp USB truyền dữ liệu tốt, rút cắm lại và chọn **Tin cậy** |
| `Developer Mode disabled` | Chưa bật Chế độ Nhà phát triển trên iPhone | Vào **Cài đặt ➔ Quyền riêng tư & Bảo mật ➔ Chế độ Nhà phát triển** |
| `runwda` báo không hỗ trợ / không bấm được | Máy chạy iOS 15/16 *(chip A9–A11)* hoặc màn hình đang khóa | `runwda` yêu cầu **iOS 17+ (chip A12+)** và màn hình iPhone phải mở khóa |
| `ruby not found` khi chạy `kxbuild doctor` | Bộ cài `kxbuild` trên Windows chưa chạy xong | Chạy lại `irm https://www.kxbuild.net/install.ps1 \| iex` trong PowerShell |
| `capture-har` không thấy gói Sandbox | Chưa mở app beta trong lúc ghi HAR | Chạy `capture-har` trước rồi mở app beta vào màn hình Khôi phục mua hàng (`Restore Purchases`) |

---

## Hình ảnh minh họa

![Beta đang mở](./screenshots/open.png)
![Thông báo mở slot](./screenshots/notification.png)
![Beta đã đầy](./screenshots/full.png)
![Beta đã đóng](./screenshots/closed.png)
