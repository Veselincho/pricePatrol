import { buildRawScreenshotUrl, deleteWatchTargetById, dispatchWorkflow, getProductDetailByUrl, getSettings, listLatestCheckRuns, setScreenshotOnEveryCheck, setWatchTargetProxyMode, setWatchTargetSelector } from "./github.js";

const titleEl = document.getElementById("title");
const subtitleEl = document.getElementById("subtitle");
const errorEl = document.getElementById("error");
const statsEl = document.getElementById("stats");
const linksEl = document.getElementById("links");
const networkLogEl = document.getElementById("network-log");
const screenshotToggleEl = document.getElementById("screenshot-toggle");
const screenshotStateEl = document.getElementById("screenshot-state");
const proxyModeEl = document.getElementById("proxy-mode");
const proxyStateEl = document.getElementById("proxy-state");
const runCheckEl = document.getElementById("run-check");
const deleteProductEl = document.getElementById("delete-product");
const productActionStatusEl = document.getElementById("product-action-status");
const selectorCurrentEl = document.getElementById("selector-current");
const selectorPreviousWrapEl = document.getElementById("selector-previous-wrap");
const selectorPreviousEl = document.getElementById("selector-previous");
const selectorInputEl = document.getElementById("selector-input");
const selectorSaveEl = document.getElementById("selector-save");
const selectorRestoreEl = document.getElementById("selector-restore");
const selectorStatusEl = document.getElementById("selector-status");
const timelineWrapEl = document.getElementById("timeline-wrap");
const timelineLoadingEl = document.getElementById("timeline-loading");
const timelineChartHostEl = document.getElementById("timeline-chart-host");
const timelineListEl = document.getElementById("timeline-list");
const timelineTooltipEl = document.getElementById("timeline-tooltip");
const timelineLegendEl = document.getElementById("timeline-legend");

const modalBackdropEl = document.getElementById("screenshot-modal");
const modalDialogEl = modalBackdropEl.querySelector(".modal");
const modalCloseEl = document.getElementById("modal-close");
const modalTitleEl = document.getElementById("modal-title");
const modalDescEl = document.getElementById("modal-desc");
const modalPreviewEl = document.getElementById("modal-preview");
const modalPriceEl = document.getElementById("modal-price");
const modalMetaEl = document.getElementById("modal-meta");
const modalHistoryEl = document.getElementById("modal-history");
const modalNoticeEl = document.getElementById("modal-notice");
const modalPrevEl = document.getElementById("modal-prev");
const modalNextEl = document.getElementById("modal-next");
const modalOpenScreenshotEl = document.getElementById("modal-open-screenshot");

