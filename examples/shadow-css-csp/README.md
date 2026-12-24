# Shadow CSS CSP probe

Manual check for `createShadowRootUi`'s constructed-stylesheet path (`adoptedStyleSheets`), and for whether a page's
strict `style-src` blocks an extension's Shadow DOM styles.

1. Start the page server: `bun examples/shadow-css-csp/serve.ts`
2. Build and load the extension:
   - Chrome: `bun src/cli.ts build examples/shadow-css-csp`, then load `examples/shadow-css-csp/.extension/chrome-mv3` unpacked.
   - Firefox: `bun src/cli.ts build examples/shadow-css-csp -b firefox`, then load it from `about:debugging`.
   - Safari (macOS, Xcode): `bun src/cli.ts safari examples/shadow-css-csp --run`, then follow the printed steps.
3. Open `http://localhost:4173/` and `http://localhost:4173/strict`.

The box in the top-left corner reads `STYLED | mode: adoptedStyleSheets`, or `mode: <style> element` on a browser that
falls back. `NOT STYLED` means the browser did not paint the extension's CSS (for example, a CSP blocked it). The same
line is logged to the page console as `[shadow-css-probe]`.
