import fs from "node:fs/promises";
import path from "node:path";
import { isIP } from "node:net";
import { createBrowser, torEnabled } from "./create-browser.js";
import { getProxyConfig, resolveProxyProvider, resolveRouteProxy } from "./proxy.js";

let browserPromise = null;
let browserInstance = null;
let launchedAt = null;
let lastError = null;

function getHeadlessMode() {
  const value = process.env.PRICEPATROL_HEADLESS;
  if (typeof value === "string" && value.trim() !== "") {
    const normalized = value.toLowerCase();
    if (normalized === "true" || normalized === "1" || normalized === "yes") return true;
    if (normalized === "false" || normalized === "0" || normalized === "no") return false;
  }

  if (process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true") {
    return true;
  }

  return false;
}



async function ensureDir(filePath) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
}

function normalizeViewport(viewport) {
  const width = Number(viewport?.width ?? 1440);
  const height = Number(viewport?.height ?? 1800);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { width: 1440, height: 1800 };
  }
  return { width, height };
}

function normalizeSelectorCandidate(selector) {
  if (!selector) return null;

  if (typeof selector === "string") {
    const value = selector.trim();
    if (!value) return null;
    if (value.startsWith("xpath=")) {
      return { type: "xpath", value: value.slice(6) };
    }
    if (value.startsWith("/")) {
      return { type: "xpath", value };
    }
    return { type: "css", value };
  }

  if (typeof selector === "object") {
    const value = String(selector.value ?? selector.selector ?? "").trim();
    if (!value) return null;
    const type = String(selector.type ?? selector.kind ?? "").toLowerCase() === "xpath" ? "xpath" : "css";
    return { type, value };
  }

  return null;
}

function selectorToLocator(selector) {
  const normalized = normalizeSelectorCandidate(selector);
  if (!normalized) return null;
  return normalized.type === "xpath" ? `xpath=${normalized.value}` : normalized.value;
}

function toStoredSelector(selector) {
  const normalized = normalizeSelectorCandidate(selector);
  if (!normalized) return null;
  return normalized.type === "xpath" ? `xpath=${normalized.value}` : normalized.value;
}

async function firstMatchingSelector(page, selectors, timeoutMs) {
  const candidates = Array.isArray(selectors) ? selectors : [selectors];
  for (const candidate of candidates) {
    const normalized = normalizeSelectorCandidate(candidate);
    if (!normalized) continue;

    const locator = selectorToLocator(normalized);
    if (!locator) continue;

    await page.waitForSelector(locator, { state: "attached", timeout: timeoutMs }).catch(() => {});
    const count = await page.locator(locator).count().catch(() => 0);
    if (count > 0) {
      return { selectorUsed: toStoredSelector(normalized), selectorType: normalized.type, locator };
    }
  }

  return null;
}

function attachLifecycle(browser) {
  browser.once("disconnected", () => {
    console.warn("Browser disconnected");
    browserInstance = null;
    launchedAt = null;
  });
}

async function launchBrowser() {
  const headless = getHeadlessMode();
  console.log(`Firefox starting (headless=${headless})`);
  const browser = await createBrowser({ headless });

  browserInstance = browser;
  launchedAt = new Date().toISOString();
  lastError = null;
  attachLifecycle(browser);
  console.log(`Firefox started at ${launchedAt}`);
  return browser;
}

export async function ensureBrowser() {
  if (browserInstance) return browserInstance;
  if (!browserPromise) {
    browserPromise = launchBrowser().catch((error) => {
      lastError = error?.message || String(error);
      console.error("Firefox failed to start:", error);
      throw error;
    }).finally(() => {
      browserPromise = null;
    });
  }
  return browserPromise;
}

export async function getBrowserHealth() {
  return {
    ready: Boolean(browserInstance),
    launching: Boolean(browserPromise),
    headless: getHeadlessMode(),
    launchedAt,
    executablePathSet: false,
    lastError,
  };
}

export async function closeBrowser() {
  const browser = browserInstance;
  browserInstance = null;
  launchedAt = null;
  if (browser) {
    await browser.close().catch(() => {});
  }
}

const networkInfoCache = new Map();

