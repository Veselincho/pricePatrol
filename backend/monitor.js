import crypto from "node:crypto";
import * as cheerio from "cheerio";
import * as storage from "./storage.js";
import { captureScreenshot, captureScreenshotFromPage, getNetworkInfo, loadPageHtml } from "./browser.js";
import { buildPriceKey, normalizePriceText, toAmountObject, toIsoFileStamp } from "./price.js";
import {
  classifyError,
  firstRouteForMode,
  getProxyConfig,
  hasUsableProxy,
  nextRouteAfterFailure,
  normalizeProxyMode,
} from "./proxy.js";

function safeCheerioFind($, selector) {
  try {
    return $(selector);
  } catch (error) {
    console.warn(JSON.stringify({ type: "invalid-selector-skipped", selector, error: error?.message || String(error) }));
    return null;
  }
}

export function hasAnyMatch($, selector) {
  return Boolean(safeCheerioFind($, selector)?.length);
}

export function pickFirstText($, selectors) {
  for (const selector of selectors) {
    if (!selector) continue;
    const found = safeCheerioFind($, selector);
    const el = found?.first();
    if (!el?.length) continue;
    const text = normalizePriceText(el.text());
    if (text) return { text, selectorUsed: selector };

    const content = normalizePriceText(el.attr("content"));
    if (content) return { text: content, selectorUsed: selector };
  }
  return null;
}

function isXPathSelector(selector) {
  return typeof selector === "string" && selector.startsWith("xpath=");
}

function extractPriceFromHtml(html, target) {
  const $ = cheerio.load(html);
  const title = normalizePriceText($("title").text());
  const selectors = [
    target.selector,
    ...(Array.isArray(target.fallbackSelectors) ? target.fallbackSelectors : []),
    "meta[property='product:price:amount']",
    "meta[property='og:price:amount']",
    "meta[itemprop='price']",
    "[data-price]",
  ].filter(Boolean).filter((selector) => !isXPathSelector(selector));

  let result = pickFirstText($, selectors);
  if (!result) {
    const fallbackMeta = $("meta[property='product:price:amount'], meta[property='og:price:amount'], meta[itemprop='price']").first();
    const content = normalizePriceText(fallbackMeta.attr("content") || fallbackMeta.attr("value") || fallbackMeta.text());
    if (content) {
      result = { text: content, selectorUsed: fallbackMeta.get(0) ? fallbackMeta.get(0).tagName : "meta" };
    }
  }

  return {
    pageTitle: title,
    priceText: result?.text ?? null,
    selectorUsed: result?.selectorUsed ?? (isXPathSelector(target.selector) ? null : target.selector ?? null),
  };
}

function selectorCandidatesForTarget(target) {
  return [
    target.selector,
    ...(Array.isArray(target.fallbackSelectors) ? target.fallbackSelectors : []),
  ].filter(Boolean);
}

