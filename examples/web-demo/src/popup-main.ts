const statusEl = document.getElementById("status")!;
const incBtn = document.getElementById("inc")!;

const extApi = (globalThis as any).chrome ?? (globalThis as any).browser;

async function renderCount() {
  const data = (await extApi?.storage?.local?.get("count")) ?? {};
  const count = Number(data.count ?? 0);
  const iconUrl = extApi?.runtime?.getURL?.("icon.png") ?? "./icon.png";
  statusEl.textContent = `Count: ${count} (asset: ${iconUrl})`;
}

incBtn.addEventListener("click", async () => {
  const data = (await extApi?.storage?.local?.get("count")) ?? {};
  const next = Number(data.count ?? 0) + 1;
  await extApi?.storage?.local?.set({ count: next });
  await renderCount();
});

renderCount();
