const params = new URLSearchParams(window.location.search);
const blockedUrl = params.get("url") || "";

const statusMsg = document.getElementById("statusMsg");
const retryBtn = document.getElementById("retryBtn");
const autoNote = document.getElementById("autoNote");

document.getElementById("blockedUrl").textContent = blockedUrl || "Unknown URL";

const POLL_INTERVAL_MS = 5000;
let checking = false;
let pollTimer = null;

// Returns true if the VPN is up (and triggers the redirect).
async function checkAndMaybeRedirect({ manual = false } = {}) {
  if (checking) return false;
  checking = true;

  if (manual) {
    retryBtn.disabled = true;
    statusMsg.style.display = "block";
    statusMsg.textContent = "Checking VPN status...";
    statusMsg.style.color = "#d4af37";
  }

  let connected = false;
  try {
    const status = await chrome.runtime.sendMessage({ type: "recheckVpn" });
    connected = !!(status && status.connected);
  } catch { /* service worker may be waking up; try again next tick */ }

  if (connected) {
    stopPolling();
    statusMsg.style.display = "block";
    statusMsg.textContent = "VPN connected! Redirecting...";
    statusMsg.style.color = "#2ecc71";
    if (autoNote) autoNote.style.display = "none";
    setTimeout(() => { window.location.href = blockedUrl; }, 500);
  } else if (manual) {
    statusMsg.textContent = "Still no VPN detected. Connect to Mullvad and try again.";
    statusMsg.style.color = "#e74c3c";
    retryBtn.disabled = false;
  }

  checking = false;
  return connected;
}

function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

// Auto-recovery: quietly poll while the user connects, redirect on success.
function startPolling() {
  stopPolling();
  pollTimer = setInterval(() => checkAndMaybeRedirect(), POLL_INTERVAL_MS);
}

retryBtn.addEventListener("click", () => checkAndMaybeRedirect({ manual: true }));

document.getElementById("backBtn").addEventListener("click", () => {
  stopPolling();
  if (window.history.length > 1) {
    window.history.back();
  } else {
    window.close();
  }
});

// Pause polling when the tab is hidden, resume when visible.
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopPolling();
  else { checkAndMaybeRedirect(); startPolling(); }
});

if (!document.hidden) startPolling();
