const params = new URLSearchParams(window.location.search);
const blockedUrl = params.get("url") || "";

document.getElementById("blockedUrl").textContent = blockedUrl || "Unknown URL";

document.getElementById("retryBtn").addEventListener("click", async () => {
  const statusMsg = document.getElementById("statusMsg");
  const retryBtn = document.getElementById("retryBtn");
  retryBtn.disabled = true;
  statusMsg.style.display = "block";
  statusMsg.textContent = "Checking VPN status...";
  statusMsg.style.color = "#d4af37";

  const status = await chrome.runtime.sendMessage({ type: "recheckVpn" });

  if (status && status.connected) {
    statusMsg.textContent = "VPN connected! Redirecting...";
    statusMsg.style.color = "#2ecc71";
    setTimeout(() => {
      window.location.href = blockedUrl;
    }, 500);
  } else {
    statusMsg.textContent = "Still no VPN detected. Connect to Mullvad and try again.";
    statusMsg.style.color = "#e74c3c";
    retryBtn.disabled = false;
  }
});

document.getElementById("backBtn").addEventListener("click", () => {
  if (window.history.length > 1) {
    window.history.back();
  } else {
    window.close();
  }
});
