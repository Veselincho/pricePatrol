import { getExtensionUrl, openOptionsPage } from "./api.js";
import { deleteWatchTargetById, dispatchWorkflow, listProducts, setScreenshotOnEveryCheck, getSettings } from "./github.js";

const api = globalThis.browser ?? globalThis.chrome;
const saveBtn = document.getElementById("save");
const statusEl = document.getElementById("status");
const listEl = document.getElementById("list");
const repoEl = document.getElementById("repo");
const settingsBtn = document.getElementById("settings");
const refreshBtn = document.getElementById("refresh");
const productsCountEl = document.getElementById("products-count");
const searchEl = document.getElementById("search");

const ICONS = {
  open: '<svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M7 17L17 7"/><path d="M8 7h9v9"/></svg>',
  target: '<svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>',
  camera: '<svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>',
  trash: '<svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>',
};

function iconSvg(name) {
  const template = document.createElement("template");
  template.innerHTML = ICONS[name];
  return template.content.firstElementChild;
}

let renderedItems = [];
let searchQuery = "";
let initialLoadDone = false;

function setStatus(message = "", kind = "") {
  statusEl.textContent = message;
  statusEl.dataset.kind = kind;
}

function setProductsCount(total, shown = total) {
  if (!productsCountEl) return;
  const safeTotal = Number.isFinite(total) ? total : 0;
  const safeShown = Number.isFinite(shown) ? shown : safeTotal;
  productsCountEl.textContent =
    safeTotal === safeShown ? `${safeTotal} product${safeTotal === 1 ? "" : "s"}` :
    `${safeShown} of ${safeTotal} products`;
}

async function activeTab() {
  const tabs = await api.tabs.query({ active: true, currentWindow: true });
  return tabs[0];
}

function formatMoney(item) {
  const currency = item.lastKnownCurrency || item.currency || "";
  const amount = item.lastKnownPriceAmount;
  if (amount === null || amount === undefined || amount === "") {
    return item.lastKnownPriceText || item.priceText || "";
  }
  const numeric = Number(amount);
  const formatted = Number.isFinite(numeric) ? numeric.toLocaleString("bg-BG") : String(amount);
  return currency ? `${formatted} ${currency}` : formatted;
}

