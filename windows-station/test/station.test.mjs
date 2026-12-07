import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseHarCapture } from "../src/har-parser.mjs";
import { checkPublicLinkOpen } from "../src/slot-sniper.mjs";
import { WdaClient } from "../src/kxdevice-driver.mjs";
import {
  loadConfig,
  mergeHarIntoState,
  findExpiringPinnedSubs,
  runScanAndAutoJoin,
  runPinnedRenewalCycle,
  createStationHttpServer
} from "../src/station.mjs";

function makeMockJws(payloadObj) {
  const h = Buffer.from(JSON.stringify({ alg: "ES256", typ: "JWT" })).toString("base64url");
  const p = Buffer.from(JSON.stringify(payloadObj)).toString("base64url");
  const s = Buffer.from("mock-sig").toString("base64url");
  return `${h}.${p}.${s}`;
}

test("HAR parser tách phiên TestFlight và giải mã kép SK1 + JWS SK2 theo DSID (cấm adam_id)", () => {
  const now = Date.now();
  const mockHar = {
    log: {
      entries: [
        {
          request: {
            url: "https://testflight.apple.com/v3/accounts/acc-001/apps",
            headers: [
              { name: "X-Dsid", value: "100001" },
              { name: "X-Session-Id", value: "sess-a" },
              { name: "X-Session-Digest", value: "dig-a" },
              { name: "X-Request-Id", value: "req-a" }
            ]
          },
          response: { status: 200, headers: [], content: { text: "{}" } }
        },
        {
          request: {
            url: "https://sandbox.itunes.apple.com/verifyReceipt",
            headers: [{ name: "X-Dsid", value: "100001" }]
          },
          response: {
            status: 200,
            headers: [],
            content: {
              text: JSON.stringify({
                environment: "Sandbox",
                receipt: { adam_id: 777666555 },
                latest_receipt_info: [
                  {
                    product_id: "com.beta.pro.month",
                    original_transaction_id: "tx-sk1",
                    expires_date_ms: String(now + 120000)
                  }
                ],
                pending_renewal_info: [{ original_transaction_id: "tx-sk1", auto_renew_status: "1" }]
              })
            }
          }
        },
        {
          request: {
            url: "https://api.storekit-sandbox.itunes.apple.com/inApps/v1/subscriptions/tx-sk2",
            headers: []
          },
          response: {
            status: 200,
            headers: [],
            content: {
              text: JSON.stringify({
                data: [
                  {
                    lastTransactions: [
                      {
                        signedTransactionInfo: makeMockJws({
                          productId: "com.beta.vip.year",
                          originalTransactionId: "tx-sk2",
                          expiresDate: now + 30 * 60000,
                          appAccountToken: "uuid-dsid-200002",
                          environment: "Sandbox"
                        }),
                        signedRenewalInfo: makeMockJws({ autoRenewStatus: 0 })
                      }
                    ]
                  }
                ]
              })
            }
          }
        }
      ]
    }
  };

  const parsed = parseHarCapture(mockHar, ["*"]);
  assert.equal(parsed.accounts.length, 1);
  assert.equal(parsed.accounts[0].ownerKey, "100001");
  assert.equal(parsed.subscriptions.length, 2);

  const state = { accounts: {}, joined: {}, subsLedger: {}, lastScanResults: [] };
  mergeHarIntoState(state, parsed, ["*"]);

  assert.equal(state.subsLedger["777666555"], undefined);
  assert.equal(state.subsLedger["100001"]["com.beta.pro.month"].storeKitVersion, "SK1");
  assert.equal(state.subsLedger["uuid-dsid-200002"]["com.beta.vip.year"].storeKitVersion, "SK2");
  assert.equal(state.subsLedger["uuid-dsid-200002"]["com.beta.vip.year"].autoRenewStatus, "0");

  const alerts = findExpiringPinnedSubs(state.subsLedger, 5, now);
  assert.equal(alerts.length, 2);
});

