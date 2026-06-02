// Molestar - Mullvad VPN guard for protected sites
// Checks VPN status and blocks protected URLs when disconnected

const MULLVAD_CHECK_URL = "https://am.i.mullvad.net/json";
const CHECK_INTERVAL_MINUTES = 2;
const BLOCK_RULE_ID_START = 1000;

let vpnStatus = {
  connected: false,
  lastCheck: 0,
  ip: null,
  city: null,
  country: null,
  mullvadServer: null
};

// ── Startup: restore state from storage ────────────────────

async function restoreState() {
  const { vpnStatus: stored } = await chrome.storage.local.get("vpnStatus");
  if (stored) {
    vpnStatus = stored;
    updateBadge();
  }
}

// ── VPN Detection ──────────────────────────────────────────

async function checkVPN() {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);

    const response = await fetch(MULLVAD_CHECK_URL, {
      signal: controller.signal,
      cache: "no-store"
    });
    clearTimeout(timeout);

    if (!response.ok) throw new Error("HTTP " + response.status);

    const data = await response.json();

    vpnStatus = {
      connected: data.mullvad_exit_ip === true,
      lastCheck: Date.now(),
      ip: sanitize(data.ip),
      city: sanitize(data.city),
      country: sanitize(data.country),
      mullvadServer: sanitize(data.mullvad_exit_ip_hostname)
    };
  } catch (err) {
    vpnStatus = {
      connected: false,
      lastCheck: Date.now(),
      ip: null,
      city: null,
      country: null,
      mullvadServer: null,
      error: sanitize(err.message)
    };
  }

  await chrome.storage.local.set({ vpnStatus });
  updateBadge();
  await syncBlockRules();
  return vpnStatus;
}

function sanitize(val) {
  if (val == null) return null;
  return String(val).replace(/[<>"'&]/g, "");
}

function updateBadge() {
  const color = vpnStatus.connected ? "#2ecc71" : "#e74c3c";
  const text = vpnStatus.connected ? "ON" : "OFF";
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setBadgeText({ text });
}

// ── declarativeNetRequest blocking ─────────────────────────
// Fail-safe / block-first: protected domains are blocked by default.
// Rules are only removed once the VPN is *confirmed* connected, so a
// protected site can never be reached before the first Mullvad check
// (e.g. on a fresh browser start). DNR dynamic rules persist across
// service-worker restarts, which keeps the guarantee across SW teardown.

async function getExistingRuleIds() {
  const existingRules = await chrome.declarativeNetRequest.getDynamicRules();
  return existingRules.map(r => r.id);
}

// Build redirect rules for every protected domain.
async function buildBlockRules() {
  const patterns = await getProtectedDomains();

  return patterns.map((domain, i) => ({
    id: BLOCK_RULE_ID_START + i,
    priority: 1,
    action: {
      type: "redirect",
      redirect: {
        extensionPath: "/blocked.html?url=" + encodeURIComponent("https://" + domain)
      }
    },
    condition: {
      urlFilter: "||" + domain,
      resourceTypes: ["main_frame"]
    }
  })).slice(0, 5000); // Chrome caps at 5000 dynamic rules
}

// Install block rules regardless of VPN state (fail-safe default).
async function installBlockRules() {
  const removeRuleIds = await getExistingRuleIds();
  const addRules = await buildBlockRules();
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules });
}

// Remove all block rules (only when VPN is confirmed up).
async function clearBlockRules() {
  const removeRuleIds = await getExistingRuleIds();
  if (removeRuleIds.length > 0) {
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds });
  }
}

// Reconcile rules with the *current* VPN status.
async function syncBlockRules() {
  if (vpnStatus.connected) {
    await clearBlockRules();
  } else {
    await installBlockRules();
  }
}

// ── Protected URL/domain resolution ────────────────────────

async function getProtectedDomains() {
  const { protectedUrls = [], protectedBookmarkFolders = [] } =
    await chrome.storage.sync.get(["protectedUrls", "protectedBookmarkFolders"]);

  const domains = protectedUrls.map(normalizePattern);

  if (protectedBookmarkFolders.length > 0) {
    const bookmarkUrls = await getBookmarkUrlsFromFolders(protectedBookmarkFolders);
    for (const url of bookmarkUrls) {
      domains.push(normalizePattern(url));
    }
  }

  // Deduplicate
  return [...new Set(domains)];
}

