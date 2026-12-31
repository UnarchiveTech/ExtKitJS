# Contributing & Releasing `ExtKit` (`extkit`)

## Local Development

```bash
bun install
bun run typecheck
bun test test/build.test.ts --timeout 30000
bun run build:cli
bun dist/cli.js --version
```

`bun run build:cli` compiles all package entrypoints (`cli.js`, `index.js`, `client.js`, `frameworks.js`, `react.js`, `storage.js`, `testing.js`) into `dist/` with `--splitting --sourcemap=linked` and emits `.d.ts` declarations via `tsc`.

## Your first contribution

Everyone is welcome here; please read the [Code of Conduct](CODE_OF_CONDUCT.md). Issues labelled `good first issue` need little background, and `help wanted` ones are open to anyone. Comment on an issue before you start, so two people do not do the same work.

Work that suits a first pull request:

- **A finding code that has no example.** Pick one in `docs/docs/guide/essentials/finding-codes.md` and add a small project that triggers it to `test/`.
- **A case study.** `bench/case-studies.json` lists the starters the migration is checked against. Add a Plasmo or Extension.js starter (the harness needs the project's own CLI installed) and run `bun bench/case-study.ts <id>`.
- **A migration gap.** Run `extkit migrate --dry-run` on a real project of your own. If it warns about something it could handle, fix it and add the project's shape as a test.
- **Docs.** A step that confused you is worth a sentence. Use the page in `docs/docs/guide/` and keep to short sentences.
- **A showcase entry** for something you built. See [the showcase](docs/docs/guide/showcase.md).
- **An API change.** `test/public-api.test.ts` fails when an exported name is added or removed. Read [stability and versioning](docs/docs/guide/stability.md), then run `UPDATE_API=1 bun test test/public-api.test.ts` and commit the snapshot diff.

Before you open a pull request: `bun run typecheck:tsc`, `bun lint src`, `bun run coverage`. New behaviour needs a test. Bug fixes need a test that fails without the fix.

## Store tests

Three layers test publishing and Safari:

1. **Every run:** `test/publish.test.ts` and `test/publish-stores.test.ts` mock the Chrome, AMO and Edge APIs.
2. **macOS CI job `e2e-safari`:** `test/e2e/safari.e2e.test.ts` builds for Safari, converts the build with Apple's converter and compiles the app with `xcodebuild`. Run it yourself on a Mac with `EXTKIT_E2E=1 bun test test/e2e/safari.e2e.test.ts`.
3. **Manual workflow `store-sandbox`:** `test/e2e/publish-live.e2e.test.ts` uploads a tiny extension to the real stores (Chrome: trusted testers only; Firefox: an unlisted add-on that AMO signs; Edge: only when you type `submit`, because Edge has no private channel). It needs test items and secrets in a repository environment named `store-sandbox`; see the file header for the variable names.

## CI / CD Workflows

- **CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)):** Runs on every push and PR to `master`/`main`: lint, typecheck, the unit tests with the coverage floors (`bun run coverage`), `build:cli` and `bun dist/cli.js --version` on Linux, macOS and Windows, plus the real-browser jobs (`e2e-chrome`, `e2e-edge`, `e2e-firefox`, `e2e-safari`), the Node launcher and the template builds. Only some of the files in `test/e2e/` run there (see the `test:e2e:*` scripts); run the rest locally with `EXTKIT_E2E=1 bun test ./test/e2e`.
- **npm Publish ([.github/workflows/publish.yml](.github/workflows/publish.yml)):** Triggers on `v*` tags (or manual dispatch). Set the `NPM_TOKEN` repository secret on GitHub to publish automatically with `--provenance`. Tags containing `canary` publish under `--tag canary`; `next`/`alpha`/`beta`/`rc` publish under `--tag next`.

## 3-Way Git Mirroring (GitHub, GitLab, Codeberg)

All three platforms use non-force `git push` with `GIT_DEFAULT_HASH=sha256` and standardized `MIRROR_*` secrets/variables:

- **GitHub → GitLab & Codeberg** ([.github/workflows/mirror.yml](.github/workflows/mirror.yml)):
  - Secrets: `MIRROR_GITLAB_TOKEN`, `MIRROR_CODEBERG_TOKEN`
  - Variables: `MIRROR_GITLAB_REPO`, `MIRROR_CODEBERG_REPO`
- **GitLab → GitHub** ([.gitlab-ci.yml](.gitlab-ci.yml)):
  - Variables: `MIRROR_GITHUB_TOKEN` (masked), `MIRROR_GITHUB_REPO`
- **Codeberg → GitHub** ([.forgejo/workflows/sync.yml](.forgejo/workflows/sync.yml)):
  - Secret: `MIRROR_GITHUB_TOKEN`
  - Variable: `MIRROR_GITHUB_REPO`

### Why Workflow Paths Differ Across Platforms

Each host enforces its own auto-discovery path, so these files cannot be consolidated into a single directory:

