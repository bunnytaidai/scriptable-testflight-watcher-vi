// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: blue; icon-glyph: plane;
/*
Theo Dõi & Tự Động Tham Gia TestFlight (Việt hóa & nâng cấp từ TestFlight Watcher của FifiTheBulldog)

Chức năng chính:
- Quét đồng thời nhiều link TestFlight beta bằng HTTP nhanh gọn (không tốn RAM Widget như WebView).
- Cơ chế tự động tham gia 2 tầng:
  1. Nếu đã điền `prefs.testFlightAuth` (lấy tự động qua Loon / Shadowrocket trong thư mục `config/`):
     tự gọi API Apple `POST /v3/accounts/{accountId}/ru/{code}/accept` để nhận slot ngầm 100%.
  2. Nếu chưa cấu hình token (chạy ngay trên mọi iPhone):
     tự động mở thẳng ứng dụng TestFlight (`itms-beta://`) khi chạy trong Scriptable hoặc Phím tắt (Shortcuts),
     xoay vòng thông minh không bị kẹt ở 1 ứng dụng và gửi thông báo 1 chạm cho các link đang mở còn lại.
*/

/*
Cấu hình nhanh trong đối tượng `prefs` bên dưới:
- testFlights: Danh sách link hoặc mã TestFlight cần theo dõi và tự động tham gia.
- notify: Bật/tắt gửi thông báo khi phát hiện có slot trống (mặc định: true).
- sound: Bật/tắt âm thanh thông báo (mặc định: true).
- autoJoin: Bật/tắt tự động tham gia qua API `/accept` hoặc tự mở `itms-beta://` (mặc định: true).
- reopenCooldownMinutes: Thời gian chờ (phút) trước khi tự mở lại cùng 1 link chưa đánh dấu "Đã tham gia".
- notifyCooldownMinutes: Thời gian chờ (phút) giữa 2 lần báo trùng cho cùng 1 link khi chạy nền hoặc Widget.
- concurrency: Số lượng link kiểm tra song song cùng lúc (mặc định: 4).
- testFlightAuth: (Tùy chọn) Thông tin phiên TestFlight để tự động nhận slot ngầm không cần mở app.
*/

/*
Ghi đè danh sách qua tham số Widget (Widget Parameter — tương thích đầy đủ cú pháp cũ):
- 1 link:     LPQmtkUs|Google Chrome
- Nhiều link: LPQmtkUs|Google Chrome, C1a3MRG4|Facebook
*/

const prefs = {
  testFlights: [
    {
      testFlight: "https://testflight.apple.com/join/LPQmtkUs",
      appName: "Google Chrome"
    },
    {
      testFlight: "https://testflight.apple.com/join/C1a3MRG4",
      appName: "Facebook"
    },
    {
      testFlight: "https://testflight.apple.com/join/Xh9VNQoA",
      appName: "Aloha Browser – Private VPN"
    },
    {
      testFlight: "https://testflight.apple.com/join/2mcx1R3I",
      appName: "VilaNet"
    },
    {
      testFlight: "https://testflight.apple.com/join/YSo8aVCS",
      appName: "Notion: Notes, Tasks, AI"
    },
    {
      testFlight: "https://testflight.apple.com/join/m2kxP5cw",
      appName: "Notion Agents"
    },
    {
      testFlight: "https://testflight.apple.com/join/CzpZHGuS",
      appName: "Notion Calendar Next"
    },
    {
      testFlight: "https://testflight.apple.com/join/NLskzwi5",
      appName: "GitHub"
    }
  ],
  notify: true,
  sound: true,
  autoJoin: true,
  reopenCooldownMinutes: 15,
  notifyCooldownMinutes: 10,
  concurrency: 4,
  testFlightAuth: {
    accountId: "",
    sessionId: "",
    sessionDigest: "",
    requestId: "",
    userAgent: "TestFlight/3.5.1 (iPhone; iOS 17.5; Scale/3.00)"
  }
};

/* BẮT ĐẦU MÃ XỬ LÝ */

"use strict";

const STATE_FILENAME = "testflight-watcher-state.json";
const DEFAULT_WEB_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";

// ---------------------------------------------------------------------------
// Tiện ích chung và lưu trữ trạng thái cục bộ
// ---------------------------------------------------------------------------

function sleep(ms) {
  return new Promise((resolve) => {
    if (typeof Timer !== "undefined" && typeof Timer.schedule === "function") {
      Timer.schedule(ms, false, resolve);
    } else if (typeof setTimeout === "function") {
      setTimeout(resolve, ms);
    } else {
      resolve();
    }
  });
}

