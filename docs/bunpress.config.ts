import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const pkgPath = join(import.meta.dir, "..", "package.json");
const docsPkgPath = join(import.meta.dir, "package.json");
// A deploy that is not built from a committed version (a canary is numbered by CI, after the commit) sets this.
// A host that builds the docs by itself (the live site is built by Cloudflare, not by a workflow here) sets nothing, so the
// newest published version comes from the npm registry. Offline or on a registry error, the committed version is used.
async function latestPublishedVersion(): Promise<string | undefined> {
  if (process.env.EXTKIT_DOCS_OFFLINE === "1") return undefined;
  try {
    const res = await fetch("https://registry.npmjs.org/extkitjs/latest", { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return undefined;
    const version = ((await res.json()) as { version?: unknown }).version;
    return typeof version === "string" && /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version) ? version : undefined;
  } catch {
    return undefined;
  }
}
const envVersion = process.env.EXTKIT_DOCS_VERSION?.trim() || (await latestPublishedVersion());
const pkgVersion: string = envVersion
  ? envVersion
  : existsSync(pkgPath)
  ? JSON.parse(readFileSync(pkgPath, "utf8")).version
  : JSON.parse(readFileSync(docsPkgPath, "utf8")).version;

const pkg = { version: pkgVersion };
export const docsVersion = pkgVersion;

export default {
  name: "ExtKitJS",
  title: `ExtKitJS v${pkg.version} - Bun-Native Web Extension Framework`,
  description:
    "Fast, batteries-included browser extension framework powered by Bun 1.5+ and oxc-parser.",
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
    // og:type, og:title, og:url and og:description are written per page by bunpress; a fixed one here would repeat on every page.
    ["meta", { property: "og:image", content: "https://docs.extkitjs.dev/social-preview.svg" }],
    ["meta", { name: "twitter:card", content: "summary_large_image" }],
  ],
  themeConfig: {
    socialLinks: [], // the default is a link to the Bunpress repository; the nav already links to ours
    editLink: {
      pattern: "https://github.com/UnarchiveTech/ExtKitJS/edit/main/docs/docs/:path",
      text: "Edit this page on GitHub",
    },
    lastUpdated: { text: "Last updated" },
    siteTitle: `extkit v${pkg.version}`,
    nav: [
      { text: "Website", link: "https://extkitjs.dev" },
      { text: "GitHub", link: "https://github.com/UnarchiveTech/ExtKitJS" },
    ],
    sidebar: (() => {
      const mainSidebar = [
        {
          text: "Start here",
          items: [
            { text: "Introduction", link: "/guide/introduction" },
            { text: "Installation", link: "/guide/installation" },
            { text: "Your First Extension", link: "/guide/first-extension" },
            { text: "How It Works", link: "/guide/how-it-works" },
          ],
        },
        {
          text: "Migrate to ExtKitJS",
          items: [
            { text: "Choose Your Tool", link: "/guide/migration-overview" },
            { text: "Migrating from WXT", link: "/guide/migration-from-wxt" },
            { text: "Migrating from Plasmo", link: "/guide/migration-from-plasmo" },
            { text: "Migrating from Extension.js", link: "/guide/migration-from-extensionjs" },
            { text: "Migrating from CRXJS & Vite", link: "/guide/migration-from-crxjs" },
            { text: "Migration Case Studies", link: "/guide/case-studies" },
            { text: "Compatibility Matrix", link: "/guide/compatibility-matrix" },
          ],
        },
        {
          text: "Build",
          items: [
            { text: "Project Structure", link: "/guide/essentials/project-structure" },
            { text: "Entrypoints & Manifest", link: "/guide/essentials/entrypoints" },
            { text: "Entrypoint Reference", link: "/guide/essentials/entrypoint-reference" },
            { text: "Content Scripts", link: "/guide/essentials/content-scripts" },
            { text: "Sharing Code with Content Scripts", link: "/guide/essentials/content-script-esm" },
            { text: "Assets & URLs", link: "/guide/essentials/assets-and-urls" },
            { text: "Manifest & Permissions", link: "/guide/essentials/manifest-and-permissions" },
            { text: "Target Browsers", link: "/guide/essentials/target-browsers" },
            { text: "Safari", link: "/guide/essentials/safari" },
            { text: "Configuration & Hooks", link: "/guide/essentials/configuration" },
            { text: "Environment Variables", link: "/guide/essentials/environment-variables" },
            { text: "TypeScript", link: "/guide/essentials/typescript" },
            { text: "Frontend Frameworks", link: "/guide/essentials/frontend-frameworks" },
            { text: "Modules", link: "/guide/essentials/modules" },
            { text: "Dev Server & Live Reload", link: "/guide/essentials/dev-and-testing" },
          ],
        },
        {
          text: "Test & Ship",
          items: [
            { text: "Testing", link: "/guide/essentials/testing" },
            { text: "Build Checks", link: "/guide/essentials/build-checks" },
            { text: "Finding Codes", link: "/guide/essentials/finding-codes" },
            { text: "Publishing", link: "/guide/essentials/publishing" },
            { text: "Environment & Credentials", link: "/guide/essentials/environment-and-credentials" },
          ],
        },
        {
          text: "Built-in Modules",
          items: [
            { text: "Storage", link: "/storage" },
            { text: "Internationalization (i18n)", link: "/i18n" },
            { text: "Analytics", link: "/analytics" },
            { text: "Typed RPC & DNR", link: "/rpc-and-dnr" },
            { text: "WebAssembly (.wasm)", link: "/wasm" },
          ],
        },
        {
          text: "AI & Automation",
          items: [
            { text: "AI Access", link: "/guide/essentials/ai-access" },
            { text: "MCP Server", link: "/guide/essentials/mcp-server" },
            { text: "Browser MCP Servers", link: "/guide/essentials/browser-mcp-servers" },
            { text: "W3C WebMCP", link: "/webmcp" },
            { text: "Control Bridge & Live Commands", link: "/guide/essentials/control-bridge" },
          ],
        },
        {
          text: "Command Line",
          items: [
            { text: "Overview", link: "/cli/" },
            { text: "init", link: "/cli/init" },
            { text: "dev", link: "/cli/dev" },
            { text: "build", link: "/cli/build" },
            { text: "pack", link: "/cli/pack" },
            { text: "audit", link: "/cli/audit" },
            { text: "doctor", link: "/cli/doctor" },
            { text: "migrate", link: "/cli/migrate" },
            { text: "start & preview", link: "/cli/preview" },
            { text: "prepare, env, clean, listing", link: "/cli/project-commands" },
            { text: "Dev session control", link: "/cli/session" },
            { text: "Inspect & verify", link: "/cli/verify" },
            { text: "install", link: "/cli/install" },
            { text: "bundle", link: "/cli/bundle" },
            { text: "safari", link: "/cli/safari" },
            { text: "devices, compat, mcp, telemetry, check", link: "/cli/tools" },
          ],
        },
        {
          text: "Reference",
          items: [
            { text: "API Reference", link: "/api/" },
            { text: "Examples & Recipes", link: "/examples" },
            { text: "Stability & Versioning", link: "/guide/stability" },
            { text: "Upgrading", link: "/guide/upgrading" },
            { text: "Benchmarks", link: "/guide/benchmarks" },
          ],
        },
        {
          text: "Why ExtKitJS",
          items: [
            { text: "Showcase", link: "/guide/showcase" },
            { text: "Why not WXT?", link: "/guide/why-not-wxt" },
            { text: "Why not Plasmo?", link: "/guide/why-not-plasmo" },
            { text: "Why not Extension.js?", link: "/guide/why-not-extensionjs" },
            { text: "Why not CRXJS?", link: "/guide/why-not-crxjs" },
          ],
        },
        {
          text: "Help",
          items: [
            { text: "FAQ", link: "/guide/faq" },
            { text: "Troubleshooting", link: "/guide/troubleshooting" },
          ],
        },
      ];
      return {
        "/guide/": mainSidebar,
        "/api/": mainSidebar,
        "/": mainSidebar,
      };
    })(),
  },
};