const DATE_TIME_FORMAT = new Intl.DateTimeFormat("bg-BG", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

let currentProduct = null;
let currentSettings = null;
let records = [];
const TIMELINE_VISIBLE_LIMIT = 50;
let timelineShowAll = false;
let currentModalIndex = -1;
let checkPollTimer = null;
let lastFocusBeforeModal = null;
let modalKeydownHandler = null;

function parseProductUrl() {
  const params = new URLSearchParams(location.search);
  return params.get("product");
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatDateTime(value) {
  try {
    return DATE_TIME_FORMAT.format(new Date(value));
  } catch {
    return String(value ?? "");
  }
}

function formatPriceValue(amount, currency) {
  if (amount === null || amount === undefined || Number.isNaN(amount)) return "—";
  return currency ? `${amount} ${currency}` : String(amount);
}

function formatDelta(deltaAmount, deltaPercent) {
  if (!Number.isFinite(deltaAmount) || deltaPercent === null || deltaPercent === undefined) return "—";
  const sign = deltaAmount > 0 ? "+" : deltaAmount < 0 ? "−" : "";
  const absAmount = Math.abs(deltaAmount);
  const absPercent = Math.abs(deltaPercent).toFixed(1);
  return `${sign}${absAmount.toFixed(2)} (${sign}${absPercent}%)`;
}

function getNumericAmount(snapshot) {
  const amount = snapshot?.price?.amount;
  return Number.isFinite(amount) ? amount : null;
}

function getSnapshotKind(record) {
  if (record.status === "error") return "error";
  if (record.index === 0 || record.status === "baseline") return "baseline";
  if (record.deltaAmount > 0) return "increase";
  if (record.deltaAmount < 0) return "decrease";
  return "unchanged";
}

function getSnapshotIcon(kind) {
  switch (kind) {
    case "baseline":
      return `
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"></circle>
          <path d="M12 7v10M7 12h10" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path>
        </svg>`;
    case "increase":
      return `
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"></circle>
          <path d="M12 17V7M8.5 10.5 12 7l3.5 3.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path>
        </svg>`;
    case "decrease":
      return `
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"></circle>
          <path d="M12 7v10M8.5 13.5 12 17l3.5-3.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path>
        </svg>`;
    case "error":
      return `
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"></circle>
          <path d="M8 8l8 8M16 8l-8 8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"></path>
        </svg>`;
    case "unchanged":
    default:
      return `
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"></circle>
          <path d="M7.5 12h9" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path>
        </svg>`;
  }
}

function getMarkerShapePath(kind, x, y, size) {
  const half = size / 2;
  switch (kind) {
    case "baseline":
      return `M ${x - half} ${y} H ${x + half} M ${x} ${y - half} V ${y + half}`;
    case "increase":
      return `M ${x} ${y - half} L ${x + half} ${y + half} H ${x - half} Z`;
    case "decrease":
      return `M ${x} ${y + half} L ${x + half} ${y - half} H ${x - half} Z`;
    case "error":
      return `M ${x - half} ${y - half} L ${x + half} ${y + half} M ${x + half} ${y - half} L ${x - half} ${y + half}`;
    case "unchanged":
    default:
      return `M ${x} ${y - half} L ${x + half} ${y} L ${x} ${y + half} L ${x - half} ${y} Z`;
  }
}

function normalizeRecords(snapshots) {
  const sorted = snapshots.slice().sort((a, b) => new Date(a.capturedAt) - new Date(b.capturedAt));
  const result = [];
  let previousNumeric = null;

  for (const [index, snapshot] of sorted.entries()) {
    const amount = getNumericAmount(snapshot);
    const deltaAmount = amount !== null && previousNumeric !== null ? amount - previousNumeric.amount : null;
    const deltaPercent = deltaAmount !== null && previousNumeric && previousNumeric.amount !== 0
      ? (deltaAmount / previousNumeric.amount) * 100
      : null;
    const kind = snapshot.status === "error"
      ? "error"
      : index === 0 || snapshot.status === "baseline"
        ? "baseline"
        : amount !== null && previousNumeric && deltaAmount < 0
          ? "decrease"
          : amount !== null && previousNumeric && deltaAmount > 0
            ? "increase"
            : "unchanged";

    const hasScreenshot = Boolean(snapshot.screenshotUrl);
    const screenshotUrl = hasScreenshot ? buildRawScreenshotUrl(snapshot.screenshotUrl, currentSettings) : null;
    const inactiveReason = snapshot.status === "error"
      ? snapshot.errorMessage || "The capture failed before a screenshot was generated."
      : !hasScreenshot
        ? "No screenshot is available for this reference."
        : null;

    const record = {
      ...snapshot,
      index,
      kind,
      amount,
      deltaAmount,
      deltaPercent,
      isFirstReference: amount !== null && previousNumeric === null,
      hasScreenshot,
      screenshotUrl,
      inactiveReason,
      prevRecordIndex: previousNumeric ? previousNumeric.index : null,
    };

    result.push(record);

    if (amount !== null) {
      previousNumeric = { amount, index };
    }
  }

  return result;
}

function setError(message) {
  errorEl.textContent = message;
  errorEl.classList.remove("hidden");
}

function clearError() {
  errorEl.textContent = "";
  errorEl.classList.add("hidden");
}

function renderStats(target, rows) {
  const latest = rows[rows.length - 1] || null;
  const first = rows[0] || null;
  const currentAmount = target.lastKnownPriceAmount ?? latest?.amount ?? null;
  const currentCurrency = target.lastKnownCurrency ?? latest?.price?.currency ?? target.currency ?? latest?.currency ?? "";
  const lastReference = latest?.capturedAt || target.lastChangedAt || target.updatedAt;

  const numericRows = rows.filter((row) => Number.isFinite(row.amount));
  const firstNumeric = numericRows[0] || null;
  const latestNumeric = numericRows[numericRows.length - 1] || null;
  let lowest = null;
  let highest = null;
  for (const row of numericRows) {
    if (lowest === null || row.amount < lowest) lowest = row.amount;
    if (highest === null || row.amount > highest) highest = row.amount;
  }
  const overallDelta = firstNumeric && latestNumeric ? latestNumeric.amount - firstNumeric.amount : null;
  const overallPercent = overallDelta !== null && firstNumeric.amount !== 0
    ? (overallDelta / firstNumeric.amount) * 100
    : null;
  const changeClass = !overallDelta ? "" : overallDelta < 0 ? "value-down" : "value-up";
  const lastStatusRaw = latest?.kind || target.lastStatus || null;
  const lastStatus = lastStatusRaw
    ? `${lastStatusRaw.charAt(0).toUpperCase()}${lastStatusRaw.slice(1)}`
    : "—";

  statsEl.innerHTML = [
    { label: "Current price", value: formatPriceValue(currentAmount, currentCurrency) },
    { label: "Change", value: formatDelta(overallDelta, overallPercent), className: changeClass },
    { label: "Lowest", value: formatPriceValue(lowest, currentCurrency) },
    { label: "Highest", value: formatPriceValue(highest, currentCurrency) },
    { label: "Tracked since", value: first ? formatDateTime(first.capturedAt) : "—" },
    { label: "Last reference", value: lastReference ? formatDateTime(lastReference) : "—" },
    { label: "Snapshots", value: String(rows.length) },
    { label: "Last status", value: lastStatus },
  ].map((stat) => `
    <div class="stat">
      <span class="label">${escapeHtml(stat.label)}</span>
      <strong${stat.className ? ` class="${escapeHtml(stat.className)}"` : ""}>${escapeHtml(stat.value)}</strong>
    </div>
  `).join("");
}

function renderLinks(target, settings) {
  const repoLink = settings.githubRepo ? `https://github.com/${settings.githubRepo}` : "";
  const screenshotLink = target.lastKnownScreenshotUrl ? buildRawScreenshotUrl(target.lastKnownScreenshotUrl, settings) : null;

  linksEl.innerHTML = `
    <a href="${escapeHtml(target.productUrl)}" target="_blank" rel="noreferrer">Open product page</a>
    ${repoLink ? `<a href="${escapeHtml(repoLink)}" target="_blank" rel="noreferrer">Open repository</a>` : ""}
    ${screenshotLink ? `<a href="${escapeHtml(screenshotLink)}" target="_blank" rel="noreferrer">Open latest screenshot</a>` : ""}
    <a href="popup.html" rel="noreferrer">Back to popup</a>
  `;
}

function renderScreenshotToggle(target) {
  if (!screenshotToggleEl || !screenshotStateEl) return;
  const enabled = target?.screenshotOnEveryCheck === true;
  screenshotToggleEl.setAttribute("aria-pressed", String(enabled));
  screenshotToggleEl.textContent = enabled ? "On" : "Off";
  screenshotToggleEl.title = enabled
    ? "Screenshot on every check is ON — click to turn off"
    : "Screenshot on every check is OFF — click to turn on";
  screenshotStateEl.textContent = enabled
    ? "A screenshot is captured on every check, even if the price is unchanged (uses more storage)."
    : "Screenshots only on first baseline or price change.";
}

function normalizeProxyMode(value) {
  const mode = String(value ?? "").trim().toLowerCase();
  return ["auto", "always", "never"].includes(mode) ? mode : "auto";
}

function renderProxyMode(target) {
  if (!proxyModeEl || !proxyStateEl) return;
  const mode = normalizeProxyMode(target?.proxyMode);
  proxyModeEl.value = mode;
  proxyStateEl.textContent = {
    auto: "Direct first; the configured proxy (repo secret provider, or VPNGate tunnel if enabled there) is used only if direct is blocked or unreachable.",
    always: "Every check uses the configured proxy first (secret provider or VPNGate), falling back to direct only if the proxy itself is unreachable.",
    never: "Proxy is never used for this product, even if one is configured for the repository.",
  }[mode];
}

function parseSelectorInput(raw) {
  let text = String(raw ?? "").trim();
  if (text.endsWith(";")) text = text.slice(0, -1).trimEnd();
  if (text.startsWith("await ")) text = text.slice(6).trimStart();
  if (!text) throw new Error("Paste a selector first.");
  if (text.startsWith("page.locator(")) {
    let index = "page.locator(".length;
    while (index < text.length && /\s/.test(text[index])) index += 1;
    const quote = text[index];
    if (quote !== "'" && quote !== '"') {
      throw new Error("Paste a plain page.locator('...') with a quoted CSS or XPath selector.");
    }
    let value = "";
    let closed = false;
    for (let i = index + 1; i < text.length; i += 1) {
      const char = text[i];
      if (char === "\\" && i + 1 < text.length) {
        value += text[i + 1];
        i += 1;
      } else if (char === quote) {
        closed = true;
        break;
      } else {
        value += char;
      }
    }
    if (!closed || !value.trim()) {
      throw new Error("Paste a plain page.locator('...') with a quoted CSS or XPath selector.");
    }
    text = value.trim();
  }
  if (!text) throw new Error("Paste a selector first.");
  if (text.startsWith("xpath=")) return text;
  if (text.startsWith("/")) return `xpath=${text}`;
  return text;
}

// Syntax-only check (this page has no DOM of the product site): reject
// selectors no engine could parse before they are saved and poison a check.
function validateSelectorSyntax(selector) {
  const text = String(selector ?? "").trim();
  if (!text) throw new Error("Paste a selector first.");
  const isXpath = text.startsWith("xpath=");
  const raw = isXpath ? text.slice("xpath=".length) : text;
  if (!raw) throw new Error("Paste a selector first.");
  try {
    if (isXpath) {
      document.evaluate(raw, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
    } else {
      document.querySelectorAll(raw);
    }
  } catch (error) {
    throw new Error(`Invalid selector syntax: ${error?.message || String(error)}`);
  }
  return text;
}

function setSelectorStatus(message, kind = "") {
  if (!selectorStatusEl) return;
  selectorStatusEl.textContent = message || "";
  selectorStatusEl.dataset.kind = kind;
}

function renderSelectorSetting(target) {
  if (!selectorCurrentEl) return;
  selectorCurrentEl.textContent = target?.selector || "— (falling back to page meta tags)";
  const backup = target?.selectorBackup || "";
  if (selectorPreviousWrapEl) selectorPreviousWrapEl.classList.toggle("hidden", !backup);
  if (selectorPreviousEl) selectorPreviousEl.textContent = backup;
}

function drawChart(rows) {
  const allPoints = rows.filter((record) => Number.isFinite(record.amount));
  if (!allPoints.length) {
    timelineChartHostEl.innerHTML = `<div class="empty">No numeric price history is available yet.</div>`;
    timelineLegendEl.classList.add("hidden");
    return;
  }
  const CHART_POINT_LIMIT = 240;
  let points = allPoints;
  if (allPoints.length > CHART_POINT_LIMIT) {
    const step = (allPoints.length - 1) / (CHART_POINT_LIMIT - 1);
    points = Array.from({ length: CHART_POINT_LIMIT }, (_, i) => allPoints[Math.round(i * step)]);
  }

  const width = 1120;
  const height = 320;
  const paddingX = 44;
  const paddingY = 34;
  const innerW = width - paddingX * 2;
  const innerH = height - paddingY * 2;
  const min = Math.min(...allPoints.map((point) => point.amount));
  const max = Math.max(...allPoints.map((point) => point.amount));
  const span = Math.max(max - min, 1);
  const stepX = points.length === 1 ? 0 : innerW / (points.length - 1);

  const scaled = points.map((point, index) => {
    const x = paddingX + index * stepX;
    const y = paddingY + innerH - ((point.amount - min) / span) * innerH;
    return { ...point, x, y };
  });

  const stepPath = [];
  scaled.forEach((point, index) => {
    if (index === 0) {
      stepPath.push(`M ${point.x} ${point.y}`);
      return;
    }
    const prev = scaled[index - 1];
    stepPath.push(`L ${point.x} ${prev.y}`);
    stepPath.push(`L ${point.x} ${point.y}`);
  });

  const pointsMarkup = scaled.map((point) => {
    const kind = point.kind;
    const label = `${formatDateTime(point.capturedAt)} · ${formatPriceValue(point.amount, point.price?.currency ?? point.currency ?? "")}`;
    const ariaLabel = point.hasScreenshot
      ? `${label}. ${point.kind}. Click to open screenshot.`
      : `${label}. ${point.kind}. ${point.inactiveReason}`;

    return `
      <g class="timeline-marker kind-${kind}" tabindex="0" role="button" ${point.hasScreenshot ? "" : 'data-inactive="true"'} data-index="${point.index}" data-kind="${kind}" data-x="${point.x}" data-y="${point.y}" aria-label="${escapeHtml(ariaLabel)}">
        <circle cx="${point.x}" cy="${point.y}" r="10"></circle>
        <path d="${getMarkerShapePath(kind, point.x, point.y, 7)}"></path>
      </g>
    `;
  }).join("");

  const ticks = [0, 25, 50, 75, 100].map((pct) => {
    const y = paddingY + innerH - (pct / 100) * innerH;
    return `<line x1="${paddingX}" y1="${y}" x2="${width - paddingX}" y2="${y}" class="grid-line"></line>`;
  }).join("");

  const labels = [
    `<text x="${paddingX}" y="18" class="axis-label">High: ${formatPriceValue(max, points[0].price?.currency ?? points[0].currency ?? "")}</text>`,
    `<text x="${paddingX}" y="${height - 10}" class="axis-label">Low: ${formatPriceValue(min, points[0].price?.currency ?? points[0].currency ?? "")}</text>`,
  ].join("");

  timelineChartHostEl.innerHTML = `
    <svg class="timeline-chart" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-label="Price timeline chart" role="img">
      <defs>
        <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="0" dy="2" stdDeviation="2" flood-opacity="0.16"></feDropShadow>
        </filter>
      </defs>
      <rect x="1" y="1" width="${width - 2}" height="${height - 2}" rx="18" class="chart-frame"></rect>
      ${ticks}
      <line x1="${paddingX}" y1="${paddingY}" x2="${paddingX}" y2="${height - paddingY}" class="axis-line"></line>
      <line x1="${paddingX}" y1="${height - paddingY}" x2="${width - paddingX}" y2="${height - paddingY}" class="axis-line"></line>
      <path d="${stepPath.join(" ")}" class="step-line"></path>
      ${pointsMarkup}
      ${labels}
    </svg>
  `;

  timelineLegendEl.innerHTML = `
    <span class="legend-chip"><span class="legend-icon" style="color: var(--purple);"></span>Baseline</span>
    <span class="legend-chip"><span class="legend-icon" style="color: var(--danger);"></span>Price increased</span>
    <span class="legend-chip"><span class="legend-icon" style="color: var(--success);"></span>Price decreased</span>
    <span class="legend-chip"><span class="legend-icon" style="color: var(--primary-text);"></span>Unchanged</span>
    <span class="legend-chip"><span class="legend-icon" style="color: var(--danger);"></span>Error / no screenshot</span>
  `;
  timelineLegendEl.classList.remove("hidden");

  const svg = timelineChartHostEl.querySelector("svg");
  const rect = svg.getBoundingClientRect();
  const chartGroup = svg;

  const markers = svg.querySelectorAll("g[data-index]");
  markers.forEach((marker) => {
    const index = Number(marker.dataset.index);
    const record = rows[index];
    const onEnter = (event) => {
      showTooltip(record, marker, svg, event);
    };
    const onMove = (event) => {
      moveTooltip(record, marker, svg, event);
    };
    const onLeave = () => hideTooltip();
    const onActivate = () => openRecord(index, marker);

    marker.addEventListener("pointerenter", onEnter);
    marker.addEventListener("pointermove", onMove);
    marker.addEventListener("pointerleave", onLeave);
    marker.addEventListener("focus", onEnter);
    marker.addEventListener("blur", onLeave);
    marker.addEventListener("click", onActivate);
    marker.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onActivate();
      }
    });
  });

  function recordByEventTarget(target) {
    const marker = target.closest ? target.closest("g[data-index]") : null;
    if (!marker) return null;
    const index = Number(marker.dataset.index);
    return rows[index] || null;
  }

  chartGroup.addEventListener("pointerleave", (event) => {
    if (!event.relatedTarget || !timelineChartHostEl.contains(event.relatedTarget)) {
      hideTooltip();
    }
  });

  if (rect.width === 0) {
    timelineChartHostEl.innerHTML = `<div class="empty">Chart is unavailable right now.</div>`;
  }
}

