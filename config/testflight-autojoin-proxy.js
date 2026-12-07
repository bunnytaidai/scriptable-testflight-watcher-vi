"use strict";

/**
 * testflight-autojoin-proxy.js
 * Script lõi kết hợp Cách B + Cách C cho Loon (.plugin) và Shadowrocket (.module) — JSC Runtime (iOS 15+)
 *
 * - Cách B (Bước 1 — Săn slot 2 bước): Quét link TestFlight công khai (timeout = 8s), chống báo mở giả
 *   trước khi xoay vòng tài khoản VALID trong kho gửi POST /v3/accounts/{accountId}/ru/{code}/accept.
 * - Cách B (Bước 2 — Sổ cái đa DSID): Bắt phản hồi biên lai StoreKit 1 (verifyReceipt) và giải mã
 *   JWS StoreKit 2 (Base64URL), lưu vào $persistentStore khóa `tf_multi_account_subs_ledger_v1`
 *   phân vùng tuyệt đối theo DSID / accountId / appAccountToken (tuyệt đối không dùng adam_id).
 * - Cách C (Cron gia hạn gói pinnedRenew): Quét định kỳ mọi gói có `pinnedRenew === true` sắp hết hạn
 *   (< 5 phút) hoặc đã tắt tự gia hạn (`autoRenewStatus === "0"`), chạy Tầng 1 (gọi API đồng bộ biên lai
 *   máy chủ nếu đã cấu hình) và Tầng 2 (bắn thông báo kèm Deep Link quản lý thuê bao iOS).
 */

// ---------------------------------------------------------------------------
// Cấu hình người dùng (chỉnh nhanh trước khi nạp vào Loon / Shadowrocket)
// ---------------------------------------------------------------------------

// Danh sách mã gói (product_id) ưu tiên theo dõi gia hạn trong Cách C:
// - ["*"]: Ghim toàn bộ gói Sandbox phát hiện qua MITM.
// - ["com.example.app.monthly", "com.example.app.yearly"]: Chỉ ghim các mã gói được liệt kê.
const PINNED_PRODUCTS = ["*"];

// Ngưỡng cảnh báo sắp hết hạn (mặc định 5 phút = 300.000 ms)
const RENEW_THRESHOLD_MS = 5 * 60 * 1000;

// Thời gian nghỉ tối thiểu giữa 2 lần báo trùng cùng 1 gói (tránh spam khi cron chạy dày)
const RENEW_NOTIFY_COOLDOWN_MS = 5 * 60 * 1000;

// Timeout quét trang TestFlight công khai (giây) — đúng chuẩn Cách B Bước 1
const PUBLIC_CHECK_TIMEOUT_SEC = 8;

// (Tùy chọn — Cách C Tầng 1) Bản đồ endpoint đồng bộ biên lai phía máy chủ ứng dụng:
// Ví dụ: { "com.example.app.monthly": "https://api.example.com/v1/iap/sync" }
// Hoặc dùng khóa "*" cho mọi gói được ghim. Để trống {} nếu chỉ dùng Tầng 2 (Deep Link iOS).
const RECEIPT_SYNC_ENDPOINTS = {};

// Danh sách 8 link TestFlight mặc định
const DEFAULT_TARGETS = [
  { id: "LPQmtkUs", appName: "Google Chrome" },
  { id: "C1a3MRG4", appName: "Facebook" },
  { id: "Xh9VNQoA", appName: "Aloha Browser – Private VPN" },
  { id: "2mcx1R3I", appName: "VilaNet" },
  { id: "YSo8aVCS", appName: "Notion: Notes, Tasks, AI" },
  { id: "m2kxP5cw", appName: "Notion Agents" },
  { id: "CzpZHGuS", appName: "Notion Calendar Next" },
  { id: "NLskzwi5", appName: "GitHub" }
];

