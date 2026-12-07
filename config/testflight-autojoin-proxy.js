"use strict";

/**
 * testflight-autojoin-proxy.js
 * Engine săn slot & tự động tham gia TestFlight cho Loon (.plugin) và Shadowrocket (.module)
 * Chuẩn hóa theo plugin pack-ios-reverse:
 * - Bắt phiên TestFlight đa tài khoản qua MITM, phân vùng tuyệt đối theo accountId / X-Dsid (không dùng adam_id)
 * - Quét slot 2 bước chống báo mở giả (HTTP 200 + lọc FULL/CLOSED đa ngôn ngữ + xác nhận bằng chứng mở thật)
 * - Xoay vòng các tài khoản hợp lệ gửi POST /v3/accounts/{accountId}/ru/{code}/accept kèm giãn nhịp chống 429
 */

const ACCOUNTS_KEY = "tf_autojoin_accounts_v1";
const JOINED_KEY = "tf_autojoin_joined_v1";
const CUSTOM_CODES_KEY = "tf_autojoin_custom_codes_v1";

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

const PUBLIC_WEB_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";

// ---------------------------------------------------------------------------
// Tiện ích đọc/ghi sổ cái, xử lý chuỗi & gửi thông báo tương thích Loon/Shadowrocket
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
    const parts = extraRaw.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean);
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
        resolve({ err, status: resp ? Number(resp.status || resp.statusCode || 0) : 0, data: data || "" });
      }
    );
  });
}

function httpPost(url, headers, body, timeoutSec) {
  return new Promise((resolve) => {
    $httpClient.post(
      { url, headers: headers || {}, body: body || "", timeout: timeoutSec || 10 },
      (err, resp, data) => {
        resolve({ err, status: resp ? Number(resp.status || resp.statusCode || 0) : 0, data: data || "" });
      }
    );
  });
}

// ---------------------------------------------------------------------------
// Chế độ 1: Bắt phiên TestFlight qua MITM (http-request)
// ---------------------------------------------------------------------------