function positionTooltip(marker, svg, tooltip) {
  const markerX = Number(marker.dataset.x);
  const markerY = Number(marker.dataset.y);
  const rect = svg.getBoundingClientRect();
  const viewBox = svg.viewBox.baseVal;
  const scaleX = rect.width / viewBox.width;
  const scaleY = rect.height / viewBox.height;
  const x = (markerX * scaleX) + rect.left - timelineWrapEl.getBoundingClientRect().left;
  const y = (markerY * scaleY) + rect.top - timelineWrapEl.getBoundingClientRect().top;

  tooltip.style.left = `${Math.min(Math.max(x + 16, 12), rect.width - 250)}px`;
  tooltip.style.top = `${Math.min(Math.max(y - 8, 12), rect.height - 100)}px`;
}

function showTooltip(record, marker, svg, event) {
  if (!record) return;

  const statusLabel = record.kind === "baseline"
    ? "Baseline"
    : record.kind === "increase"
      ? "Price increased"
      : record.kind === "decrease"
        ? "Price decreased"
        : record.kind === "error"
          ? "Error"
          : "Unchanged";

  timelineTooltipEl.innerHTML = `
    <div class="tooltip-title">${escapeHtml(formatDateTime(record.capturedAt))}</div>
    <div class="tooltip-price">${escapeHtml(formatPriceValue(record.amount, record.price?.currency ?? record.currency ?? ""))}</div>
    <div class="tooltip-meta">
      ${record.isFirstReference ? "First reference" : `Change: ${escapeHtml(formatDelta(record.deltaAmount, record.deltaPercent))}`}<br />
      Status: ${escapeHtml(record.status || "reference")}
    </div>
    <div class="tooltip-status">${escapeHtml(statusLabel)}</div>
    ${record.inactiveReason ? `<div class="tooltip-reason">${escapeHtml(record.inactiveReason)}</div>` : ""}
  `;
  timelineTooltipEl.classList.add("show");
  timelineTooltipEl.setAttribute("aria-hidden", "false");
  positionTooltip(marker, svg, timelineTooltipEl);
}