// Khóa lưu trữ trong $persistentStore
const ACCOUNTS_KEY = "tf_autojoin_accounts_v1";
const JOINED_KEY = "tf_autojoin_joined_v1";
const CUSTOM_CODES_KEY = "tf_autojoin_custom_codes_v1";
const SUBS_LEDGER_KEY = "tf_multi_account_subs_ledger_v1";
const PINNED_OVERRIDE_KEY = "tf_pinned_products_v1";
const RENEW_NOTIF_LOG_KEY = "tf_renew_notif_log_v1";

const SUBSCRIPTION_DEEPLINK = "itms-apps://apps.apple.com/account/subscriptions";
const PUBLIC_WEB_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";

// ---------------------------------------------------------------------------
// Tiện ích đọc/ghi $persistentStore, HTTP, thông báo và xử lý chuỗi
// ---------------------------------------------------------------------------

function readJsonStore(key, fallback) {
  try {
    const raw = $persistentStore.read(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch (_) {
    return fallback;
  }
}

function writeJsonStore(key, data) {
  try {
    $persistentStore.write(JSON.stringify(data), key);
  } catch (_) {
    // Bỏ qua lỗi ghi bộ nhớ tạm nếu thiết bị giới hạn lưu trữ
  }
}

function getHeaderCI(headers, name) {
  if (!headers || typeof headers !== "object") return "";
  const target = String(name).toLowerCase();
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === target) {
      return String(headers[k] || "").trim();
    }
  }
  return "";
}

function maskId(id) {
  const s = String(id || "");
  if (s.length <= 10) return s;
  return s.slice(0, 6) + "…" + s.slice(-4);
}

