// ── State ───────────────────────────────────────────────────

let allBookmarkFolders = [];
let currentUrls = [];

const byId = (id) => document.getElementById(id);

// ── Init ────────────────────────────────────────────────────

document.addEventListener("DOMContentLoaded", async () => {
  await refreshVpnStatus();
  await loadProtectedUrls();
  await loadBookmarkFolders();
  await loadProtectedFolders();
  refreshStats();

  byId("addUrlBtn").addEventListener("click", addUrl);
  byId("urlInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") addUrl();
  });
  byId("addFolderBtn").addEventListener("click", addFolder);
  byId("recheckBtn").addEventListener("click", async () => {
    byId("statusText").textContent = "Checking...";
    await refreshVpnStatus();
  });

  byId("addCurrentBtn").addEventListener("click", addCurrentSite);
  byId("pasteBtn").addEventListener("click", pasteFromClipboard);
  byId("urlFilter").addEventListener("input", () => renderUrlList(currentUrls));
  byId("exportBtn").addEventListener("click", exportLists);
  byId("importBtn").addEventListener("click", () => byId("importFile").click());
  byId("importFile").addEventListener("change", importLists);
});

// ── Helpers ─────────────────────────────────────────────────

function normalizeInput(value) {
  return value.trim().toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/+$/, "");
}

function appendEmpty(list, text) {
  const li = document.createElement("li");
  li.className = "empty-msg";
  li.textContent = text;
  list.appendChild(li);
}

function flashMsg(el, text) {
  if (!el) return;
  el.textContent = text;
  clearTimeout(el._timer);
  el._timer = setTimeout(() => { el.textContent = ""; }, 2500);
}

async function refreshStats() {
  try {
    const stats = await chrome.runtime.sendMessage({ type: "getStats" });
    const n = (stats && stats.total) || 0;
    byId("statsLine").textContent = n
      ? `${n} domain${n === 1 ? "" : "s"} protected`
      : "";
  } catch { /* background may be waking up */ }
}

// ── VPN Status ──────────────────────────────────────────────

async function refreshVpnStatus() {
  const status = await chrome.runtime.sendMessage({ type: "recheckVpn" });
  const dot = byId("statusDot");
  const text = byId("statusText");
  const details = byId("vpnDetails");

  details.textContent = "";

  if (status && status.connected) {
    dot.className = "status-dot on";
    text.textContent = "Mullvad Connected";
    appendDetail(details, "IP: " + (status.ip || "?"));
    appendDetail(details, " | Server: " + (status.mullvadServer || "unknown"));
    appendDetail(details, " | Location: " + (status.city || "?") + ", " + (status.country || "?"));
  } else {
    dot.className = "status-dot off";
    text.textContent = "Not Connected";
    if (status && status.error) {
      details.textContent = "Check failed: " + status.error;
    } else if (status && status.ip) {
      details.textContent = "IP: " + status.ip + " (not a Mullvad exit)";
    } else {
      details.textContent = "Mullvad VPN is not active";
    }
  }
}

function appendDetail(parent, text) {
  const span = document.createElement("span");
  span.textContent = text;
  parent.appendChild(span);
}

// ── Protected URLs ──────────────────────────────────────────

async function loadProtectedUrls() {
  const { protectedUrls = [] } = await chrome.storage.sync.get("protectedUrls");
  renderUrlList(protectedUrls);
}

function renderUrlList(urls) {
  currentUrls = urls;
  const list = byId("urlList");
  const filter = byId("urlFilter");

  filter.hidden = urls.length <= 6;
  const query = filter.hidden ? "" : filter.value.trim().toLowerCase();
  const shown = query ? urls.filter(u => u.toLowerCase().includes(query)) : urls;

  list.textContent = "";

  if (urls.length === 0) {
    appendEmpty(list, "No protected URLs yet — try “Add current site”.");
    return;
  }
  if (shown.length === 0) {
    appendEmpty(list, "No matches.");
    return;
  }

  for (const url of shown) list.appendChild(urlItem(url));
}

