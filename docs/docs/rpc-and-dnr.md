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
