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
// When VPN is off, we install blocking rules for protected domains.
// When VPN is on, we remove all rules so traffic flows normally.

async function syncBlockRules() {
  const existingRules = await chrome.declarativeNetRequest.getDynamicRules();
  const existingIds = existingRules.map(r => r.id);

  if (vpnStatus.connected) {
    // VPN is on: remove all block rules
    if (existingIds.length > 0) {
      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: existingIds
      });
    }
    return;
  }

  // VPN is off: build block rules from protected patterns
  const patterns = await getProtectedDomains();

  const newRules = patterns.map((domain, i) => ({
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
  }));

  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: existingIds,
    addRules: newRules.slice(0, 5000) // Chrome caps at 5000 dynamic rules
  });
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

  return false;
});

// ── Periodic check ─────────────────────────────────────────

chrome.alarms.create("vpnCheck", { periodInMinutes: CHECK_INTERVAL_MINUTES });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "vpnCheck") {
    checkVPN();
  }
});

// ── Init ───────────────────────────────────────────────────

restoreState().then(() => checkVPN());
