/**
 * station.mjs
 * Trạm điều phối trung tâm trên Windows (không dùng Loon/Shadowrocket/MITM chứng chỉ):
 * - Săn slot 2 bước 8 link TestFlight (API /accept bằng phiên HAR, tự dự phòng sang WDA bấm Accept).
 * - Phân tích luồng HAR từ `kxdevice instruments har` đọc biên lai SK1 & JWS SK2 theo từng DSID.
 * - Cron kiểm tra gói `pinnedRenew` (< 5 phút hoặc autoRenewStatus === "0"):
 *   + Tầng 1: Gọi endpoint đồng bộ máy chủ (nếu cấu hình).
 *   + Tầng 2: Tự kích hoạt đăng ký lại qua WebDriverAgent (`kxdevice test runwda`) & đồng bộ lên App SwiftUI.
 * - Mở API HTTP cục bộ (cổng 8765) cho App SwiftUI `TestFlightAutoHub` trên iPhone zin kết nối 2 chiều.
 */

import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { parseHarCapture } from "./har-parser.mjs";
import { checkPublicLinkOpen, acceptBetaWithAccount } from "./slot-sniper.mjs";
import { listConnectedDevices, captureInstrumentsHar, WdaClient } from "./kxdevice-driver.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const CONFIG_PATH = path.join(ROOT_DIR, "config.json");
const DATA_DIR = path.join(ROOT_DIR, "data");
const STATE_PATH = path.join(DATA_DIR, "station-state.json");

export function loadConfig(configPath = CONFIG_PATH) {
  return JSON.parse(fs.readFileSync(configPath, "utf8"));
}

export function loadStationState(statePath = STATE_PATH) {
  const fallback = {
    accounts: {},
    joined: {},
    subsLedger: {},
    lastScanResults: [],
    lastUpdatedAt: 0
  };
  try {
    if (!fs.existsSync(statePath)) return fallback;
    const parsed = JSON.parse(fs.readFileSync(statePath, "utf8"));
    return {
      accounts: parsed.accounts && typeof parsed.accounts === "object" ? parsed.accounts : {},
      joined: parsed.joined && typeof parsed.joined === "object" ? parsed.joined : {},
      subsLedger: parsed.subsLedger && typeof parsed.subsLedger === "object" ? parsed.subsLedger : {},
      lastScanResults: Array.isArray(parsed.lastScanResults) ? parsed.lastScanResults : [],
      lastUpdatedAt: Number(parsed.lastUpdatedAt || 0)
    };
  } catch {
    return fallback;
  }
}

export function saveStationState(state, statePath = STATE_PATH) {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  state.lastUpdatedAt = Date.now();
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2), "utf8");
}

export function mergeHarIntoState(state, harResult, pinnedProducts = ["*"]) {
  for (const acc of harResult.accounts) {
    state.accounts[acc.ownerKey] = acc;
  }
  const safePinned = Array.isArray(pinnedProducts) ? pinnedProducts : [];
  for (const sub of harResult.subscriptions) {
    const ownerKey = String(sub.dsid || "default_sandbox_account").trim();
    if (!state.subsLedger[ownerKey] || typeof state.subsLedger[ownerKey] !== "object") {
      state.subsLedger[ownerKey] = {};
    }
    state.subsLedger[ownerKey][sub.productId] = {
      ...sub,
      dsid: ownerKey,
      pinnedRenew: safePinned.includes("*") || safePinned.includes(sub.productId)
    };
  }
  return state;
}

export function findExpiringPinnedSubs(subsLedger, thresholdMinutes = 5, now = Date.now()) {
  const thresholdMs = thresholdMinutes * 60 * 1000;
  const alerts = [];
  for (const [dsid, products] of Object.entries(subsLedger || {})) {
    for (const sub of Object.values(products || {})) {
      if (!sub || sub.pinnedRenew !== true) continue;
      const remainMs = Number(sub.expiresMs || 0) - now;
      if (String(sub.autoRenewStatus || "0") === "0" || remainMs <= thresholdMs) {
        alerts.push({
          ...sub,
          dsid,
          remainSec: Math.max(0, Math.floor(remainMs / 1000)),
          expired: remainMs <= 0,
          deepLink: "itms-apps://apps.apple.com/account/subscriptions"
        });
      }
    }
  }
  return alerts;
}

