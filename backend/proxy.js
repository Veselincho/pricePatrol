// Proxy routing for the price checker.
//
// Security invariant: credentials come ONLY from the PROXY_URL environment
// variable, which in GitHub Actions is wired to a repository secret. They
// are never read from data/prices.json, never from extension settings, and
// never logged. This module only logs route labels ("direct" / "proxy").
import { torEnabled } from "./create-browser.js";

export const PROXY_MODES = ["auto", "always", "never"];

export function normalizeProxyMode(value) {
  const mode = String(value ?? "").trim().toLowerCase();
  return PROXY_MODES.includes(mode) ? mode : "auto";
}

// Parses a PROXY_URL value into a Playwright-style proxy object.
// Returns { configured, valid, proxy }:
// - configured=false: no value set (direct routing, normal)
// - configured=true, valid=false: a value was set but is malformed
// - valid=true: proxy is { server, username?, password? }
export function parseProxyConfig(rawValue) {
  const value = String(rawValue ?? "").trim();
  if (!value) return { configured: false, valid: false, proxy: null };

  try {
    const url = new URL(value);
    const badScheme = !["http:", "https:"].includes(url.protocol);
    const badPath = !["", "/"].includes(url.pathname) || url.search || url.hash;
    if (badScheme || !url.hostname || badPath) {
      return { configured: true, valid: false, proxy: null };
    }

    const proxy = { server: `${url.protocol}//${url.host}` };
    const username = decodeURIComponent(url.username);
    const password = decodeURIComponent(url.password);
    if (username) proxy.username = username;
    if (password) proxy.password = password;
    return { configured: true, valid: true, proxy };
  } catch {
    return { configured: true, valid: false, proxy: null };
  }
}

let cachedProxyConfig = null;

export function getProxyConfig() {
  if (!cachedProxyConfig) cachedProxyConfig = parseProxyConfig(process.env.PROXY_URL);
  return cachedProxyConfig;
}

// The VPNGate setup step publishes this exact local URL as the proxy
// server; recognizing it lets snapshots label the provider correctly
// even when PROXY_PROVIDER_USED was not passed through the environment.
export const LOCAL_VPN_PROXY_SERVER = "http://10.200.0.2:3128";

// Labels which provider actually supplied the proxy route for display in
// snapshot network metadata. The workflow sets PROXY_PROVIDER_USED from
// its setup outcome ("vpngate" when the tunnel came up, else "custom"),
// so a fallback run is labeled custom, not by intent. Credentials are
// never part of the label.
export function resolveProxyProvider(route = "proxy", proxyConfig = getProxyConfig(), env = process.env) {
  if (torEnabled()) return "tor";
  if (route !== "proxy" || !proxyConfig?.valid) return null;
  const used = String(env?.PROXY_PROVIDER_USED ?? "").trim().toLowerCase();
  if (used === "vpngate" || used === "custom") return used;
  return proxyConfig.proxy?.server === LOCAL_VPN_PROXY_SERVER ? "vpngate" : "custom";
}

// Resolves the proxy object for one attempt. Tor (when enabled) always wins
// and applies to every route; otherwise only the "proxy" route is proxied.
export function resolveRouteProxy(route) {
  if (torEnabled()) return { server: "http://127.0.0.1:8118" };
  if (route !== "proxy") return undefined;
  const config = getProxyConfig();
  return config.valid ? config.proxy : undefined;
}

export function hasUsableProxy() {
  return torEnabled() || getProxyConfig().valid;
}

export function firstRouteForMode(mode) {
  return normalizeProxyMode(mode) === "always" ? "proxy" : "direct";
}

// Buckets a failure so the monitor can decide whether a different route
// could plausibly succeed. Proxy credentials never appear in messages here.
export function classifyError(error) {
  const code = String(error?.code ?? "");
  const status = Number(error?.status ?? 0);
  const message = String(error?.message ?? error ?? "").toLowerCase();

  if (code === "ANTI_BOT" || message.includes("anti-bot challenge")) return "anti-bot";
  if (/proxy|tunnel|407|err_proxy/.test(message)) return "proxy";
  if (code === "HTTP_ERROR" || (status >= 400 && status < 600) || /^http \d{3}\b/.test(message)) return "http";
  if (code === "EXTRACT" || message.includes("could not extract a price")) return "extract";
  if (/timeout|timed out|net::|econn|enotfound|socket|network|navigation|target closed|page crashed/.test(message)) {
    return "network";
  }
  return "other";
}

// Decides the route for the next attempt after a failure, or null to stop.
// - auto: direct -> proxy, only for failures a different exit IP can fix
// - always: proxy -> direct, only when the proxy itself is unreachable
// - never / tor: single attempt
export function nextRouteAfterFailure({ mode, failedRoute, errorKind, proxyUsable }) {
  if (torEnabled()) return null;
  const normalizedMode = normalizeProxyMode(mode);

  if (failedRoute === "direct" && normalizedMode === "auto" && proxyUsable) {
    return ["http", "anti-bot", "network"].includes(errorKind) ? "proxy" : null;
  }
  if (failedRoute === "proxy" && normalizedMode === "always" && errorKind === "proxy") {
    return "direct";
  }
  return null;
}
