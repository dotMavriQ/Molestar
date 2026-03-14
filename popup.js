// ── State ───────────────────────────────────────────────────

let allBookmarkFolders = [];

// ── Init ────────────────────────────────────────────────────

document.addEventListener("DOMContentLoaded", async () => {
  await refreshVpnStatus();
  await loadProtectedUrls();
  await loadBookmarkFolders();
  await loadProtectedFolders();

  document.getElementById("addUrlBtn").addEventListener("click", addUrl);
  document.getElementById("urlInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") addUrl();
  });
  document.getElementById("addFolderBtn").addEventListener("click", addFolder);
  document.getElementById("recheckBtn").addEventListener("click", async () => {
    document.getElementById("statusText").textContent = "Checking...";
    await refreshVpnStatus();
  });
});

// ── VPN Status ──────────────────────────────────────────────

async function refreshVpnStatus() {
  const status = await chrome.runtime.sendMessage({ type: "recheckVpn" });
  const dot = document.getElementById("statusDot");
  const text = document.getElementById("statusText");
  const details = document.getElementById("vpnDetails");

  // Clear previous content safely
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
  const list = document.getElementById("urlList");
  list.textContent = "";

  if (urls.length === 0) {
    const li = document.createElement("li");
    li.className = "empty-msg";
    li.textContent = "No protected URLs yet";
    list.appendChild(li);
    return;
  }

  for (const url of urls) {
    const li = document.createElement("li");

    const span = document.createElement("span");
    span.textContent = url;

    const btn = document.createElement("button");
    btn.className = "remove-btn";
    btn.textContent = "\u00d7";
    btn.addEventListener("click", () => removeUrl(url));

    li.appendChild(span);
    li.appendChild(btn);
    list.appendChild(li);
  }
}

async function addUrl() {
  const input = document.getElementById("urlInput");
  let url = input.value.trim();
  if (!url) return;

  // Strip protocol and www for storage
  url = url.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");

  const { protectedUrls = [] } = await chrome.storage.sync.get("protectedUrls");
  if (protectedUrls.includes(url)) {
    input.value = "";
    return;
  }

  protectedUrls.push(url);
  await chrome.storage.sync.set({ protectedUrls });
  input.value = "";
  renderUrlList(protectedUrls);
}

async function removeUrl(url) {
  let { protectedUrls = [] } = await chrome.storage.sync.get("protectedUrls");
  protectedUrls = protectedUrls.filter(u => u !== url);
  await chrome.storage.sync.set({ protectedUrls });
  renderUrlList(protectedUrls);
}

// ── Bookmark Folders ────────────────────────────────────────

async function loadBookmarkFolders() {
  allBookmarkFolders = await chrome.runtime.sendMessage({ type: "getBookmarkFolders" });
  const select = document.getElementById("folderSelect");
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
  const list = document.getElementById("folderList");
  list.textContent = "";

  if (folderIds.length === 0) {
    const li = document.createElement("li");
    li.className = "empty-msg";
    li.textContent = "No protected folders yet";
    list.appendChild(li);
    return;
  }

  for (const id of folderIds) {
    const folder = allBookmarkFolders.find(f => f.id === id);
    const li = document.createElement("li");

    const span = document.createElement("span");
    span.textContent = folder ? folder.path : "Folder #" + id;

    const btn = document.createElement("button");
    btn.className = "remove-btn";
    btn.textContent = "\u00d7";
    btn.addEventListener("click", () => removeFolder(id));

    li.appendChild(span);
    li.appendChild(btn);
    list.appendChild(li);
  }
}

async function addFolder() {
  const select = document.getElementById("folderSelect");
  const folderId = select.value;
  if (!folderId) return;

  const { protectedBookmarkFolders = [] } = await chrome.storage.sync.get("protectedBookmarkFolders");
  if (protectedBookmarkFolders.includes(folderId)) return;

  protectedBookmarkFolders.push(folderId);
  await chrome.storage.sync.set({ protectedBookmarkFolders });
  select.value = "";
  renderFolderList(protectedBookmarkFolders);
}

async function removeFolder(folderId) {
  let { protectedBookmarkFolders = [] } = await chrome.storage.sync.get("protectedBookmarkFolders");
  protectedBookmarkFolders = protectedBookmarkFolders.filter(id => id !== folderId);
  await chrome.storage.sync.set({ protectedBookmarkFolders });
  renderFolderList(protectedBookmarkFolders);
}