function shortRepoName(repo) {
  return String(repo ?? "").trim()
    .replace(/^https:\/\/github\.com\//i, "")
    .replace(/\.git$/i, "")
    .replace(/\/$/, "");
}

function renderItem(item) {
  const li = document.createElement("li");

  const link = document.createElement("a");
  link.className = "item-link";
  const dashboardUrl = new URL(getExtensionUrl("dashboard.html"));
  dashboardUrl.searchParams.set("product", item.productUrl || "");
  link.href = dashboardUrl.toString();
  link.target = "_blank";
  link.rel = "noreferrer";
  link.title = "Open product dashboard";

  const titleRow = document.createElement("span");
  titleRow.className = "item-title-row";

  const statusDot = document.createElement("span");
  statusDot.className = "item-status";
  const status = item.lastStatus || "manual";
  statusDot.dataset.status = status;
  statusDot.title = `Last check: ${status}`;
  statusDot.setAttribute("aria-label", `Last check status: ${status}`);

  const title = document.createElement("strong");
  title.className = "item-title";
  title.textContent = item.productName || item.pageTitle || item.productUrl || "Untitled";

  const chevron = document.createElement("span");
  chevron.className = "item-chevron";
  chevron.setAttribute("aria-hidden", "true");
  chevron.textContent = "›";

  titleRow.append(statusDot, title, chevron);

  const meta = document.createElement("small");
  meta.className = "item-meta";
  const date = new Date(item.lastChangedAt || item.lastCheckedAt || item.updatedAt || Date.now()).toLocaleString("bg-BG", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const parts = [{ text: date, className: "" }];
  const value = formatMoney(item);
  if (value) parts.push({ text: value, className: "item-value" });
  const change = item.lastPriceChange;
  if (change && Number.isFinite(change.amount) && change.amount !== 0) {
    const arrow = change.amount < 0 ? "↓" : "↑";
    const absolute = formatMoney({
      lastKnownPriceAmount: Math.abs(change.amount),
      lastKnownCurrency: change.currency || "",
    });
    const percent = Number.isFinite(change.percent)
      ? `${Math.abs(change.percent).toFixed(1).replace(".", ",")}%`
      : absolute;
    parts.push({
      text: `${arrow} ${percent}`,
      className: change.amount < 0 ? "item-price-down" : "item-price-up",
      title: `${change.fromAmount} → ${change.toAmount}${change.currency ? ` ${change.currency}` : ""}`,
    });
  }
  const source = item.hostname || item.productUrl || "";
  if (source) parts.push({ text: source, className: "" });
  if (item.baselineRequested) parts.push({ text: "baseline queued", className: "item-baseline" });
  parts.forEach((part, index) => {
    if (index > 0) meta.append(document.createTextNode(" · "));
    const span = document.createElement("span");
    if (part.className) span.className = part.className;
    if (part.title) span.title = part.title;
    span.textContent = part.text;
    meta.append(span);
  });

  link.append(titleRow, meta);

  const actions = document.createElement("div");
  actions.className = "actions";

  if (item.productUrl) {
    const open = document.createElement("a");
    open.className = "open-btn";
    open.href = item.productUrl;
    open.target = "_blank";
    open.rel = "noreferrer";
    open.append(iconSvg("open"));
    open.title = "Open product page";
    open.setAttribute("aria-label", `Open ${item.productName || item.pageTitle || "product"} page`);
    actions.append(open);
  }

  const selectorUrl = new URL(dashboardUrl.toString());
  selectorUrl.hash = "selector-setting";
  const selectorLink = document.createElement("a");
  selectorLink.className = "open-btn";
  selectorLink.href = selectorUrl.toString();
  selectorLink.target = "_blank";
  selectorLink.rel = "noreferrer";
  selectorLink.append(iconSvg("target"));
  selectorLink.title = "Change price selector";
  selectorLink.setAttribute("aria-label", `Change price selector for ${item.productName || item.pageTitle || "this product"}`);
  actions.append(selectorLink);

  const screenshotOn = item.screenshotOnEveryCheck === true;
  const shot = document.createElement("button");
  shot.type = "button";
  shot.className = "screenshot-btn";
  shot.dataset.screenshotId = item.id;
  shot.dataset.enabled = String(screenshotOn);
  shot.append(iconSvg("camera"));
  shot.title = screenshotOn
    ? "Screenshot on every check: ON — click to turn off"
    : "Screenshot on every check: OFF — click to turn on";
  shot.setAttribute("aria-pressed", String(screenshotOn));
  shot.setAttribute("aria-label", `Screenshot on every check ${screenshotOn ? "on" : "off"} for ${item.productName || item.pageTitle || "this product"}`);
  actions.append(shot);

  const del = document.createElement("button");
  del.type = "button";
  del.className = "delete-btn";
  del.dataset.deleteId = item.id;
  const deleteLabel = document.createElement("span");
  deleteLabel.className = "delete-label";
  deleteLabel.textContent = "Delete";
  del.append(iconSvg("trash"), deleteLabel);
  del.title = "Delete this product";
  del.setAttribute("aria-label", `Delete ${item.productName || item.pageTitle || "this product"}`);

  actions.append(del);
  li.append(link, actions);
  return li;
}

async function loadSettingsLine() {
  repoEl.classList.add("is-loading");
  try {
    const settings = await getSettings();
    const shortRepo = shortRepoName(settings.githubRepo);
    repoEl.textContent = shortRepo ? `Connected to ${shortRepo}` : "Repository not configured";
    repoEl.title = settings.githubRepo || "";
  } catch {
    repoEl.textContent = "Repository not configured";
  } finally {
    repoEl.classList.remove("is-loading");
  }
}

function applySearch(items) {
  if (!searchQuery) return items;
  const query = searchQuery.toLowerCase();
  return items.filter((item) =>
    [item.productName, item.pageTitle, item.hostname, item.productUrl]
      .some((value) => String(value || "").toLowerCase().includes(query)));
}

function renderLoading() {
  listEl.textContent = "";
  listEl.setAttribute("aria-busy", "true");
  for (let i = 0; i < 3; i += 1) {
    const li = document.createElement("li");
    li.className = "loading-row";
    li.setAttribute("aria-hidden", "true");
    const titleBar = document.createElement("span");
    titleBar.className = "skeleton-bar title";
    const metaBar = document.createElement("span");
    metaBar.className = "skeleton-bar meta";
    li.append(titleBar, metaBar);
    listEl.append(li);
  }
}

function renderList(items) {
  initialLoadDone = true;
  listEl.removeAttribute("aria-busy");
  const filteredItems = applySearch(items);
  const shownItems = filteredItems.slice(0, 50);
  listEl.textContent = "";
  setProductsCount(items.length, shownItems.length);

  if (!shownItems.length) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = searchQuery && items.length
      ? `No products match “${searchQuery}”.`
      : "No products yet. Open settings first, then save a price from a page.";
    listEl.append(empty);
    return;
  }

  for (const it of shownItems) {
    listEl.append(renderItem(it));
  }
}

async function loadList() {
  try {
    renderedItems = await listProducts();
    renderList(renderedItems);
  } catch (error) {
    initialLoadDone = true;
    renderedItems = [];
    listEl.removeAttribute("aria-busy");
    listEl.textContent = "";
    setProductsCount(0);
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = error?.message || "Could not load GitHub data.";
    listEl.append(empty);
  }
}

async function refreshSaveAvailability() {
  try {
    const tab = await activeTab();
    const url = tab?.url || "";
    if (url && !/^https?:\/\//i.test(url)) {
      saveBtn.disabled = true;
      saveBtn.title = "Open a product page first — pricePatrol cannot run on this page";
    } else if (url) {
      saveBtn.disabled = false;
      saveBtn.title = "";
    }
  } catch {
    // Leave the button enabled; the click handler reports the error.
  }
}

saveBtn.addEventListener("click", async () => {
  try {
    const tab = await activeTab();
    await api.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
    window.close();
  } catch (error) {
    setStatus("Cannot start on this page: " + error.message, "error");
  }
});

settingsBtn.addEventListener("click", () => {
  openOptionsPage();
});

searchEl?.addEventListener("input", (event) => {
  searchQuery = event.target.value.trim();
  if (!initialLoadDone) return;
  renderList(renderedItems);
});

refreshBtn.addEventListener("click", async () => {
  setStatus("");
  refreshBtn.disabled = true;
  refreshBtn.classList.add("is-loading");
  try {
    await loadSettingsLine();
    await loadList();
  } finally {
    refreshBtn.classList.remove("is-loading");
    refreshBtn.disabled = false;
  }
});

listEl.addEventListener("click", async (e) => {
  const shotBtn = e.target.closest("button[data-screenshot-id]");
  if (shotBtn) {
    const item = renderedItems.find((entry) => entry.id === shotBtn.dataset.screenshotId);
    if (!item) return;
    const nextValue = !(item.screenshotOnEveryCheck === true);
    const name = item.productName || item.pageTitle || "Product";
    listEl.querySelectorAll("button[data-screenshot-id]").forEach((button) => { button.disabled = true; });
    try {
      await setScreenshotOnEveryCheck(item.id, nextValue);
      item.screenshotOnEveryCheck = nextValue;
      renderList(renderedItems);
      if (nextValue) {
        try {
          await dispatchWorkflow();
          setStatus(`Screenshot on every check ON for ${name}. Check started.`, "success");
        } catch {
          setStatus(`Screenshot on every check ON for ${name}. It applies from the next scheduled check.`, "success");
        }
      } else {
        setStatus(`Screenshot on every check OFF for ${name}.`, "success");
      }
    } catch (error) {
      renderList(renderedItems);
      setStatus(`Could not change screenshot setting: ${error?.message || String(error)}`, "error");
    } finally {
      listEl.querySelectorAll("button[data-screenshot-id]").forEach((button) => { button.disabled = false; });
    }
    return;
  }

  const delBtn = e.target.closest("button[data-delete-id]");
  if (!delBtn) return;

  e.preventDefault();
  e.stopPropagation();

  const id = delBtn.dataset.deleteId;
  const deleteLabel = delBtn.querySelector(".delete-label");
  if (delBtn.dataset.confirming !== "true") {
    listEl.querySelectorAll("button[data-delete-id].is-confirming").forEach((button) => {
      if (button === delBtn) return;
      button.dataset.confirming = "false";
      button.classList.remove("is-confirming");
      if (button._confirmTimer) clearTimeout(button._confirmTimer);
      const otherLabel = button.querySelector(".delete-label");
      if (otherLabel) otherLabel.textContent = "Delete";
    });
    delBtn.dataset.confirming = "true";
    delBtn.classList.add("is-confirming");
    if (deleteLabel) deleteLabel.textContent = "Confirm?";
    delBtn._confirmTimer = setTimeout(() => {
      delBtn.dataset.confirming = "false";
      delBtn.classList.remove("is-confirming");
      if (deleteLabel?.isConnected) deleteLabel.textContent = "Delete";
    }, 3500);
    return;
  }
  if (delBtn._confirmTimer) clearTimeout(delBtn._confirmTimer);
  delBtn.dataset.confirming = "false";
  delBtn.classList.remove("is-confirming");
  if (deleteLabel) deleteLabel.textContent = "Deleting…";

  // Disable every delete button while one deletion is running so rapid
  // clicks cannot start overlapping writes to prices.json.
  listEl.querySelectorAll("button[data-delete-id]").forEach((button) => { button.disabled = true; });
  try {
    const nextState = await deleteWatchTargetById(id);
    renderedItems = Array.isArray(nextState?.watchTargets) ? nextState.watchTargets : renderedItems.filter((item) => item.id !== id);
    renderList(renderedItems);
    setStatus("Product deleted.", "success");
  } catch (error) {
    if (deleteLabel) deleteLabel.textContent = "Delete";
    setStatus("Delete failed: " + (error?.message || String(error)), "error");
  } finally {
    listEl.querySelectorAll("button[data-delete-id]").forEach((button) => { button.disabled = false; });
  }
});

renderLoading();
refreshSaveAvailability();
loadSettingsLine();
loadList();