function urlItem(url) {
  const li = document.createElement("li");

  const span = document.createElement("span");
  span.className = "url-text";
  span.textContent = url;
  span.title = "Click to edit";
  span.addEventListener("click", () => startEdit(li, url));

  const btn = document.createElement("button");
  btn.className = "remove-btn";
  btn.textContent = "×";
  btn.title = "Remove";
  btn.addEventListener("click", () => removeUrl(url));

  li.appendChild(span);
  li.appendChild(btn);
  return li;
}

function startEdit(li, oldUrl) {
  li.textContent = "";
  li.classList.add("editing");

  const input = document.createElement("input");
  input.className = "edit-input";
  input.value = oldUrl;

  let done = false;
  const commit = async () => {
    if (done) return;
    done = true;
    const next = normalizeInput(input.value);
    if (!next || next === oldUrl) { renderUrlList(currentUrls); return; }
    await replaceUrl(oldUrl, next);
  };

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") commit();
    else if (e.key === "Escape") { done = true; renderUrlList(currentUrls); }
  });
  input.addEventListener("blur", commit);

  li.appendChild(input);
  input.focus();
  input.select();
}

async function addUrl() {
  const input = byId("urlInput");
  const url = normalizeInput(input.value);
  if (!url) return;

  const { protectedUrls = [] } = await chrome.storage.sync.get("protectedUrls");
  if (!protectedUrls.includes(url)) {
    protectedUrls.push(url);
    await chrome.storage.sync.set({ protectedUrls });
    renderUrlList(protectedUrls);
    refreshStats();
  }
  input.value = "";
}

async function removeUrl(url) {
  let { protectedUrls = [] } = await chrome.storage.sync.get("protectedUrls");
  protectedUrls = protectedUrls.filter(u => u !== url);
  await chrome.storage.sync.set({ protectedUrls });
  renderUrlList(protectedUrls);
  refreshStats();
}

async function replaceUrl(oldUrl, next) {
  let { protectedUrls = [] } = await chrome.storage.sync.get("protectedUrls");
  if (!protectedUrls.includes(oldUrl)) { renderUrlList(protectedUrls); return; }

  protectedUrls = protectedUrls.includes(next)
    ? protectedUrls.filter(u => u !== oldUrl)        // merge into existing
    : protectedUrls.map(u => (u === oldUrl ? next : u));

  await chrome.storage.sync.set({ protectedUrls });
  renderUrlList(protectedUrls);
  refreshStats();
}

// ── Quick add: current tab + clipboard ──────────────────────

async function addCurrentSite() {
  const res = await chrome.runtime.sendMessage({ type: "addCurrentSite" });
  if (res && res.added) {
    await loadProtectedUrls();
    refreshStats();
    flashMsg(byId("urlMsg"), "Added " + res.domain);
  } else if (res && res.reason === "exists") {
    flashMsg(byId("urlMsg"), res.domain + " is already protected");
  } else if (res && res.reason === "invalid") {
    flashMsg(byId("urlMsg"), "This page can’t be protected");
  } else {
    flashMsg(byId("urlMsg"), "Couldn’t read the current tab");
  }
}

async function pasteFromClipboard() {
  try {
    const text = await navigator.clipboard.readText();
    if (text && text.trim()) {
      byId("urlInput").value = text.trim();
      byId("urlInput").focus();
    } else {
      flashMsg(byId("urlMsg"), "Clipboard is empty");
    }
  } catch {
    flashMsg(byId("urlMsg"), "Couldn’t read clipboard");
  }
}

// ── Import / Export ─────────────────────────────────────────

