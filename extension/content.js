(() => {
  const api = globalThis.browser ?? globalThis.chrome;

  // Re-injection → just restart the picker
  if (window.__pricePatrol) { window.__pricePatrol.start(); return; }

  const CURRENCIES = ["BGN", "EUR", "USD"];

  let active = false;
  let hovered = null;
  let selectedElement = null;
  let currentDraft = null;
  let editor = null;
  let editorKeydownHandler = null;

  const box = document.createElement("div");
  Object.assign(box.style, {
    position: "fixed",
    pointerEvents: "none",
    zIndex: 2147483646,
    border: "2px solid #e11d48",
    background: "rgba(225,29,72,.12)",
    borderRadius: "3px",
    display: "none",
    boxSizing: "border-box",
  });

  const banner = document.createElement("div");
  banner.className = "pricepatrol-ui";
  banner.textContent = "pricePatrol: click the price · Esc to cancel";
  Object.assign(banner.style, {
    position: "fixed",
    top: "10px",
    left: "50%",
    transform: "translateX(-50%)",
    zIndex: 2147483647,
    background: "#111",
    color: "#fff",
    padding: "8px 14px",
    font: "14px system-ui, sans-serif",
    borderRadius: "6px",
    pointerEvents: "none",
  });

  function placeBox(el) {
    const r = el.getBoundingClientRect();
    Object.assign(box.style, {
      display: "block",
      left: r.left + "px",
      top: r.top + "px",
      width: r.width + "px",
      height: r.height + "px",
    });
  }

  function showBox(el) {
    selectedElement = el;
    placeBox(el);
  }

  function hideBox() {
    box.style.display = "none";
  }

  function refreshBox() {
    if (box.style.display === "none") return;
    const el = hovered || selectedElement;
    if (el) placeBox(el);
  }

  function onBoxViewportChange() {
    refreshBox();
  }

  function addBoxViewportListeners() {
    document.addEventListener("scroll", onBoxViewportChange, true);
    window.addEventListener("resize", onBoxViewportChange);
  }

  function removeBoxViewportListeners() {
    document.removeEventListener("scroll", onBoxViewportChange, true);
    window.removeEventListener("resize", onBoxViewportChange);
  }

  // Host pages restyle buttons/inputs aggressively; pin the few properties
  // our injected UI depends on, scoped to our overlay and toast/banner.
  function ensureEditorStyles() {
    if (document.getElementById("pricepatrol-editor-style")) return;
    const style = document.createElement("style");
    style.id = "pricepatrol-editor-style";
    style.textContent = [
      "#pricepatrol-editor-overlay, #pricepatrol-editor-overlay *, .pricepatrol-ui { font-family: system-ui, -apple-system, 'Segoe UI', sans-serif !important; }",
      "#pricepatrol-editor-overlay *, #pricepatrol-editor-overlay *::before, #pricepatrol-editor-overlay *::after { box-sizing: border-box !important; }",
      "#pricepatrol-editor-overlay button { font-size: inherit !important; }",
      "#pricepatrol-editor-overlay input, #pricepatrol-editor-overlay select { color: #111827 !important; background-color: #ffffff !important; }",
      "#pricepatrol-editor-overlay input::placeholder { color: #9ca3af !important; }",
    ].join("\n");
    document.documentElement.append(style);
  }

  function toast(text, ok = true, timeoutMs = 3500) {
    const t = document.createElement("div");
    t.className = "pricepatrol-ui";
    t.textContent = text;
    Object.assign(t.style, {
      position: "fixed",
      top: "10px",
      right: "10px",
      zIndex: 2147483647,
      background: ok ? "#16a34a" : "#dc2626",
      color: "#fff",
      padding: "10px 14px",
      font: "14px system-ui, sans-serif",
      lineHeight: "1.4",
      borderRadius: "6px",
      maxWidth: "320px",
      boxShadow: "0 8px 24px rgba(0,0,0,.18)",
    });
    document.documentElement.append(t);
    if (timeoutMs > 0) t._pricePatrolTimer = setTimeout(() => t.remove(), timeoutMs);
    return t;
  }

  function updateToast(el, text, ok = true, timeoutMs = 6000) {
    if (!el || !el.isConnected) return toast(text, ok, timeoutMs);
    clearTimeout(el._pricePatrolTimer);
    el.textContent = text;
    el.style.background = ok ? "#16a34a" : "#dc2626";
    if (timeoutMs > 0) el._pricePatrolTimer = setTimeout(() => el.remove(), timeoutMs);
    return el;
  }

  // ---------- CSS selector ----------
  function cssPath(el) {
    if (el.id && document.querySelectorAll("#" + CSS.escape(el.id)).length === 1) {
      return "#" + CSS.escape(el.id);
    }
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      let part = node.tagName.toLowerCase();
      if (node.id && document.querySelectorAll("#" + CSS.escape(node.id)).length === 1) {
        parts.unshift("#" + CSS.escape(node.id));
        break;
      }
      const sameTag = [...node.parentElement.children].filter((c) => c.tagName === node.tagName);
      if (sameTag.length > 1) part += `:nth-of-type(${sameTag.indexOf(node) + 1})`;
      parts.unshift(part);
      node = node.parentElement;
    }
    return parts.join(" > ");
  }

  // ---------- Selector candidates ----------
  // Generates several selectors that all point at the clicked price element,
  // ranked by how likely they are to survive page redesigns. Text-based
  // locators (e.g. hasText with the current price) are deliberately NOT
  // generated: they break exactly when the price changes.
  const STABLE_PRICE_ATTRS = ["data-testid", "data-test", "data-cy", "data-qa", "itemprop", "data-product-id", "data-sku"];
  const SEMANTIC_CLASS_RE = /price|amount|cost|sale|special|current|final|offer/i;

  function escapeAttrValue(value) {
    return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  }

  function quotedXpathValue(value) {
    const v = String(value);
    if (!v.includes("'")) return `'${v}'`;
    if (!v.includes('"')) return `"${v}"`;
    return null;
  }

  function hasVolatileId(id) {
    return /\d{5,}/.test(id) || /[0-9a-f]{12,}/i.test(id) || /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(id);
  }

  function isVolatileClass(token) {
    if (!/^[A-Za-z_-][A-Za-z0-9_-]*$/.test(token)) return true;
    if (/\d{5,}/.test(token)) return true;
    if (token.startsWith("_")) return true;
    if (token.includes("__") && /\d/.test(token) && token.length > 14) return true;
    if (/^(active|selected|hover|focus|is-|has-|ng-|js-)/i.test(token)) return true;
    return false;
  }

  function usableClasses(el) {
    const raw = String(el?.getAttribute?.("class") ?? "");
    return raw.split(/\s+/).filter(Boolean).filter((token) => !isVolatileClass(token));
  }

  function isSinglePriceText(text) {
    const cleaned = String(text ?? "").replace(/\s+/g, " ").trim();
    if (!cleaned || cleaned.length > 40) return false;
    if (!parsePrice(cleaned)) return false;
    const rest = cleaned
      .replace(/(?:лв\.?|bgn|€|eur|\$|usd|£|gbp|ron|lei)/gi, "")
      .replace(/[\d\s\u00a0.,]/g, "");
    return rest === "";
  }

  // Clicking the big price box may land on a container or on an inner span
  // (cents, currency symbol). Climb a few levels and pick the element whose
  // whole text is a single price.
  function resolvePriceElement(clicked) {
    if (!clicked) return clicked;
    let best = clicked;
    let bestLength = -1;
    let node = clicked;
    for (let depth = 0; node && depth < 5; depth += 1) {
      const text = readSelectedPriceText(node);
      if (isSinglePriceText(text) && text.length > bestLength) {
        best = node;
        bestLength = text.length;
      }
      node = node.parentElement;
    }
    return best;
  }

  function makeCandidate(selector, kind, family, baseScore, reasons, warnings = []) {
    return { selector, kind, family, baseScore, reasons: reasons || [], warnings: [...warnings], score: baseScore };
  }

  function scoreCandidate(candidate) {
    let score = candidate.baseScore;
    const selector = candidate.selector;
    const nthCount = (selector.match(/:nth-of-type/g) || []).length;
    if (nthCount) {
      score -= nthCount * 8;
      candidate.warnings.push(`${nthCount}× :nth-of-type — breaks when sibling elements are inserted`);
    }
    const depth = (selector.match(/>/g) || []).length;
    if (depth > 2) score -= (depth - 2) * 2;
    if (selector.length > 60) score -= Math.min(15, Math.floor((selector.length - 60) / 10));
    candidate.score = Math.max(5, Math.min(99, Math.round(score)));
    return candidate;
  }

  function candidatePointsAtElement(candidate, target) {
    try {
      if (candidate.kind === "xpath") {
        const result = document.evaluate(candidate.selector, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
        return result.snapshotLength === 1 && result.snapshotItem(0) === target;
      }
      const list = document.querySelectorAll(candidate.selector);
      return list.length === 1 && list[0] === target;
    } catch {
      return false;
    }
  }

  function segmentFor(node) {
    let segment = node.tagName.toLowerCase();
    const classes = usableClasses(node).slice(0, 2);
    if (classes.length) segment += classes.map((token) => `.${CSS.escape(token)}`).join("");
    if (node.parentElement) {
      const sameTag = [...node.parentElement.children].filter((child) => child.tagName === node.tagName);
      if (sameTag.length > 1) {
        const classKey = classes.join(" ");
        const ambiguous = sameTag.filter((child) => usableClasses(child).slice(0, 2).join(" ") === classKey);
        if (ambiguous.length > 1) segment += `:nth-of-type(${sameTag.indexOf(node) + 1})`;
      }
    }
    return segment;
  }

  function anchorSelectorsFor(node) {
    const out = [];
    const tag = node.tagName.toLowerCase();
    if (node.id) {
      const volatile = hasVolatileId(node.id);
      out.push(makeCandidate(`#${CSS.escape(node.id)}`, "css", "anchored", volatile ? 55 : 72, [volatile ? "ancestor id" : "ancestor unique id"], volatile ? ["anchor id contains a long number or hash"] : []));
    }
    for (const attr of STABLE_PRICE_ATTRS) {
      const value = node.getAttribute?.(attr);
      if (value) {
        out.push(makeCandidate(`[${attr}="${escapeAttrValue(value)}"]`, "css", "anchored", 76, [`ancestor ${attr} attribute`]));
      }
    }
    const classes = usableClasses(node).slice(0, 2);
    if (classes.length) {
      const semantic = classes.some((token) => SEMANTIC_CLASS_RE.test(token));
      out.push(makeCandidate(`${tag}${classes.map((token) => `.${CSS.escape(token)}`).join("")}`, "css", "anchored", semantic ? 66 : 58, [semantic ? "ancestor semantic class" : "ancestor class"]));
    }
    return out;
  }

  function anchoredCandidates(target) {
    const out = [];
    let ancestor = target.parentElement;
    for (let depth = 0; ancestor && depth < 5; depth += 1) {
      const anchors = anchorSelectorsFor(ancestor);
      if (anchors.length) {
        const chain = [];
        let node = target;
        while (node && node !== ancestor) {
          chain.unshift(node);
          node = node.parentElement;
        }
        if (node === ancestor && chain.length >= 1 && chain.length <= 4) {
          const relative = chain.map((item) => segmentFor(item)).join(" > ");
          for (const anchor of anchors) {
            out.push(makeCandidate(`${anchor.selector} > ${relative}`, "css", "anchored", anchor.baseScore - 2, [...anchor.reasons, "anchored path"], anchor.warnings));
            out.push(makeCandidate(`${anchor.selector} ${segmentFor(target)}`, "css", "anchored", anchor.baseScore - 6, [...anchor.reasons, "anchored descendant"], anchor.warnings));
          }
        }
      }
      if (out.length >= 12) break;
      ancestor = ancestor.parentElement;
    }
    return out;
  }

  function generateSelectorCandidates(clicked) {
    const target = resolvePriceElement(clicked);
    const candidates = [];
    const tag = target.tagName.toLowerCase();
    const targetText = readSelectedPriceText(target);
    const targetAmount = parsePrice(targetText)?.amount ?? null;
    const attrValueIsCurrentPrice = (value) => {
      if (targetAmount == null || !/\d/.test(String(value))) return false;
      return parsePrice(String(value))?.amount === targetAmount;
    };

    for (const attr of STABLE_PRICE_ATTRS) {
      const value = target.getAttribute?.(attr);
      if (!value || attrValueIsCurrentPrice(value)) continue;
      candidates.push(makeCandidate(`[${attr}="${escapeAttrValue(value)}"]`, "css", "stable-attr", 84, [`${attr} attribute`])) ;
      const quoted = quotedXpathValue(value);
      if (quoted) candidates.push(makeCandidate(`//${tag}[@${attr}=${quoted}]`, "xpath", "xpath-attr", 66, [`${attr} attribute (XPath)`]));
    }
    for (const attr of target.getAttributeNames?.() || []) {
      if (!attr.startsWith("data-") || STABLE_PRICE_ATTRS.includes(attr)) continue;
      const value = target.getAttribute(attr);
      if (!value || value.length > 40 || /\d{6,}/.test(value) || attrValueIsCurrentPrice(value)) continue;
      candidates.push(makeCandidate(`[${attr}="${escapeAttrValue(value)}"]`, "css", "stable-attr", 68, [`${attr} attribute`]));
    }

    if (target.id) {
      const volatile = hasVolatileId(target.id);
      const warnings = volatile ? ["id contains a long number or hash — may be regenerated"] : [];
      candidates.push(makeCandidate(`#${CSS.escape(target.id)}`, "css", "id", volatile ? 60 : 80, ["unique id"], warnings));
      const classes = usableClasses(target).slice(0, 2);
      if (classes.length) {
        candidates.push(makeCandidate(`${tag}#${CSS.escape(target.id)}${classes.map((token) => `.${CSS.escape(token)}`).join("")}`, "css", "id", volatile ? 55 : 74, ["unique id with tag and class"], warnings));
      }
      const quoted = quotedXpathValue(target.id);
      if (quoted) candidates.push(makeCandidate(`//${tag}[@id=${quoted}]`, "xpath", "xpath-attr", volatile ? 52 : 68, ["id (XPath)"], warnings));
    }

    const classes = usableClasses(target);
    if (classes.length) {
      const semantic = classes.filter((token) => SEMANTIC_CLASS_RE.test(token));
      const combo = classes.slice(0, 3);
      candidates.push(makeCandidate(combo.map((token) => `.${CSS.escape(token)}`).join(""), "css", "class", semantic.length ? 66 : 58, [semantic.length ? "semantic class" : "named class"]));
      candidates.push(makeCandidate(`${tag}${combo.map((token) => `.${CSS.escape(token)}`).join("")}`, "css", "class", semantic.length ? 68 : 60, [semantic.length ? "tag with semantic class" : "tag with class"]));
      for (const token of semantic.slice(0, 3)) {
        candidates.push(makeCandidate(`.${CSS.escape(token)}`, "css", "class", 64, [`semantic class .${token}`]));
        candidates.push(makeCandidate(`${tag}.${CSS.escape(token)}`, "css", "class", 66, [`tag with semantic class .${token}`]));
      }
      if (semantic.length) {
        const quoted = quotedXpathValue(` ${semantic[0]} `);
        if (quoted) {
          candidates.push(makeCandidate(`//${tag}[contains(concat(' ', normalize-space(@class), ' '), ${quoted})]`, "xpath", "xpath-class", 54, [`semantic class .${semantic[0]} (XPath)`], ["long XPath"]));
        }
      }
    }

    candidates.push(...anchoredCandidates(target));

    if (classes.some((token) => SEMANTIC_CLASS_RE.test(token))) {
      const targetSemantic = classes.find((token) => SEMANTIC_CLASS_RE.test(token));
      const targetQuoted = quotedXpathValue(targetSemantic);
      let ancestor = target.parentElement;
      while (ancestor && targetQuoted) {
        const ancestorSemantic = usableClasses(ancestor).find((token) => SEMANTIC_CLASS_RE.test(token));
        const ancestorQuoted = ancestorSemantic ? quotedXpathValue(ancestorSemantic) : null;
        if (ancestorSemantic && ancestorQuoted) {
          candidates.push(makeCandidate(`//${ancestor.tagName.toLowerCase()}[contains(@class, ${ancestorQuoted})]//${tag}[contains(@class, ${targetQuoted})]`, "xpath", "xpath-class", 52, ["semantic ancestor and class (XPath)"]));
          break;
        }
        ancestor = ancestor.parentElement;
      }
    }

    candidates.push(makeCandidate(tag, "css", "tag", 40, ["tag name only"]));
    candidates.push(makeCandidate(cssPath(target), "css", "positional", 25, ["exact structural path"]));

    const seen = new Set();
    const valid = [];
    for (const candidate of candidates) {
      candidate.storageSelector = selectorToStorageValue(candidate.selector, candidate.kind);
      if (seen.has(candidate.storageSelector)) continue;
      if (!candidatePointsAtElement(candidate, target)) continue;
      seen.add(candidate.storageSelector);
      valid.push(scoreCandidate(candidate));
    }
    valid.sort((a, b) => b.score - a.score || a.storageSelector.length - b.storageSelector.length);

    const primary = valid[0] || makeCandidate(cssPath(target), "css", "positional", 25, ["exact structural path"]);
    if (!primary.storageSelector) primary.storageSelector = selectorToStorageValue(primary.selector, primary.kind);
    const fallbacks = [];
    const fallbackFamilies = new Set([primary.family]);
    for (const candidate of valid) {
      if (fallbacks.length >= 3) break;
      if (candidate === primary) continue;
      if (fallbackFamilies.has(candidate.family)) continue;
      fallbacks.push(candidate);
      fallbackFamilies.add(candidate.family);
    }
    for (const candidate of valid) {
      if (fallbacks.length >= 3) break;
      if (candidate === primary || fallbacks.includes(candidate)) continue;
      fallbacks.push(candidate);
    }
    return { target, primary, fallbacks, candidates: valid };
  }

  function parseAdvancedLocator(input) {
    const raw = String(input ?? "").trim();
    if (!raw) return null;

    let text = raw;
    if (text.endsWith(";")) {
      text = text.slice(0, -1).trimEnd();
    }
    if (text.startsWith("await ")) {
      text = text.slice(6).trimStart();
    }

    const prefix = "page.locator(";
    if (!text.startsWith(prefix)) {
      throw new Error("Please paste a plain page.locator(...) value with a CSS or XPath selector.");
    }

    let rest = text.slice(prefix.length).trimStart();
    if (!rest.length) {
      throw new Error("Please paste a plain page.locator(...) value with a CSS or XPath selector.");
    }

    const quote = rest[0];
    if (quote !== "'" && quote !== '"') {
      throw new Error("Please paste a plain page.locator(...) value with a CSS or XPath selector.");
    }

    let selector = "";
    let escaped = false;
    let i = 1;
    for (; i < rest.length; i += 1) {
      const ch = rest[i];
      if (escaped) {
        selector += ch;
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === quote) break;
      selector += ch;
    }

    if (i >= rest.length) {
      throw new Error("Please paste a plain page.locator(...) value with a CSS or XPath selector.");
    }

    const tail = rest.slice(i + 1).trim();
    if (!tail.startsWith(")")) {
      throw new Error("Please paste a plain page.locator(...) value with a CSS or XPath selector.");
    }

    const after = tail.slice(1).trim();
    if (after) {
      throw new Error("Please paste a plain page.locator(...) value with a CSS or XPath selector.");
    }

    const trimmedSelector = selector.trim();
    if (!trimmedSelector) {
      throw new Error("Please paste a plain page.locator(...) value with a CSS or XPath selector.");
    }

    return {
      selector: trimmedSelector,
      kind: trimmedSelector.startsWith("//") || trimmedSelector.startsWith("(") ? "xpath" : "css",
    };
  }

  function selectorToStorageValue(selector, kind) {
    return kind === "xpath" ? `xpath=${selector}` : selector;
  }

  function isXPathSelector(selector) {
    return typeof selector === "string" && selector.startsWith("xpath=");
  }

  function collectPriceText(node) {
    if (!node) return "";
    if (node.nodeType === Node.TEXT_NODE) {
      return node.nodeValue || "";
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return "";
    }

    const tag = node.tagName.toLowerCase();
    if (tag === "script" || tag === "style" || tag === "noscript") {
      return "";
    }

    if (tag === "sup" || tag === "sub") {
      const text = [...node.childNodes].map(collectPriceText).join("").replace(/\s+/g, " ").trim();
      if (/^\d{1,2}$/.test(text)) {
        return `.${text}`;
      }
      return text;
    }

    return [...node.childNodes].map(collectPriceText).join("");
  }

  function readSelectedPriceText(el) {
    return collectPriceText(el).replace(/\s+/g, " ").trim();
  }

  function selectorMatchesExactlyOne(selector, kind) {
    if (!selector) {
      return { ok: false, reason: "No selector was provided." };
    }

    try {
      if (kind === "xpath") {
        const result = document.evaluate(selector, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
        return { ok: result.snapshotLength === 1, count: result.snapshotLength };
      }

      const count = document.querySelectorAll(selector).length;
      return { ok: count === 1, count };
    } catch (error) {
      return { ok: false, reason: error?.message || "Invalid selector syntax." };
    }
  }

  function validateSelectedElementPrice(el) {
    const text = readSelectedPriceText(el);
    const parsed = parsePrice(text);
    if (!parsed) {
      return { ok: false, reason: "The selected element does not look like a price. I need a number plus a currency symbol or code." };
    }
    return { ok: true, text, parsed };
  }

  function suggestProductName() {
    const clean = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
    const tidyCandidate = (value) => {
      let text = clean(value);
      const parts = text.split(/\s*\|\s*/).filter(Boolean);
      if (parts.length > 1 && parts[parts.length - 1].length <= 32) parts.pop();
      text = parts.join(" | ");
      return text.replace(/[\s\-\u2013\u2014|·]+$/u, "").trim();
    };
    const ogTitle = tidyCandidate(document.querySelector('meta[property="og:title"], meta[name="twitter:title"]')?.getAttribute("content"));
    if (ogTitle.length >= 3 && ogTitle.length <= 160) return ogTitle;
    const headings = [...document.querySelectorAll("h1")]
      .map((heading) => tidyCandidate(heading.textContent))
      .filter((text) => text.length >= 3 && text.length <= 160);
    if (headings.length) return headings[0];
    const titleText = clean(document.title);
    if (!titleText) return "";
    const segments = titleText.split(/\s*[|·]\s*/).filter(Boolean);
    return tidyCandidate(segments[0] || titleText).slice(0, 160);
  }

  // ---------- Price parsing ----------
  // Supports "1 299,99 BGN", "1,299.99 €", "$49.90", "49,90"
  function parsePrice(text) {
    const m = text.match(/\d[\d\s\u00a0.,]*\d|\d/);
    if (!m) return null;
    let num = m[0].replace(/[\s\u00a0]/g, "");
    const lastDot = num.lastIndexOf(".");
    const lastComma = num.lastIndexOf(",");
    const sepIdx = Math.max(lastDot, lastComma);

    if (lastDot !== -1 && lastComma !== -1) {
      // both are present → the last one is the decimal separator
      const dec = num[sepIdx];
      const thousands = dec === "." ? "," : ".";
      num = num.split(thousands).join("").replace(dec, ".");
    } else if (sepIdx !== -1) {
      const digitsAfter = num.length - sepIdx - 1;
      const sepCount = (num.match(/[.,]/g) || []).length;
      num = (digitsAfter <= 2 && sepCount === 1)
        ? num.replace(",", ".")          // decimal separator
        : num.replace(/[.,]/g, "");      // thousands separator
    }
    const amount = parseFloat(num);
    if (Number.isNaN(amount)) return null;

    const cur = text.match(/(?:\u043b\u0432\.?|BGN|€|EUR|\$|USD|£|GBP|RON|lei)/i);
    return { amount, currency: cur ? cur[0] : null };
  }

  function detectCurrency(text) {
    const source = String(text ?? "");
    if (/€|EUR/i.test(source)) return "EUR";
    if (/лв\.?|BGN/i.test(source)) return "BGN";
    if (/\$|USD/i.test(source)) return "USD";
    return null;
  }

  function normalizeInputValue(text) {
    const parsed = parsePrice(text);
    if (parsed) {
      return String(parsed.amount);
    }
    return text.trim();
  }

  // ---------- Events ----------
  function onMove(e) {
    hovered = e.target;
    placeBox(hovered);
  }

  function stopSelectionMode({ keepBox = true } = {}) {
    active = false;
    document.removeEventListener("mousemove", onMove, true);
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("keydown", onKey, true);
    banner.remove();
    document.documentElement.style.cursor = "";
    if (!keepBox) {
      hideBox();
      if (!editor) removeBoxViewportListeners();
    }
  }

  function onClick(e) {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    const target = hovered || selectedElement || e.target;
    stopSelectionMode({ keepBox: true });
    openEditor(target);
  }

  function onKey(e) {
    if (e.key === "Escape") stopSelectionMode({ keepBox: false });
  }

  function closeEditor({ keepHighlight = false } = {}) {
    if (editorKeydownHandler) {
      document.removeEventListener("keydown", editorKeydownHandler, true);
      editorKeydownHandler = null;
    }
    if (editor) editor.remove();
    editor = null;
    if (!keepHighlight) {
      hideBox();
      removeBoxViewportListeners();
    }
  }

  function openEditor(el, draftError = "") {
    const resolvedEl = resolvePriceElement(el) || el;
    selectedElement = resolvedEl;

    let selectorInfo;
    try {
      selectorInfo = generateSelectorCandidates(resolvedEl);
    } catch {
      const fallbackSelector = cssPath(resolvedEl);
      selectorInfo = {
        target: resolvedEl,
        primary: { selector: fallbackSelector, kind: "css", family: "positional", score: 25, reasons: ["exact structural path"], warnings: [], storageSelector: fallbackSelector },
        fallbacks: [],
        candidates: [],
      };
    }
    const previousDraft = currentDraft && currentDraft.element === resolvedEl ? currentDraft : null;
    const chosenSelector = previousDraft?.selectedSelectorValue || selectorInfo.primary.storageSelector;

    const rawText = readSelectedPriceText(resolvedEl) || (resolvedEl?.innerText || resolvedEl?.textContent || "").trim().replace(/\s+/g, " ");
    const parsed = rawText ? parsePrice(rawText) : null;
    const initialValue = rawText ? normalizeInputValue(rawText) : "";
    const initialCurrency = rawText ? (detectCurrency(parsed?.currency || rawText) || "") : "";
    const suggestedName = previousDraft?.productName || suggestProductName();

    currentDraft = {
      element: resolvedEl,
      selector: chosenSelector,
      selectorCandidates: selectorInfo.candidates,
      selectedSelectorValue: chosenSelector,
      useFallbackSelectors: previousDraft?.useFallbackSelectors ?? true,
      selectorExpanded: previousDraft?.selectorExpanded ?? false,
      selectedText: rawText,
      initialValue,
      initialCurrency,
      productName: suggestedName,
      error: draftError,
    };

    closeEditor({ keepHighlight: false });
    showBox(resolvedEl);
    addBoxViewportListeners();

    editor = document.createElement("div");
    Object.assign(editor.style, {
      position: "fixed",
      inset: "0",
      zIndex: 2147483647,
      background: "rgba(17,24,39,.35)",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      padding: "16px",
      boxSizing: "border-box",
    });
    editor.id = "pricepatrol-editor-overlay";
    editor.setAttribute("role", "dialog");
    editor.setAttribute("aria-modal", "true");

    const panel = document.createElement("div");
    Object.assign(panel.style, {
      width: "min(420px, 100%)",
      background: "#fff",
      borderRadius: "12px",
      padding: "16px",
      boxShadow: "0 20px 60px rgba(0,0,0,.24)",
      maxHeight: "calc(100vh - 32px)",
      overflowY: "auto",
      font: "14px system-ui, sans-serif",
      color: "#111827",
    });

    const title = document.createElement("h2");
    title.id = "pricepatrol-editor-title";
    editor.setAttribute("aria-labelledby", "pricepatrol-editor-title");
    title.textContent = rawText ? "Confirm the record" : "Enter the value manually";
    Object.assign(title.style, { margin: "0 0 8px", fontSize: "18px" });

    const note = document.createElement("p");
    note.textContent = rawText
      ? "Edit the value if needed. Product name is required (a suggestion is prefilled). Currency is optional."
      : "The element has no text. Enter a value and a product name (required); currency is optional.";
    Object.assign(note.style, { margin: "0 0 12px", color: "#4b5563", lineHeight: "1.4" });

    const error = document.createElement("div");
    error.id = "pricepatrol-error";
    Object.assign(error.style, {
      display: draftError ? "block" : "none",
      marginBottom: "12px",
      color: "#b91c1c",
      background: "#fef2f2",
      border: "1px solid #fecaca",
      borderRadius: "8px",
      padding: "8px 10px",
    });
    error.textContent = draftError;

    const preview = document.createElement("div");
    Object.assign(preview.style, {
      marginBottom: "12px",
      padding: "10px",
      background: "#f9fafb",
      border: "1px solid #e5e7eb",
      borderRadius: "8px",
      color: "#374151",
      lineHeight: "1.35",
    });
    preview.innerHTML = rawText
      ? `<strong style="display:block;margin-bottom:4px;">Selected value</strong>`
      : `<strong style="display:block;margin-bottom:4px;">Manual entry</strong>`;
    const previewText = document.createElement("div");
    previewText.textContent = rawText || "No text on the element";
    preview.append(previewText);

    const fieldWrap = (labelText) => {
      const wrap = document.createElement("label");
      wrap.style.display = "block";
      wrap.style.marginBottom = "10px";

      const label = document.createElement("div");
      label.textContent = labelText;
      Object.assign(label.style, { fontSize: "12px", fontWeight: "600", marginBottom: "6px", color: "#374151" });
      wrap.append(label);
      return wrap;
    };

    const valueWrap = fieldWrap("Value");
    const valueInput = document.createElement("input");
    valueInput.type = "text";
    valueInput.value = currentDraft.initialValue;
    Object.assign(valueInput.style, {
      width: "100%",
      boxSizing: "border-box",
      padding: "10px 12px",
      border: "1px solid #d1d5db",
      borderRadius: "8px",
      fontSize: "14px",
    });
    valueWrap.append(valueInput);

    const advancedWrap = fieldWrap("Paste your own selector (optional)");
    const advancedHint = document.createElement("div");
    advancedHint.textContent = "Paste page.locator('...') copied from SelectorsHub. CSS stays plain; XPath is stored as xpath=... A pasted selector overrides the suggestion and any manual edit below.";
    Object.assign(advancedHint.style, {
      marginBottom: "6px",
      color: "#6b7280",
      fontSize: "12px",
      lineHeight: "1.35",
    });
    const advancedInput = document.createElement("input");
    advancedInput.id = "pricepatrol-editor-advanced-selector";
    advancedInput.type = "text";
    advancedInput.placeholder = "page.locator('[data-test=\"main-price\"]')";
    Object.assign(advancedInput.style, {
      width: "100%",
      boxSizing: "border-box",
      padding: "10px 12px",
      border: "1px solid #d1d5db",
      borderRadius: "8px",
      fontSize: "14px",
    });
    advancedWrap.append(advancedHint, advancedInput);

    const selectorWrap = document.createElement("div");
    selectorWrap.style.marginBottom = "10px";
    const selectorHeader = document.createElement("div");
    Object.assign(selectorHeader.style, {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "8px",
      marginBottom: "6px",
    });
    const selectorLabel = document.createElement("span");
    selectorLabel.textContent = "Price selector";
    Object.assign(selectorLabel.style, { fontSize: "12px", fontWeight: "600", color: "#374151" });
    const selectorToggle = document.createElement("button");
    selectorToggle.type = "button";
    selectorToggle.setAttribute("aria-expanded", "false");
    selectorToggle.setAttribute("aria-controls", "pricepatrol-selector-details");
    Object.assign(selectorToggle.style, {
      width: "100%",
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "8px",
      marginTop: "8px",
      border: "1px solid #cbd5e1",
      borderRadius: "8px",
      padding: "9px 12px",
      cursor: "pointer",
      textAlign: "left",
    });
    // Host pages often restyle buttons aggressively; pin the essentials.
    selectorToggle.style.setProperty("font-family", "system-ui, sans-serif", "important");
    selectorToggle.style.setProperty("font-size", "13px", "important");
    selectorToggle.style.setProperty("font-weight", "600", "important");
    selectorToggle.style.setProperty("color", "#1f2937", "important");
    selectorToggle.style.setProperty("background-color", "#f8fafc", "important");
    const selectorToggleLabel = document.createElement("span");
    selectorToggleLabel.textContent = "Advanced / Manual";
    selectorToggleLabel.style.setProperty("color", "#1f2937", "important");
    selectorToggleLabel.style.setProperty("font-size", "13px", "important");
    const selectorToggleHint = document.createElement("span");
    selectorToggleHint.textContent = "paste, pick a suggestion, or edit";
    selectorToggleHint.style.setProperty("color", "#6b7280", "important");
    selectorToggleHint.style.setProperty("font-size", "12px", "important");
    selectorToggleHint.style.setProperty("font-weight", "400", "important");
    selectorToggleHint.style.marginLeft = "8px";
    const selectorToggleText = document.createElement("span");
    selectorToggleText.append(selectorToggleLabel, selectorToggleHint);
    const selectorToggleChevron = document.createElement("span");
    selectorToggleChevron.textContent = "\u25BE";
    selectorToggleChevron.style.setProperty("color", "#374151", "important");
    selectorToggleChevron.style.setProperty("font-size", "14px", "important");
    selectorToggle.append(selectorToggleText, selectorToggleChevron);
    selectorHeader.append(selectorLabel);
    selectorWrap.append(selectorHeader);

    const selectorSummary = document.createElement("div");
    Object.assign(selectorSummary.style, {
      display: "flex",
      alignItems: "center",
      gap: "8px",
      background: "#f9fafb",
      border: "1px solid #e5e7eb",
      borderRadius: "8px",
      padding: "8px 10px",
    });
    const selectorSummaryText = document.createElement("span");
    selectorSummaryText.textContent = chosenSelector;
    selectorSummaryText.title = chosenSelector;
    Object.assign(selectorSummaryText.style, {
      fontFamily: "ui-monospace, monospace",
      fontSize: "12px",
      color: "#1f2937",
      whiteSpace: "nowrap",
      overflow: "hidden",
      textOverflow: "ellipsis",
      flex: "1",
      minWidth: "0",
    });
    const recommendedBadge = document.createElement("span");
    recommendedBadge.textContent = "Recommended";
    Object.assign(recommendedBadge.style, {
      background: "#dcfce7",
      color: "#166534",
      fontSize: "11px",
      fontWeight: "600",
      padding: "2px 8px",
      borderRadius: "999px",
      whiteSpace: "nowrap",
    });
    const selectorScoreText = document.createElement("span");
    Object.assign(selectorScoreText.style, { color: "#6b7280", fontSize: "12px", whiteSpace: "nowrap" });
    selectorSummary.append(selectorSummaryText, recommendedBadge, selectorScoreText);
    selectorSummary.style.cursor = "pointer";
    selectorWrap.append(selectorSummary);
    selectorWrap.append(selectorToggle);
    const selectorCaption = document.createElement("div");
    selectorCaption.textContent = "The recommended selector above is used automatically — open Advanced / Manual only if you want a different one.";
    Object.assign(selectorCaption.style, {
      marginTop: "6px",
      color: "#6b7280",
      fontSize: "12px",
      lineHeight: "1.35",
    });
    selectorWrap.append(selectorCaption);

    const selectorDetails = document.createElement("div");
    selectorDetails.id = "pricepatrol-selector-details";
    selectorDetails.style.display = "none";
    selectorWrap.append(selectorDetails);

    function setSelectorExpanded(open) {
      selectorDetails.style.display = open ? "block" : "none";
      selectorToggle.setAttribute("aria-expanded", String(open));
      selectorToggleChevron.textContent = open ? "\u25B4" : "\u25BE";
      currentDraft.selectorExpanded = open;
    }
    function toggleSelectorExpanded() {
      setSelectorExpanded(selectorDetails.style.display === "none");
    }
    selectorToggle.addEventListener("click", toggleSelectorExpanded);
    selectorSummary.addEventListener("click", toggleSelectorExpanded);

    const selectorHint = document.createElement("div");
    selectorHint.textContent = "All suggestions point at the marked element. Pick one or edit the selector below; the others are stored as fallbacks.";
    Object.assign(selectorHint.style, {
      margin: "8px 0 6px",
      color: "#6b7280",
      fontSize: "12px",
      lineHeight: "1.35",
    });
    selectorDetails.append(selectorHint, advancedWrap);
    const displayCandidates = selectorInfo.candidates.slice(0, 5);
    if (!displayCandidates.length) displayCandidates.push(selectorInfo.primary);
    for (const candidate of displayCandidates) {
      const row = document.createElement("label");
      Object.assign(row.style, {
        display: "flex",
        gap: "8px",
        alignItems: "flex-start",
        marginBottom: "6px",
        fontSize: "12px",
        color: "#1f2937",
        cursor: "pointer",
      });
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "pricepatrol-selector-candidate";
      radio.value = candidate.storageSelector;
      radio.checked = candidate.storageSelector === chosenSelector;
      radio.style.marginTop = "2px";
      const textWrap = document.createElement("span");
      const selectorText = document.createElement("span");
      selectorText.textContent = candidate.storageSelector;
      Object.assign(selectorText.style, { fontFamily: "ui-monospace, monospace", fontSize: "12px", wordBreak: "break-all" });
      const metaText = document.createElement("span");
      const notes = [...(candidate.reasons || []), ...(candidate.warnings || [])].filter(Boolean).join(" · ");
      const recommendedNote = candidate.storageSelector === selectorInfo.primary.storageSelector ? " · recommended" : "";
      metaText.textContent = ` · ${candidate.score ?? "—"}/100${recommendedNote}${notes ? ` · ${notes}` : ""}`;
      Object.assign(metaText.style, { color: "#6b7280" });
      textWrap.append(selectorText, metaText);
      row.append(radio, textWrap);
      selectorDetails.append(row);
    }

    const selectorEditWrap = fieldWrap("Selected selector (editable)");
    const selectorEditInput = document.createElement("input");
    selectorEditInput.type = "text";
    selectorEditInput.id = "pricepatrol-editor-selector-text";
    selectorEditInput.value = chosenSelector;
    selectorEditInput.spellcheck = false;
    Object.assign(selectorEditInput.style, {
      width: "100%",
      boxSizing: "border-box",
      padding: "10px 12px",
      border: "1px solid #d1d5db",
      borderRadius: "8px",
      fontSize: "12px",
      fontFamily: "ui-monospace, monospace",
    });
    const selectorEditHint = document.createElement("div");
    selectorEditHint.textContent = "CSS, xpath=... or page.locator('...') — must match exactly the marked element.";
    Object.assign(selectorEditHint.style, { marginTop: "4px", color: "#6b7280", fontSize: "12px", lineHeight: "1.35" });
    selectorEditWrap.append(selectorEditInput, selectorEditHint);
    selectorDetails.append(selectorEditWrap);

    function syncSelectorSummary() {
      const value = selectorEditInput.value.trim() || chosenSelector;
      selectorSummaryText.textContent = value;
      selectorSummaryText.title = value;
      const match = (selectorInfo.candidates || []).find((candidate) => candidate.storageSelector === value);
      recommendedBadge.style.display = selectorInfo.primary.storageSelector === value ? "" : "none";
      selectorScoreText.textContent = match ? `${match.score}/100` : "";
    }
    for (const radio of selectorDetails.querySelectorAll('input[name="pricepatrol-selector-candidate"]')) {
      radio.addEventListener("change", () => {
        selectorEditInput.value = radio.value;
        syncSelectorSummary();
      });
    }
    selectorEditInput.addEventListener("input", syncSelectorSummary);
    syncSelectorSummary();
    setSelectorExpanded(currentDraft.selectorExpanded === true);

    const selectorFallbackLabel = document.createElement("label");
    Object.assign(selectorFallbackLabel.style, {
      display: "flex",
      gap: "8px",
      alignItems: "flex-start",
      marginTop: "2px",
      marginBottom: "10px",
      fontSize: "13px",
      color: "#374151",
      cursor: "pointer",
    });
    const selectorFallbackInput = document.createElement("input");
    selectorFallbackInput.type = "checkbox";
    selectorFallbackInput.id = "pricepatrol-editor-use-fallbacks";
    selectorFallbackInput.checked = currentDraft.useFallbackSelectors;
    selectorFallbackInput.style.marginTop = "2px";
    const selectorFallbackText = document.createElement("span");
    selectorFallbackText.textContent = "Use other suggestions as fallbacks if the main selector stops working";
    selectorFallbackLabel.append(selectorFallbackInput, selectorFallbackText);
    selectorDetails.append(selectorFallbackLabel);

    const currencyWrap = fieldWrap("Currency");
    const currencySelect = document.createElement("select");
    const currencyPlaceholder = document.createElement("option");
    currencyPlaceholder.value = "";
    currencyPlaceholder.textContent = "Select currency";
    currencySelect.append(currencyPlaceholder);
    for (const currency of CURRENCIES) {
      const option = document.createElement("option");
      option.value = currency;
      option.textContent = currency;
      currencySelect.append(option);
    }
    currencySelect.value = currentDraft.initialCurrency;
    Object.assign(currencySelect.style, {
      width: "100%",
      boxSizing: "border-box",
      padding: "10px 12px",
      border: "1px solid #d1d5db",
      borderRadius: "8px",
      fontSize: "14px",
      background: "#fff",
    });
    currencySelect.style.setProperty("font-family", "system-ui, sans-serif", "important");
    currencySelect.style.setProperty("font-size", "14px", "important");
    currencySelect.style.setProperty("color", "#111827", "important");
    currencySelect.style.setProperty("background-color", "#fff", "important");
    currencyWrap.append(currencySelect);

    const nameWrap = fieldWrap("Product name *");
    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.required = true;
    nameInput.setAttribute("aria-required", "true");
    nameInput.autocomplete = "off";
    nameInput.value = currentDraft.productName || "";
    nameInput.title = nameInput.value;
    nameInput.placeholder = "e.g. Samsung Galaxy S24";
    Object.assign(nameInput.style, {
      width: "100%",
      boxSizing: "border-box",
      padding: "10px 12px",
      border: "1px solid #d1d5db",
      borderRadius: "8px",
      fontSize: "14px",
    });
    nameWrap.append(nameInput);

    const screenshotWrap = document.createElement("label");
    Object.assign(screenshotWrap.style, {
      display: "flex",
      gap: "8px",
      alignItems: "flex-start",
      marginBottom: "10px",
      fontSize: "13px",
      color: "#374151",
      cursor: "pointer",
    });
    const screenshotInput = document.createElement("input");
    screenshotInput.type = "checkbox";
    screenshotInput.id = "pricepatrol-editor-screenshot-always";
    screenshotInput.style.marginTop = "2px";
    const screenshotLabel = document.createElement("span");
    screenshotLabel.textContent = "Screenshot on every check, even if the price is unchanged (uses more storage)";
    screenshotWrap.append(screenshotInput, screenshotLabel);

    const actions = document.createElement("div");
    Object.assign(actions.style, {
      display: "flex",
      gap: "8px",
      justifyContent: "flex-end",
      marginTop: "14px",
    });

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.textContent = "Cancel";
    Object.assign(cancelBtn.style, {
      padding: "10px 14px",
      borderRadius: "8px",
      border: "1px solid #d1d5db",
      background: "#fff",
      color: "#374151",
    });
    // Ensure host page styles cannot hide the button text
    cancelBtn.style.setProperty('color', '#374151', 'important');
    cancelBtn.style.setProperty('background', '#fff', 'important');
    cancelBtn.style.setProperty('border', '1px solid #d1d5db', 'important');
    
    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.textContent = "Save";
    Object.assign(saveBtn.style, {
      padding: "10px 14px",
      borderRadius: "8px",
      border: "0",
      background: "#2563eb",
      color: "#fff",
      fontWeight: "600",
    });
    // Ensure host page styles cannot hide the button text
    saveBtn.style.setProperty('color', '#fff', 'important');
    saveBtn.style.setProperty('background', '#2563eb', 'important');
    saveBtn.style.setProperty('border', '0', 'important');

    async function submit() {
      const value = valueInput.value.trim();
      const productName = nameInput.value.trim();
      const currency = currencySelect.value || null;

      if (!value) {
        error.textContent = "Enter a value.";
        error.style.display = "block";
        valueInput.focus();
        return;
      }

      if (!productName) {
        error.textContent = "Enter a product name.";
        error.style.display = "block";
        nameInput.focus();
        nameInput.select();
        return;
      }

      const advancedValue = advancedInput.value.trim();
      const useFallbacks = selectorFallbackInput.checked;
      let selector;
      let parsedLocator = null;
      let editedSelectorValue = "";
      if (advancedValue) {
        try {
          parsedLocator = parseAdvancedLocator(advancedValue);
        } catch (parseError) {
          error.textContent = parseError?.message || "Please paste a plain page.locator(...) value with a CSS or XPath selector.";
          error.style.display = "block";
          setSelectorExpanded(true);
          advancedInput.focus();
          return;
        }
        selector = selectorToStorageValue(parsedLocator.selector, parsedLocator.kind);
      } else {
        editedSelectorValue = selectorEditInput.value.trim();
        if (!editedSelectorValue) {
          const checkedRadio = panel.querySelector('input[name="pricepatrol-selector-candidate"]:checked');
          editedSelectorValue = checkedRadio?.value || currentDraft.selectedSelectorValue || currentDraft.selector || "";
        }
        if (!editedSelectorValue) {
          error.textContent = "Enter a selector or pick a suggestion.";
          error.style.display = "block";
          setSelectorExpanded(true);
          selectorEditInput.focus();
          return;
        }
        if (editedSelectorValue.startsWith("page.locator(") || editedSelectorValue.startsWith("await ")) {
          try {
            parsedLocator = parseAdvancedLocator(editedSelectorValue);
          } catch (parseError) {
            error.textContent = parseError?.message || "Please enter a plain CSS selector, xpath=... value, or page.locator('...').";
            error.style.display = "block";
            setSelectorExpanded(true);
            selectorEditInput.focus();
            return;
          }
          selector = selectorToStorageValue(parsedLocator.selector, parsedLocator.kind);
        } else if (isXPathSelector(editedSelectorValue)) {
          parsedLocator = { selector: editedSelectorValue.slice("xpath=".length), kind: "xpath" };
          selector = editedSelectorValue;
        } else if (editedSelectorValue.startsWith("//") || editedSelectorValue.startsWith("(")) {
          parsedLocator = { selector: editedSelectorValue, kind: "xpath" };
          selector = selectorToStorageValue(parsedLocator.selector, parsedLocator.kind);
        } else {
          parsedLocator = { selector: editedSelectorValue, kind: "css" };
          selector = editedSelectorValue;
        }
      }

      const validation = selectorMatchesExactlyOne(parsedLocator.selector, parsedLocator.kind);
      if (!validation.ok) {
        const reason = validation.reason || `Expected exactly 1 matching element, found ${validation.count ?? 0}.`;
        error.textContent = reason;
        error.style.display = "block";
        if (advancedValue) { setSelectorExpanded(true); advancedInput.focus(); }
        else if (editedSelectorValue) { setSelectorExpanded(true); selectorEditInput.focus(); }
        return;
      }

      const matchedElement = parsedLocator.kind === "xpath"
        ? document.evaluate(parsedLocator.selector, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null).snapshotItem(0)
        : document.querySelector(parsedLocator.selector);
      const priceCheck = validateSelectedElementPrice(matchedElement);
      if (!priceCheck.ok) {
        error.textContent = priceCheck.reason;
        error.style.display = "block";
        if (advancedValue) { setSelectorExpanded(true); advancedInput.focus(); }
        else if (editedSelectorValue) { setSelectorExpanded(true); selectorEditInput.focus(); }
        return;
      }

      currentDraft.productName = productName;
      currentDraft.selectedSelectorValue = selector;
      currentDraft.useFallbackSelectors = useFallbacks;
      const fallbackSelectors = [];
      if (useFallbacks) {
        const candidates = currentDraft.selectorCandidates || [];
        const chosenCandidate = candidates.find((candidate) => candidate.storageSelector === selector);
        const usedFamilies = new Set(chosenCandidate?.family ? [chosenCandidate.family] : []);
        for (const candidate of candidates) {
          if (fallbackSelectors.length >= 3) break;
          if (!candidate.storageSelector || candidate.storageSelector === selector) continue;
          if (usedFamilies.has(candidate.family)) continue;
          fallbackSelectors.push(candidate.storageSelector);
          usedFamilies.add(candidate.family);
        }
        for (const candidate of candidates) {
          if (fallbackSelectors.length >= 3) break;
          if (!candidate.storageSelector || candidate.storageSelector === selector) continue;
          if (fallbackSelectors.includes(candidate.storageSelector)) continue;
          fallbackSelectors.push(candidate.storageSelector);
        }
      }

      const parsed = parsePrice(value);
      const payload = {
        productUrl: location.href,
        pageTitle: document.title,
        selector,
        productName,
        priceText: value,
        selectedText: currentDraft.selectedText,
        currency,
        price: {
          amount: parsed ? parsed.amount : null,
          currency,
        },
        fallbackSelectors,
        screenshotOnEveryCheck: screenshotInput.checked,
        capturedAt: new Date().toISOString(),
        viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
      };

      closeEditor({ keepHighlight: false });
      hideBox();

      // Give the DOM a moment to return to normal before the screenshot.
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      await new Promise((r) => setTimeout(r, 80));

      const statusToast = toast("Saving to GitHub…", true, 0);
      let res;
      try {
        res = await api.runtime.sendMessage({ type: "PRICE_PICKED", payload });
      } catch (e) {
        res = { ok: false, error: e.message };
      }

      if (res?.ok) {
        updateToast(statusToast, `Saved: ${productName} — ${value}${currency ? ` ${currency}` : ""}. Price check started; follow it in the popup.`, true, 6000);
      } else {
        const errorMessage = res?.error || "unknown";
        updateToast(statusToast, "Error: " + errorMessage, false, 5000);
        openEditor(currentDraft.element, errorMessage);
        const reopenedValue = document.querySelector("#pricepatrol-editor-value");
        if (reopenedValue) reopenedValue.value = value;
        const reopenedName = document.querySelector("#pricepatrol-editor-name");
        if (reopenedName) reopenedName.value = productName;
        const reopenedCurrency = document.querySelector("#pricepatrol-editor-currency");
        if (reopenedCurrency) reopenedCurrency.value = currency;
        const reopenedAdvanced = document.querySelector("#pricepatrol-editor-advanced-selector");
        if (reopenedAdvanced) reopenedAdvanced.value = advancedValue;
        if (advancedValue) {
          const reopenedToggle = document.querySelector('[aria-controls="pricepatrol-selector-details"]');
          if (reopenedToggle && reopenedToggle.getAttribute("aria-expanded") !== "true") reopenedToggle.click();
        }
        const reopenedScreenshot = document.querySelector("#pricepatrol-editor-screenshot-always");
        if (reopenedScreenshot) reopenedScreenshot.checked = screenshotInput.checked;
      }
    }

    valueInput.id = "pricepatrol-editor-value";
    currencySelect.id = "pricepatrol-editor-currency";
    nameInput.id = "pricepatrol-editor-name";

    saveBtn.addEventListener("click", submit);
    cancelBtn.addEventListener("click", () => {
      closeEditor({ keepHighlight: false });
      hideBox();
    });

    valueInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") submit();
    });
    nameInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") submit();
    });

    actions.append(cancelBtn, saveBtn);
    panel.append(title, note, error, preview, valueWrap, currencyWrap, nameWrap, screenshotWrap, selectorWrap, actions);
    editor.append(panel);

    editor.addEventListener("click", (event) => {
      if (event.target === editor) closeEditor({ keepHighlight: false });
    });
    editorKeydownHandler = (event) => {
      if (!editor) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        const returnTo = selectedElement;
        closeEditor({ keepHighlight: false });
        if (returnTo) {
          try {
            returnTo.tabIndex = -1;
            returnTo.focus({ preventScroll: true });
          } catch { /* element may not be focusable */ }
        }
        return;
      }
      if (event.key === "Enter" && (event.target === selectorEditInput || event.target === advancedInput)) {
        event.preventDefault();
        event.stopPropagation();
        submit();
        return;
      }
      if (event.key !== "Tab") return;
      const focusables = [...editor.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')]
        .filter((el) => el.getClientRects().length > 0);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables.at(-1);
      if (!editor.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", editorKeydownHandler, true);
    document.documentElement.append(editor);
    valueInput.focus();
    valueInput.select();
  }

  function start() {
    if (active) return;
    active = true;
    hovered = null;
    ensureEditorStyles();
    addBoxViewportListeners();
    document.documentElement.append(box, banner);
    document.documentElement.style.cursor = "crosshair";
    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKey, true);
  }

  window.__pricePatrol = { start, generateSelectorCandidates, resolvePriceElement };
  start();
})();
