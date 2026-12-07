/**
 * slot-sniper.mjs
 * Bộ quét 2 bước chống báo mở giả (timeout = 8s) & nhận slot TestFlight đa tài khoản:
 * - Bước 1: Quét trang công khai GET https://testflight.apple.com/join/{code} (đa ngôn ngữ Anh/Việt/Trung).
 * - Bước 2: Chỉ khi OPEN mới gọi GET + POST /v3/accounts/{accountId}/ru/{code}/accept bằng nick VALID.
 */

const PUBLIC_WEB_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";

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

export function parsePublicBetaHtml(html, target) {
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

  let status = "UNKNOWN";
  if (/this beta is full|bản beta này đã đầy|beta này đã đầy|đã đầy|已满/i.test(statusText)) {
    status = "FULL";
  } else if (
    /isn['’]t accepting|not accepting any new testers|không chấp nhận|không nhận thêm người kiểm tra|不接受任何新测试员/i.test(
      statusText
    )
  ) {
    status = "CLOSED";
  } else if (
    stBtnText.length > 0 ||
    step1Text.length > 0 ||
    /to join the .* beta|để tham gia bản beta|start testing|bắt đầu kiểm tra|开始测试/i.test(
      statusText
    )
  ) {
    status = "OPEN";
  }

  return {
    id: target.id,
    appName: target.appName || target.id,
    webURL: `https://testflight.apple.com/join/${target.id}`,
    itmsBetaURL: `itms-beta://testflight.apple.com/join/${target.id}`,
    status,
    statusText,
    checkedAt: Date.now()
  };
}

export async function checkPublicLinkOpen(target, timeoutSec = 8, fetchImpl = fetch) {
  const url = `https://testflight.apple.com/join/${encodeURIComponent(target.id)}`;
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: {
        "Accept-Language": "en-US,en;q=0.9",
        "User-Agent": PUBLIC_WEB_UA
      },
      signal: AbortSignal.timeout(timeoutSec * 1000)
    });
    if (res.status !== 200) {
      return {
        id: target.id,
        appName: target.appName || target.id,
        webURL: url,
        itmsBetaURL: `itms-beta://testflight.apple.com/join/${target.id}`,
        status: "ERROR",
        statusText: `Lỗi HTTP ${res.status}`,
        checkedAt: Date.now()
      };
    }
    const html = await res.text();
    return parsePublicBetaHtml(html, target);
  } catch (err) {
    return {
      id: target.id,
      appName: target.appName || target.id,
      webURL: url,
      itmsBetaURL: `itms-beta://testflight.apple.com/join/${target.id}`,
      status: "ERROR",
      statusText: err && err.message ? err.message : "Không thể kết nối máy chủ",
      checkedAt: Date.now()
    };
  }
}

export async function acceptBetaWithAccount(account, targetId, fetchImpl = fetch) {
  const baseUrl = `https://testflight.apple.com/v3/accounts/${encodeURIComponent(
    account.accountId
  )}/ru/${encodeURIComponent(targetId)}`;
  const headers = {
    "X-Session-Id": account.sessionId,
    "X-Session-Digest": account.sessionDigest,
    "X-Request-Id": account.requestId || crypto.randomUUID().toUpperCase(),
    "User-Agent": account.userAgent || "TestFlight/3.5.1 (iPhone; iOS 17.5; Scale/3.00)",
    "Content-Type": "application/json"
  };

  // Bước 2a: Xác nhận lại bằng phiên đăng nhập
  const checkRes = await fetchImpl(baseUrl, {
    method: "GET",
    headers,
    signal: AbortSignal.timeout(10000)
  });
  if (checkRes.status === 401 || checkRes.status === 403) return { result: "EXPIRED" };
  if (checkRes.status === 429) return { result: "RATE_LIMITED" };
  try {
    const checkJson = await checkRes.json();
    if (checkJson?.data?.status === "FULL") return { result: "FULL" };
  } catch {
    // Tiếp tục thử POST /accept nếu máy chủ không trả JSON ở bước GET
  }

  // Bước 2b: Gửi POST /accept
  const acceptRes = await fetchImpl(`${baseUrl}/accept`, {
    method: "POST",
    headers,
    signal: AbortSignal.timeout(10000)
  });
  if (acceptRes.status === 401 || acceptRes.status === 403) return { result: "EXPIRED" };
  if (acceptRes.status === 429) return { result: "RATE_LIMITED" };
  if (acceptRes.status === 409) return { result: "FULL" };

  let acceptJson = null;
  try {
    acceptJson = await acceptRes.json();
  } catch {
    acceptJson = null;
  }

  if (acceptJson?.data?.status === "FULL") return { result: "FULL" };
  if (acceptRes.status >= 200 && acceptRes.status < 300 && !acceptJson?.error) {
    return { result: "ACCEPTED" };
  }
  return { result: "FAILED", httpStatus: acceptRes.status };
}
