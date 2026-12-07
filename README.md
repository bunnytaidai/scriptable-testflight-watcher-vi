# Theo Dõi & Tự Động Tham Gia TestFlight (Bản Việt Hóa)

Bộ công cụ iOS hoàn chỉnh giúp theo dõi đồng thời **8 link TestFlight beta** và **tự động tham gia** ngay khi có slot trống, hỗ trợ đầy đủ 3 môi trường:

- **Scriptable (iOS Widget & Phím tắt Shortcuts):** Không cần MITM, chạy ngay trên mọi iPhone — tự mở thẳng ứng dụng TestFlight (`itms-beta://`), xoay vòng từng link mở và gửi thông báo 1 chạm.
- **Loon (`.plugin`):** Bắt phiên đăng nhập TestFlight đa tài khoản tự động qua MITM và quét Cron 3 phút/lần tự gọi API nhận slot ngầm 100%.
- **Shadowrocket (`.module`):** Cài 1 chạm chuẩn `%APPEND%`, tự bắt phiên và săn slot ngầm giống Loon.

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
| [`config/testflight-autojoin.plugin`](./config/testflight-autojoin.plugin) | Cấu hình cài đặt cho **Loon** *(chuẩn `hostname = testflight.apple.com`, không dùng `%APPEND%`)* |
| [`config/testflight-autojoin.module`](./config/testflight-autojoin.module) | Cấu hình cài đặt cho **Shadowrocket** *(chuẩn `hostname = %APPEND% testflight.apple.com`)* |
| [`config/testflight-autojoin-proxy.js`](./config/testflight-autojoin-proxy.js) | Bộ xử lý dùng chung cho Loon & Shadowrocket *(bắt phiên đa tài khoản theo `accountId`/`DSID`, săn slot 2 bước chống báo mở giả)* |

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

### Cách 2: Dùng Loon (tự động nhận slot ngầm 100%)

1. Mở **Loon** ➔ **Cấu hình (Config)** ➔ bật **MITM** và cài + tin cậy chứng chỉ CA *(Cài đặt iOS ➔ Cài đặt chung ➔ Giới thiệu ➔ Cài đặt tin cậy chứng chỉ)*.
2. Bấm liên kết cài nhanh Plugin (hoặc dán link Raw vào mục **Plugin** trong Loon):
   - Link Raw Plugin:
     ```text
     https://raw.githubusercontent.com/bunnytaidai/scriptable-testflight-watcher-vi/main/config/testflight-autojoin.plugin
     ```
   - Mở trực tiếp bằng Loon:
     `loon://import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2Fbunnytaidai%2Fscriptable-testflight-watcher-vi%2Fmain%2Fconfig%2Ftestflight-autojoin.plugin`
3. Mở ứng dụng **TestFlight** trên iPhone 1 lần ➔ khi thấy thông báo **Đã lưu phiên TestFlight**, hệ thống sẽ tự động quét 3 phút/lần và gọi API chiếm slot ngầm cho toàn bộ 8 link.

---

### Cách 3: Dùng Shadowrocket (tự động nhận slot ngầm 100%)

1. Mở **Shadowrocket** ➔ **Cấu hình (Config)** ➔ bật **Giải mã HTTPS (HTTPS Decryption)** và tin cậy chứng chỉ CA trong Cài đặt iOS.
2. Vào mục **Module** ➔ bấm dấu `+` ➔ dán link Raw Module bên dưới:
   ```text
   https://raw.githubusercontent.com/bunnytaidai/scriptable-testflight-watcher-vi/main/config/testflight-autojoin.module
   ```
3. Bật VPN Shadowrocket, mở ứng dụng **TestFlight** 1 lần để bắt phiên tự động ➔ nhận thông báo **Đã lưu phiên TestFlight** là hoàn tất.

---

## Cơ chế chống báo mở giả & bảo mật

- **Săn slot 2 bước:** Luôn xác nhận HTTP `200`, lọc sạch trạng thái đầy/đóng theo cả 3 ngôn ngữ *(Anh / Việt / Trung)* và đối chiếu nút `st-button` + khối `step1` trong HTML Apple trước khi gọi `POST /accept`.
- **Phân vùng đa tài khoản an toàn:** Sổ cái `$persistentStore` khóa riêng theo `X-Dsid` / `accountId` *(tuyệt đối không dùng `adam_id`)* nên hỗ trợ săn slot song song nhiều Apple ID mà không ghi đè lẫn nhau.
- **Không lưu khóa nhạy cảm trên GitHub:** Toàn bộ token phiên chỉ được lưu cục bộ trong thiết bị iPhone của bạn.

---

## Hình ảnh minh họa

![Beta đang mở](./screenshots/open.png)
![Thông báo mở slot](./screenshots/notification.png)
![Beta đã đầy](./screenshots/full.png)
![Beta đã đóng](./screenshots/closed.png)
