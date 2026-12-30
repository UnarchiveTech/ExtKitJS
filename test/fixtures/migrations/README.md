# Migration fixtures

Real starter projects used by `test/migrate-golden.test.ts`. Never edit them to make a migration pass; fix the
migrator instead.

- `wxt/*`: the official WXT templates (https://github.com/wxt-dev/wxt, MIT, see `LICENSE.wxt`).
- `crxjs/*`: the CRXJS playgrounds (https://github.com/crxjs/chrome-extension-tools, MIT, see `LICENSE.crxjs`).
- `plasmo/messaging`: written by hand to follow Plasmo's documented conventions (`popup.tsx`, `contents/`, `package.json#manifest`).
- `plasmo/with-*`: 24 of Plasmo's own examples (https://github.com/PlasmoHQ/examples at commit 9368302, MIT, see `LICENSE.plasmo-examples`; the list is `PLASMO_EXAMPLES` in `bench/case-study.ts`). Unchanged.
- `extensionjs/{action,action-react,action-vue,action-svelte,content-react,content-typescript,newtab-react,sidebar}`: Extension.js's example projects (https://github.com/extension-js/examples at commit ee565ef, MIT, see `LICENSE.extensionjs-examples`). `screenshot.png`, `STORE.md`, `.mcp.json` and `template.spec.ts` were left out; they do not affect migration.
- `extensionjs/javascript`: the Extension.js `create` starter (`programs/create/templates/javascript`, MIT, see `LICENSE.extensionjs`).
- `extensionjs/devtools`, `extensionjs/theme`: Extension.js's own companion extension and theme example (`extensions/`). The theme has no entrypoints, so it only checks the warning.
- `bedframe/*`: the official Bedframe examples (https://github.com/nyaggah/bedframe, MIT, see `LICENSE.bedframe`). The font files under `src/assets/fonts` (real Inter files only in `popup-react`; same-named empty placeholders in the other React examples), `src/__tests__` and the agent/CI/husky folders were left out; they do not affect migration. `unfonts.css` imports in the React examples are expected to produce a warning.
- `webextension-toolbox/*`: written by hand to that tool's documented conventions (`app/`, `__vendor__key`, `process.env.VENDOR`, `.webextensiontoolboxrc`); its repo ships no sample project. See the README in that folder.
- `vite-web-extension/*`: templates from `create-vite-plugin-web-extension` and the plugin's demos (https://github.com/aklinker1/vite-plugin-web-extension, MIT, see `LICENSE.vite-web-extension`). The react and svelte templates still contain unrendered `${{ template.* }}` placeholders upstream.
- `chrome-extension-boilerplate/react`: chrome-extension-boilerplate-react-vite (https://github.com/Jonghakseo/chrome-extension-boilerplate-react-vite, MIT, see `LICENSE.chrome-extension-boilerplate`), commit 6fde1ac. `pnpm-lock.yaml`, `tests/` (WebdriverIO e2e), `.github/` and `.husky/` were left out; they do not affect migration.
- `parcel/*`: written by hand to Parcel's documented web-extension conventions (`parcel build manifest.json`, `@parcel/config-webextension`); the public example repositories found for it carry no license. See the README in that folder.
- `rollup-chrome-extension/*`: the example extensions of rollup-plugin-chrome-extension (https://github.com/crxjs/chrome-extension-tools, MIT, see `LICENSE.rollup-plugin-chrome-extension`), with a `package.json` added to each and the kitchen sink's fonts left out. See the README in that folder.
