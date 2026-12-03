import { formatGreeting } from "../src/shared/greeting";

const root = document.getElementById("app");
if (root) {
  root.textContent = formatGreeting("popup");
}

if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
  chrome.runtime.sendMessage({ type: "PING" }, (res) => {
    if (root && res?.ok) {
      root.textContent += ` | BG: ${res.from}`;
    }
  });
}
