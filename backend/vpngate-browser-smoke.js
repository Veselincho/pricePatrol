// Browser preflight for VPNGate candidates.
//
// Loads each smoke URL with the same Camoufox browser the monitor uses,
// through the local tunnel proxy (PROXY_URL env is set by the caller).
// A URL passes when the document responds with a success status — a
// WAF 403/511 throws before any content is returned. Exits 0 when at
// least one URL passes, 1 otherwise. This is a candidate filter only;
// the monitor remains the per-product judge.
import fs from "node:fs";
import { closeBrowser, loadPageHtml } from "./browser.js";

const hostsFile = process.argv[2];
const timeoutMs = Number(process.argv[3] || 25000);
if (!hostsFile) {
  console.error("usage: vpngate-browser-smoke.js <smoke-hosts-file> [timeoutMs]");
  process.exit(2);
}

const urls = fs.readFileSync(hostsFile, "utf8").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
if (!urls.length) {
  console.log(JSON.stringify({ type: "browser-smoke", result: "no-urls" }));
  process.exit(1);
}

let anyOk = false;
try {
  for (const url of urls) {
    const started = Date.now();
    try {
      const result = await loadPageHtml({ url, selectors: [], timeoutMs, route: "proxy", blockImages: true });
      const ms = Date.now() - started;
      console.log(JSON.stringify({ type: "browser-smoke", url, ok: true, code: 200, ms, bytes: result.html?.length ?? 0 }));
      anyOk = true;
    } catch (error) {
      const ms = Date.now() - started;
      console.log(JSON.stringify({
        type: "browser-smoke",
        url,
        ok: false,
        code: error?.status || error?.code || null,
        ms,
        error: String(error?.message || error).slice(0, 160),
      }));
    }
  }
} finally {
  await closeBrowser().catch(() => {});
}

process.exit(anyOk ? 0 : 1);
