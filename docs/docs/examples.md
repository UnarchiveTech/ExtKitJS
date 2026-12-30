# Examples & Recipes

Practical patterns you can copy straight into `entrypoints/`.

## 1. Popup + Typed Storage

```ts
// entrypoints/popup/main.ts
import { storage } from "#imports";

const countItem = storage.defineItem<number>("local:clicks", { fallback: 0 });

const btn = document.querySelector<HTMLButtonElement>("#inc")!;
const label = document.querySelector<HTMLSpanElement>("#count")!;

label.textContent = String(await countItem.getValue());

btn.addEventListener("click", async () => {
  const next = (await countItem.getValue()) + 1;
  await countItem.setValue(next);
  label.textContent = String(next);
});
```

## 2. Shadow DOM UI Content Script

```ts
// entrypoints/overlay.content.ts
import { createShadowRootUi, defineContentScript } from "#imports";

export default defineContentScript({
  matches: ["https://*.github.com/*"],
  cssInjectionMode: "ui",
  async main() {
    const ui = await createShadowRootUi({
      name: "extkit-repo-badge",
      position: "inline",
      onMount(container) {
        const badge = document.createElement("span");
        badge.textContent = "Enhanced by extkit";
        container.append(badge);
        return badge;
      },
    });
    ui.mount();
  },
});
```

## 3. Runtime-Registered Content Script

```ts
// entrypoints/background.ts
import { defineBackground, registerRuntimeContentScript } from "#imports";

export default defineBackground(async () => {
  await registerRuntimeContentScript({
    id: "dynamic-helper",
    matches: ["https://docs.example.com/*"],
    js: ["content-scripts/dynamic.js"],
  });
});
```

## 4. Typed DNR Blocker

```ts
// entrypoints/tracker-block.dnr.ts
import { defineNetRules } from "#imports";

export default defineNetRules([
  {
    id: 1,
    priority: 1,
    action: { type: "block" },
    condition: { urlFilter: "||tracker.example.com^", resourceTypes: ["script"] },
  },
]);
```

## 5. End-to-End Build Test in `bun test`

```ts
import { expect, test } from "bun:test";
import { createExtensionTestContext } from "extkitjs";

test("produces valid MV3 manifest", async () => {
  const ctx = await createExtensionTestContext(process.cwd(), {
    browser: "chrome",
    manifestVersion: 3,
  });
  expect(ctx.manifest.manifest_version).toBe(3);
  expect(ctx.build.outputs.length).toBeGreaterThan(0);
});
```