- **GitHub (`.github/workflows/*.yml`):** GitHub Actions only discovers workflows inside `.github/workflows/`.
- **Codeberg (`.forgejo/workflows/*.yml`):** Codeberg runs Forgejo Actions, which only discovers workflows inside `.forgejo/workflows/` (or `.gitea/workflows/`).
- **GitLab (`.gitlab-ci.yml` at root):** GitLab CI/CD reads a single `.gitlab-ci.yml` file at the repository root by default and has no `.gitlab/workflows/` auto-discovery directory.

## Manual npm Release Check

```bash
npm pack --dry-run
npm publish --access public --tag canary
```

## Localized Store Listings (`locales/*.json` + `store-listing/`)

`extkit` validates and exports localized store metadata across Chrome Web Store, Microsoft Edge Partner Center, Firefox AMO, and Safari App Store Connect:

1. **Package i18n (`locales/<lang>.json` or `_locales/<lang>/messages.json`):** Use `__MSG_appName__` / `__MSG_appDesc__` in `manifest`; `extkit` auto-sets `default_locale` and compiles `_locales/`.
2. **Long descriptions & store frontmatter (`store-listing/<lang>.md`):** Optional Markdown per locale with optional YAML frontmatter (`subtitle`, `keywords`, `promoText`, `videoUrl`).
3. **Localized screenshots (`store-listing/<lang>/*.png` or `public/store/<lang>/*.png`):** Checked by `auditExtension()` against store dimension rules (e.g. `1280×800` or `640×400` for Chrome/Edge/Opera).
4. **Generate & sync:** `generateStoreListing(rootDir, { write: true })` resolves `__MSG_*__`, checks store-specific character limits, and writes both `STORE_LISTING.md` and `store-listing.json`. For Firefox AMO, `publishExtension({ target: "firefox", syncListingMetadata: true, ... })` pushes localized `name`, `summary`, and `description` via AMO v5 `PATCH`.

## Cross-Browser Testing Matrix (Preview vs Native)

| Capability | Simulated Preview (`extkit dev` + `createFakeBrowserApi()`) | Native Extension Runner (`runBrowserFixture` / Browser) |
| :--- | :--- | :--- |
| Popup / Options / SidePanel UI & DOM | Yes (fast, works in any browser/WebKit) | Yes |
| `storage` & `i18n` state flows | Yes (in-memory fake adapter) | Yes (real browser storage) |
| Extension CSP (`script-src`, `wasm-unsafe-eval`) | No (uses HTTP origin) | Yes (`chrome-extension://` / `moz-extension://`) |
| MV3 Service Worker lifecycle & `alarms` | No | Yes |
| Content-script `ISOLATED` vs `MAIN` worlds & `matches` | No | Yes |
| Host permissions, `cookies`, `declarativeNetRequest`, WAR | No | Yes |

Use simulated previews (see `examples/web-demo/`) for rapid UI/WebKit checks, and native extension runs (`runBrowserFixture` / `runSmokeCheck`) for manifest permissions, content scripts, and service-worker behavior.

## Safari Build-to-Publish Workflow (macOS)

Apple distributes Safari Web Extensions inside a native app container (`.ipa` / `.pkg`), **not** as a standalone `.zip`:

1. **Build WebExtension assets:** `bun run build` / `extkit build --browser safari` -> `dist/safari-mv3/`.
2. **Generate Xcode project:** Call `convertSafariExtension({ outDir: "dist/safari-mv3", projectLocation: "safari-xcode", appName: "MyExt", bundleIdentifier: "com.example.myext" })` (verifies `manifest.json` in `outDir`, reports `stage`, `outDir`, `manifestPath`, and `requiresMacOS`, and runs `xcrun safari-web-extension-converter` on macOS).
3. **Archive & sign:** Run `xcodebuild -scheme MyExt archive` and export a signed `.ipa` (iOS) or `.pkg` (macOS).
4. **Upload:** Submit the `.ipa`/`.pkg` via Xcode Organizer or `xcrun altool --upload-app` (not `extkit pack` `.zip`).
5. **Localize App Store metadata:** Run `extkit listing --browser safari --write` to validate Safari limits (`name ≤ 30`, `subtitle ≤ 30`, `keywords ≤ 100`, `promoText ≤ 170`) and manage localizations in App Store Connect.

## Svelte Client Component Testing in `bun test`

In Bun, `import { mount } from "svelte"` defaults to the server export (`lifecycle_function_unavailable`) and `.svelte` files are not compiled unless preloaded:

```bash
bun test --conditions=browser --preload extkitjs/svelte-test
```

- `--conditions=browser` selects Svelte's browser/client runtime (`mount()`, `unmount()`).
- `--preload extkitjs/svelte-test` registers `sveltePlugin()` via `Bun.plugin()` so `.svelte` and `.svelte.ts` files compile with `generate: "client"` during tests.