async function fetchTargetSnapshot(target, route = "direct", { blockImages = false, keepPageForScreenshot = false } = {}) {
  let html;
  let finalUrl;
  let pageTitle = "";
  let bodyText = "";
  let selectorMatched = false;
  let selectorResult = null;
  let pageSession = null;
  const selectorCandidates = selectorCandidatesForTarget(target);
  const shouldUseBrowserForSelector = isXPathSelector(target.selector);

  if (shouldUseBrowserForSelector || process.env.BROWSER_ENGINE !== "playwright") {
    selectorResult = await loadPageHtml({
      url: target.productUrl,
      selectors: selectorCandidates,
      route,
      blockImages,
      keepPageForScreenshot,
    });
    pageSession = selectorResult?.pageSession ?? null;
    ({ html, finalUrl, pageTitle = "", bodyText = "", selectorMatched = false } = selectorResult);
  } else {
    // The plain-fetch rollback path cannot use the browser proxy; route
    // labels still describe the intended attempt. Proxy routing is
    // guaranteed on the Camoufox path (the workflow default).
    if (route === "proxy") {
      console.warn(JSON.stringify({ type: "proxy-route-ignored-by-playwright-fetch", targetId: target.id }));
    }
    const response = await fetch(target.productUrl, {
      headers: {
        "user-agent": "pricePatrol/1.0",
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
    });

    if (!response.ok) {
      const error = new Error(`HTTP ${response.status} when loading ${target.productUrl}`);
      error.code = "HTTP_ERROR";
      error.status = response.status;
      throw error;
    }

    finalUrl = response.url || target.productUrl;
    html = await response.text();
  }

  const $ = cheerio.load(html);
  pageTitle = pageTitle || normalizePriceText($("title").text());
  bodyText = bodyText || normalizePriceText($("body").text()).slice(0, 500);
  selectorMatched = selectorMatched || Boolean(target.selector && !isXPathSelector(target.selector) && hasAnyMatch($, target.selector));
  const heading = normalizePriceText($("title, h1").text());
  if (/just a moment|access denied|attention required|verify (?:that )?you are human|security check|robot check|captcha|достъпът е отказан/i.test(heading)
    || $("#challenge-running, #cf-challenge-running, #challenge-form, form[action*='/cdn-cgi/challenge-platform/']").length
    || /verify (?:that )?you are (?:a )?human|checking your browser|unusual traffic from your computer network/i.test($("body").clone().find("script, style").remove().end().text())) {
    const error = new Error(`Anti-bot challenge when loading ${target.productUrl}`);
    error.code = "ANTI_BOT";
    if (pageSession) await pageSession.close().catch(() => {});
    throw error;
  }

  const extracted = extractPriceFromHtml(html, target);
  let priceText = extracted.priceText;
  let selectorUsed = extracted.selectorUsed;

  if (!priceText && selectorResult?.selectedText) {
    const matchedText = normalizePriceText(selectorResult.selectedText);
    if (matchedText) {
      priceText = matchedText;
      selectorUsed = selectorResult.selectorUsed ?? selectorUsed;
    }
  }

  if (!priceText) {
    console.warn(JSON.stringify({
      type: "price-extract-failed",
      url: finalUrl || target.productUrl,
      pageTitle: pageTitle || extracted.pageTitle || "",
      bodyText: bodyText || "",
      selectorMatched: selectorMatched,
    }));
  }

  const hostname = new URL(finalUrl).hostname;
  const priceKey = priceText ? buildPriceKey(priceText, target.currency) : null;
  const price = priceText ? toAmountObject(priceText, target.currency) : null;

  return {
    finalUrl,
    hostname,
    pageTitle: extracted.pageTitle || pageTitle,
    priceText,
    priceKey,
    price,
    selectorUsed,
    pageSession,
  };
}

function createScreenshotName(targetId, capturedAt) {
  // Short, informative filename to avoid overly long UUID names while preventing collisions.
  // Format: <targetShort>-YYYYMMDD_HHMMSS.png e.g. 9f8b7c6a-20261029_032138.png
  const d = new Date(capturedAt);
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getUTCFullYear()}${pad(d.getUTCMonth()+1)}${pad(d.getUTCDate())}_${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
  const shortId = String(targetId || '').slice(0, 8);
  return `${shortId}-${stamp}.png`;
}

async function writeChangeScreenshot(target, capturedAt, selector, route = "direct") {
  const fileName = createScreenshotName(target.id, capturedAt);
  const screenshotPath = `${storage.screenshotsDir}/${fileName}`;
  await captureScreenshot({
    url: target.productUrl,
    screenshotPath,
    selector,
    route,
  });
  return fileName;
}

async function writeScreenshotFromPage(pageSession, target, capturedAt, selector) {
  const fileName = createScreenshotName(target.id, capturedAt);
  const screenshotPath = `${storage.screenshotsDir}/${fileName}`;
  await captureScreenshotFromPage({
    page: pageSession.page,
    screenshotPath,
    selector,
  });
  return fileName;
}

async function processTarget(target, route = "direct") {
  const checkedAt = new Date().toISOString();
  const hasReference = Boolean(target.lastKnownPriceKey || target.lastKnownPriceText);
  const isBaselineRequested = target.baselineRequested === true;
  let pageSession = null;
  try {
    // Load profiles: when no screenshot is expected (product has a
    // reference price and did not opt into screenshot-on-every-check),
    // extraction runs with image/font/media downloads blocked — the
    // price is read from the DOM and those bytes are pure proxy cost.
    // When a screenshot is expected, load at full fidelity and keep the
    // page alive so the screenshot reuses it instead of a second load.
    let expectScreenshot = target.screenshotOnEveryCheck === true || isBaselineRequested || !hasReference;
    let blockedProfile = !expectScreenshot;
    let current = await fetchTargetSnapshot(target, route, {
      blockImages: blockedProfile,
      keepPageForScreenshot: expectScreenshot,
    });
    pageSession = current.pageSession ?? null;

    if ((!current.priceText || !current.price) && blockedProfile) {
      // Blocked resources may hide the price (e.g. price rendered as an
      // image or lazy-loaded media). Retry once at full fidelity before
      // failing; the wasted blocked load is the cheaper profile.
      if (pageSession) await pageSession.close().catch(() => {});
      pageSession = null;
      blockedProfile = false;
      expectScreenshot = true;
      current = await fetchTargetSnapshot(target, route, {
        blockImages: false,
        keepPageForScreenshot: true,
      });
      pageSession = current.pageSession ?? null;
    }

    if (!current.priceText || !current.price) {
      const error = new Error(`Could not extract a price from ${target.productUrl}`);
      error.code = "EXTRACT";
      throw error;
    }

    const isFirstSnapshot = isBaselineRequested || !hasReference;
    const isChanged = hasReference && current.priceKey && current.priceKey !== target.lastKnownPriceKey;
    // Screenshot only when needed: first baseline or a price change, unless
    // this product opted into a screenshot on every check.
    const shouldCapture = isFirstSnapshot || isChanged || target.screenshotOnEveryCheck === true;
    const status = isFirstSnapshot ? "baseline" : isChanged ? "changed" : "unchanged";
    console.log(JSON.stringify({
      type: "load-profile",
      targetId: target.id,
      route,
      blockImages: blockedProfile,
      reusedPageForScreenshot: Boolean(pageSession && shouldCapture),
      status,
    }));

    let snapshot = null;
    let screenshotUrl = null;
    if (shouldCapture) {
      const screenshotName = pageSession
        ? await writeScreenshotFromPage(pageSession, target, checkedAt, selectorCandidatesForTarget(target))
        : await writeChangeScreenshot(target, checkedAt, selectorCandidatesForTarget(target), route);
      screenshotUrl = `/data/screenshots/${screenshotName}`;
    }

    const network = await getNetworkInfo({ route }).catch(() => null);

    // Always insert a snapshot row so the dashboard can plot every check.
    snapshot = await storage.insertSnapshot({
      id: crypto.randomUUID(),
      watchTargetId: target.id,
      productUrl: target.productUrl,
      hostname: current.hostname,
      pageTitle: current.pageTitle,
      productName: target.productName,
      selector: target.selector,
      priceText: current.priceText,
      selectedText: current.priceText,
      currency: target.currency ?? current.price?.currency ?? null,
      price: current.price,
      capturedAt: checkedAt,
      viewport: null,
      screenshotUrl,
      status,
      errorMessage: null,
      changeType: status,
      priceKey: current.priceKey,
      network,
    });

    // Keep lastChangedAt only when there is an actual change or baseline.
    const lastChangedAtValue = (isFirstSnapshot || isChanged) ? checkedAt : target.lastChangedAt ?? null;

    await storage.updateWatchTarget(target.id, {
      hostname: current.hostname,
      pageTitle: current.pageTitle,
      lastKnownPriceText: current.priceText,
      lastKnownPriceKey: current.priceKey,
      lastKnownPriceAmount: current.price?.amount ?? null,
      lastKnownCurrency: current.price?.currency ?? target.currency ?? null,
      lastKnownScreenshotUrl: screenshotUrl ?? target.lastKnownScreenshotUrl ?? null,
      lastCheckedAt: checkedAt,
      lastChangedAt: lastChangedAtValue,
      lastStatus: status,
      active: target.active !== false,
      baselineRequested: isBaselineRequested ? false : target.baselineRequested ?? false,
    });

    return {
      status,
      targetId: target.id,
      changed: isChanged,
      snapshot,
      error: null,
    };
  } finally {
    if (pageSession) await pageSession.close().catch(() => {});
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runMonitorOnce() {
  const targets = await storage.listWatchTargets();
  const activeTargets = targets.filter((target) => target.active !== false);
  const proxyUsable = hasUsableProxy();

  if (!proxyUsable && getProxyConfig().configured) {
    // A malformed secret must not take the whole run down: log the fact
    // (never the value) and continue with direct attempts.
    console.warn(JSON.stringify({ type: "proxy-config-invalid", note: "PROXY_URL is set but malformed; using direct routing" }));
  }

  const results = [];
  for (const target of activeTargets) {
    const proxyMode = normalizeProxyMode(target.proxyMode);
    let route = firstRouteForMode(proxyMode);
    if (route === "proxy" && !proxyUsable) {
      console.warn(JSON.stringify({ type: "proxy-not-configured", targetId: target.id, proxyMode }));
      route = "direct";
    }

    for (;;) {
      try {
        results.push(await processTarget(target, route));
        break;
      } catch (error) {
        const errorKind = classifyError(error);
        const nextRoute = nextRouteAfterFailure({
          mode: proxyMode,
          failedRoute: route,
          errorKind,
          proxyUsable,
        });
        if (!nextRoute) {
          const checkedAt = new Date().toISOString();
          const message = error?.message || String(error);
          const network = await getNetworkInfo({ route }).catch(() => null);
          results.push(await storage.insertSnapshot({
            id: crypto.randomUUID(),
            watchTargetId: target.id,
            productUrl: target.productUrl,
            hostname: target.hostname,
            pageTitle: target.pageTitle,
            productName: target.productName,
            selector: target.selector,
            priceText: null,
            selectedText: null,
            currency: target.currency ?? null,
            price: null,
            capturedAt: checkedAt,
            viewport: null,
            screenshotUrl: null,
            status: "error",
            errorMessage: message,
            changeType: "error",
            priceKey: null,
            network,
          }));

          await storage.updateWatchTarget(target.id, {
            lastCheckedAt: checkedAt,
            lastStatus: "error",
          });
          break;
        }

        console.warn(JSON.stringify({
          type: "route-retry",
          targetId: target.id,
          proxyMode,
          fromRoute: route,
          toRoute: nextRoute,
          errorKind,
        }));
        route = nextRoute;
        await sleep(2000);
      }
    }
  }

  return results;
}