function handleCaptureSession() {
  const url = String(($request && $request.url) || "");
  const headers = ($request && $request.headers) || {};
  const match = url.match(/\/v3\/accounts\/([^/?#]+)\//i);
  const accountId = match ? decodeURIComponent(match[1]) : "";
  const sessionId = getHeaderCI(headers, "X-Session-Id");
  const sessionDigest = getHeaderCI(headers, "X-Session-Digest");
  const requestId = getHeaderCI(headers, "X-Request-Id");
  const dsid = getHeaderCI(headers, "X-Dsid");
  const userAgent = getHeaderCI(headers, "User-Agent") || "TestFlight/3.5.1 (iPhone; iOS 17.5; Scale/3.00)";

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

  const isChanged = !prev || prev.sessionId !== sessionId || prev.sessionDigest !== sessionDigest || prev.status !== "VALID";
  if (isChanged) {
    const total = Object.keys(accounts).length;
    notify(
      "Đã lưu phiên TestFlight",
      `Tài khoản: ${maskId(accountId)} (Tổng: ${total} nick)`,
      "Hệ thống sẽ tự động săn và nhận slot 8 bản beta trong nền."
    );
  }
  console.log(`[TestFlight Auto-Join] Đã cập nhật phiên hợp lệ cho tài khoản ${maskId(accountId)}`);
  $done({});
}

// ---------------------------------------------------------------------------
// Chế độ 2: Cron săn slot 2 bước & tự động nhận chỗ (POST /accept)
// ---------------------------------------------------------------------------

async function checkPublicLinkStatus(code) {
  const url = `https://testflight.apple.com/join/${encodeURIComponent(code)}`;
  const res = await httpGet(
    url,
    {
      "Accept-Language": "en-US,en;q=0.9",
      "User-Agent": PUBLIC_WEB_UA
    },
    8
  );

  if (res.err || res.status !== 200 || !res.data) {
    return { status: "ERROR", httpStatus: res.status };
  }

  const html = String(res.data);
  const statusMatch = html.match(/class=["'][^"']*beta-status[^"']*["'][\s\S]*?<span[^>]*>([\s\S]*?)<\/span>/i);
  const statusText = statusMatch ? stripTags(statusMatch[1]) : "";
  const stBtnMatch = html.match(/class=["'][^"']*st-button[^"']*["'][\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/i);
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
    /to join the .* beta|để tham gia bản beta|start testing|bắt đầu kiểm tra|开始测试/i.test(statusText)
  ) {
    return { status: "OPEN", httpStatus: 200 };
  }

  return { status: "UNKNOWN", httpStatus: 200 };
}

async function tryAcceptForAccount(account, target) {
  const baseUrl = `https://testflight.apple.com/v3/accounts/${encodeURIComponent(account.accountId)}/ru/${encodeURIComponent(target.id)}`;
  const headers = {
    "X-Session-Id": account.sessionId,
    "X-Session-Digest": account.sessionDigest,
    "X-Request-Id": account.requestId || `${Date.now()}-${Math.floor(Math.random() * 100000)}`,
    "User-Agent": account.userAgent || "TestFlight/3.5.1 (iPhone; iOS 17.5; Scale/3.00)",
    "Content-Type": "application/json"
  };

  // Bước 2a: Kiểm tra lại bằng phiên xác thực
  const check = await httpGet(baseUrl, headers, 10);
  if (check.status === 401 || check.status === 403) return { result: "EXPIRED" };
  if (check.status === 429) return { result: "RATE_LIMITED" };
  try {
    const parsedCheck = JSON.parse(check.data || "{}");
    if (parsedCheck && parsedCheck.data && parsedCheck.data.status === "FULL") {
      return { result: "FULL" };
    }
  } catch (_) {}

  // Bước 2b: Gửi POST /accept để tham gia ngay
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

async function handleCronCheckAndJoin() {
  const targets = resolveTargets();
  const accounts = readJsonStore(ACCOUNTS_KEY, {});
  const joinedLedger = readJsonStore(JOINED_KEY, {});
  const validAccounts = Object.values(accounts).filter(
    (a) => a && a.status === "VALID" && a.accountId && a.sessionId && a.sessionDigest
  );

  let accountsDirty = false;
  let joinedDirty = false;

  console.log(
    `[TestFlight Auto-Join] Bắt đầu quét ${targets.length} link với ${validAccounts.length} tài khoản hợp lệ`
  );

  for (const target of targets) {
    const itmsUrl = `itms-beta://testflight.apple.com/join/${target.id}`;

    // Nếu đã có tài khoản hợp lệ và toàn bộ tài khoản đều đã tham gia mã này thì bỏ qua
    if (validAccounts.length > 0) {
      const allJoined = validAccounts.every(
        (acc) => joinedLedger[acc.ownerKey] && joinedLedger[acc.ownerKey][target.id]
      );
      if (allJoined) continue;
    }

    const pub = await checkPublicLinkStatus(target.id);
    console.log(`[TestFlight Auto-Join] ${target.appName} (${target.id}): ${pub.status}`);

    if (pub.status !== "OPEN") continue;

    if (validAccounts.length === 0) {
      notify(
        `${target.appName} beta đang mở slot!`,
        "Chưa có phiên MITM — chạm để mở thẳng TestFlight",
        "Mở ứng dụng TestFlight 1 lần khi bật MITM để lần sau tự nhận slot ngầm.",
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
          "Chạm để mở TestFlight và tải bản beta ngay.",
          itmsUrl
        );
      } else if (res.result === "EXPIRED") {
        acc.status = "EXPIRED";
        accounts[acc.ownerKey] = acc;
        accountsDirty = true;
        notify(
          "Phiên TestFlight đã hết hạn",
          `Tài khoản: ${maskId(acc.accountId)}`,
          "Hãy mở ứng dụng TestFlight 1 lần để tự động làm mới phiên."
        );
      } else if (res.result === "FULL") {
        console.log(`[TestFlight Auto-Join] ${target.appName} vừa hết slot khi gửi /accept`);
        break;
      }

      // Giãn nhịp ngẫu nhiên chống lỗi 429 Too Many Requests
      await sleep(350 + Math.floor(Math.random() * 350));
    }
  }

  if (accountsDirty) writeJsonStore(ACCOUNTS_KEY, accounts);
  if (joinedDirty) writeJsonStore(JOINED_KEY, joinedLedger);
  $done();
}

// Điểm vào chính
if (typeof $request !== "undefined") {
  handleCaptureSession();
} else {
  handleCronCheckAndJoin().catch((err) => {
    console.log(`[TestFlight Auto-Join] Lỗi ngoại lệ: ${err && err.message ? err.message : err}`);
    $done();
  });
}
