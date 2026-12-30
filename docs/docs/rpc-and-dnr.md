# Typed Cross-Context RPC & DNR

## Typed Cross-Context RPC (`*.rpc.ts`)

Avoid brittle stringly-typed `chrome.runtime.sendMessage` calls. With `*.rpc.ts`, your background service exposes typed methods and client contexts (popup, options, content scripts) call them as normal async functions.

### 1. Define & Register the Service (Background)

```ts
// entrypoints/api.rpc.ts
import { registerRpcService } from "#imports";

export const apiService = registerRpcService("api", {
  async getTabCount(): Promise<number> {
    const tabs = await chrome.tabs.query({});
    return tabs.length;
  },
});
```

### 2. Call from Client Contexts

```ts
// entrypoints/popup/main.ts
import { apiService } from "../api.rpc";

const count = await apiService.getTabCount();
```

### RPC Limits & Context Rules
- **Client passes only:** `createRpcPlugin("client")` rewrites `*.rpc.ts` imports into `createRpcClient()` stubs only during UI and content-script passes - background builds keep the real service implementation.
- **`world: "MAIN"` content scripts:** Page-context scripts do not have `chrome.runtime`. Use `registerMainWorldRpcRelay()` in an `ISOLATED` content script and `createMainWorldRpcClient()` in your `MAIN` script.
- **Streaming / Long-lived channels:** Use `registerRpcPort()` + `createRpcPortClient()` for multi-chunk `runtime.Port` streams.

---

## Calling content scripts and frames (`createRelayClient`)

`*.rpc.ts` goes from a page of the extension to the background. The other way, from the background into the content scripts of a tab, is a relay:

```ts
// content script (every frame it runs in)
import { registerRelayService } from "extkitjs";
registerRelayService("page", {
  title: () => document.title,
  highlight: async (selector: string) => document.querySelectorAll(selector).length,
});

// background
import { createRelayClient } from "extkitjs";
type PageApi = { title(): string; highlight(selector: string): Promise<number> };
const page = createRelayClient<PageApi>("page");

await page.to({ tabId }).title();                              // the top frame
await page.to({ tabId, frameId: 3 }).highlight("a");           // one frame
await page.to({ tabId, frameId: 3, documentId }).title();      // one document (Chrome 106+)
const outcomes = await page.toFrames(tabId).title();           // every frame
// [{ frameId: 0, url, status: "fulfilled", value: "Home" },
//  { frameId: 2, url, status: "rejected", error: "..." }]
```

The arguments and results are typed from `PageApi`. `toFrames` returns one outcome per frame, so a frame without the service (an ad frame, for example) is a `rejected` outcome and does not stop the others; each frame is called with its own `documentId`, so a frame that has navigated since is reported instead of answering for another page. `toFrames(tabId, { frameIds, documentIds, filter })` limits the frames. Add `timeoutMs` to `to({ tabId, timeoutMs })` or `toFrames(tabId, { timeoutMs })` so a frame that never answers fails by itself instead of holding the call. A failure says why in `kind`: `remote` (the service threw, or nothing registered it), `delivery` (the browser could not hand over the message), `timeout`, or `target-gone` (the tab, frame or document no longer exists). `to(...)` throws a `RelayError` with the same `kind`, and each rejected outcome of `toFrames` carries it, so a caller can retry a timeout and drop a target that is gone. Listing the frames needs the `webNavigation` permission. `extkit audit` and the build checks report it as missing when your code calls `toFrames`, and `extkit audit --fix` adds it; without it `toFrames` fails with a message saying so. Only messages from your own extension are answered.

---

## Compile-Time Declarative Net Request (`*.dnr.ts`)

Author MV3 `declarativeNetRequest` rules in TypeScript instead of hand-editing static JSON arrays.

```ts
// entrypoints/ads.dnr.ts
import { defineNetRules } from "#imports";

export default defineNetRules([
  {
    id: 1,
    priority: 1,
    action: { type: "block" },
    condition: {
      urlFilter: "||ads.example.com^",
      resourceTypes: ["script", "image"],
    },
  },
]);
```

During `extkit build`, `extkit` compiles `entrypoints/ads.dnr.ts` to `rules/ads.json` and automatically registers `declarative_net_request.rule_resources` in `manifest.json` (injecting `"declarativeNetRequest"` permission unless `"declarativeNetRequestWithHostAccess"` is already declared).

> **MV2 Limit:** `*.dnr.ts` rule compilation and `declarative_net_request` manifest generation are **skipped when `--mv 2`** (`config.manifestVersion === 2`) because `declarativeNetRequest` is an MV3-only API.

## See also

- [Entrypoint Reference](/guide/essentials/entrypoint-reference)
- [Manifest & Permissions](/guide/essentials/manifest-and-permissions)
