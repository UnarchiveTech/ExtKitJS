import { defineBackground } from "../../../src/runtime/runtime";

export default defineBackground(() => {
  if (typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg?.type === "PING") {
        sendResponse({ ok: true, from: "background" });
      }
    });
  }
});
