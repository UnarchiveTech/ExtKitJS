// `process.env.VENDOR` is replaced by webextension-toolbox with the target browser name.
const api = process.env.VENDOR === "firefox" ? browser : chrome;

api.tabs.onCreated.addListener(async () => {
  const tabs = await api.tabs.query({});
  await api.storage.local.set({ count: tabs.length });
});
