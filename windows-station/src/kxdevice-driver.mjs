/**
 * kxdevice-driver.mjs
 * Bộ điều khiển iPhone zin không cần Jailbreak và không cần MITM chứng chỉ:
 * - `kxdevice device list --json`: Kiểm tra thiết bị USB / Wi-Fi.
 * - `kxdevice instruments har`: Ghi luồng HTTP/HTTPS trực tiếp từ Apple Instruments DTX (sau giải mã TLS).
 * - `kxdevice ax list --json`: Đọc danh sách phần tử hiển thị trên mọi ứng dụng (kể cả TestFlight & Cài đặt).
 * - WebDriverAgent (`kxdevice test runwda` tại http://127.0.0.1:8100):
 *   + Mở thẳng `itms-beta://testflight.apple.com/join/{code}` và tự bấm Chấp nhận (Accept).
 *   + Mở `itms-apps://apps.apple.com/account/subscriptions` đọc trạng thái thuê bao & tự bấm Đăng ký lại (Resubscribe).
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export async function runKxDevice(args, timeoutMs = 20000) {
  try {
    const { stdout, stderr } = await execFileAsync("kxdevice", args, {
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 20 * 1024 * 1024
    });
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (err) {
    return {
      ok: false,
      stdout: err?.stdout ? String(err.stdout).trim() : "",
      stderr: err?.stderr ? String(err.stderr).trim() : String(err?.message || err)
    };
  }
}

export async function listConnectedDevices() {
  const res = await runKxDevice(["device", "list", "--json"], 10000);
  if (!res.ok) return { ok: false, devices: [], error: res.stderr };
  try {
    const parsed = JSON.parse(res.stdout || "[]");
    const devices = Array.isArray(parsed) ? parsed : parsed?.devices || [];
    return { ok: true, devices };
  } catch {
    return { ok: true, devices: [], raw: res.stdout };
  }
}

export async function captureInstrumentsHar(outputPath, samples = 80, timeoutMs = 45000) {
  return runKxDevice(
    ["instruments", "har", "-o", outputPath, "-n", String(samples)],
    timeoutMs
  );
}

export async function readScreenElementsAx(timeoutMs = 15000) {
  const res = await runKxDevice(["ax", "list", "--json"], timeoutMs);
  if (!res.ok) return { ok: false, elements: [], error: res.stderr };
  try {
    return { ok: true, elements: JSON.parse(res.stdout || "[]") };
  } catch {
    return { ok: true, elements: [], raw: res.stdout };
  }
}

// ---------------------------------------------------------------------------
// Bộ điều khiển WebDriverAgent (chạy qua `kxdevice test runwda`)
// ---------------------------------------------------------------------------

export class WdaClient {
  constructor(baseUrl = "http://127.0.0.1:8100", fetchImpl = fetch) {
    this.baseUrl = String(baseUrl || "http://127.0.0.1:8100").replace(/\/+$/, "");
    this.fetch = fetchImpl;
  }

  async isAlive() {
    try {
      const res = await this.fetch(`${this.baseUrl}/status`, {
        signal: AbortSignal.timeout(3000)
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async ensureSession() {
    const res = await this.fetch(`${this.baseUrl}/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ capabilities: {} }),
      signal: AbortSignal.timeout(10000)
    });
    const data = await res.json();
    const sessionId = data?.sessionId || data?.value?.sessionId;
    if (!sessionId) throw new Error("Không khởi tạo được phiên WebDriverAgent (hãy chạy: kxdevice test runwda)");
    return sessionId;
  }

  async openUrl(sessionId, url) {
    const res = await this.fetch(`${this.baseUrl}/session/${sessionId}/url`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
      signal: AbortSignal.timeout(10000)
    });
    return res.ok;
  }

  async findAndTapByLabels(sessionId, labels) {
    for (const label of labels) {
      const predicate = `label == '${label}' OR name == '${label}' OR label CONTAINS '${label}'`;
      const findRes = await this.fetch(`${this.baseUrl}/session/${sessionId}/element`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ using: "predicate string", value: predicate }),
        signal: AbortSignal.timeout(6000)
      });
      if (!findRes.ok) continue;
      const found = await findRes.json();
      const elemId = found?.value?.ELEMENT || found?.value?.["element-6066-11e4-a52e-4f735466cecf"];
      if (!elemId) continue;

      const clickRes = await this.fetch(
        `${this.baseUrl}/session/${sessionId}/element/${elemId}/click`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
          signal: AbortSignal.timeout(6000)
        }
      );
      if (clickRes.ok) return { tapped: true, label };
    }
    return { tapped: false, label: null };
  }

  /**
   * Tự mở link TestFlight trên iPhone zin qua itms-beta:// và bấm Chấp nhận (Accept).
   */
  async autoJoinTestFlight(code, waitMs = 2500) {
    if (!(await this.isAlive())) {
      return { ok: false, reason: "wda_offline" };
    }
    const sessionId = await this.ensureSession();
    const url = `itms-beta://testflight.apple.com/join/${encodeURIComponent(code)}`;
    await this.openUrl(sessionId, url);
    if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));

    const tap = await this.findAndTapByLabels(sessionId, [
      "Chấp nhận",
      "Accept",
      "Bắt đầu kiểm tra",
      "Start Testing"
    ]);
    return { ok: tap.tapped, tappedLabel: tap.label, url };
  }

  /**
   * Tự mở trang quản lý thuê bao iOS và bấm Đăng ký lại / Gia hạn cho gói Sandbox hết hạn.
   */
  async autoRenewSubscription(productLabel, waitMs = 2500) {
    if (!(await this.isAlive())) {
      return { ok: false, reason: "wda_offline" };
    }
    const sessionId = await this.ensureSession();
    await this.openUrl(sessionId, "itms-apps://apps.apple.com/account/subscriptions");
    if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));

    if (productLabel) {
      await this.findAndTapByLabels(sessionId, [productLabel]);
      if (waitMs > 0) await new Promise((r) => setTimeout(r, Math.min(waitMs, 1500)));
    }

    const renewTap = await this.findAndTapByLabels(sessionId, [
      "Đăng ký lại",
      "Resubscribe",
      "Đăng ký",
      "Subscribe",
      "Tiếp tục",
      "Continue"
    ]);

    if (renewTap.tapped) {
      if (waitMs > 0) await new Promise((r) => setTimeout(r, Math.min(waitMs, 1500)));
      await this.findAndTapByLabels(sessionId, ["Xác nhận", "Confirm", "OK"]);
    }

    return { ok: renewTap.tapped, tappedLabel: renewTap.label };
  }
}