// Best-effort public classification of the probed exit IP (country, ISP,
// ASN and ip-api proxy/hosting/mobile flags). Display context only: a
// flag is not proof of anything, and failures simply omit the field.
export async function classifyExitIp(ip) {
  if (!ip) return null;
  try {
    const fields = "status,country,countryCode,isp,as,mobile,proxy,hosting,query";
    const response = await fetch(`http://ip-api.com/json/${encodeURIComponent(ip)}?fields=${fields}`, {
      signal: typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(5000) : undefined,
    });
    if (!response.ok) return null;
    const j = await response.json();
    if (j?.status !== "success") return null;
    const exit = {};
    if (typeof j.countryCode === "string" && j.countryCode) exit.countryCode = j.countryCode.slice(0, 8);
    if (typeof j.country === "string" && j.country) exit.country = j.country.slice(0, 48);
    if (typeof j.isp === "string" && j.isp) exit.isp = j.isp.slice(0, 64);
    if (typeof j.as === "string" && j.as) exit.as = j.as.slice(0, 64);
    for (const key of ["mobile", "proxy", "hosting"]) {
      if (typeof j[key] === "boolean") exit[key] = j[key];
    }
    return Object.keys(exit).length ? exit : null;
  } catch {
    return null;
  }
}

export async function getNetworkInfo({ route = "direct" } = {}) {
  const cacheKey = torEnabled() ? "tor" : route;
  if (networkInfoCache.has(cacheKey)) return networkInfoCache.get(cacheKey);

  const network = {
    route: torEnabled() ? "tor"
      : route === "proxy" && getProxyConfig().valid ? "proxy"
      : process.env.BROWSER_ENGINE === "playwright" ? "playwright-http" : "direct",
    ip: null,
    isTor: null,
    checkedAt: new Date().toISOString(),
    error: null,
  };
  const provider = network.route === "tor" ? "tor"
    : network.route === "proxy" ? resolveProxyProvider("proxy") : null;
  if (provider) network.provider = provider;

  if (network.route === "playwright-http") {
    network.error = "Browser IP does not describe the HTTP-fetch rollback path";
    networkInfoCache.set(cacheKey, network);
    return network;
  }

  let context;
  try {
    const browser = await ensureBrowser();
    const proxy = resolveRouteProxy(route);
    context = await browser.newContext({ viewport: normalizeViewport(), ...(proxy ? { proxy } : {}) });
    const page = await context.newPage();
    const response = await page.goto("https://check.torproject.org/api/ip", {
      waitUntil: "domcontentloaded",
      timeout: 15000,
    });
    if (!response?.ok()) throw new Error("IP probe returned a non-2xx response");
    const result = await response.json();
    if (!isIP(result.IP) || typeof result.IsTor !== "boolean") {
      throw new Error("IP probe returned an invalid response");
    }
    network.ip = result.IP;
    network.isTor = result.IsTor;
    const exitInfo = await classifyExitIp(result.IP).catch(() => null);
    if (exitInfo) network.exit = exitInfo;
    if (network.route === "tor" && !network.isTor) {
      network.error = "Tor proxy configured, but the IP probe did not confirm a Tor exit";
    }
  } catch {
    network.error = "Could not verify browser exit IP";
  } finally {
    if (context) await context.close().catch(() => {});
  }
  console.log("Browser network probe:", JSON.stringify(network));
  networkInfoCache.set(cacheKey, network);
  return network;
}

async function maybeAcceptConsent(page) {
  const candidate = page.locator("button, [role='button'], a").filter({ hasText: /Приемам|Съгласен|Accept/i }).first();
  if (await candidate.count().catch(() => 0)) {
    await candidate.click({ timeout: 1500 }).catch(() => {});
    await page.waitForTimeout(250).catch(() => {});
    return true;
  }
  return false;
}

