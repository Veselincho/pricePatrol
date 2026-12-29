import { getSettings } from "./github.js";
import { storageSet } from "./api.js";

const repoInput = document.getElementById("repo");
const branchInput = document.getElementById("branch");
const tokenInput = document.getElementById("token");
const saveBtn = document.getElementById("save");
const statusEl = document.getElementById("status");
const openPopupBtn = document.getElementById("open-popup");
const tokenToggleBtn = document.getElementById("token-toggle");

function setStatus(message, kind = "") {
  statusEl.textContent = message || "";
  statusEl.dataset.kind = kind;
}

function normalizeRepoInput(value) {
  const cleaned = String(value ?? "")
    .trim()
    .replace(/^https:\/\/github\.com\//i, "")
    .replace(/\.git$/i, "")
    .replace(/\/$/, "");
  return /^[^/\s]+\/[^/\s]+$/.test(cleaned) ? cleaned : null;
}

function normalizeBranch(value) {
  return String(value ?? "").trim() || "main";
}

async function load() {
  const settings = await getSettings();
  repoInput.value = settings.githubRepo || "";
  branchInput.value = settings.githubBranch || "main";
  tokenInput.value = settings.githubToken || "";
}

saveBtn.addEventListener("click", async () => {
  setStatus("");
  const githubRepo = normalizeRepoInput(repoInput.value);
  const githubBranch = normalizeBranch(branchInput.value);
  const githubToken = tokenInput.value.trim();

  if (!githubRepo) {
    setStatus("Please enter a GitHub repository in owner/repo format (e.g. Veselincho/pricePatrol).", "error");
    repoInput.focus();
    return;
  }
  repoInput.value = githubRepo;

  if (!githubToken) {
    setStatus("Please enter a GitHub Personal Access Token.", "error");
    tokenInput.focus();
    return;
  }

  await storageSet({ githubRepo, githubBranch, githubToken });
  setStatus("Settings saved.", "success");
});

tokenToggleBtn?.addEventListener("click", () => {
  const show = tokenInput.type === "password";
  tokenInput.type = show ? "text" : "password";
  tokenToggleBtn.textContent = show ? "Hide token" : "Show token";
  tokenInput.focus();
});

openPopupBtn.addEventListener("click", () => {
  window.close();
});

load().catch((error) => {
  setStatus(error?.message || String(error), "error");
});