function generateRequestId() {
  if (typeof UUID !== "undefined" && typeof UUID.string === "function") {
    return UUID.string();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16).toUpperCase();
  });
}

function getStateFileInfo() {
  const fm = FileManager.local();
  const path = fm.joinPath(fm.documentsDirectory(), STATE_FILENAME);
  return { fm, path };
}

function loadState() {
  const fallback = { joined: {}, lastOpened: {}, lastNotified: {} };
  try {
    const { fm, path } = getStateFileInfo();
    if (!fm.fileExists(path)) return fallback;
    const raw = fm.readString(path);
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return fallback;
    return {
      joined: parsed.joined && typeof parsed.joined === "object" ? parsed.joined : {},
      lastOpened: parsed.lastOpened && typeof parsed.lastOpened === "object" ? parsed.lastOpened : {},
      lastNotified: parsed.lastNotified && typeof parsed.lastNotified === "object" ? parsed.lastNotified : {}
    };
  } catch (_) {
    return fallback;
  }
}

function saveState(state) {
  try {
    const { fm, path } = getStateFileInfo();
    fm.writeString(path, JSON.stringify(state, null, 2));
  } catch (_) {
    // Bỏ qua lỗi ghi tệp nếu môi trường chạy bị giới hạn quyền lưu trữ
  }
}