test("Quét 8 link thật trực tuyến (timeout = 8s) chống báo mở giả + dự phòng WDA tự bấm Chấp nhận & Gia hạn", async () => {
  const config = loadConfig();
  assert.equal(config.testFlights.length, 8);

  // Kiểm tra thật link Google Chrome (FULL) và Facebook (OPEN)
  const chrome = await checkPublicLinkOpen({ id: "LPQmtkUs", appName: "Google Chrome" }, 8);
  const fb = await checkPublicLinkOpen({ id: "C1a3MRG4", appName: "Facebook" }, 8);
  assert.equal(chrome.status, "FULL");
  assert.equal(fb.status, "OPEN");

  // Mô phỏng WDA cục bộ cho kiểm thử tự bấm Accept & Resubscribe
  const wdaHits = [];
  const mockWdaFetch = async (url, init = {}) => {
    wdaHits.push({ url, body: init.body || "" });
    if (url.endsWith("/status")) return { ok: true, json: async () => ({ value: { ready: true } }) };
    if (url.endsWith("/session")) return { ok: true, json: async () => ({ sessionId: "sid-1" }) };
    if (url.endsWith("/url")) return { ok: true, json: async () => ({}) };
    if (url.endsWith("/element")) return { ok: true, json: async () => ({ value: { ELEMENT: "el-1" } }) };
    if (url.endsWith("/click")) return { ok: true, json: async () => ({}) };
    return { ok: false, json: async () => ({}) };
  };

  const wda = new WdaClient("http://127.0.0.1:8100", mockWdaFetch);
  const joinRes = await wda.autoJoinTestFlight("C1a3MRG4", 0);
  assert.equal(joinRes.ok, true);
  assert.equal(joinRes.tappedLabel, "Chấp nhận");

  const renewRes = await wda.autoRenewSubscription("com.beta.pro.month", 0);
  assert.equal(renewRes.ok, true);
  assert.equal(renewRes.tappedLabel, "Đăng ký lại");
});

test("HTTP API đồng bộ 2 chiều cho App SwiftUI (status, ledger, pinned, renew)", async () => {
  const config = {
    ...loadConfig(),
    testFlights: [{ id: "C1a3MRG4", appName: "Facebook" }],
    autoJoinViaWdaFallback: false,
    autoRenewViaWda: false,
    receiptSyncEndpoints: {}
  };
  const now = Date.now();
  const state = {
    accounts: {},
    joined: {},
    subsLedger: {
      "100001": {
        "com.beta.pro.month": {
          dsid: "100001",
          productId: "com.beta.pro.month",
          originalTxId: "tx-1",
          expiresMs: now + 60000,
          autoRenewStatus: "0",
          environment: "Sandbox",
          storeKitVersion: "SK2",
          pinnedRenew: true
        }
      }
    },
    lastScanResults: [],
    lastUpdatedAt: now
  };

  const tmpStatePath = path.join(os.tmpdir(), `tf-station-test-${Date.now()}.json`);
  const server = createStationHttpServer({ config, state, statePath: tmpStatePath });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();

  try {
    const statusResp = await fetch(`http://127.0.0.1:${port}/api/status`);
    const statusJson = await statusResp.json();
    assert.equal(statusJson.ok, true);
    assert.equal(statusJson.expiringPinnedCount, 1);

    const ledgerResp = await fetch(`http://127.0.0.1:${port}/api/ledger`);
    const ledgerJson = await ledgerResp.json();
    assert.equal(ledgerJson.subsLedger["100001"]["com.beta.pro.month"].storeKitVersion, "SK2");

    const renewCycle = await runPinnedRenewalCycle({ config, state });
    assert.equal(renewCycle.alerts.length, 1);

    const scanCycle = await runScanAndAutoJoin({ config, state });
    assert.equal(scanCycle.scanResults[0].status, "OPEN");
  } finally {
    server.close();
    if (fs.existsSync(tmpStatePath)) fs.unlinkSync(tmpStatePath);
  }
});