function moveTooltip(record, marker, svg, event) {
  if (!timelineTooltipEl.classList.contains("show")) return;
  positionTooltip(marker, svg, timelineTooltipEl);
}

function hideTooltip() {
  timelineTooltipEl.classList.remove("show");
  timelineTooltipEl.setAttribute("aria-hidden", "true");
}

function renderTimelineList(rows) {
  if (!rows.length) {
    timelineListEl.innerHTML = `<div class="empty">No reference snapshots were found for this product yet.</div>`;
    return;
  }

  const visibleRows = timelineShowAll ? rows : rows.slice(-TIMELINE_VISIBLE_LIMIT);
  const hiddenCount = rows.length - visibleRows.length;
  const showAllMarkup = hiddenCount > 0
    ? `<button type="button" class="toggle-btn timeline-show-all" id="timeline-show-all">Show all ${rows.length} records (showing latest ${visibleRows.length})</button>`
    : "";
  timelineListEl.innerHTML = showAllMarkup + visibleRows.map((record) => {
    const index = record.index;
    const kind = record.kind;
    const statusClass = kind === "increase" ? "changed" : kind === "decrease" ? "good" : kind === "error" ? "error" : kind === "baseline" ? "baseline" : "unchanged";
    const deltaText = record.isFirstReference ? "First reference" : formatDelta(record.deltaAmount, record.deltaPercent);
    const subtitle = record.inactiveReason || "Click to open the screenshot lightbox.";
    const inactiveClass = record.hasScreenshot ? "" : "is-inactive";
    return `
      <button class="timeline-row kind-${kind} ${inactiveClass}" type="button" data-index="${index}" aria-label="${escapeHtml(formatDateTime(record.capturedAt))}, ${escapeHtml(formatPriceValue(record.amount, record.price?.currency ?? record.currency ?? ""))}. ${escapeHtml(subtitle)}">
        <span class="icon-spot" aria-hidden="true">${getSnapshotIcon(kind)}</span>
        <span class="row-main">
          <span class="row-date">${escapeHtml(formatDateTime(record.capturedAt))}</span>
          <span class="row-subtitle">${escapeHtml(subtitle)}</span>
        </span>
        <span class="row-meta">
          <span class="row-price">${escapeHtml(formatPriceValue(record.amount, record.price?.currency ?? record.currency ?? ""))}</span>
          <span class="chip ${statusClass}">${escapeHtml(deltaText)}</span>
        </span>
      </button>
    `;
  }).join("");

  timelineListEl.querySelectorAll("button.timeline-row").forEach((button) => {
    button.addEventListener("click", () => openRecord(Number(button.dataset.index), button));
  });
  timelineListEl.querySelector("#timeline-show-all")?.addEventListener("click", () => {
    timelineShowAll = true;
    renderTimelineList(records);
  });
}

