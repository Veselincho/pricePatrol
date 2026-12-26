export async function createBrowser({ headless = false } = {}) {
  const engine = process.env.BROWSER_ENGINE || "camoufox";
  if (engine === "playwright") {
    const { firefox } = await import("playwright");
    return firefox.launch({ headless });
  }
  if (engine !== "camoufox") {
    throw new Error("BROWSER_ENGINE must be camoufox or playwright");
  }

  // Proxy routing is applied per browser context (see proxy.js /
  // browser.js), not at launch, so one process can mix direct and proxied
  // attempts. Credentials come from env secrets only and are never logged.
  const { Camoufox } = await import("camoufox-js");
  console.log(`Camoufox launch: headless="virtual", route=${torEnabled() ? "tor via Privoxy (per context)" : "per-context (direct/proxy)"}`);
  return Camoufox({
    headless: "virtual",
    i_know_what_im_doing: true,
    humanize: true,
    os: "windows",
    locale: "bg-BG",
    config: { timezone: "Europe/Sofia" },
    geoip: false,
    block_images: false,
  });
}

export function torEnabled() {
  return process.env.USE_TOR === "true"
    && process.env.TOR_READY === "true"
    && (process.env.BROWSER_ENGINE || "camoufox") === "camoufox";
}