export async function loadPageHtml({
  url,
  selectors = [],
  timeoutMs = 60000,
  route = "direct",
  blockImages = false,
  keepPageForScreenshot = false,
}) {
  const browser = await ensureBrowser();
  const proxy = resolveRouteProxy(route);
  const context = await browser.newContext({ viewport: normalizeViewport(), ...(proxy ? { proxy } : {}) });
  let pageSession = null;
  try {
    const page = await context.newPage();
    if (blockImages) {
      // Extraction-only profile: the price is read from the DOM, so image,
      // font and media downloads are pure proxy cost. HTML/CSS/JS still
      // load normally. Screenshot loads never use this profile.
      await page.route("**/*", async (requestRoute) => {
        const type = requestRoute.request().resourceType();
        if (["image", "font", "media"].includes(type)) {
          await requestRoute.abort().catch(() => {});
        } else {
          await requestRoute.continue().catch(() => {});
        }
      });
    }
    // Extraction waits for "commit", not "domcontentloaded": slow
    // deferred subresources on sluggish tunnels can delay the latter
    // long past the point where the price element is already in the
    // DOM. The selector wait below is the real readiness gate.
    const response = await page.goto(url, { waitUntil: "commit", timeout: timeoutMs });
    if (!response || !response.ok()) {
      const error = new Error(`HTTP ${response?.status() ?? "no response"} when loading ${url}`);
      error.code = "HTTP_ERROR";
      error.status = response?.status() ?? 0;
      throw error;
    }

    const selectorTimeout = Math.min(timeoutMs, 15000);
    const selectorCandidates = Array.isArray(selectors) ? selectors : [selectors];
    let selectorMatch = await firstMatchingSelector(page, selectorCandidates, selectorTimeout);

    const consentClicked = await maybeAcceptConsent(page);
    // A reload only helps when a consent click may have unblocked the
    // page (or in the full-fidelity profile, kept as the legacy retry).
    // In the blocked-images profile the monitor falls back to a full
    // load if extraction fails, so a second blocked load is wasted
    // traffic.
    if (!selectorMatch && selectorCandidates.length && (consentClicked || !blockImages)) {
      await page.reload({ waitUntil: "commit", timeout: timeoutMs }).catch(() => {});
      await maybeAcceptConsent(page);
      selectorMatch = await firstMatchingSelector(page, selectorCandidates, selectorTimeout);
    }

    const html = await page.content();
    const finalUrl = page.url();
    const pageTitle = await page.title().catch(() => "");
    const bodyText = await page.evaluate(() => document.body?.innerText?.slice(0, 500) || "").catch(() => "");
    let selectedText = "";
    let selectorUsed = null;
    for (const candidate of selectorCandidates) {
      const normalized = normalizeSelectorCandidate(candidate);
      if (!normalized) continue;
      const locator = selectorToLocator(normalized);
      if (!locator) continue;
      const count = await page.locator(locator).count().catch(() => 0);
      if (!count) continue;
      const text = await page.locator(locator).first().textContent().catch(() => "");
      const trimmed = String(text ?? "").replace(/\s+/g, " ").trim();
      if (trimmed) {
        selectedText = trimmed;
        selectorUsed = toStoredSelector(normalized);
        break;
      }
      if (!selectorUsed) {
        selectorUsed = normalized.value;
      }
    }

    const result = {
      html,
      finalUrl,
      pageTitle,
      bodyText,
      selectorMatched: Boolean(selectorUsed),
      selectedText,
      selectorUsed,
      pageSession: null,
    };
    if (keepPageForScreenshot) {
      // Ownership of the open page/context transfers to the caller, which
      // must close it (see close() on the session). This lets the monitor
      // capture the screenshot from the already-loaded page instead of
      // paying for a second full load in a fresh context.
      pageSession = {
        page,
        context,
        close: async () => { await context.close().catch(() => {}); },
      };
      result.pageSession = pageSession;
    }
    return result;
  } finally {
    if (!pageSession) await context.close().catch(() => {});
  }
}

export async function captureScreenshot({
  url,
  screenshotPath,
  selector = null,
  timeoutMs = 60000,
  viewport = { width: 1440, height: 1800 },
  route = "direct",
}) {
  await ensureDir(screenshotPath);
  const browser = await ensureBrowser();
  const proxy = resolveRouteProxy(route);
  const context = await browser.newContext({ viewport: normalizeViewport(viewport), ...(proxy ? { proxy } : {}) });
  const page = await context.newPage();

  try {
    console.log(`Firefox screenshot: ${url}`);
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
    return await screenshotLoadedPage(page, { screenshotPath, selector, timeoutMs });
  } finally {
    await page.close().catch(() => {});
    await context.close().catch(() => {});
  }
}

async function screenshotLoadedPage(page, { screenshotPath, selector = null, timeoutMs = 60000 }) {
  await page.waitForLoadState("networkidle", { timeout: Math.min(timeoutMs, 15000) }).catch(() => {});
  await maybeAcceptConsent(page);

  const selectorCandidates = Array.isArray(selector) ? selector : [selector];
  for (const candidate of selectorCandidates) {
    const locator = selectorToLocator(candidate);
    if (!locator) continue;
    const visible = await page.locator(locator).first().waitFor({ state: "visible", timeout: Math.min(timeoutMs, 15000) }).then(() => true).catch(() => false);
    if (visible) break;
  }

  await page.screenshot({ path: screenshotPath, fullPage: true });
  return screenshotPath;
}

// Captures a screenshot from a page already loaded by loadPageHtml (its
// session stays owned by the caller, who closes it). Reuses the warm
// page/context instead of paying for a second full load.
export async function captureScreenshotFromPage({ page, screenshotPath, selector = null, timeoutMs = 60000 }) {
  await ensureDir(screenshotPath);
  return screenshotLoadedPage(page, { screenshotPath, selector, timeoutMs });
}