function normalizePattern(input) {
  let pattern = input.trim().toLowerCase();
  pattern = pattern.replace(/^https?:\/\//, "");
  pattern = pattern.replace(/\/+$/, "");
  pattern = pattern.replace(/^www\./, "");
  return pattern;
}

// Reduce any URL to its bare host (used by "Protect this site", which
// should guard the whole domain rather than the exact deep-linked path).
function toHost(rawUrl) {
  try {
    const u = new URL(rawUrl.includes("://") ? rawUrl : "https://" + rawUrl);
    if (!/^https?:$/.test(u.protocol)) return null; // skip chrome://, about:, extension pages
    return u.hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
}

// Add a URL to the protected list. hostOnly collapses to the bare domain.
// Returns { added, domain, reason }. Rule re-sync happens via storage.onChanged.
async function addProtectedUrl(rawUrl, { hostOnly = true } = {}) {
  const pattern = hostOnly ? toHost(rawUrl) : normalizePattern(rawUrl);
  if (!pattern) return { added: false, reason: "invalid" };

  const { protectedUrls = [] } = await chrome.storage.sync.get("protectedUrls");
  if (protectedUrls.includes(pattern)) {
    return { added: false, reason: "exists", domain: pattern };
  }

  protectedUrls.push(pattern);
  await chrome.storage.sync.set({ protectedUrls });
  return { added: true, domain: pattern };
}

// Briefly flash the toolbar badge to confirm a quick-add, then restore ON/OFF.
let badgeFlashTimer = null;
function flashBadge(text, color = "#d4af37") {
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setBadgeText({ text });
  if (badgeFlashTimer) clearTimeout(badgeFlashTimer);
  badgeFlashTimer = setTimeout(updateBadge, 1500);
}

// Badge feedback for a quick-add attempt (the only channel when no popup is open).
function flashForResult(res) {
  if (res.added) flashBadge("+1", "#d4af37");        // gold: newly added
  else if (res.reason === "exists") flashBadge("✓", "#2ecc71"); // green: already protected
  else flashBadge("—", "#e74c3c");                   // red: nothing to add here
}

// Transient desktop notification (auto-clears after a few seconds).
function notify(title, message) {
  chrome.notifications.create({
    type: "basic",
    iconUrl: "icons/icon-128.png",
    title,
    message: message || ""
  }, (id) => {
    if (id) setTimeout(() => chrome.notifications.clear(id), 4000);
  });
}

// Add a URL and give visible feedback. When the site becomes newly protected
// and the VPN is off, reload the originating tab so the block takes effect
// immediately instead of leaving the now-protected page open.
async function quickAdd(rawUrl, tabId, { notify: doNotify = true } = {}) {
  const res = await addProtectedUrl(rawUrl);
  flashForResult(res);

  if (res.added) {
    if (doNotify) notify("Protected " + res.domain, "Blocked whenever Mullvad is off.");
    await syncBlockRules(); // ensure the rule is live before we reload
    if (!vpnStatus.connected && tabId != null) {
      try { await chrome.tabs.reload(tabId); } catch { /* tab gone */ }
    }
  } else if (res.reason === "exists" && doNotify) {
    notify(res.domain + " is already protected", "");
  }

  return res;
}

async function protectActiveTab(opts) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.url) {
    const res = { added: false, reason: "notab" };
    flashForResult(res);
    return res;
  }
  return quickAdd(tab.url, tab.id, opts);
}

// ── Bookmark folder resolution ─────────────────────────────

async function getBookmarkUrlsFromFolders(folderIds) {
  const urls = [];

  async function walkNode(nodeId) {
    const children = await chrome.bookmarks.getChildren(nodeId);
    for (const child of children) {
      if (child.url) {
        urls.push(child.url);
      } else {
        try {
          await walkNode(child.id);
        } catch { /* skip inaccessible */ }
      }
    }
  }

  for (const folderId of folderIds) {
    try {
      await walkNode(folderId);
    } catch { /* folder may have been deleted */ }
  }

  return urls;
}

async function getAllBookmarkFolders() {
  const folders = [];

  async function walkTree(nodes, path = "") {
    for (const node of nodes) {
      if (!node.url) {
        const currentPath = path ? path + " / " + node.title : node.title;
        if (node.title) {
          folders.push({ id: node.id, title: node.title, path: currentPath });
        }
        if (node.children) {
          await walkTree(node.children, currentPath);
        }
      }
    }
  }

  const tree = await chrome.bookmarks.getTree();
  await walkTree(tree);
  return folders;
}

// ── Re-sync rules when user changes protected list ─────────

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync" && (changes.protectedUrls || changes.protectedBookmarkFolders)) {
    syncBlockRules();
  }
});

// ── Message handling (from popup) ──────────────────────────

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "getVpnStatus") {
    sendResponse(vpnStatus);
    return false;
  }

  if (msg.type === "recheckVpn") {
    checkVPN().then(status => sendResponse(status));
    return true;
  }

  if (msg.type === "getBookmarkFolders") {
    getAllBookmarkFolders().then(folders => sendResponse(folders));
    return true;
  }

  if (msg.type === "addCurrentSite") {
    // Popup shows its own inline confirmation, so skip the desktop notification.
    protectActiveTab({ notify: false }).then(sendResponse);
    return true;
  }

  if (msg.type === "getStats") {
    getProtectedDomains().then(domains => sendResponse({ total: domains.length }));
    return true;
  }

  return false;
});

// ── Quick-add: keyboard shortcut & right-click menu ────────

chrome.commands.onCommand.addListener((command) => {
  if (command === "add-current-site") protectActiveTab();
});

function setupContextMenu() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "molestar-protect",
      title: "Protect this site with Molestar",
      contexts: ["page"]
    });
  });
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== "molestar-protect") return;
  const url = tab && tab.url ? tab.url : info.pageUrl;
  if (url) quickAdd(url, tab && tab.id);
});

// ── Periodic check ─────────────────────────────────────────

chrome.alarms.create("vpnCheck", { periodInMinutes: CHECK_INTERVAL_MINUTES });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "vpnCheck") {
    checkVPN();
  }
});

// ── Init ───────────────────────────────────────────────────
// Always block first, then verify. Runs on SW spin-up, browser launch,
// and install/update so protected domains are never momentarily open.

async function init() {
  await restoreState();      // restore badge/UI from last known status
  await installBlockRules(); // fail-safe: block before the first ping
  await checkVPN();          // confirm status; clears rules only if VPN is up
}

chrome.runtime.onStartup.addListener(init);
chrome.runtime.onInstalled.addListener(() => {
  setupContextMenu();
  init();
});
init();