function formatNetworkInfo(network) {
  if (!network) return "No network probe recorded for this snapshot.";
  const route = network.route === "tor" ? "Camoufox → Privoxy → Tor"
    : network.route === "proxy"
      ? (network.provider === "vpngate" ? "Proxy: VPNGate volunteer tunnel"
        : network.provider === "custom" ? "Proxy: Custom secret provider"
          : "Proxy: Configured proxy")
      : network.route === "playwright-http" ? "Playwright HTTP-fetch rollback" : "Direct";
  const parts = [route, `Probe IP: ${network.ip || "unverified"}`];
  if (network.route === "tor" || network.isTor === true) {
    parts.push(`Tor exit: ${network.isTor === true ? "confirmed" : "unverified"}`);
  }
  const exit = network.exit && typeof network.exit === "object" ? network.exit : null;
  if (exit) {
    const place = [exit.countryCode, exit.isp].filter(Boolean).join(" · ");
    if (place) parts.push(`Exit: ${place}`);
    const flags = [];
    if (exit.proxy === true) flags.push("proxy-flagged");
    if (exit.hosting === true) flags.push("hosting");
    if (exit.mobile === true) flags.push("mobile");
    if (flags.length) parts.push(`Class: ${flags.join(" · ")}`);
    else if (exit.proxy === false && exit.hosting === false) parts.push("Class: residential-looking");
  }
  parts.push(network.checkedAt ? `Checked: ${formatDateTime(network.checkedAt)}` : null);
  parts.push(network.error || null);
  return parts.filter(Boolean).join(" · ");
}