function parseTestFlightID(raw) {
  if (!raw) return "";
  const trimmed = String(raw).trim();
  const joinMatch = trimmed.match(/testflight\.apple\.com\/join\/([A-Za-z0-9]+)/i);
  if (joinMatch) return joinMatch[1];
  return trimmed
    .replace(/\?.*$/, "")
    .replace(/#.*$/, "")
    .replace(/\/+$/, "")
    .split("/")
    .slice(-1)[0]
    .trim();
}

function normalizeEntry(entry) {
  if (!entry) return null;
  if (typeof entry === "string") {
    const parts = entry.trim().split("|");
    const id = parseTestFlightID(parts[0]);
    if (!id) return null;
    const appName = parts.length > 1 ? parts.slice(1).join("|").trim() : "";
    return {
      id,
      appName,
      webURL: "https://testflight.apple.com/join/" + id,
      itmsBetaURL: "itms-beta://testflight.apple.com/join/" + id
    };
  }
  if (typeof entry === "object") {
    const id = parseTestFlightID(entry.testFlight || entry.url || entry.id || "");
    if (!id) return null;
    return {
      id,
      appName: entry.appName ? String(entry.appName).trim() : "",
      webURL: "https://testflight.apple.com/join/" + id,
      itmsBetaURL: "itms-beta://testflight.apple.com/join/" + id
    };
  }
  return null;
}

function parseEntryList(input) {
  const rawItems = Array.isArray(input)
    ? input
    : String(input || "")
        .split(/[\n,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
  const seen = new Set();
  const list = [];
  for (const raw of rawItems) {
    const norm = normalizeEntry(raw);
    if (norm && !seen.has(norm.id)) {
      seen.add(norm.id);
      list.push(norm);
    }
  }
  return list;
}

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ");
}

function stripHtmlTags(str) {
  return decodeHtmlEntities(String(str || "").replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function extractAppNameFromTitle(rawTitle) {
  const cleaned = stripHtmlTags(rawTitle);
  if (!cleaned) return "";
  const patterns = [
    /^Join the\s+(.+?)\s+beta\s*[-–—]\s*TestFlight/i,
    /^Tham gia\s+(.+?)\s+beta\s*[-–—]\s*TestFlight/i,
    /^加入\s*“?(.+?)”?\s*Beta/i
  ];
  for (const re of patterns) {
    const m = cleaned.match(re);
    if (m && m[1]) return m[1].trim();
  }
  return cleaned.replace(/\s*[-–—]\s*TestFlight.*$/i, "").trim();
}

function toBool(val, fallback) {
  if (typeof val === "boolean") return val;
  if (typeof val === "string") {
    const lower = val.trim().toLowerCase();
    if (lower === "true" || lower === "1" || lower === "yes") return true;
    if (lower === "false" || lower === "0" || lower === "no") return false;
  }
  if (typeof val === "number") return val !== 0;
  return fallback;
}

// ---------------------------------------------------------------------------
// Xử lý hành động gọi ngược từ thông báo / URL Scheme
// ---------------------------------------------------------------------------

const queryParams = args.queryParameters || {};

if (queryParams.copyTFLink) {
  Pasteboard.copyString(queryParams.copyTFLink);
  Script.complete();
  return;
}

if (queryParams.markJoined) {
  const id = parseTestFlightID(queryParams.markJoined);
  if (id) {
    const state = loadState();
    state.joined[id] = {
      appName: queryParams.appName || id,
      joinedAt: Date.now(),
      method: "manual"
    };
    saveState(state);
    if (typeof prefs === "undefined" || prefs === null || prefs.notify !== false) {
      const n = new Notification();
      n.title = "Đã đánh dấu tham gia";
      n.body = `Đã lưu trạng thái tham gia cho ${queryParams.appName || id}.`;
      await n.schedule();
    }
  }
  Script.complete();
  return;
}

if (queryParams.unmarkJoined) {
  const id = parseTestFlightID(queryParams.unmarkJoined);
  if (id) {
    const state = loadState();
    delete state.joined[id];
    delete state.lastOpened[id];
    saveState(state);
  }
  Script.complete();
  return;
}

if (queryParams.resetState) {
  saveState({ joined: {}, lastOpened: {}, lastNotified: {} });
  if (typeof prefs === "undefined" || prefs === null || prefs.notify !== false) {
    const n = new Notification();
    n.title = "Đã đặt lại trạng thái TestFlight";
    n.body = "Đã xóa danh sách đã tham gia và lịch sử mở link.";
    await n.schedule();
  }
  Script.complete();
  return;
}

// ---------------------------------------------------------------------------
// Nạp cấu hình mặc định và tham số ghi đè từ Widget / Thông báo / Phím tắt
// ---------------------------------------------------------------------------

if (typeof prefs !== "object" || prefs === null) globalThis.prefs = {};

let targetEntries = [];

function applyParams(params) {
  if (!params || typeof params !== "object") return;
  if (params.testFlights) {
    const parsed = parseEntryList(params.testFlights);
    if (parsed.length > 0) targetEntries = parsed;
  } else if (params.testFlight) {
    const single = normalizeEntry({
      testFlight: params.testFlight,
      appName: params.appName || ""
    });
    if (single) targetEntries = [single];
  }
  if ("notify" in params) prefs.notify = toBool(params.notify, true);
  if ("sound" in params) prefs.sound = toBool(params.sound, true);
  if ("autoJoin" in params) prefs.autoJoin = toBool(params.autoJoin, true);
  if ("reopenCooldownMinutes" in params) {
    const num = Number(params.reopenCooldownMinutes);
    if (!Number.isNaN(num) && num >= 0) prefs.reopenCooldownMinutes = num;
  }
  if ("notifyCooldownMinutes" in params) {
    const num = Number(params.notifyCooldownMinutes);
    if (!Number.isNaN(num) && num >= 0) prefs.notifyCooldownMinutes = num;
  }
  if (params.testFlightAuth && typeof params.testFlightAuth === "object") {
    prefs.testFlightAuth = Object.assign({}, prefs.testFlightAuth || {}, params.testFlightAuth);
  }
}

// Danh sách mặc định trong prefs
if (Array.isArray(prefs.testFlights) && prefs.testFlights.length > 0) {
  targetEntries = parseEntryList(prefs.testFlights);
} else if (prefs.testFlight) {
  const single = normalizeEntry({ testFlight: prefs.testFlight, appName: prefs.appName || "" });
  if (single) targetEntries = [single];
}

// Ghi đè từ tham số Widget
if (args.widgetParameter) {
  const parsed = parseEntryList(args.widgetParameter);
  if (parsed.length > 0) targetEntries = parsed;
}

// Ghi đè từ thông báo
if (args.notification && args.notification.userInfo) {
  applyParams(args.notification.userInfo);
}

// Ghi đè từ tham số URL Scheme
if (args.queryParameters) {
  applyParams(args.queryParameters);
}

// Ghi đè từ văn bản và liên kết truyền qua Phím tắt (Shortcuts)
const plainTexts = Array.isArray(args.plainTexts) ? args.plainTexts.filter(Boolean) : [];
const inputUrls = Array.isArray(args.urls) ? args.urls.filter(Boolean) : [];
if (plainTexts.length > 0 || inputUrls.length > 0) {
  if (inputUrls.length > 0) {
    targetEntries = inputUrls
      .map((url, idx) => normalizeEntry({ testFlight: url, appName: plainTexts[idx] || "" }))
      .filter(Boolean);
  } else if (plainTexts.length === 2 && !plainTexts[1].includes("testflight.apple.com") && !plainTexts[0].includes("|")) {
    const single = normalizeEntry({ testFlight: plainTexts[0], appName: plainTexts[1] });
    if (single) targetEntries = [single];
  } else {
    const parsed = parseEntryList(plainTexts);
    if (parsed.length > 0) targetEntries = parsed;
  }
}

// Ghi đè từ từ điển tham số Phím tắt (Shortcuts)
if (args.shortcutParameter) {
  if (typeof args.shortcutParameter === "string") {
    const parsed = parseEntryList(args.shortcutParameter);
    if (parsed.length > 0) targetEntries = parsed;
  } else {
    applyParams(args.shortcutParameter);
  }
}

// Giá trị dự phòng an toàn
if (targetEntries.length === 0) {
  targetEntries = [normalizeEntry({ testFlight: "LPQmtkUs", appName: "Google Chrome" })];
}
if (!("notify" in prefs)) prefs.notify = true;
if (!("sound" in prefs)) prefs.sound = true;
if (!("autoJoin" in prefs)) prefs.autoJoin = true;
if (typeof prefs.reopenCooldownMinutes !== "number") prefs.reopenCooldownMinutes = 15;
if (typeof prefs.notifyCooldownMinutes !== "number") prefs.notifyCooldownMinutes = 10;
if (typeof prefs.concurrency !== "number" || prefs.concurrency < 1) prefs.concurrency = 4;

// ---------------------------------------------------------------------------
// Bước 1: Quét trang công khai (HTTP nhanh + đa ngôn ngữ + chống báo mở giả)
// ---------------------------------------------------------------------------

function parsePublicTestFlightHtml(html, entry) {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const detectedName = titleMatch ? extractAppNameFromTitle(titleMatch[1]) : "";
  const appName = entry.appName || detectedName || entry.id;

  const statusBlockMatch = html.match(/class=["'][^"']*beta-status[^"']*["'][\s\S]*?<span[^>]*>([\s\S]*?)<\/span>/i);
  const statusText = statusBlockMatch ? stripHtmlTags(statusBlockMatch[1]) : "";

  const stButtonMatch = html.match(/class=["'][^"']*st-button[^"']*["'][\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/i);
  const stButtonText = stButtonMatch ? stripHtmlTags(stButtonMatch[1]) : "";

  const step1Match = html.match(/class=["'][^"']*step1[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
  const step1Text = step1Match ? stripHtmlTags(step1Match[1]) : "";

  const iconMatch = html.match(
    /class=["'][^"']*app-icon[^"']*["'][^>]*style=["'][^"']*url\(([^)]+)\)/i
  );
  const iconURL = iconMatch ? iconMatch[1].trim().replace(/^["']|["']$/g, "") : "";

  let status = "unknown";
  if (/this beta is full|bản beta này đã đầy|beta này đã đầy|đã đầy|已满/i.test(statusText)) {
    status = "full";
  } else if (
    /isn['’]t accepting|not accepting any new testers|không chấp nhận|không nhận thêm người kiểm tra|不接受任何新测试员/i.test(
      statusText
    )
  ) {
    status = "closed";
  } else if (
    stButtonText.length > 0 ||
    step1Text.length > 0 ||
    /to join the .* beta|để tham gia bản beta|start testing|bắt đầu kiểm tra|开始测试/i.test(statusText)
  ) {
    status = "open";
  }

  return {
    id: entry.id,
    appName,
    webURL: entry.webURL,
    itmsBetaURL: entry.itmsBetaURL,
    status,
    statusText,
    iconURL: status === "closed" ? "" : iconURL,
    httpStatus: 200,
    joinAction: null
  };
}

async function checkPublicBeta(entry) {
  try {
    const req = new Request(entry.webURL);
    req.timeoutInterval = 12;
    req.headers = {
      "Accept-Language": "en-US,en;q=0.9",
      "User-Agent": DEFAULT_WEB_UA
    };
    const html = await req.loadString();
    const httpStatus = req.response && req.response.statusCode ? req.response.statusCode : 200;
    if (httpStatus !== 200 || !html) {
      return {
        id: entry.id,
        appName: entry.appName || entry.id,
        webURL: entry.webURL,
        itmsBetaURL: entry.itmsBetaURL,
        status: "error",
        statusText: "Lỗi HTTP " + httpStatus,
        iconURL: "",
        httpStatus,
        joinAction: null
      };
    }
    return parsePublicTestFlightHtml(html, entry);
  } catch (err) {
    return {
      id: entry.id,
      appName: entry.appName || entry.id,
      webURL: entry.webURL,
      itmsBetaURL: entry.itmsBetaURL,
      status: "error",
      statusText: err && err.message ? String(err.message) : "Không thể kết nối máy chủ",
      iconURL: "",
      httpStatus: 0,
      joinAction: null
    };
  }
}

async function checkAllBetas(entries, concurrency) {
  const results = new Array(entries.length);
  let cursor = 0;

  async function worker() {
    while (cursor < entries.length) {
      const idx = cursor++;
      results[idx] = await checkPublicBeta(entries[idx]);
    }
  }

  const workers = [];
  const count = Math.min(concurrency, entries.length);
  for (let i = 0; i < count; i++) {
    workers.push(worker());
  }
  await Promise.all(workers);
  return results;
}

// ---------------------------------------------------------------------------
// Bước 2: Tự động nhận slot ngầm qua Apple TestFlight API (nếu đã điền token)
// ---------------------------------------------------------------------------

function hasApiAuth(auth) {
  return Boolean(
    auth &&
      typeof auth === "object" &&
      String(auth.accountId || "").trim() &&
      String(auth.sessionId || "").trim() &&
      String(auth.sessionDigest || "").trim()
  );
}

function buildApiHeaders(auth) {
  return {
    "X-Session-Id": String(auth.sessionId).trim(),
    "X-Session-Digest": String(auth.sessionDigest).trim(),
    "X-Request-Id": String(auth.requestId || "").trim() || generateRequestId(),
    "User-Agent": String(auth.userAgent || "TestFlight/3.5.1 (iPhone; iOS 17.5; Scale/3.00)").trim(),
    "Content-Type": "application/json"
  };
}

async function acceptBetaViaApi(item, auth) {
  const accountId = encodeURIComponent(String(auth.accountId).trim());
  const code = encodeURIComponent(item.id);
  const baseURL = `https://testflight.apple.com/v3/accounts/${accountId}/ru/${code}`;

  // 2a. Xác nhận lại trạng thái slot qua phiên đăng nhập
  const checkReq = new Request(baseURL);
  checkReq.method = "GET";
  checkReq.timeoutInterval = 12;
  checkReq.headers = buildApiHeaders(auth);

  let checkBody = null;
  try {
    checkBody = await checkReq.loadJSON();
  } catch (_) {
    checkBody = null;
  }
  const checkStatus = checkReq.response && checkReq.response.statusCode ? checkReq.response.statusCode : 0;

  if (checkStatus === 401 || checkStatus === 403) {
    return { ok: false, reason: "auth_expired", httpStatus: checkStatus };
  }
  if (checkStatus === 429) {
    return { ok: false, reason: "rate_limited", httpStatus: 429 };
  }
  if (checkBody && checkBody.data && checkBody.data.status === "FULL") {
    return { ok: false, reason: "full", httpStatus: checkStatus };
  }

  // 2b. Gửi yêu cầu POST /accept để chiếm slot
  const acceptReq = new Request(`${baseURL}/accept`);
  acceptReq.method = "POST";
  acceptReq.timeoutInterval = 12;
  acceptReq.headers = buildApiHeaders(auth);

  let acceptBody = null;
  try {
    acceptBody = await acceptReq.loadJSON();
  } catch (_) {
    acceptBody = null;
  }
  const acceptStatus = acceptReq.response && acceptReq.response.statusCode ? acceptReq.response.statusCode : 0;

  if (acceptStatus === 401 || acceptStatus === 403) {
    return { ok: false, reason: "auth_expired", httpStatus: acceptStatus };
  }
  if (acceptStatus === 429) {
    return { ok: false, reason: "rate_limited", httpStatus: 429 };
  }
  if (acceptStatus === 409 || (acceptBody && acceptBody.data && acceptBody.data.status === "FULL")) {
    return { ok: false, reason: "full", httpStatus: acceptStatus };
  }
  if (acceptStatus >= 200 && acceptStatus < 300 && !(acceptBody && acceptBody.error)) {
    return { ok: true, reason: "accepted", httpStatus: acceptStatus };
  }

  return {
    ok: false,
    reason: "failed",
    httpStatus: acceptStatus,
    message: (acceptBody && acceptBody.error) || `Lỗi HTTP ${acceptStatus}`
  };
}

// ---------------------------------------------------------------------------
// Luồng chạy chính
// ---------------------------------------------------------------------------

const state = loadState();
const results = await checkAllBetas(targetEntries, prefs.concurrency);
const now = Date.now();
const isInteractive = !(config.runsInWidget || config.runsInNotification);
const apiAuthReady = hasApiAuth(prefs.testFlightAuth);
let apiAuthExpired = false;

// Gắn cờ cho các ứng dụng đã lưu trạng thái tham gia
for (const item of results) {
  if (state.joined[item.id]) {
    item.alreadyJoined = true;
  }
}

// Gọi API nhận slot tự động nếu đã cấu hình đủ token phiên
if (prefs.autoJoin && apiAuthReady) {
  for (const item of results) {
    if (item.status !== "open" || item.alreadyJoined || apiAuthExpired) continue;

    const joinRes = await acceptBetaViaApi(item, prefs.testFlightAuth);
    if (joinRes.ok) {
      item.status = "joined";
      item.alreadyJoined = true;
      item.joinAction = "api_joined";
      state.joined[item.id] = {
        appName: item.appName,
        joinedAt: Date.now(),
        method: "api"
      };
    } else if (joinRes.reason === "full") {
      item.status = "full";
      item.joinAction = "api_full";
    } else if (joinRes.reason === "auth_expired") {
      apiAuthExpired = true;
      item.joinAction = "auth_expired";
    } else {
      item.joinAction = joinRes.reason;
    }

    // Giãn nhịp ngẫu nhiên giữa các yêu cầu xác thực để tránh lỗi HTTP 429
    await sleep(400 + Math.floor(Math.random() * 300));
  }
}

// Tạo thông báo kèm nút thao tác nhanh
if (prefs.notify) {
  const notifyCooldownMs = isInteractive ? 0 : prefs.notifyCooldownMinutes * 60 * 1000;
  const scriptScheme = URLScheme.forRunningScript();

  if (apiAuthExpired) {
    const warn = new Notification();
    warn.title = "Phiên TestFlight API đã hết hạn";
    warn.body = "Mở lại TestFlight để lấy phiên mới hoặc chạm thông báo từng app để tham gia trực tiếp.";
    if (prefs.sound) warn.sound = "default";
    await warn.schedule();
  }

  for (const item of results) {
    if (item.joinAction === "api_joined") {
      const n = new Notification();
      n.title = `Đã tự động tham gia ${item.appName}!`;
      n.body = "Chạm để mở TestFlight và cài đặt bản beta ngay.";
      n.openURL = item.itmsBetaURL;
      if (prefs.sound) n.sound = "default";
      await n.schedule();
      state.lastNotified[item.id] = now;
      continue;
    }

    if (item.status === "open" && !item.alreadyJoined) {
      const lastNotif = Number(state.lastNotified[item.id] || 0);
      if (notifyCooldownMs > 0 && now - lastNotif < notifyCooldownMs) {
        continue;
      }

      const copyURL = new CallbackURL(scriptScheme);
      copyURL.addParameter("copyTFLink", item.webURL);

      const markJoinedURL = new CallbackURL(scriptScheme);
      markJoinedURL.addParameter("markJoined", item.id);
      markJoinedURL.addParameter("appName", item.appName);

      const n = new Notification();
      n.title = `${item.appName} beta đang mở slot!`;
      n.body = "Chạm để mở thẳng TestFlight và tham gia ngay.";
      n.openURL = item.itmsBetaURL;
      if (prefs.sound) n.sound = "default";
      n.addAction("Mở TestFlight", item.itmsBetaURL);
      n.addAction("Đã tham gia", markJoinedURL.getURL());
      n.addAction("Sao chép link", copyURL.getURL());
      await n.schedule();
      state.lastNotified[item.id] = now;
    }
  }
}

// Chọn link đang mở tiếp theo để tự nhảy vào ứng dụng TestFlight
let autoOpenedItem = null;
const openUnjoined = results.filter((r) => r.status === "open" && !r.alreadyJoined);

if (prefs.autoJoin && isInteractive && openUnjoined.length > 0) {
  const reopenCooldownMs = prefs.reopenCooldownMinutes * 60 * 1000;
  const eligible = openUnjoined.filter((item) => {
    const last = Number(state.lastOpened[item.id] || 0);
    return !last || now - last >= reopenCooldownMs;
  });

  if (eligible.length > 0) {
    autoOpenedItem = eligible[0];
  } else if (config.runsInApp) {
    // Khi bấm chạy thủ công trong Scriptable, tự xoay vòng sang link mở cũ nhất
    autoOpenedItem = openUnjoined
      .slice()
      .sort((a, b) => Number(state.lastOpened[a.id] || 0) - Number(state.lastOpened[b.id] || 0))[0];
  }

  if (autoOpenedItem) {
    state.lastOpened[autoOpenedItem.id] = now;
    autoOpenedItem.joinAction = "auto_opened";
  }
}

// Lưu trạng thái trước khi dựng giao diện hoặc chuyển sang ứng dụng TestFlight
saveState(state);

// ---------------------------------------------------------------------------
// Dựng giao diện Widget (hỗ trợ 1 app & nhiều app cho cỡ Nhỏ / Trung bình / Lớn)
// ---------------------------------------------------------------------------

function getStatusBadge(item) {
  if (item.alreadyJoined || item.status === "joined") {
    return {
      dot: "✅",
      label: "Đã tham gia",
      color: Color.dynamic(new Color("#15803D"), new Color("#4ADE80"))
    };
  }
  switch (item.status) {
    case "open":
      return {
        dot: "🟢",
        label: "Mở slot",
        color: Color.dynamic(new Color("#16A34A"), new Color("#22C55E"))
      };
    case "full":
      return {
        dot: "🟠",
        label: "Đầy",
        color: Color.dynamic(new Color("#C2410C"), new Color("#FB923C"))
      };
    case "closed":
      return {
        dot: "🔴",
        label: "Đóng",
        color: Color.dynamic(new Color("#B91C1C"), new Color("#F87171"))
      };
    default:
      return {
        dot: "⚪",
        label: "Lỗi",
        color: Color.dynamic(new Color("#6B7280"), new Color("#9CA3AF"))
      };
  }
}

async function buildWidget(items) {
  const widget = new ListWidget();
  const bg = Color.dynamic(new Color("#FFFFFF"), new Color("#111827"));
  const textPrimary = Color.dynamic(new Color("#111827"), new Color("#F9FAFB"));
  const textMuted = Color.dynamic(new Color("#6B7280"), new Color("#9CA3AF"));
  const cardBg = Color.dynamic(new Color("#F3F4F6"), new Color("#1F2937"));

  widget.backgroundColor = bg;
  widget.setPadding(12, 14, 12, 14);

  const firstOpen = items.find((i) => i.status === "open" && !i.alreadyJoined);
  if (firstOpen) {
    widget.url = firstOpen.itmsBetaURL;
  }

  // Bố cục 1 ứng dụng (giữ tương thích giao diện Widget nhỏ gốc)
  if (items.length === 1) {
    const item = items[0];
    const badge = getStatusBadge(item);
    widget.url = item.itmsBetaURL;
    if (item.status === "open" && !item.alreadyJoined) {
      widget.backgroundColor = Color.dynamic(new Color("#16A34A"), new Color("#15803D"));
    }
    if (item.iconURL) {
      try {
        const imgReq = new Request(item.iconURL);
        imgReq.timeoutInterval = 8;
        const iconImg = widget.addImage(await imgReq.loadImage());
        iconImg.centerAlignImage();
        iconImg.containerRelativeShape = true;
        widget.addSpacer(6);
      } catch (_) {
        // Bỏ qua nếu không tải được biểu tượng ứng dụng
      }
    }
    const titleTxt = widget.addText(`${badge.dot} ${item.appName}`);
    titleTxt.font = Font.boldSystemFont(13);
    titleTxt.textColor = item.status === "open" && !item.alreadyJoined ? Color.white() : textPrimary;
    titleTxt.centerAlignText();

    const subTxt = widget.addText(badge.label);
    subTxt.font = Font.mediumSystemFont(11);
    subTxt.textColor = item.status === "open" && !item.alreadyJoined ? Color.white() : badge.color;
    subTxt.centerAlignText();
    return widget;
  }

  // Thống kê nhanh số lượng theo trạng thái
  const openCount = items.filter((i) => i.status === "open" && !i.alreadyJoined).length;
  const joinedCount = items.filter((i) => i.alreadyJoined || i.status === "joined").length;
  const fullCount = items.filter((i) => i.status === "full" && !i.alreadyJoined).length;

  // Thanh tiêu đề Widget
  const header = widget.addStack();
  header.layoutHorizontally();
  header.centerAlignContent();

  const headerTitle = header.addText("✈️ TestFlight");
  headerTitle.font = Font.boldSystemFont(13);
  headerTitle.textColor = textPrimary;

  header.addSpacer();

  const nowDate = new Date();
  const hh = String(nowDate.getHours()).padStart(2, "0");
  const mm = String(nowDate.getMinutes()).padStart(2, "0");
  const summaryText = header.addText(`🟢${openCount} ✅${joinedCount} 🟠${fullCount} · ${hh}:${mm}`);
  summaryText.font = Font.mediumSystemFont(10);
  summaryText.textColor = textMuted;

  widget.addSpacer(8);

  const family = config.widgetFamily || "large";

  // Ưu tiên đẩy ứng dụng đang mở slot lên đầu danh sách
  const rank = (i) => {
    if (i.status === "open" && !i.alreadyJoined) return 0;
    if (i.alreadyJoined || i.status === "joined") return 1;
    if (i.status === "full") return 2;
    if (i.status === "closed") return 3;
    return 4;
  };
  const sorted = items.slice().sort((a, b) => rank(a) - rank(b));

  if (family === "small") {
    const visible = sorted.slice(0, 5);
    for (const item of visible) {
      const badge = getStatusBadge(item);
      const row = widget.addStack();
      row.layoutHorizontally();
      row.centerAlignContent();
      row.url = item.itmsBetaURL;

      const txt = row.addText(`${badge.dot} ${item.appName}`);
      txt.font = Font.mediumSystemFont(11);
      txt.textColor = textPrimary;
      txt.lineLimit = 1;
      widget.addSpacer(3);
    }
    if (sorted.length > 5) {
      const more = widget.addText(`+${sorted.length - 5} ứng dụng khác...`);
      more.font = Font.caption2();
      more.textColor = textMuted;
    }
    return widget;
  }

  if (family === "medium") {
    // Lưới 2 cột hiển thị gọn cả 8 ứng dụng
    const half = Math.ceil(sorted.length / 2);
    const cols = widget.addStack();
    cols.layoutHorizontally();
    cols.spacing = 8;

    for (let colIdx = 0; colIdx < 2; colIdx++) {
      const col = cols.addStack();
      col.layoutVertically();
      col.spacing = 4;
      const slice = sorted.slice(colIdx * half, (colIdx + 1) * half);

      for (const item of slice) {
        const badge = getStatusBadge(item);
        const cell = col.addStack();
        cell.layoutHorizontally();
        cell.centerAlignContent();
        cell.backgroundColor = cardBg;
        cell.cornerRadius = 6;
        cell.setPadding(4, 6, 4, 6);
        cell.url = item.itmsBetaURL;

        const nameTxt = cell.addText(`${badge.dot} ${item.appName}`);
        nameTxt.font = Font.mediumSystemFont(10);
        nameTxt.textColor = textPrimary;
        nameTxt.lineLimit = 1;
        cell.addSpacer();
      }
    }
    return widget;
  }

  // Widget cỡ lớn / xem trước trong ứng dụng: hiển thị chi tiết từng dòng
  for (const item of sorted) {
    const badge = getStatusBadge(item);
    const row = widget.addStack();
    row.layoutHorizontally();
    row.centerAlignContent();
    row.backgroundColor = cardBg;
    row.cornerRadius = 8;
    row.setPadding(6, 10, 6, 10);
    row.url = item.itmsBetaURL;

    const nameTxt = row.addText(`${badge.dot} ${item.appName}`);
    nameTxt.font = Font.mediumSystemFont(12);
    nameTxt.textColor = textPrimary;
    nameTxt.lineLimit = 1;

    row.addSpacer();

    const statusTxt = row.addText(badge.label);
    statusTxt.font = Font.boldSystemFont(11);
    statusTxt.textColor = badge.color;
    statusTxt.lineLimit = 1;

    widget.addSpacer(4);
  }

  return widget;
}

const widget = await buildWidget(results);
Script.setWidget(widget);

// Xuất kết quả gọn gàng cho Phím tắt (Shortcuts) / Siri
const shortcutSummary = results
  .map((r) => {
    const b = getStatusBadge(r);
    return `${b.dot} ${r.appName}: ${b.label} (${r.itmsBetaURL})`;
  })
  .join("\n");

if (config.runsWithSiri) {
  Script.setShortcutOutput(autoOpenedItem ? autoOpenedItem.itmsBetaURL : shortcutSummary);
}

// Tự mở thẳng TestFlight nếu có link mở chưa tham gia, ngược lại hiển thị bảng tổng quan
if (autoOpenedItem) {
  try {
    Safari.open(autoOpenedItem.itmsBetaURL);
  } catch (_) {
    if (isInteractive) {
      await widget.presentLarge();
    }
  }
} else if (isInteractive) {
  if (results.length === 1) {
    await widget.presentSmall();
  } else {
    await widget.presentLarge();
  }
}

Script.complete();