async function exportLists() {
  const { protectedUrls = [], protectedBookmarkFolders = [] } =
    await chrome.storage.sync.get(["protectedUrls", "protectedBookmarkFolders"]);

  const payload = {
    app: "molestar",
    version: 1,
    exportedAt: new Date().toISOString(),
    protectedUrls,
    protectedBookmarkFolders
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "molestar-lists.json";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  flashMsg(byId("manageMsg"), `Exported ${protectedUrls.length} URL(s)`);
}

async function importLists(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = "";
  if (!file) return;

  try {
    const data = JSON.parse(await file.text());
    const incomingUrls = Array.isArray(data.protectedUrls) ? data.protectedUrls : [];
    const incomingFolders = Array.isArray(data.protectedBookmarkFolders) ? data.protectedBookmarkFolders : [];

    const cur = await chrome.storage.sync.get(["protectedUrls", "protectedBookmarkFolders"]);
    const beforeCount = (cur.protectedUrls || []).length;

    const mergedUrls = [...new Set([
      ...(cur.protectedUrls || []),
      ...incomingUrls.map(normalizeInput).filter(Boolean)
    ])];
    const mergedFolders = [...new Set([
      ...(cur.protectedBookmarkFolders || []),
      ...incomingFolders
    ])];

    await chrome.storage.sync.set({
      protectedUrls: mergedUrls,
      protectedBookmarkFolders: mergedFolders
    });

    await loadProtectedUrls();
    await loadProtectedFolders();
    refreshStats();

    const newUrls = mergedUrls.length - beforeCount;
    flashMsg(byId("manageMsg"), `Imported — ${newUrls} new URL(s)`);
  } catch {
    flashMsg(byId("manageMsg"), "Invalid backup file");
  }
}

// ── Bookmark Folders ────────────────────────────────────────

async function loadBookmarkFolders() {
  allBookmarkFolders = await chrome.runtime.sendMessage({ type: "getBookmarkFolders" });
  const select = byId("folderSelect");
  select.textContent = "";

  const defaultOpt = document.createElement("option");
  defaultOpt.value = "";
  defaultOpt.textContent = "Select a bookmark folder...";
  select.appendChild(defaultOpt);

  for (const folder of allBookmarkFolders) {
    const opt = document.createElement("option");
    opt.value = folder.id;
    opt.textContent = folder.path;
    select.appendChild(opt);
  }
}

async function loadProtectedFolders() {
  const { protectedBookmarkFolders = [] } = await chrome.storage.sync.get("protectedBookmarkFolders");
  renderFolderList(protectedBookmarkFolders);
}

function renderFolderList(folderIds) {
  const list = byId("folderList");
  list.textContent = "";

  if (folderIds.length === 0) {
    appendEmpty(list, "No protected folders yet");
    return;
  }

  for (const id of folderIds) {
    const folder = allBookmarkFolders.find(f => f.id === id);
    const li = document.createElement("li");

    const span = document.createElement("span");
    span.textContent = folder ? folder.path : "Folder #" + id;

    const btn = document.createElement("button");
    btn.className = "remove-btn";
    btn.textContent = "×";
    btn.title = "Remove";
    btn.addEventListener("click", () => removeFolder(id));

    li.appendChild(span);
    li.appendChild(btn);
    list.appendChild(li);
  }
}

async function addFolder() {
  const select = byId("folderSelect");
  const folderId = select.value;
  if (!folderId) return;

  const { protectedBookmarkFolders = [] } = await chrome.storage.sync.get("protectedBookmarkFolders");
  if (protectedBookmarkFolders.includes(folderId)) return;

  protectedBookmarkFolders.push(folderId);
  await chrome.storage.sync.set({ protectedBookmarkFolders });
  select.value = "";
  renderFolderList(protectedBookmarkFolders);
  refreshStats();
}

async function removeFolder(folderId) {
  let { protectedBookmarkFolders = [] } = await chrome.storage.sync.get("protectedBookmarkFolders");
  protectedBookmarkFolders = protectedBookmarkFolders.filter(id => id !== folderId);
  await chrome.storage.sync.set({ protectedBookmarkFolders });
  renderFolderList(protectedBookmarkFolders);
  refreshStats();
}