function renderModal(record, index) {
  const statusLabel = record.kind === "baseline"
    ? "Baseline"
    : record.kind === "increase"
      ? "Price increased"
      : record.kind === "decrease"
        ? "Price decreased"
        : record.kind === "error"
          ? "Error"
          : "Unchanged";

  modalTitleEl.textContent = `${formatDateTime(record.capturedAt)}`;
  modalDescEl.textContent = `${statusLabel} · ${currentProduct?.productName || currentProduct?.pageTitle || currentProduct?.hostname || "Product"}`;
  modalPriceEl.textContent = formatPriceValue(record.amount, record.price?.currency ?? record.currency ?? currentProduct?.currency ?? "");
  modalMetaEl.innerHTML = [
    `Captured at: ${escapeHtml(formatDateTime(record.capturedAt))}`,
    `Status: ${escapeHtml(record.status || "reference")}`,
    record.isFirstReference ? "First reference" : `Change: ${escapeHtml(formatDelta(record.deltaAmount, record.deltaPercent))}`,
    `Selector: ${escapeHtml(record.selector || "—")}`,
    `Network: ${escapeHtml(formatNetworkInfo(record.network))}`,
    record.inactiveReason ? `Note: ${escapeHtml(record.inactiveReason)}` : null,
  ].filter(Boolean).join("<br />");
  modalHistoryEl.innerHTML = [
    `Timeline position: ${index + 1} of ${records.length}`,
    record.prevRecordIndex === null ? "No previous record." : `Previous record: ${formatDateTime(records[record.prevRecordIndex].capturedAt)}`,
  ].join("<br />");

  const hasScreenshot = Boolean(record.screenshotUrl);
  modalOpenScreenshotEl.href = hasScreenshot ? record.screenshotUrl : "#";
  modalOpenScreenshotEl.classList.toggle("hidden", !hasScreenshot);
  modalOpenScreenshotEl.tabIndex = hasScreenshot ? 0 : -1;

  modalNoticeEl.classList.toggle("hidden", hasScreenshot);
  modalNoticeEl.textContent = hasScreenshot
    ? ""
    : (record.inactiveReason || "No screenshot is available for this reference.");

  modalPreviewEl.innerHTML = "";
  if (hasScreenshot) {
    const img = document.createElement("img");
    img.alt = `Screenshot for ${currentProduct?.productName || currentProduct?.pageTitle || currentProduct?.hostname || "product"} on ${formatDateTime(record.capturedAt)}`;
    img.loading = "lazy";
    img.src = record.screenshotUrl;
    modalPreviewEl.append(img);
  } else {
    const placeholder = document.createElement("div");
    placeholder.className = "modal-placeholder";
    placeholder.innerHTML = `
      <div style="font-size:42px;line-height:1;margin-bottom:10px;">🖼️</div>
      <div>No screenshot available</div>
      <div style="margin-top:8px;">${escapeHtml(record.inactiveReason || "The capture failed or the screenshot is missing.")}</div>
    `;
    modalPreviewEl.append(placeholder);
  }

  modalPrevEl.disabled = index <= 0;
  modalNextEl.disabled = index >= records.length - 1;

  modalOpenScreenshotEl.setAttribute("aria-disabled", String(!hasScreenshot));
  modalOpenScreenshotEl.setAttribute("target", hasScreenshot ? "_blank" : "_self");
}

function focusableElements() {
  return modalDialogEl.querySelectorAll(
    'button:not([disabled]), a[href]:not([aria-disabled="true"]), [tabindex]:not([tabindex="-1"])'
  );
}

function trapFocus(event) {
  if (event.key !== "Tab") return;
  const items = Array.from(focusableElements());
  if (!items.length) return;

  const first = items[0];
  const last = items[items.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function closeModal() {
  modalBackdropEl.classList.remove("open");
  modalBackdropEl.setAttribute("aria-hidden", "true");
  document.removeEventListener("keydown", modalKeydownHandler);
  modalKeydownHandler = null;
  hideTooltip();

  const returnFocus = lastFocusBeforeModal;
  lastFocusBeforeModal = null;
  currentModalIndex = -1;
  if (returnFocus && typeof returnFocus.focus === "function") {
    returnFocus.focus();
  }
}

function openRecord(index, triggerEl) {
  const record = records[index];
  if (!record) return;

  lastFocusBeforeModal = triggerEl || document.activeElement;
  currentModalIndex = index;
  renderModal(record, index);
  modalBackdropEl.classList.add("open");
  modalBackdropEl.setAttribute("aria-hidden", "false");

  modalKeydownHandler = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeModal();
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      goToRecord(index - 1, triggerEl);
      return;
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      goToRecord(index + 1, triggerEl);
      return;
    }
    trapFocus(event);
  };

  document.addEventListener("keydown", modalKeydownHandler);
  requestAnimationFrame(() => {
    const focusTarget = modalCloseEl;
    focusTarget.focus();
  });
}

function goToRecord(nextIndex, triggerEl) {
  const bounded = Math.max(0, Math.min(records.length - 1, nextIndex));
  currentModalIndex = bounded;
  renderModal(records[bounded], bounded);
  const activeButton = timelineListEl.querySelector(`button[data-index="${bounded}"]`) || triggerEl;
  if (activeButton) activeButton.focus();
}

async function main() {
  const productUrl = parseProductUrl();
  if (!productUrl) {
    setError("Missing product URL. Open this dashboard from a product item in the popup.");
    titleEl.textContent = "Dashboard unavailable";
    subtitleEl.textContent = "No product was selected.";
    timelineLoadingEl.classList.add("hidden");
    return;
  }

  try {
    clearError();
    timelineLoadingEl.classList.remove("hidden");
    const settings = await getSettings();
    currentSettings = settings;
    const detail = await getProductDetailByUrl(productUrl);
    currentProduct = detail.target;
    records = normalizeRecords(detail.snapshots || []);

    const displayName = currentProduct.productName || currentProduct.pageTitle || currentProduct.hostname || productUrl;
    titleEl.textContent = displayName;
    subtitleEl.innerHTML = `Tracked product dashboard for <a href="${escapeHtml(currentProduct.productUrl)}" target="_blank" rel="noreferrer">${escapeHtml(currentProduct.productUrl)}</a>`;
    document.title = `${displayName} · pricePatrol`;

    renderStats(currentProduct, records);
    renderLinks(currentProduct, settings);
    renderScreenshotToggle(currentProduct);
    renderProxyMode(currentProduct);
    renderSelectorSetting(currentProduct);
    void resumeActiveCheck();
    networkLogEl.textContent = formatNetworkInfo(records.at(-1)?.network);

    if (!records.length) {
      timelineChartHostEl.innerHTML = `<div class="empty">No reference snapshots are available for this product yet.</div>`;
      timelineListEl.innerHTML = `<div class="empty">No reference snapshots are available for this product yet.</div>`;
      timelineLegendEl.classList.add("hidden");
      return;
    }

    drawChart(records);
    renderTimelineList(records);
  } catch (error) {
    setProductActionsBusy(true);
    setError(error?.message || String(error));
    titleEl.textContent = "Dashboard unavailable";
    subtitleEl.textContent = productUrl;
    timelineChartHostEl.innerHTML = `<div class="empty">Unable to load the product history.</div>`;
    timelineListEl.innerHTML = `<div class="empty">Unable to load the product history.</div>`;
  } finally {
    timelineLoadingEl.classList.add("hidden");
  }
}

