# Modules

A module is a reusable piece of build configuration. Put one in `modules` and it changes the config before the build starts: it can add manifest fields, Bun plugins, aliases and constants, write files into the extension, and hook into the build.

```ts
// extkit.config.ts
import { defineConfig } from "extkitjs";
import autoIcons from "extkitjs/modules/auto-icons";
import analytics from "extkitjs/modules/analytics";
import i18n from "extkitjs/modules/i18n";

export default defineConfig({
  modules: [
    autoIcons(),
    analytics({ providers: [{ provider: "umami", websiteId: "…" }] }),
    i18n(),
  ],
});
```

Modules run in the order listed. Hooks a module adds run before the hooks in your own `hooks`, so your config always has the last word. Anything you set yourself (a manifest field, an alias, a constant) is kept: modules only fill in what is missing.

## Built-in modules

### `extkitjs/modules/auto-icons`

Makes the extension's icons from one image.

```ts
autoIcons({
  baseIconPath: "assets/icon.png", // PNG, JPG, WebP... not SVG. This is the default.
  sizes: [16, 32, 48, 96, 128],    // the default
  grayscaleOnDevelopment: true,    // the default: `extkit dev` icons are gray, so you can tell them apart
})
```

Writes `icons/<size>.png`, and points the manifest's `icons` and the toolbar button's `default_icon` at them. If your `manifest` sets `icons` (or `action.default_icon`) yourself, that one is left alone. Without a module, extkit already makes 16/32/48/64/128 icons from `assets/icon.png`; use the module to choose the sizes or the source, or to get the gray development icon.

### `extkitjs/modules/welcome`

A welcome page that opens on first install: your extension's own icon as a waving mascot, "hello" in the browser's language, "thanks for installing <name>", and a hint to pin the toolbar button (shown only when the button is not pinned).

```ts
welcome({
  openOnInstall: true,      // the default
  openOnUpdate: false,      // the default; true opens "<name> was updated" after an update
  openInDevelopment: false, // the default: `extkit dev` reloads stay quiet
  mascot: "assets/mascot.svg", // optional: an image instead of the extension's icon
})
```

Texts come from a built-in table of 27 languages; add `welcome_hello`, `welcome_thanks`, `welcome_pin`, `welcome_settings` or `welcome_updated` to your `_locales` messages to replace one. The page is plain CSS and SVG with no inline script, adds about 12 KB to the extension, stops its animation when the user asks for reduced motion, and is not opened for installs an administrator pushed to a company. Open `welcome.html?preview=1` from a dev build to see it with a language picker; `&lang=ja` picks a language. The built-in translations should be read by a native speaker before you rely on them.

### `extkitjs/modules/analytics`

Sets up [`extkitjs/analytics`](/api/) once, for the whole extension.

```ts
analytics({
  providers: [
    { provider: "ga4", measurementId: "G-XXXX", apiSecret: "…" },
    { provider: "posthog", apiKey: "phc_…", host: "https://eu.i.posthog.com" },
    { provider: "umami", websiteId: "…" },
    { provider: "moderok", projectId: "…" },
  ],
  enabledInDevelopment: false, // the default: `extkit dev` sends nothing
  hostPermissions: false,      // the default, see below
  debug: false,
})
```

Then in any entrypoint:

```ts
import { analytics } from "extkitjs/analytics";
await analytics.track("popup_opened");
```

The settings are written into the build, so the client is configured wherever it is imported. The module adds the `storage` permission (the client keeps an anonymous id there).

- **Keys end up in your extension's code**, as with any client-side analytics. Use keys meant to be public.
- **Host permissions are off by default.** Analytics services accept cross-origin requests, and a host permission makes the browser warn users when they install. Set `hostPermissions: true` if a provider needs it; MV3 gets `host_permissions`, MV2 gets the origins in `permissions`.
- A `custom` provider has a function, which cannot be written into a build. Call `analytics.configure({ providers: [{ provider: "custom", send }] })` at runtime for that.

### `extkitjs/modules/i18n`

Write translations in the format you like; get Chrome's `_locales` folder.

```ts
i18n({ localesDir: "locales", defaultLocale: "en" }) // both are the defaults
```

```yaml
# locales/en.yml
extName: My extension
popup:
  title: Hello
  save:
    message: Save
    description: Button that saves the form
```

```json5
// locales/pt-BR.json5
{ extName: "Minha extensão", popup: { title: "Olá", save: "Salvar" } }
```

- One file per language: `.yml`, `.yaml`, `.json5` or `.json`. `pt-BR` becomes the folder `pt_BR`.
- Nested keys are joined with `_` (`popup.title` is `popup_title`). An object with a `message` is one message and keeps its `description` and `placeholders`.
- It writes `_locales/<language>/messages.json` on every build and sets `default_locale`.
- The files are checked when the config loads. A bad key, a duplicate, a missing default language or a broken file stops the build and names the file and key. A language that lacks keys the default has, or has extra ones, gets a warning (silence it with `warnMissing: false` or `suppressWarnings`).
- Use the messages at runtime with `i18n.t("popup_title")` from `extkitjs/client`.

## Write a module

A module is an object with a `name` and a `setup(config)` function. A module that takes options is a function that returns one:

```ts
// my-module.ts
import { addHook, emitFile, mergeManifest, defineExtkitModule } from "extkitjs/modules";

export interface BuildInfoOptions {
  file?: string;
}

export default defineExtkitModule((options: BuildInfoOptions = {}) => ({
  name: "my-build-info", // used in error messages; a published module uses its package name
  setup(config) {
    // Fill in manifest defaults. Whatever the project sets itself wins.
    mergeManifest(config, { permissions: ["storage"] });

    // Write a file into the built extension, on every build.
    emitFile(config, options.file ?? "build-info.json", (ctx) =>
      JSON.stringify({ browser: ctx.config.browser, mode: ctx.config.mode }),
    );

    // Run code at a point in the build. Hooks add up; they never replace each other.
    addHook(config, "build:manifestGenerated", (manifest) => {
      manifest.version_name = `${manifest.version}-${config.browser}`;
    });
  },
}));
```

Use it:

```ts
import buildInfo from "./my-module";
export default defineConfig({ modules: [buildInfo({ file: "info.json" })] });
```

### What `setup(config)` can use

`config` is the resolved config (`rootDir`, `srcDir`, `browser`, `manifestVersion`, `mode`, `manifest`, `plugins`, `alias`, `define`, `hooks`, …). `config.mode` is `"development"` for `extkit dev` and `"production"` otherwise, so a module can behave differently in development.

All of these come from `extkitjs/modules`:

| Helper | What it does |
| --- | --- |
| `mergeManifest(config, fields)` | Adds manifest fields as defaults. Never replaces what the project set; arrays (`permissions`, `host_permissions`) are unioned; objects are merged. |
| `addHook(config, name, fn)` | Adds a [hook](/guide/essentials/configuration). Runs after the hooks of modules before yours, and before the project's own. |
| `emitFile(config, path, data)` | Writes a file into the extension on every build and lists it among the build's outputs. `data` is text, bytes, or a function `(ctx) => text or bytes`. `path` is relative to the extension root and cannot leave it. |
| `addPlugin(config, plugin)` | Adds a Bun plugin to the build, once per `name`. |
| `addAlias(config, name, path)` | Adds an import alias, unless that name is taken. |
| `addDefine(config, key, value)` | Adds a compile-time constant, unless the project defines it. |
| `isDevelopment(config)` | `true` for `extkit dev`. |

You can also change `config` directly. The helpers are there for the common cases and for keeping the rules above (project wins, hooks add up).

### Hooks you can use

`config:resolved`, `entrypoints:found`, `entrypoints:resolved`, `prepare:types`, `build:before`, `build:publicAssets`, `build:manifestGenerated`, `build:done`, `server:created`, `server:started`, `server:closed`. In `build:publicAssets` and `build:manifestGenerated`, `ctx.config.outDir` is the folder being written, so a file you write there is part of the build. See [Configuration & Hooks](/guide/essentials/configuration).

### Rules a module follows

- **Never override the project.** Fill in what is missing (`mergeManifest`, `addAlias` and `addDefine` do).
- **Fail early and say who.** Throw from `setup` with a clear message. extkit adds the module name: `Module "my-build-info" failed during setup: …`.
- **Keep secrets out of messages.** Name the option that is wrong, never its value.
- **A module is listed once.** Two modules with the same `name` are refused.
- **Call the factory.** `modules: [buildInfo]` is an error that tells you to write `buildInfo()`.

### Publish a module

Publish it as an ordinary npm package that exports the module (or the factory), with `extkitjs` as a peer dependency. Name it for what it does (`extkit-module-something` or `@scope/extkit-something`), set `name` in the module to the package name, and say in the README which options it takes. Test it by loading a throwaway project:

```ts
import { loadConfig } from "extkitjs";

test("adds the permission", async () => {
  const config = await loadConfig(projectDir); // a folder whose extkit.config.ts uses the module
  expect(config.manifest.permissions).toContain("storage");
});
```

or build it with `buildExtension(projectDir)` and read the files it wrote.

## Coming from WXT

`extkit migrate --from wxt` maps WXT's modules for you:

| WXT | extkit |
| --- | --- |
| `@wxt-dev/auto-icons` (+ `autoIcons: {...}`) | `autoIcons({...})`. `baseIconPath` is moved from `srcDir` to the project; `developmentIndicator: false` becomes `grayscaleOnDevelopment: false`; the `"overlay"` indicator becomes gray (with a warning). |
| `@wxt-dev/i18n/module` (+ `i18n: {...}`) | `i18nModule({ defaultLocale, localesDir })`, with `default_locale` and the locales folder taken from your config. It is skipped, as in WXT, when `manifest.default_locale` is not set. |
| `@wxt-dev/analytics/module` | Not converted: WXT keeps the providers in `app.config.ts`. Add `analyticsModule({ providers: [...] })` (the migration prints a reminder). `#analytics` and `@wxt-dev/analytics` imports already work. |
| `@wxt-dev/module-react`, `-vue`, `-svelte`, `-solid`, `unocss` | Nothing to add: extkit detects the framework. |
| Any other module | A warning. Port it with `defineExtkitModule`. |

Two differences in i18n to review after migrating: extkit reads nested keys as `popup_title` (joined with `_`, not `.`), and WXT's plural objects (`{ 1: "one", n: "many" }`) are not supported.

A project that still has only `wxt.config.ts` (no `extkit.config.ts`) gets the same mapping when it is built.

## See also

- [Configuration & Hooks](/guide/essentials/configuration)
- [TypeScript](/guide/essentials/typescript)
