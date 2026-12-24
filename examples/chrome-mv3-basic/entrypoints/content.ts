import { defineContentScript } from "../../../src/runtime/runtime";
import { formatGreeting } from "../src/shared/greeting";
import "./content.css";

export default defineContentScript({
  matches: ["https://example.com/*"],
  runAt: "document_idle",
  main() {
    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: "open" });
    const badge = document.createElement("div");
    badge.className = "extkit-badge";
    badge.textContent = formatGreeting("content");
    shadow.appendChild(badge);
    document.body.appendChild(host);
  },
});