screenshotToggleEl?.addEventListener("click", async () => {
  if (!currentProduct) return;
  const nextValue = !(currentProduct.screenshotOnEveryCheck === true);
  screenshotToggleEl.disabled = true;
  try {
    const saved = await setScreenshotOnEveryCheck(currentProduct.id, nextValue);
    currentProduct = saved && typeof saved === "object"
      ? saved
      : { ...currentProduct, screenshotOnEveryCheck: nextValue };
    renderScreenshotToggle(currentProduct);
    clearError();
    if (nextValue) {
      try {
        await dispatchWorkflow();
        screenshotStateEl.textContent = "On — a check was started and will capture a screenshot.";
      } catch {
        screenshotStateEl.textContent = "On — will apply from the next scheduled check.";
      }
    }
  } catch (error) {
    setError(error?.message || String(error));
  } finally {
    screenshotToggleEl.disabled = false;
  }
});

proxyModeEl?.addEventListener("change", async () => {
  if (!currentProduct || proxyModeEl.disabled) return;
  const nextMode = normalizeProxyMode(proxyModeEl.value);
  if (nextMode === normalizeProxyMode(currentProduct.proxyMode)) {
    renderProxyMode(currentProduct);
    return;
  }
  setProductActionsBusy(true);
  try {
    const saved = await setWatchTargetProxyMode(currentProduct.id, nextMode);
    currentProduct = saved && typeof saved === "object"
      ? { ...currentProduct, ...saved, proxyMode: nextMode }
      : { ...currentProduct, proxyMode: nextMode };
    renderProxyMode(currentProduct);
    clearError();
    if (nextMode === "always") {
      let afterId = null;
      try {
        const runs = await listLatestCheckRuns(1);
        afterId = runs[0]?.id ?? null;
      } catch {
        afterId = null;
      }
      try {
        await dispatchWorkflow();
        setProductActionStatus("Proxy mode saved (Always). A check was started — watch the status here.", "success");
        pollCheckRun({ afterId, startedAt: Date.now() });
      } catch {
        setProductActionStatus("Proxy mode saved (Always). It will apply from the next scheduled check.", "success");
      }
    } else {
      setProductActionStatus(`Proxy mode saved (${nextMode}). It applies from the next check.`, "success");
    }
  } catch (error) {
    renderProxyMode(currentProduct);
    setError(error?.message || String(error));
  } finally {
    if (!checkPollTimer) setProductActionsBusy(false);
  }
});

function setProductActionStatus(message, kind = "") {
  if (!productActionStatusEl) return;
  productActionStatusEl.textContent = message || "";
  productActionStatusEl.dataset.kind = kind;
}

const RUN_CHECK_POLL_MS = 10000;
const RUN_CHECK_TIMEOUT_MS = 10 * 60 * 1000;

function formatElapsed(ms) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function setProductActionsBusy(busy) {
  [runCheckEl, deleteProductEl, screenshotToggleEl, proxyModeEl, selectorSaveEl, selectorRestoreEl, selectorInputEl].forEach((el) => { if (el) el.disabled = busy; });
}

function stopCheckPolling() {
  if (checkPollTimer) {
    clearInterval(checkPollTimer);
    checkPollTimer = null;
  }
}

function finishCheckPolling(message) {
  stopCheckPolling();
  setProductActionsBusy(false);
  if (runCheckEl) runCheckEl.textContent = "Run check now";
  setProductActionStatus(message, "success");
}

function pollCheckRun({ afterId = null, onlyId = null, startedAt = Date.now() } = {}) {
  stopCheckPolling();
  setProductActionsBusy(true);
  if (runCheckEl) runCheckEl.textContent = "Starting…";
  setProductActionStatus("Starting check for all tracked products…");
  let tickRunning = false;
  const tick = async () => {
    if (tickRunning) return;
    tickRunning = true;
    try {
      const elapsed = Date.now() - startedAt;
      if (elapsed > RUN_CHECK_TIMEOUT_MS) {
        finishCheckPolling("This is taking longer than 10 minutes. Follow the run in the repository's Actions tab — the buttons are enabled again.");
        return;
      }
      let runs;
      try {
        runs = await listLatestCheckRuns(5);
      } catch {
        if (runCheckEl) runCheckEl.textContent = `Checking… ${formatElapsed(elapsed)}`;
        setProductActionStatus(`Waiting for check status… ${formatElapsed(elapsed)} elapsed. Retrying automatically.`);
        return;
      }
      const run = onlyId != null
        ? runs.find((entry) => entry.id === onlyId)
        : runs.find((entry) => afterId != null
            ? entry.id > afterId
            : entry.createdAt && new Date(entry.createdAt).getTime() >= startedAt - 5000);
      if (!run) {
        if (runCheckEl) runCheckEl.textContent = `Starting… ${formatElapsed(elapsed)}`;
        setProductActionStatus(`Starting check for all tracked products… ${formatElapsed(elapsed)}`);
        return;
      }
      if (run.status === "queued" || run.status === "in_progress" || !run.status) {
        if (runCheckEl) runCheckEl.textContent = `Checking… ${formatElapsed(elapsed)}`;
        setProductActionStatus(`Check ${run.status === "queued" ? "queued" : "running"} for all tracked products — ${formatElapsed(elapsed)} elapsed. This page refreshes the status every 10 seconds.`);
        return;
      }
      if (run.conclusion === "success") {
        finishCheckPolling(`Check finished successfully in ${formatElapsed(elapsed)}. Refresh this page (F5) to see the new snapshot.`);
      } else if (run.conclusion) {
        finishCheckPolling(`Check finished with status "${run.conclusion}" after ${formatElapsed(elapsed)}. Refresh (F5) — per-product errors are recorded as snapshots.`);
      } else {
        finishCheckPolling(`Check finished (${run.status || "completed"}). Refresh this page (F5) to see the new snapshot.`);
      }
    } finally {
      tickRunning = false;
    }
  };
  tick();
  checkPollTimer = setInterval(tick, RUN_CHECK_POLL_MS);
}

