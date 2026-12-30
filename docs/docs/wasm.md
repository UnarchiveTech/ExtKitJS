# WebAssembly (`.wasm`)

`extkit` supports bundling compiled **Rust**, **C/C++**, **Zig**, or **AssemblyScript** `.wasm` binaries inside your extension with zero manual manifest configuration.

## Automatic Manifest Wiring

When `extkit build` detects `.wasm` outputs in your bundle:

1. **CSP**: Automatically adds `'wasm-unsafe-eval'` to `content_security_policy.extension_pages` (MV3) or `content_security_policy` (MV2).
2. **Web Accessible Resources**: If a `.wasm` file is referenced by a content script, `extkit` automatically registers it in `web_accessible_resources` so content scripts can fetch and instantiate it via `browser.runtime.getURL(...)`.

## Example: Loading `.wasm` in a Content Script

```ts
import { browser, defineContentScript } from "#imports";
import wasmUrl from "./compute.wasm";

export default defineContentScript({
  matches: ["https://*.example.com/*"],
  async main() {
    const url = browser.runtime.getURL(wasmUrl);
    const { instance } = await WebAssembly.instantiateStreaming(fetch(url));
    console.log("WASM loaded:", instance.exports);
  },
});
```

> [!NOTE]
> `extkit` does not compile Rust or C++ source files itself, compile your crate/module to `.wasm` (e.g., via `wasm-pack` or `cargo build --target wasm32-unknown-unknown`) and import the resulting `.wasm` asset in your entrypoint.