export async function runScanAndAutoJoin({
  config,
  state,
  fetchImpl = fetch,
  wdaClient = null
}) {
  const targets = config.testFlights || [];
  const timeoutSec = Number(config.publicCheckTimeoutSec || 8);
  const validAccounts = Object.values(state.accounts).filter(
    (a) => a && a.status === "VALID" && a.accountId && a.sessionId && a.sessionDigest
  );

  const scanResults = [];
  const actions = [];

  for (const target of targets) {
    const pub = await checkPublicLinkOpen(target, timeoutSec, fetchImpl);
    scanResults.push(pub);

    if (pub.status !== "OPEN") continue;

    let joinedViaApi = false;
    for (const acc of validAccounts) {
      if (acc.status !== "VALID") continue;
      if (!state.joined[acc.ownerKey]) state.joined[acc.ownerKey] = {};
      if (state.joined[acc.ownerKey][target.id]) {
        joinedViaApi = true;
        continue;
      }

      const acceptRes = await acceptBetaWithAccount(acc, target.id, fetchImpl);
      if (acceptRes.result === "ACCEPTED") {
        state.joined[acc.ownerKey][target.id] = {
          appName: target.appName,
          method: "har-api",
          joinedAt: Date.now()
        };
        joinedViaApi = true;
        actions.push({ id: target.id, appName: target.appName, method: "har-api", ok: true });
      } else if (acceptRes.result === "EXPIRED") {
        acc.status = "EXPIRED";
        state.accounts[acc.ownerKey] = acc;
      } else if (acceptRes.result === "FULL") {
        break;
      }
    }

    // Dự phòng không cần phiên HAR: tự mở itms-beta:// & bấm Chấp nhận trên iPhone zin qua WDA
    if (!joinedViaApi && config.autoJoinViaWdaFallback && wdaClient) {
      if (!state.joined["wda_device"]) state.joined["wda_device"] = {};
      if (!state.joined["wda_device"][target.id]) {
        const wdaRes = await wdaClient.autoJoinTestFlight(target.id);
        if (wdaRes.ok) {
          state.joined["wda_device"][target.id] = {
            appName: target.appName,
            method: "kxdevice-wda",
            joinedAt: Date.now()
          };
        }
        actions.push({
          id: target.id,
          appName: target.appName,
          method: "kxdevice-wda",
          ok: Boolean(wdaRes.ok),
          detail: wdaRes.tappedLabel || wdaRes.reason || ""
        });
      }
    }
  }

  state.lastScanResults = scanResults;
  return { scanResults, actions };
}

export async function runPinnedRenewalCycle({
  config,
  state,
  fetchImpl = fetch,
  wdaClient = null
}) {
  const alerts = findExpiringPinnedSubs(state.subsLedger, Number(config.renewThresholdMinutes || 5));
  const outcomes = [];

  for (const item of alerts) {
    let tier1Synced = false;
    const endpoint =
      config.receiptSyncEndpoints?.[item.productId] || config.receiptSyncEndpoints?.["*"] || "";

    if (endpoint) {
      try {
        const res = await fetchImpl(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            dsid: item.dsid,
            productId: item.productId,
            originalTxId: item.originalTxId,
            expiresMs: item.expiresMs,
            autoRenewStatus: item.autoRenewStatus,
            environment: item.environment,
            storeKitVersion: item.storeKitVersion
          }),
          signal: AbortSignal.timeout(10000)
        });
        tier1Synced = res.ok;
      } catch {
        tier1Synced = false;
      }
    }

    let tier2WdaRenewed = false;
    if (config.autoRenewViaWda && wdaClient) {
      const wdaRes = await wdaClient.autoRenewSubscription(item.productId);
      tier2WdaRenewed = Boolean(wdaRes.ok);
    }

    outcomes.push({
      dsid: item.dsid,
      productId: item.productId,
      remainSec: item.remainSec,
      autoRenewStatus: item.autoRenewStatus,
      tier1Synced,
      tier2WdaRenewed,
      deepLink: item.deepLink
    });
  }

  return { alerts, outcomes };
}

