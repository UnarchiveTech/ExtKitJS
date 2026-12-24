import { defineBackground, i18n, storage } from "#imports";

const countItem = storage.defineItem<number>("local:count", { fallback: 0 });

export default defineBackground(async () => {
  const count = await countItem.getValue();
  console.log(`[${i18n.t("appName")}] background ready, count=${count}`);
});