function notify(title, subtitle, body, openUrl) {
  if (typeof $notification === "undefined" || typeof $notification.post !== "function") return;
  if (openUrl) {
    $notification.post(title, subtitle, body, { "open-url": openUrl, url: openUrl });
  } else {
    $notification.post(title, subtitle, body);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

function stripTags(str) {
  return decodeHtmlEntities(String(str || "").replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function parseCodeFromRaw(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const m = s.match(/testflight\.apple\.com\/join\/([A-Za-z0-9]+)/i);
  if (m) return m[1];
  return s.replace(/\?.*$/, "").replace(/\/+$/, "").split("/").slice(-1)[0].trim();
}

function resolvePinnedProducts() {
  const rawOverride = ($persistentStore.read(PINNED_OVERRIDE_KEY) || "").trim();
  if (rawOverride) {
    try {
      const parsed = JSON.parse(rawOverride);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed.map(String);
    } catch (_) {
      const list = rawOverride
        .split(/[\n,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (list.length > 0) return list;
    }
  }
  return Array.isArray(PINNED_PRODUCTS) ? PINNED_PRODUCTS : [];
}

function resolveTargets() {
  const extraRaw =
    (typeof $argument === "string" && $argument.trim()) ||
    ($persistentStore.read(CUSTOM_CODES_KEY) || "").trim();

  const merged = [];
  const seen = new Set();

  for (const item of DEFAULT_TARGETS) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }

  if (extraRaw) {
    const parts = extraRaw
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const part of parts) {
      const [rawId, ...nameParts] = part.split("|");
      const id = parseCodeFromRaw(rawId);
      if (id && !seen.has(id)) {
        seen.add(id);
        merged.push({
          id,
          appName: nameParts.join("|").trim() || id
        });
      }
    }
  }
  return merged;
}

function httpGet(url, headers, timeoutSec) {
  return new Promise((resolve) => {
    $httpClient.get(
      { url, headers: headers || {}, timeout: timeoutSec || 10 },
      (err, resp, data) => {
        resolve({
          err,
          status: resp ? Number(resp.status || resp.statusCode || 0) : 0,
          data: data || ""
        });
      }
    );
  });
}

function httpPost(url, headers, body, timeoutSec) {
  return new Promise((resolve) => {
    $httpClient.post(
      { url, headers: headers || {}, body: body || "", timeout: timeoutSec || 10 },
      (err, resp, data) => {
        resolve({
          err,
          status: resp ? Number(resp.status || resp.statusCode || 0) : 0,
          data: data || ""
        });
      }
    );
  });
}

// ---------------------------------------------------------------------------
// Giải mã kép StoreKit 1 (verifyReceipt) & JWS StoreKit 2 (Base64URL thuần JS)
// ---------------------------------------------------------------------------

function base64UrlToUtf8(input) {
  const b64 = String(input || "").replace(/-/g, "+").replace(/_/g, "/");
  const pad = b64.length % 4 === 0 ? "" : "=".repeat(4 - (b64.length % 4));
  const raw = b64 + pad;
  if (typeof atob === "function") {
    const bin = atob(raw);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    if (typeof TextDecoder === "function") return new TextDecoder("utf-8").decode(bytes);
    return decodeURIComponent(escape(bin));
  }
  return Buffer.from(raw, "base64").toString("utf8");
}

function decodeJwsPayload(jwsToken) {
  try {
    const parts = String(jwsToken || "").split(".");
    if (parts.length !== 3) return null;
    return JSON.parse(base64UrlToUtf8(parts[1]));
  } catch (_) {
    return null;
  }
}

function extractStoreKit1Subscriptions(verifyReceiptJson) {
  if (!verifyReceiptJson || typeof verifyReceiptJson !== "object") return [];
  const latest = Array.isArray(verifyReceiptJson.latest_receipt_info)
    ? verifyReceiptJson.latest_receipt_info
    : [];
  const pending = Array.isArray(verifyReceiptJson.pending_renewal_info)
    ? verifyReceiptJson.pending_renewal_info
    : [];

  const renewMap = {};
  for (const p of pending) {
    if (p && p.original_transaction_id) {
      renewMap[p.original_transaction_id] = String(
        p.auto_renew_status != null ? p.auto_renew_status : "0"
      );
    }
  }

  const bestByProduct = {};
  for (const item of latest) {
    if (!item || !item.product_id) continue;
    const expMs = Number(item.expires_date_ms || 0);
    const prev = bestByProduct[item.product_id];
    if (!prev || expMs >= prev.expiresMs) {
      bestByProduct[item.product_id] = {
        storeKitVersion: "SK1",
        ownerHint: null,
        productId: String(item.product_id),
        originalTxId: String(item.original_transaction_id || ""),
        expiresMs: expMs,
        autoRenewStatus:
          renewMap[item.original_transaction_id] != null
            ? renewMap[item.original_transaction_id]
            : "0",
        environment: verifyReceiptJson.environment || "Sandbox"
      };
    }
  }
  return Object.values(bestByProduct);
}

function extractStoreKit2Subscription(signedTransactionInfo, signedRenewalInfo) {
  const tx = decodeJwsPayload(signedTransactionInfo);
  if (!tx || !tx.productId) return null;
  const renew = signedRenewalInfo ? decodeJwsPayload(signedRenewalInfo) : null;
  return {
    storeKitVersion: "SK2",
    ownerHint: tx.appAccountToken ? String(tx.appAccountToken) : null,
    productId: String(tx.productId),
    originalTxId: String(tx.originalTransactionId || ""),
    expiresMs: Number(tx.expiresDate || 0),
    autoRenewStatus: String(
      renew && renew.autoRenewStatus != null ? renew.autoRenewStatus : "0"
    ),
    environment: tx.environment || "Sandbox"
  };
}

function collectStoreKit2Subscriptions(payload) {
  const bestByProduct = {};

  function record(sub) {
    if (!sub || !sub.productId) return;
    const prev = bestByProduct[sub.productId];
    if (!prev || sub.expiresMs >= prev.expiresMs) {
      bestByProduct[sub.productId] = sub;
    }
  }

  function walk(node, depth) {
    if (!node || depth > 8) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    if (typeof node === "string") {
      if (node.startsWith("eyJ") && node.split(".").length === 3) {
        record(extractStoreKit2Subscription(node, null));
      }
      return;
    }
    if (typeof node !== "object") return;

    if (typeof node.signedTransactionInfo === "string") {
      record(
        extractStoreKit2Subscription(
          node.signedTransactionInfo,
          typeof node.signedRenewalInfo === "string" ? node.signedRenewalInfo : null
        )
      );
    }

    if (Array.isArray(node.signedTransactions)) {
      for (const jws of node.signedTransactions) {
        if (typeof jws === "string") {
          record(extractStoreKit2Subscription(jws, null));
        }
      }
    }

    if (typeof node.jwsRepresentation === "string") {
      record(extractStoreKit2Subscription(node.jwsRepresentation, null));
    }

    for (const key of Object.keys(node)) {
      if (
        key === "signedTransactionInfo" ||
        key === "signedRenewalInfo" ||
        key === "signedTransactions" ||
        key === "jwsRepresentation"
      ) {
        continue;
      }
      const val = node[key];
      if (val && (typeof val === "object" || (typeof val === "string" && val.startsWith("eyJ")))) {
        walk(val, depth + 1);
      }
    }
  }

  walk(payload, 0);
  return Object.values(bestByProduct);
}

// ---------------------------------------------------------------------------
// Sổ cái đa DSID (`tf_multi_account_subs_ledger_v1`) — TUYỆT ĐỐI KHÔNG DÙNG adam_id
// ---------------------------------------------------------------------------

function readSubsLedger() {
  return readJsonStore(SUBS_LEDGER_KEY, {});
}

function upsertSubscriptionRecord(dsid, subItem, pinnedList) {
  const ledger = readSubsLedger();
  // Khóa phân vùng chỉ dùng X-Dsid / accountId / appAccountToken (cấm adam_id)
  const ownerKey = String(dsid || subItem.ownerHint || "default_sandbox_account").trim();
  if (!ledger[ownerKey] || typeof ledger[ownerKey] !== "object") {
    ledger[ownerKey] = {};
  }

  const safePinned = Array.isArray(pinnedList) ? pinnedList : [];
  const isPinned = safePinned.includes("*") || safePinned.includes(subItem.productId);

  ledger[ownerKey][subItem.productId] = {
    dsid: ownerKey,
    productId: subItem.productId,
    originalTxId: subItem.originalTxId || "",
    expiresMs: Number(subItem.expiresMs || 0),
    autoRenewStatus: String(subItem.autoRenewStatus != null ? subItem.autoRenewStatus : "0"),
    environment: subItem.environment || "Sandbox",
    storeKitVersion: subItem.storeKitVersion || "SK1",
    pinnedRenew: isPinned,
    checkedAt: Date.now()
  };

  writeJsonStore(SUBS_LEDGER_KEY, ledger);
  return ledger[ownerKey][subItem.productId];
}

function findExpiringPinnedSubs(thresholdMs) {
  const ledger = readSubsLedger();
  const now = Date.now();
  const limit = typeof thresholdMs === "number" ? thresholdMs : RENEW_THRESHOLD_MS;
  const alerts = [];

  for (const ownerKey of Object.keys(ledger)) {
    const products = ledger[ownerKey];
    if (!products || typeof products !== "object") continue;

    for (const productId of Object.keys(products)) {
      const sub = products[productId];
      if (!sub || sub.pinnedRenew !== true) continue;

      const remainMs = Number(sub.expiresMs || 0) - now;
      if (sub.autoRenewStatus === "0" || remainMs <= limit) {
        alerts.push({
          dsid: ownerKey,
          productId: sub.productId || productId,
          originalTxId: sub.originalTxId || "",
          expiresMs: Number(sub.expiresMs || 0),
          remainSec: Math.max(0, Math.floor(remainMs / 1000)),
          expired: remainMs <= 0,
          autoRenewStatus: String(sub.autoRenewStatus || "0"),
          environment: sub.environment || "Sandbox",
          storeKitVersion: sub.storeKitVersion || "SK1",
          deepLink: SUBSCRIPTION_DEEPLINK
        });
      }
    }
  }
  return alerts;
}

// ---------------------------------------------------------------------------
// Cách B — Bước 2: Xử lý http-response MITM (StoreKit 1 & StoreKit 2)
// ---------------------------------------------------------------------------

function handleReceiptResponse() {
  try {
    const reqUrl = String(($request && $request.url) || "");
    const reqHeaders = ($request && $request.headers) || {};
    const respHeaders = ($response && $response.headers) || {};
    const rawBody = ($response && $response.body) || "";

    if (!rawBody) {
      $done({});
      return;
    }

    let parsedBody = null;
    try {
      parsedBody = JSON.parse(rawBody);
    } catch (_) {
      $done({});
      return;
    }

    const dsidFromHeader =
      getHeaderCI(reqHeaders, "X-Dsid") ||
      getHeaderCI(respHeaders, "X-Dsid") ||
      getHeaderCI(reqHeaders, "X-Apple-Dsid") ||
      "";
    const pinnedList = resolvePinnedProducts();

    let subs = [];
    if (/\/verifyReceipt(\?|$)/i.test(reqUrl)) {
      subs = extractStoreKit1Subscriptions(parsedBody);
    } else if (/(mzstorekit-sb|api\.storekit-sandbox)\.itunes\.apple\.com/i.test(reqUrl)) {
      subs = collectStoreKit2Subscriptions(parsedBody);
    }

    let savedCount = 0;
    for (const sub of subs) {
      upsertSubscriptionRecord(dsidFromHeader, sub, pinnedList);
      savedCount++;
    }

    if (savedCount > 0) {
      console.log(
        `[Sandbox Ledger] Đã lưu ${savedCount} gói thuê bao (${subs[0].storeKitVersion}) cho DSID ${maskId(
          dsidFromHeader || subs[0].ownerHint || "default_sandbox_account"
        )}`
      );
    }
  } catch (err) {
    console.log(
      `[Sandbox Ledger] Không thể đọc phản hồi biên lai: ${err && err.message ? err.message : err}`
    );
  }
  $done({});
}

// ---------------------------------------------------------------------------
// Bắt phiên TestFlight đa tài khoản qua MITM (http-request)
// ---------------------------------------------------------------------------

function handleCaptureTestFlightSession() {
  const url = String(($request && $request.url) || "");
  const headers = ($request && $request.headers) || {};
  const match = url.match(/\/v3\/accounts\/([^/?#]+)\//i);
  const accountId = match ? decodeURIComponent(match[1]) : "";
  const sessionId = getHeaderCI(headers, "X-Session-Id");
  const sessionDigest = getHeaderCI(headers, "X-Session-Digest");
  const requestId = getHeaderCI(headers, "X-Request-Id");
  const dsid = getHeaderCI(headers, "X-Dsid");
  const userAgent =
    getHeaderCI(headers, "User-Agent") || "TestFlight/3.5.1 (iPhone; iOS 17.5; Scale/3.00)";

  if (!accountId || !sessionId || !sessionDigest) {
    $done({});
    return;
  }

  const accounts = readJsonStore(ACCOUNTS_KEY, {});
  const ownerKey = dsid || accountId;
  const prev = accounts[ownerKey];

  accounts[ownerKey] = {
    ownerKey,
    accountId,
    dsid: dsid || "",
    sessionId,
    sessionDigest,
    requestId,
    userAgent,
    status: "VALID",
    updatedAt: Date.now()
  };

  writeJsonStore(ACCOUNTS_KEY, accounts);

  const isChanged =
    !prev ||
    prev.sessionId !== sessionId ||
    prev.sessionDigest !== sessionDigest ||
    prev.status !== "VALID";
  if (isChanged) {
    const total = Object.keys(accounts).length;
    notify(
      "Đã lưu phiên TestFlight",
      `Tài khoản: ${maskId(accountId)} (Tổng: ${total} nick)`,
      "Hệ thống đã sẵn sàng săn slot 2 bước và theo dõi gói Sandbox."
    );
  }
  console.log(`[TestFlight Auto-Join] Đã cập nhật phiên hợp lệ cho tài khoản ${maskId(accountId)}`);
  $done({});
}

// ---------------------------------------------------------------------------
// Cách B — Bước 1: Quét link TestFlight công khai (timeout = 8s) & POST /accept
// ---------------------------------------------------------------------------

async function checkPublicLinkOpen(code) {
  const url = `https://testflight.apple.com/join/${encodeURIComponent(code)}`;
  const res = await httpGet(
    url,
    {
      "Accept-Language": "en-US,en;q=0.9",
      "User-Agent": PUBLIC_WEB_UA
    },
    PUBLIC_CHECK_TIMEOUT_SEC
  );

  if (res.err || res.status !== 200 || !res.data) {
    return { status: "ERROR", httpStatus: res.status };
  }

  const html = String(res.data);
  const statusMatch = html.match(
    /class=["'][^"']*beta-status[^"']*["'][\s\S]*?<span[^>]*>([\s\S]*?)<\/span>/i
  );
  const statusText = statusMatch ? stripTags(statusMatch[1]) : "";
  const stBtnMatch = html.match(
    /class=["'][^"']*st-button[^"']*["'][\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/i
  );
  const stBtnText = stBtnMatch ? stripTags(stBtnMatch[1]) : "";
  const step1Match = html.match(/class=["'][^"']*step1[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
  const step1Text = step1Match ? stripTags(step1Match[1]) : "";

  if (/this beta is full|bản beta này đã đầy|beta này đã đầy|đã đầy|已满/i.test(statusText)) {
    return { status: "FULL", httpStatus: 200 };
  }
  if (
    /isn['’]t accepting|not accepting any new testers|không chấp nhận|không nhận thêm người kiểm tra|不接受任何新测试员/i.test(
      statusText
    )
  ) {
    return { status: "CLOSED", httpStatus: 200 };
  }
  if (
    stBtnText.length > 0 ||
    step1Text.length > 0 ||
    /to join the .* beta|để tham gia bản beta|start testing|bắt đầu kiểm tra|开始测试/i.test(
      statusText
    )
  ) {
    return { status: "OPEN", httpStatus: 200 };
  }

  return { status: "UNKNOWN", httpStatus: 200 };
}

async function tryAcceptForAccount(account, target) {
  const baseUrl = `https://testflight.apple.com/v3/accounts/${encodeURIComponent(
    account.accountId
  )}/ru/${encodeURIComponent(target.id)}`;
  const headers = {
    "X-Session-Id": account.sessionId,
    "X-Session-Digest": account.sessionDigest,
    "X-Request-Id": account.requestId || `${Date.now()}-${Math.floor(Math.random() * 100000)}`,
    "User-Agent": account.userAgent || "TestFlight/3.5.1 (iPhone; iOS 17.5; Scale/3.00)",
    "Content-Type": "application/json"
  };

  // Xác nhận trạng thái slot qua phiên đăng nhập trước khi nhận chỗ
  const check = await httpGet(baseUrl, headers, 10);
  if (check.status === 401 || check.status === 403) return { result: "EXPIRED" };
  if (check.status === 429) return { result: "RATE_LIMITED" };
  try {
    const parsedCheck = JSON.parse(check.data || "{}");
    if (parsedCheck && parsedCheck.data && parsedCheck.data.status === "FULL") {
      return { result: "FULL" };
    }
  } catch (_) {}

  // Gửi POST /accept để chiếm slot
  const accept = await httpPost(`${baseUrl}/accept`, headers, "", 10);
  if (accept.status === 401 || accept.status === 403) return { result: "EXPIRED" };
  if (accept.status === 429) return { result: "RATE_LIMITED" };
  if (accept.status === 409) return { result: "FULL" };

  let parsedAccept = null;
  try {
    parsedAccept = JSON.parse(accept.data || "{}");
  } catch (_) {}

  if (parsedAccept && parsedAccept.data && parsedAccept.data.status === "FULL") {
    return { result: "FULL" };
  }
  if (accept.status >= 200 && accept.status < 300 && !(parsedAccept && parsedAccept.error)) {
    return { result: "ACCEPTED" };
  }
  return { result: "FAILED", httpStatus: accept.status };
}

async function runSlotSniperStep() {
  const targets = resolveTargets();
  const accounts = readJsonStore(ACCOUNTS_KEY, {});
  const joinedLedger = readJsonStore(JOINED_KEY, {});
  const validAccounts = Object.values(accounts).filter(
    (a) => a && a.status === "VALID" && a.accountId && a.sessionId && a.sessionDigest
  );

  let accountsDirty = false;
  let joinedDirty = false;

  console.log(
    `[Cách B - Bước 1] Quét ${targets.length} link công khai (timeout=${PUBLIC_CHECK_TIMEOUT_SEC}s) với ${validAccounts.length} nick VALID`
  );

  for (const target of targets) {
    const itmsUrl = `itms-beta://testflight.apple.com/join/${target.id}`;

    if (validAccounts.length > 0) {
      const allJoined = validAccounts.every(
        (acc) => joinedLedger[acc.ownerKey] && joinedLedger[acc.ownerKey][target.id]
      );
      if (allJoined) continue;
    }

    const pub = await checkPublicLinkOpen(target.id);
    console.log(`[Cách B - Bước 1] ${target.appName} (${target.id}): ${pub.status}`);
    if (pub.status !== "OPEN") continue;

    if (validAccounts.length === 0) {
      notify(
        `${target.appName} beta đang mở slot!`,
        "Chưa có phiên MITM — chạm để mở thẳng TestFlight",
        "Mở ứng dụng TestFlight 1 lần khi bật MITM để tự động nhận slot ngầm.",
        itmsUrl
      );
      continue;
    }

    for (const acc of validAccounts) {
      if (acc.status !== "VALID") continue;
      if (!joinedLedger[acc.ownerKey]) joinedLedger[acc.ownerKey] = {};
      if (joinedLedger[acc.ownerKey][target.id]) continue;

      const res = await tryAcceptForAccount(acc, target);
      if (res.result === "ACCEPTED") {
        joinedLedger[acc.ownerKey][target.id] = {
          appName: target.appName,
          joinedAt: Date.now()
        };
        joinedDirty = true;
        notify(
          `Đã tự động tham gia ${target.appName}!`,
          `Tài khoản: ${maskId(acc.accountId)}`,
          "Chạm để mở TestFlight và cài bản beta ngay.",
          itmsUrl
        );
      } else if (res.result === "EXPIRED") {
        acc.status = "EXPIRED";
        accounts[acc.ownerKey] = acc;
        accountsDirty = true;
        notify(
          "Phiên TestFlight đã hết hạn",
          `Tài khoản: ${maskId(acc.accountId)}`,
          "Mở ứng dụng TestFlight 1 lần để tự động làm mới phiên."
        );
      } else if (res.result === "FULL") {
        console.log(`[Cách B - Bước 1] ${target.appName} vừa hết slot khi gọi /accept`);
        break;
      }

      // Giãn nhịp ngẫu nhiên chống lỗi HTTP 429
      await sleep(350 + Math.floor(Math.random() * 350));
    }
  }

  if (accountsDirty) writeJsonStore(ACCOUNTS_KEY, accounts);
  if (joinedDirty) writeJsonStore(JOINED_KEY, joinedLedger);
}

// ---------------------------------------------------------------------------
// Cách C: Cron kiểm tra gói pinnedRenew sắp hết hạn (< 5 phút) / tắt tự gia hạn
// ---------------------------------------------------------------------------

async function runPinnedRenewalCronStep() {
  const alerts = findExpiringPinnedSubs(RENEW_THRESHOLD_MS);
  if (alerts.length === 0) {
    console.log("[Cách C - Cron] Chưa có gói pinnedRenew nào sắp hết hạn hoặc tắt tự gia hạn.");
    return;
  }

  const notifLog = readJsonStore(RENEW_NOTIF_LOG_KEY, {});
  const now = Date.now();
  let notifDirty = false;

  console.log(`[Cách C - Cron] Phát hiện ${alerts.length} gói pinnedRenew cần đồng bộ / gia hạn`);

  for (const item of alerts) {
    const logKey = `${item.dsid}::${item.productId}`;
    const lastNotifiedAt = Number(notifLog[logKey] || 0);

    // Tầng 1: Gọi API đồng bộ biên lai máy chủ lưu mẫu (nếu ứng dụng có cấu hình endpoint)
    let syncSummary = "";
    const syncEndpoint =
      (RECEIPT_SYNC_ENDPOINTS && RECEIPT_SYNC_ENDPOINTS[item.productId]) ||
      (RECEIPT_SYNC_ENDPOINTS && RECEIPT_SYNC_ENDPOINTS["*"]) ||
      "";

    if (syncEndpoint) {
      const syncResp = await httpPost(
        syncEndpoint,
        { "Content-Type": "application/json" },
        JSON.stringify({
          dsid: item.dsid,
          productId: item.productId,
          originalTxId: item.originalTxId,
          expiresMs: item.expiresMs,
          autoRenewStatus: item.autoRenewStatus,
          environment: item.environment,
          storeKitVersion: item.storeKitVersion
        }),
        10
      );
      if (!syncResp.err && syncResp.status >= 200 && syncResp.status < 300) {
        syncSummary = "Tầng 1: Đã đồng bộ máy chủ thành công. ";
        console.log(`[Cách C - Tầng 1] Đồng bộ thành công ${item.productId} (${maskId(item.dsid)})`);
      } else {
        syncSummary = `Tầng 1: Đồng bộ máy chủ lỗi (HTTP ${syncResp.status}). `;
        console.log(
          `[Cách C - Tầng 1] Không thể đồng bộ ${item.productId} (${maskId(item.dsid)}): HTTP ${syncResp.status}`
        );
      }
    }

    // Tầng 2: Bắn thông báo kèm Deep Link quản lý thuê bao / kích hoạt lại trên iOS
    if (now - lastNotifiedAt < RENEW_NOTIFY_COOLDOWN_MS) {
      continue;
    }

    const reasonText =
      item.autoRenewStatus === "0"
        ? "Đã tắt tự gia hạn (autoRenewStatus=0)"
        : item.expired
        ? "Gói Sandbox đã hết hạn"
        : `Sắp hết hạn sau ${Math.ceil(item.remainSec / 60)} phút (${item.remainSec}s)`;

    notify(
      `Gia hạn gói Sandbox: ${item.productId}`,
      `DSID: ${maskId(item.dsid)} · ${item.storeKitVersion}`,
      `${syncSummary}${reasonText}. Chạm để mở trang quản lý thuê bao iOS.`,
      item.deepLink
    );

    notifLog[logKey] = now;
    notifDirty = true;
  }

  if (notifDirty) writeJsonStore(RENEW_NOTIF_LOG_KEY, notifLog);
}

async function handleCronMain() {
  await runSlotSniperStep();
  await runPinnedRenewalCronStep();
  $done();
}

// ---------------------------------------------------------------------------
// Bộ điều hướng điểm vào (http-response / http-request / cron)
// ---------------------------------------------------------------------------

if (typeof $response !== "undefined") {
  handleReceiptResponse();
} else if (typeof $request !== "undefined") {
  handleCaptureTestFlightSession();
} else {
  handleCronMain().catch((err) => {
    console.log(
      `[TestFlight & Sandbox] Lỗi ngoại lệ khi chạy cron: ${err && err.message ? err.message : err}`
    );
    $done();
  });
}
