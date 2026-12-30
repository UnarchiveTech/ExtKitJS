import { Storage } from "@plasmohq/storage";

const storage = new Storage();

chrome.runtime.onInstalled.addListener(async () => {
  await storage.set("installedAt", Date.now());
});

export {};