export function createStationHttpServer({
  config,
  state,
  statePath = STATE_PATH,
  fetchImpl = fetch,
  wdaClient = null
}) {
  function sendJson(res, statusCode, payload) {
    const body = JSON.stringify(payload, null, 2);
    res.writeHead(statusCode, {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*"
    });
    res.end(body);
  }

  async function readJsonBody(req) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString("utf8").trim();
    return raw ? JSON.parse(raw) : {};
  }

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

      if (req.method === "GET" && url.pathname === "/api/status") {
        const wdaOnline = wdaClient ? await wdaClient.isAlive() : false;
        const expiring = findExpiringPinnedSubs(state.subsLedger, config.renewThresholdMinutes);
        return sendJson(res, 200, {
          ok: true,
          stationVersion: "1.0.0",
          wdaOnline,
          accountsCount: Object.keys(state.accounts).length,
          validAccountsCount: Object.values(state.accounts).filter((a) => a.status === "VALID").length,
          trackedLinksCount: (config.testFlights || []).length,
          expiringPinnedCount: expiring.length,
          pinnedProducts: config.pinnedProducts,
          lastUpdatedAt: state.lastUpdatedAt
        });
      }

      if (req.method === "GET" && url.pathname === "/api/ledger") {
        // Trả về sổ cái đa DSID và danh sách quét gần nhất cho App SwiftUI (không lộ session token nhạy cảm)
        const safeAccounts = Object.values(state.accounts).map((a) => ({
          ownerKey: a.ownerKey,
          accountIdMasked:
            a.accountId && a.accountId.length > 10
              ? `${a.accountId.slice(0, 6)}…${a.accountId.slice(-4)}`
              : a.accountId,
          status: a.status,
          updatedAt: a.updatedAt
        }));
        return sendJson(res, 200, {
          ok: true,
          accounts: safeAccounts,
          joined: state.joined,
          subsLedger: state.subsLedger,
          lastScanResults: state.lastScanResults,
          pinnedProducts: config.pinnedProducts
        });
      }

      if (req.method === "POST" && url.pathname === "/api/scan") {
        const result = await runScanAndAutoJoin({ config, state, fetchImpl, wdaClient });
        saveStationState(state, statePath);
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (req.method === "POST" && url.pathname === "/api/renew") {
        const result = await runPinnedRenewalCycle({ config, state, fetchImpl, wdaClient });
        saveStationState(state, statePath);
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (req.method === "POST" && url.pathname === "/api/pinned") {
        const body = await readJsonBody(req);
        if (Array.isArray(body.pinnedProducts)) {
          config.pinnedProducts = body.pinnedProducts.map(String);
          for (const products of Object.values(state.subsLedger)) {
            for (const sub of Object.values(products || {})) {
              sub.pinnedRenew =
                config.pinnedProducts.includes("*") ||
                config.pinnedProducts.includes(sub.productId);
            }
          }
          saveStationState(state, statePath);
        }
        return sendJson(res, 200, { ok: true, pinnedProducts: config.pinnedProducts });
      }

      if (req.method === "POST" && url.pathname === "/api/import-har") {
        const body = await readJsonBody(req);
        const parsed = parseHarCapture(body, config.pinnedProducts);
        mergeHarIntoState(state, parsed, config.pinnedProducts);
        saveStationState(state, statePath);
        return sendJson(res, 200, {
          ok: true,
          accountsImported: parsed.accounts.length,
          subscriptionsImported: parsed.subscriptions.length
        });
      }

      sendJson(res, 404, { ok: false, error: "Không tìm thấy đường dẫn API" });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err && err.message ? err.message : String(err) });
    }
  });
}

