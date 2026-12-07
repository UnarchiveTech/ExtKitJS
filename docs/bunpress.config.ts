import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const pkgPath = join(import.meta.dir, "..", "package.json");
const docsPkgPath = join(import.meta.dir, "package.json");
const pkgVersion: string = existsSync(pkgPath)
  ? JSON.parse(readFileSync(pkgPath, "utf8")).version
  : JSON.parse(readFileSync(docsPkgPath, "utf8")).version;

const pkg = { version: pkgVersion };

export default {
  name: "ExtKitJS",
  title: `ExtKitJS v${pkg.version} - Bun-Native Web Extension Framework`,
  description:
    "Fast, batteries-included browser extension framework powered by Bun 1.4+ and oxc-parser.",
  theme: "vitepress",
  darkMode: "auto",
  search: {
    enabled: true,
    placeholder: "Search ExtKitJS docs...",
  },
  sitemap: {
    enabled: true,
    baseUrl: "https://docs.extkitjs.dev",
  },
  robots: {
    enabled: true,
  },
  head: [
    ["meta", { name: "color-scheme", content: "light dark" }],
    ["link", { rel: "icon", type: "image/svg+xml", href: "/hero-logo.svg" }],
    ["link", { rel: "stylesheet", href: "/theme.css" }],
    ["script", { type: "module", src: "/landing.js" }],
    ["meta", { property: "og:type", content: "website" }],
    ["meta", { property: "og:url", content: "https://docs.extkitjs.dev" }],
    ["meta", { property: "og:title", content: `ExtKitJS v${pkg.version} - Bun-Native Web Extension Framework` }],
    [
      "meta",
      {
        property: "og:description",
        content:
          "Build, test, audit, and ship Chrome, Firefox, and Safari extensions 22.33x faster with Bun 1.4+ and oxc-parser.",
      },
    ],
    ["meta", { property: "og:image", content: "https://docs.extkitjs.dev/social-preview.svg" }],
    ["meta", { name: "twitter:card", content: "summary_large_image" }],
  ],
  themeConfig: {
    siteTitle: `extkit v${pkg.version}`,
    nav: [
      {
        text: "Guide",
        items: [
          { text: "Introduction", link: "/guide/introduction", description: "Why extkit & architecture" },
          { text: "Installation", link: "/guide/installation", description: "Quick start with Bun 1.4+" },
          { text: "Entrypoints & UI", link: "/guide/essentials/entrypoints", description: "File-based manifest & Shadow DOM" },
          { text: "Assets & URLs", link: "/guide/essentials/assets-and-urls", description: "Imports, ?url/?inline & WAR" },
          { text: "Manifest & Permissions", link: "/guide/essentials/manifest-and-permissions", description: "Generated keys & MV2/MV3 matrix" },
          { text: "Compatibility Matrix", link: "/guide/compatibility-matrix", description: "WXT, Plasmo & Extension.js parity" },
          { text: "Target Browsers", link: "/guide/essentials/target-browsers", description: "Chrome, Firefox, Safari, MV2/MV3" },
          { text: "Migrating from WXT", link: "/guide/migration-from-wxt", description: "extkit check & Vite escape hatch" },
          { text: "Migrating from Plasmo", link: "/guide/migration-from-plasmo", description: "CSUI, messaging & zero-move compat" },
          { text: "Migrating from Extension.js", link: "/guide/migration-from-extensionjs", description: "extension.config.js & MV2/MV3" },
          { text: "Migrating from CRXJS & Vite", link: "/guide/migration-from-crxjs", description: "CRXJS, vite-plugin-web-extension & Bedframe" },
          { text: "Benchmarks", link: "/guide/benchmarks", description: "22.33x faster builds vs WXT" },
        ],
      },
      {
        text: "Modules",
        items: [
          { text: "Storage", link: "/storage", description: "Typed browser.storage items" },
          { text: "i18n", link: "/i18n", description: "Type-safe _locales & messages" },
          { text: "W3C WebMCP", link: "/webmcp", description: "navigator.modelContext agent tools" },
          { text: "RPC & DNR", link: "/rpc-and-dnr", description: "*.rpc.ts & *.dnr.ts rulesets" },
          { text: "WebAssembly", link: "/wasm", description: "Rust/C++ .wasm + CSP + WAR" },
        ],
      },
      { text: "API", link: "/api/" },
      { text: "Examples", link: "/examples" },
    ],
    sidebar: {
      "/guide/": [
        {
          text: "Getting Started",
          items: [
            { text: "Introduction", link: "/guide/introduction" },
            { text: "Installation", link: "/guide/installation" },
            { text: "Project Structure", link: "/guide/essentials/project-structure" },
            { text: "Benchmarks", link: "/guide/benchmarks" },
          ],
        },
        {
          text: "Essentials",
          items: [
            { text: "Project Structure", link: "/guide/essentials/project-structure" },
            { text: "Entrypoints & Manifest", link: "/guide/essentials/entrypoints" },
            { text: "Assets & URLs", link: "/guide/essentials/assets-and-urls" },
            { text: "Manifest & Permissions", link: "/guide/essentials/manifest-and-permissions" },
            { text: "Target Browsers (MV2/MV3)", link: "/guide/essentials/target-browsers" },
            { text: "Configuration & Hooks", link: "/guide/essentials/configuration" },
            { text: "Frontend Frameworks", link: "/guide/essentials/frontend-frameworks" },
            { text: "Dev, Test, Audit & Pack", link: "/guide/essentials/dev-and-testing" },
            { text: "Control Bridge & Live Commands", link: "/guide/essentials/control-bridge" },
          ],
        },
        {
          text: "Reference",
          items: [
            { text: "Audit & Doctor Codes", link: "/guide/essentials/finding-codes" },
            { text: "Environment & Credentials", link: "/guide/essentials/environment-and-credentials" },
          ],
        },
        {
          text: "Migration",
          items: [
            { text: "Migrating from WXT", link: "/guide/migration-from-wxt" },
            { text: "Migrating from Plasmo", link: "/guide/migration-from-plasmo" },
            { text: "Migrating from Extension.js", link: "/guide/migration-from-extensionjs" },
            { text: "Migrating from CRXJS & Vite", link: "/guide/migration-from-crxjs" },
            { text: "Compatibility Matrix", link: "/guide/compatibility-matrix" },
          ],
        },
      ],
      "/api/": [
        {
          text: "API Reference",
          items: [
            { text: "Overview & Exports", link: "/api/" },
            { text: "CLI Commands", link: "/api/#cli-commands" },
            { text: "extkit (Main)", link: "/api/#extkitjs-main-exports" },
            { text: "extkitjs/client", link: "/api/#extkitjs-client-exports" },
            { text: "extkitjs/frameworks", link: "/api/#extkitjs-frameworks-exports" },
          ],
        },
      ],
      "/": [
        {
          text: "Built-in Modules",
          items: [
            { text: "Storage", link: "/storage" },
            { text: "Internationalization (i18n)", link: "/i18n" },
            { text: "W3C WebMCP", link: "/webmcp" },
            { text: "Typed RPC & DNR", link: "/rpc-and-dnr" },
            { text: "WebAssembly (.wasm)", link: "/wasm" },
          ],
        },
        {
          text: "Resources",
          items: [
            { text: "Examples & Recipes", link: "/examples" },
            { text: "API Reference", link: "/api/" },
            { text: "llms.txt", link: "/llms.txt" },
          ],
        },
      ],
    },
  },
};
