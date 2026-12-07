/**
 * har-parser.mjs
 * Bộ phân tích tệp HAR 1.2 thu từ `kxdevice instruments har` (không cần MITM chứng chỉ):
 * 1. Trích xuất phiên TestFlight đa tài khoản (accountId, X-Dsid, X-Session-Id, X-Session-Digest, X-Request-Id).
 * 2. Giải mã kép biên lai StoreKit 1 (verifyReceipt) & JWS StoreKit 2 (Base64URL),
 *    phân vùng tuyệt đối theo DSID / accountId / appAccountToken (tuyệt đối không dùng adam_id).
 */

export function getHeaderValue(headers, targetName) {
  if (!headers) return "";
  const lower = String(targetName).toLowerCase();
  if (Array.isArray(headers)) {
    for (const h of headers) {
      if (h && typeof h.name === "string" && h.name.toLowerCase() === lower) {
        return String(h.value || "").trim();
      }
    }
    return "";
  }
  if (typeof headers === "object") {
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === lower) return String(v || "").trim();
    }
  }
  return "";
}

export function base64UrlToUtf8(input) {
  const b64 = String(input || "").replace(/-/g, "+").replace(/_/g, "/");
  const pad = b64.length % 4 === 0 ? "" : "=".repeat(4 - (b64.length % 4));
  return Buffer.from(b64 + pad, "base64").toString("utf8");
}

export function decodeJwsPayload(jwsToken) {
  try {
    const parts = String(jwsToken || "").split(".");
    if (parts.length !== 3) return null;
    return JSON.parse(base64UrlToUtf8(parts[1]));
  } catch {
    return null;
  }
}

export function extractStoreKit1Subscriptions(verifyReceiptJson) {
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
      renewMap[p.original_transaction_id] = String(p.auto_renew_status ?? "0");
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
        autoRenewStatus: renewMap[item.original_transaction_id] ?? "0",
        environment: verifyReceiptJson.environment || "Sandbox"
      };
    }
  }
  return Object.values(bestByProduct);
}

export function extractStoreKit2Subscription(signedTransactionInfo, signedRenewalInfo) {
  const tx = decodeJwsPayload(signedTransactionInfo);
  if (!tx || !tx.productId) return null;
  const renew = signedRenewalInfo ? decodeJwsPayload(signedRenewalInfo) : null;
  return {
    storeKitVersion: "SK2",
    ownerHint: tx.appAccountToken ? String(tx.appAccountToken) : null,
    productId: String(tx.productId),
    originalTxId: String(tx.originalTransactionId || ""),
    expiresMs: Number(tx.expiresDate || 0),
    autoRenewStatus: String(renew && renew.autoRenewStatus != null ? renew.autoRenewStatus : "0"),
    environment: tx.environment || "Sandbox"
  };
}

export function collectStoreKit2Subscriptions(payload) {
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
        if (typeof jws === "string") record(extractStoreKit2Subscription(jws, null));
      }
    }
    if (typeof node.jwsRepresentation === "string") {
      record(extractStoreKit2Subscription(node.jwsRepresentation, null));
    }

    for (const [k, v] of Object.entries(node)) {
      if (
        k === "signedTransactionInfo" ||
        k === "signedRenewalInfo" ||
        k === "signedTransactions" ||
        k === "jwsRepresentation"
      ) {
        continue;
      }
      if (v && (typeof v === "object" || (typeof v === "string" && v.startsWith("eyJ")))) {
        walk(v, depth + 1);
      }
    }
  }

  walk(payload, 0);
  return Object.values(bestByProduct);
}

function decodeHarResponseText(content) {
  if (!content || !content.text) return "";
  if (content.encoding === "base64") {
    return Buffer.from(content.text, "base64").toString("utf8");
  }
  return String(content.text);
}

/**
 * Phân tích đối tượng HAR 1.2 (hoặc chuỗi JSON HAR) do `kxdevice instruments har` xuất ra.
 * Trả về danh sách phiên TestFlight và bản ghi thuê bao Sandbox đã phân tách theo DSID.
 */
export function parseHarCapture(harInput, pinnedProducts = ["*"]) {
  const har = typeof harInput === "string" ? JSON.parse(harInput) : harInput;
  const entries = Array.isArray(har?.log?.entries) ? har.log.entries : [];
  const safePinned = Array.isArray(pinnedProducts) ? pinnedProducts : [];

  const capturedAccounts = {};
  const capturedSubscriptions = [];

  for (const entry of entries) {
    const req = entry?.request;
    const resp = entry?.response;
    const url = String(req?.url || "");
    if (!url) continue;

    // 1. Bắt phiên TestFlight đa tài khoản
    const tfMatch = url.match(/testflight\.apple\.com\/v3\/accounts\/([^/?#]+)\//i);
    if (tfMatch) {
      const accountId = decodeURIComponent(tfMatch[1]);
      const sessionId = getHeaderValue(req.headers, "X-Session-Id");
      const sessionDigest = getHeaderValue(req.headers, "X-Session-Digest");
      const requestId = getHeaderValue(req.headers, "X-Request-Id");
      const dsid = getHeaderValue(req.headers, "X-Dsid") || getHeaderValue(req.headers, "X-Apple-Dsid");
      const userAgent =
        getHeaderValue(req.headers, "User-Agent") || "TestFlight/3.5.1 (iPhone; iOS 17.5; Scale/3.00)";

      if (accountId && sessionId && sessionDigest) {
        const ownerKey = dsid || accountId;
        capturedAccounts[ownerKey] = {
          ownerKey,
          accountId,
          dsid: dsid || "",
          sessionId,
          sessionDigest,
          requestId,
          userAgent,
          status: "VALID",
          source: "kxdevice-instruments-har",
          updatedAt: Date.now()
        };
      }
      continue;
    }

    // 2. Đọc biên lai StoreKit 1 & JWS StoreKit 2 (tuyệt đối không dùng adam_id làm khóa)
    const isSk1 = /(buy|sandbox)\.itunes\.apple\.com\/verifyReceipt(\?|$)/i.test(url);
    const isSk2 = /(mzstorekit-sb|api\.storekit-sandbox)\.itunes\.apple\.com\//i.test(url);
    if (!isSk1 && !isSk2) continue;

    const rawText = decodeHarResponseText(resp?.content);
    if (!rawText) continue;

    let bodyJson = null;
    try {
      bodyJson = JSON.parse(rawText);
    } catch {
      continue;
    }

    const dsidHeader =
      getHeaderValue(req?.headers, "X-Dsid") ||
      getHeaderValue(resp?.headers, "X-Dsid") ||
      getHeaderValue(req?.headers, "X-Apple-Dsid") ||
      "";

    const subs = isSk1
      ? extractStoreKit1Subscriptions(bodyJson)
      : collectStoreKit2Subscriptions(bodyJson);

    for (const sub of subs) {
      const dsid = String(dsidHeader || sub.ownerHint || "default_sandbox_account").trim();
      const pinnedRenew = safePinned.includes("*") || safePinned.includes(sub.productId);
      capturedSubscriptions.push({
        dsid,
        productId: sub.productId,
        originalTxId: sub.originalTxId,
        expiresMs: sub.expiresMs,
        autoRenewStatus: sub.autoRenewStatus,
        environment: sub.environment,
        storeKitVersion: sub.storeKitVersion,
        pinnedRenew,
        checkedAt: Date.now()
      });
    }
  }

  return {
    totalEntries: entries.length,
    accounts: Object.values(capturedAccounts),
    subscriptions: capturedSubscriptions
  };
}