window.addEventListener("pagehide", stopCheckPolling);

async function resumeActiveCheck() {
  try {
    const runs = await listLatestCheckRuns(5);
    const active = runs.find((run) => run.status === "queued" || run.status === "in_progress");
    if (!active) return;
    pollCheckRun({
      onlyId: active.id,
      startedAt: active.createdAt ? new Date(active.createdAt).getTime() : Date.now(),
    });
  } catch {
    // Dashboard stays usable; status polling is best-effort.
  }
}

runCheckEl?.addEventListener("click", async () => {
  if (!currentProduct || runCheckEl.disabled) return;
  let afterId = null;
  try {
    const runs = await listLatestCheckRuns(1);
    afterId = runs[0]?.id ?? null;
  } catch {
    afterId = null;
  }
  const startedAt = Date.now();
  setProductActionsBusy(true);
  runCheckEl.textContent = "Starting…";
  setProductActionStatus("Starting check for all tracked products…");
  try {
    await dispatchWorkflow();
    clearError();
    pollCheckRun({ afterId, startedAt });
  } catch (error) {
    setProductActionsBusy(false);
    runCheckEl.textContent = "Run check now";
    setProductActionStatus("");
    setError(error?.message || String(error));
  }
});

let deleteConfirmTimer = null;
let deleteOriginalText = "Delete product";

deleteProductEl?.addEventListener("click", async () => {
  if (!currentProduct) return;
  if (deleteProductEl.dataset.confirming !== "true") {
    deleteOriginalText = deleteProductEl.textContent;
    deleteProductEl.dataset.confirming = "true";
    deleteProductEl.classList.add("is-confirming");
    deleteProductEl.textContent = "Click again to confirm delete";
    deleteConfirmTimer = setTimeout(() => {
      deleteProductEl.dataset.confirming = "false";
      deleteProductEl.classList.remove("is-confirming");
      deleteProductEl.textContent = deleteOriginalText;
    }, 4000);
    return;
  }
  if (deleteConfirmTimer) clearTimeout(deleteConfirmTimer);
  deleteProductEl.dataset.confirming = "false";
  deleteProductEl.classList.remove("is-confirming");
  deleteProductEl.disabled = true;
  deleteProductEl.textContent = "Deleting…";
  try {
    await deleteWatchTargetById(currentProduct.id);
    location.href = "popup.html";
  } catch (error) {
    deleteProductEl.disabled = false;
    deleteProductEl.textContent = deleteOriginalText;
    setError(error?.message || String(error));
  }
});

async function applySelector(newSelector) {
  if (!currentProduct) return;
  newSelector = validateSelectorSyntax(newSelector);
  setProductActionsBusy(true);
  setSelectorStatus("Saving selector…");
  try {
    const saved = await setWatchTargetSelector(currentProduct.id, newSelector);
    currentProduct = saved && typeof saved === "object"
      ? saved
      : { ...currentProduct, selector: newSelector };
    renderSelectorSetting(currentProduct);
    if (selectorInputEl) selectorInputEl.value = "";
    clearError();
    let afterId = null;
    try {
      const runs = await listLatestCheckRuns(1);
      afterId = runs[0]?.id ?? null;
    } catch {
      afterId = null;
    }
    try {
      await dispatchWorkflow();
      setSelectorStatus("Selector saved. A check was started to verify it — watch the status in Quick actions above.", "success");
      pollCheckRun({ afterId, startedAt: Date.now() });
    } catch {
      setSelectorStatus("Selector saved. Starting the verification check failed — it will be verified on the next scheduled check.", "success");
    }
  } finally {
    if (!checkPollTimer) setProductActionsBusy(false);
  }
}

selectorSaveEl?.addEventListener("click", async () => {
  if (!currentProduct || selectorSaveEl.disabled) return;
  let parsed;
  try {
    parsed = parseSelectorInput(selectorInputEl?.value || "");
  } catch (error) {
    setSelectorStatus(error?.message || String(error), "error");
    return;
  }
  if (parsed === currentProduct.selector) {
    setSelectorStatus("That is already the current selector.");
    return;
  }
  try {
    await applySelector(parsed);
  } catch (error) {
    setSelectorStatus(error?.message || String(error), "error");
  }
});

selectorInputEl?.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    selectorSaveEl?.click();
  }
});

selectorRestoreEl?.addEventListener("click", async () => {
  if (!currentProduct || !currentProduct.selectorBackup || selectorRestoreEl.disabled) return;
  try {
    await applySelector(currentProduct.selectorBackup);
  } catch (error) {
    setSelectorStatus(error?.message || String(error), "error");
  }
});

modalCloseEl.addEventListener("click", closeModal);
modalBackdropEl.addEventListener("click", (event) => {
  if (event.target === modalBackdropEl) {
    closeModal();
  }
});
modalPrevEl.addEventListener("click", () => {
  if (currentModalIndex > 0) goToRecord(currentModalIndex - 1);
});
modalNextEl.addEventListener("click", () => {
  if (currentModalIndex < records.length - 1) goToRecord(currentModalIndex + 1);
});

main();
