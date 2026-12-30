chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.set({ initialized: true });
});
