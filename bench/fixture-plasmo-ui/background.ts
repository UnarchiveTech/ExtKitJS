import { STORAGE_KEY } from "./shared";

chrome.runtime.onInstalled.addListener(async () => {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  if (typeof stored[STORAGE_KEY] !== "number") {
    await chrome.storage.local.set({ [STORAGE_KEY]: 0 });
  }
});

export {};