// ---------------------------------------------------------------------------
// Giao diện dòng lệnh (CLI)
// ---------------------------------------------------------------------------

async function main() {
  const cmd = process.argv[2] || "serve";
  const config = loadConfig();
  const state = loadStationState();
  const wdaClient = new WdaClient(config.wdaBaseUrl);

  if (cmd === "devices") {
    const dev = await listConnectedDevices();
    console.log(JSON.stringify(dev, null, 2));
    return;
  }

  if (cmd === "capture-har") {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const harFile = path.join(DATA_DIR, `capture-${Date.now()}.har`);
    console.log("[Trạm Windows] Đang thu luồng mạng qua `kxdevice instruments har` (không dùng MITM chứng chỉ)...");
    console.log("Hãy mở TestFlight hoặc ứng dụng beta trên iPhone ngay bây giờ.");
    const cap = await captureInstrumentsHar(harFile, 60, 45000);
    if (!cap.ok || !fs.existsSync(harFile)) {
      console.error("[Lỗi] Không thể thu HAR từ thiết bị:", cap.stderr);
      process.exitCode = 1;
      return;
    }
    const harRaw = fs.readFileSync(harFile, "utf8");
    const parsed = parseHarCapture(harRaw, config.pinnedProducts);
    mergeHarIntoState(state, parsed, config.pinnedProducts);
    saveStationState(state, STATE_PATH);
    console.log(
      `[Hoàn tất] Đã tách ${parsed.accounts.length} phiên TestFlight và ${parsed.subscriptions.length} gói Sandbox theo DSID.`
    );
    return;
  }

  if (cmd === "scan") {
    console.log("[Trạm Windows] Bắt đầu quét 2 bước 8 link TestFlight...");
    const { scanResults, actions } = await runScanAndAutoJoin({ config, state, wdaClient });
    saveStationState(state, STATE_PATH);
    for (const r of scanResults) {
      console.log(`- ${r.appName} (${r.id}): ${r.status}`);
    }
    if (actions.length > 0) {
      console.log("Hành động tự tham gia:", JSON.stringify(actions, null, 2));
    }
    return;
  }

  if (cmd === "renew") {
    const { alerts, outcomes } = await runPinnedRenewalCycle({ config, state, wdaClient });
    saveStationState(state, STATE_PATH);
    console.log(`[Cách C] Phát hiện ${alerts.length} gói pinnedRenew cần đồng bộ / gia hạn.`);
    if (outcomes.length > 0) console.log(JSON.stringify(outcomes, null, 2));
    return;
  }

  // Mặc định: `serve` — mở HTTP API đồng bộ App SwiftUI + chạy lịch nền định kỳ
  const server = createStationHttpServer({ config, state, wdaClient });
  server.listen(config.stationPort, config.stationHost, () => {
    console.log(
      `[Trạm Windows] Đang chạy tại http://${config.stationHost}:${config.stationPort} (WDA: ${config.wdaBaseUrl})`
    );
    console.log("Gợi ý: Mở thêm 1 cửa sổ PowerShell chạy `kxdevice test runwda` để bật tự bấm Chấp nhận & Gia hạn trên iPhone zin.");
  });

  const intervalMs = Math.max(30, Number(config.cronIntervalSec || 180)) * 1000;
  setInterval(async () => {
    try {
      await runScanAndAutoJoin({ config, state, wdaClient });
      await runPinnedRenewalCycle({ config, state, wdaClient });
      saveStationState(state, STATE_PATH);
    } catch (err) {
      console.error("[Cron lỗi]", err?.message || err);
    }
  }, intervalMs);
}

const isMainEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMainEntry) {
  main();
}
