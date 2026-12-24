/**
 * Golden migration tests: real starter projects from WXT and CRXJS (plus a Plasmo project written to Plasmo's
 * documented layout) are migrated, and the result is compared with a reviewed copy in
 * test/fixtures/migrations/golden. Regenerate after an intentional change with `UPDATE_GOLDEN=1 bun test test/migrate-golden.test.ts`
 * and read the diff before committing.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { commandHandlers } from "../src/cli/commands";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import pkg from "../package.json";
import {
  buildExtension,
  migrateBedframeProject,
  migrateCrxjsProject,
  migrateExtensionJsProject,
  migratePlasmoProject,
  migrateViteWebExtProject,
  detectSourceFramework,
  migrateToolboxProject,
  migrateBoilerplateProject,
  migrateParcelProject,
  migrateRollupExtensionProject,
  resolveToolboxManifest,
  migrateWxtProject,
} from "../src";

import { PLASMO_EXAMPLES } from "../bench/case-study";

const FIXTURES = join(import.meta.dir, "fixtures", "migrations");
const GOLDEN = join(FIXTURES, "golden");
const TMP = join(import.meta.dir, ".tmp-migrate-golden");
const UPDATE = process.env["UPDATE_GOLDEN"] === "1";

type Migrator = (dir: string, opts?: { dryRun?: boolean }) => Promise<{ actions: unknown[]; warnings: string[] }>;

const PROJECTS: Array<{ kind: "wxt" | "crxjs" | "plasmo" | "extensionjs" | "bedframe" | "webextension-toolbox" | "vite-web-extension" | "chrome-extension-boilerplate" | "parcel" | "rollup-chrome-extension"; name: string; migrate: Migrator; builds: boolean; warns?: boolean }> = [
  ...["react", "vue", "svelte", "solid", "vanilla"].map((name) => ({
    kind: "wxt" as const,
    name,
    migrate: migrateWxtProject as Migrator,
    builds: name === "vanilla",
  })),
  ...["react", "vue", "svelte", "solid", "vanilla"].map((name) => ({
    kind: "crxjs" as const,
    name,
    migrate: migrateCrxjsProject as Migrator,
    builds: name === "vanilla",
  })),
  // Extension.js: its `create` starter (browser-prefixed manifest keys, src/ layout) and its own devtools companion.
  ...["javascript", "devtools"].map((name) => ({
    kind: "extensionjs" as const,
    name,
    migrate: migrateExtensionJsProject as Migrator,
    builds: true,
  })),
  // Bedframe's official examples. Their dependencies are not installed in the fixtures, so they are not built here
  // (the Vue and Svelte ones were built after `bun install` while writing this). Warnings are part of the golden:
  // per-browser manifest differences and moved page URLs are what a migrating author needs to read.
  ...["popup-react", "popup-vue", "popup-svelte", "sidepanel-react", "overlay-react", "devtools-react"].map((name) => ({
    kind: "bedframe" as const,
    name,
    migrate: migrateBedframeProject as Migrator,
    builds: false,
    warns: true,
  })),
  // webextension-toolbox ships no sample project, so these two are written to its documented conventions.
  ...["basic", "typescript"].map((name) => ({
    kind: "webextension-toolbox" as const,
    name,
    migrate: migrateToolboxProject as Migrator,
    builds: true,
    warns: true,
  })),
  // vite-plugin-web-extension: the create-vite-plugin-web-extension templates and the plugin's own demos. Only
  // `localization` builds here (no installed dependencies); vue-ts also built after `bun install`. The react and
  // svelte templates still contain unrendered `${{ template.* }}` placeholders upstream, so they cannot build.
  ...["vanilla-js", "vue-ts", "react-ts", "svelte-ts", "demo-vue", "localization"].map((name) => ({
    kind: "vite-web-extension" as const,
    name,
    migrate: migrateViteWebExtProject as Migrator,
    builds: name === "localization",
    warns: true,
  })),
  // chrome-extension-boilerplate-react-vite at a real commit (pnpm/turbo monorepo). Not built here (no installed
  // dependencies); it was built for Chrome and Firefox after `bun install` while writing this.
  {
    kind: "chrome-extension-boilerplate",
    name: "react",
    migrate: migrateBoilerplateProject as Migrator,
    builds: false,
    warns: true,
  },
  // Parcel web-extension projects, written to its documented conventions (no licensed example repository exists).
  ...["react-ts", "basic", "legacy-mv2"].map((name) => ({
    kind: "parcel" as const,
    name,
    migrate: migrateParcelProject as Migrator,
    builds: name === "basic",
    warns: true,
  })),
  // rollup-plugin-chrome-extension's own example extensions (packages/rollup-plugin/__fixtures__/extensions, MIT).
  ...["mv2-basic-js", "mv3-basic-ts", "mv3-locales", "mv3-kitchen-sink", "mv3-manifest-ts-single-input", "mv3-extend-manifest-as-object", "mv3-content-script-react-tsx"].map((name) => ({
    kind: "rollup-chrome-extension" as const,
    name,
    migrate: migrateRollupExtensionProject as Migrator,
    builds: false,
    warns: true,
  })),
  { kind: "plasmo", name: "messaging", migrate: migratePlasmoProject as Migrator, builds: false },
  // Plasmo's own examples (PlasmoHQ/examples, MIT): single-file content.tsx, Vue and Svelte content UIs, plain content scripts.
  // Built after `bun install` by bench/case-study.ts, not here (no installed dependencies).
  ...PLASMO_EXAMPLES.map((name) => ({
    kind: "plasmo" as const,
    name,
    migrate: migratePlasmoProject as Migrator,
    builds: false,
    // raw-env: and react: imports are reported, not converted.
    warns: name === "with-env" || name === "with-web-accessible-resources",
  })),
  // Extension.js's example projects (extension-js/examples, MIT), also built by bench/case-study.ts.
  ...["action", "action-react", "action-vue", "action-svelte", "content-react", "content-typescript", "newtab-react", "sidebar"].map((name) => ({
    kind: "extensionjs" as const,
    name,
    migrate: migrateExtensionJsProject as Migrator,
    builds: false,
  })),
];

const BINARY = /\.(png|jpe?g|gif|ico|webp|woff2?|ttf)$/i;
const SKIP_DIRS = new Set([".extkit", "node_modules", "dist", ".output"]);

function walk(root: string, dir = root, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) walk(root, abs, out);
    else out.push(relative(root, abs).replaceAll("\\", "/"));
  }
  return out.sort();
}

// Line endings differ by checkout settings (CRLF on Windows); goldens are stored with LF.
const normalise = (text: string) => text.replaceAll("\r\n", "\n").replaceAll(`^${pkg.version}`, "^<extkitjs-version>");

/** Everything a reviewer needs to judge a migration: file list, plus the text of files that were created or changed. */
function capture(before: string, after: string) {
  const beforeFiles = new Set(walk(before));
  const files = walk(after);
  const changed: Record<string, string> = {};
  for (const rel of files) {
    if (BINARY.test(rel)) continue;
    const text = readFileSync(join(after, rel), "utf8");
    const old = beforeFiles.has(rel) ? readFileSync(join(before, rel), "utf8") : undefined;
    if (old === undefined || normalise(old) !== normalise(text)) changed[rel] = normalise(text);
  }
  return {
    added: files.filter((f) => !beforeFiles.has(f)),
    removed: [...beforeFiles].filter((f) => !files.includes(f)),
    changed,
  };
}

beforeAll(() => {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP, { recursive: true });
});
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

for (const project of PROJECTS) {
  const id = `${project.kind}-${project.name}`;
  describe(`golden migration: ${id}`, () => {
    const source = join(FIXTURES, project.kind, project.name);
    const work = join(TMP, id);

    test("matches the reviewed output", async () => {
      cpSync(source, work, { recursive: true });
      const result = await project.migrate(work);
      if (!project.warns) expect(result.warnings).toEqual([]);
      const actual = { ...capture(source, work), ...(project.warns ? { warnings: result.warnings } : {}) };

      const goldenPath = join(GOLDEN, `${id}.json`);
      if (UPDATE) {
        mkdirSync(GOLDEN, { recursive: true });
        await Bun.write(goldenPath, JSON.stringify(actual, null, 2) + "\n");
      }
      expect(existsSync(goldenPath), `missing ${goldenPath}; run with UPDATE_GOLDEN=1`).toBe(true);
      expect(actual).toEqual(JSON.parse(readFileSync(goldenPath, "utf8").replaceAll("\r\n", "\n")));
    });

    test("leaves the project runnable: extkit scripts and an extkitjs dependency", async () => {
      const json = JSON.parse(readFileSync(join(work, "package.json"), "utf8"));
      const deps = { ...json.dependencies, ...json.devDependencies };
      expect(deps["extkitjs"]).toBe(`^${pkg.version}`);
      const scripts = Object.values<string>(json.scripts ?? {}).join("\n");
      expect(scripts).toMatch(/\bextkit\b/);
      expect(scripts).not.toMatch(/\b(wxt|plasmo)\s+(dev|build|zip|package|prepare)\b/);
      // Every `extkit ...` call names a real command (a bare `extkit` only prints help).
      const commands = new Set(Object.keys(commandHandlers));
      for (const call of scripts.matchAll(/\bextkit(?:\s+([^\s&;|]+))?/g)) {
        expect(commands.has(call[1] ?? ""), `script calls "extkit ${call[1] ?? ""}"`).toBe(true);
      }
    });

    test("is idempotent: a second run changes nothing", async () => {
      const first = capture(source, work);
      await project.migrate(work);
      expect(capture(source, work)).toEqual(first);
    });

    test("dry-run reports actions but writes nothing", async () => {
      const dry = join(TMP, `${id}-dry`);
      cpSync(source, dry, { recursive: true });
      const result = await project.migrate(dry, { dryRun: true });
      expect(result.actions.length).toBeGreaterThan(0);
      expect(walk(dry)).toEqual(walk(source));
    });

    test.skipIf(!project.builds)("the migrated project builds for Chrome and Firefox", async () => {
      for (const browser of ["chrome", "firefox"] as const) {
        const built = await buildExtension(work, { browser });
        const manifest = await Bun.file(built.manifestPath).json();
        expect(manifest.manifest_version).toBe(browser === "firefox" ? manifest.manifest_version : 3);
        expect(manifest.name).toBeTruthy();
        // Every file the manifest points at exists in the output.
        const refs: string[] = [
          manifest.background?.service_worker,
          ...(manifest.background?.scripts ?? []),
          manifest.action?.default_popup,
          ...(manifest.content_scripts ?? []).flatMap((c: { js?: string[] }) => c.js ?? []),
        ].filter(Boolean);
        expect(refs.length).toBeGreaterThan(0);
        for (const ref of refs) {
          expect(existsSync(join(built.outDir, ref)), `${browser}: ${ref}`).toBe(true);
        }
      }
    });
  });
}

describe("Extension.js migration edge cases", () => {
  test("a manifest-only theme is migrated but flagged: there is nothing to build", async () => {
    const work = join(TMP, "extensionjs-theme");
    cpSync(join(FIXTURES, "extensionjs", "theme"), work, { recursive: true });
    const result = await migrateExtensionJsProject(work);
    expect(result.warnings.join("\n")).toMatch(/No entrypoints/);
    // Prefixed keys resolve to the Chromium variant, so the theme survives in the generated config.
    const config = readFileSync(join(work, "extkit.config.ts"), "utf8");
    expect(config).toContain('"theme"');
    expect(config).not.toContain("chromium:");
  });

  test("browser prefixes are resolved at every depth, not only at the top level", async () => {
    const work = join(TMP, "extensionjs-nested");
    mkdirSync(join(work, "src"), { recursive: true });
    await Bun.write(join(work, "package.json"), JSON.stringify({ name: "nested", scripts: { start: "extension dev" } }));
    await Bun.write(join(work, "src", "background.js"), "console.log(1);\n");
    await Bun.write(
      join(work, "src", "manifest.json"),
      JSON.stringify({
        name: "nested",
        version: "1.0.0",
        "chromium:manifest_version": 3,
        "firefox:manifest_version": 2,
        background: { "chromium:service_worker": "background.js", "firefox:scripts": ["background.js"] },
      }),
    );
    const result = await migrateExtensionJsProject(work);
    expect(result.warnings).toEqual([]);
    expect(existsSync(join(work, "entrypoints", "background.js"))).toBe(true);
    // `extension dev` becomes `extkit dev`; missing dev/build scripts are added without clobbering `start`.
    const scripts = JSON.parse(readFileSync(join(work, "package.json"), "utf8")).scripts;
    expect(scripts).toEqual({ start: "extkit dev", dev: "extkit dev", build: "extkit build" });
  });
});

describe("webextension-toolbox migration edge cases", () => {
  test("vendor keys resolve to the Chrome build; other vendors' keys are reported, not applied", () => {
    const { manifest, otherVendorKeys, chromeScopedKeys } = resolveToolboxManifest({
      name: "x",
      __chrome__key: "k",
      "__chrome|opera__minimum_chrome_version": "110",
      __firefox__applications: { gecko: { id: "a@b" } },
      "__firefox|safari__strict": 1,
      "__chrome|firefox__shared": true,
    });
    expect(manifest).toEqual({ name: "x", key: "k", minimum_chrome_version: "110", shared: true });
    expect(otherVendorKeys.get("firefox")).toEqual(["applications", "strict"]);
    expect(otherVendorKeys.get("safari")).toEqual(["strict"]);
    expect(chromeScopedKeys).toEqual(["key", "minimum_chrome_version"]);
  });

  test("detects the project from its dependency or rc file, and honours a custom src directory", async () => {
    const work = join(TMP, "toolbox-detect");
    mkdirSync(join(work, "extension"), { recursive: true });
    await Bun.write(join(work, "package.json"), JSON.stringify({ name: "d", version: "1.0.0", scripts: { build: "npx webextension-toolbox build opera --no-minimize && echo done" } }));
    await Bun.write(join(work, ".webextensiontoolboxrc"), JSON.stringify({ src: "extension" }));
    await Bun.write(join(work, "extension", "manifest.json"), JSON.stringify({ manifest_version: 3, background: { service_worker: "bg.js" } }));
    await Bun.write(join(work, "extension", "bg.js"), "console.log(process.env.VENDOR);\n");
    expect(detectSourceFramework(work).detected).toBe("webextension-toolbox");
    const result = await migrateToolboxProject(work);
    expect(result.warnings).toEqual([expect.stringContaining("Dropped webextension-toolbox flags")]);
    const config = readFileSync(join(work, "extkit.config.ts"), "utf8");
    // name and version come from package.json, as webextension-toolbox does.
    expect(config).toContain('"name": "d"');
    expect(config).toContain('"version": "1.0.0"');
    expect(readFileSync(join(work, "entrypoints", "background.js"), "utf8")).toContain("import.meta.env.BROWSER");
    // Shell structure around the command survives, and a vendor flag becomes -b.
    expect(JSON.parse(readFileSync(join(work, "package.json"), "utf8")).scripts.build).toBe("extkit build -b opera && echo done");
  });
});

describe("vite-plugin-web-extension migration edge cases", () => {
  async function project(name: string, files: Record<string, string>): Promise<string> {
    const work = join(TMP, name);
    for (const [rel, text] of Object.entries(files)) await Bun.write(join(work, rel), text);
    return work;
  }

  test("{{vendor}}. prefixes resolve to the Chrome build, on keys and on array items", async () => {
    const work = await project("vite-prefix", {
      "package.json": JSON.stringify({ name: "from-pkg", version: "2.0.0", description: "From package", scripts: { dev: "vite", "dev:ff": "pnpm i && TARGET=firefox vite" } }),
      "vite.config.ts": 'import webExtension from "vite-plugin-web-extension"; export default { plugins: [webExtension({ additionalInputs: ["a.html"] })] };',
      "manifest.json": JSON.stringify({
        "{{chrome}}.manifest_version": 3,
        "{{firefox}}.manifest_version": 2,
        "{{mv3}}.host_permissions": ["https://a/*"],
        "{{mv2}}.permissions": ["webRequestBlocking"],
        permissions: ["tabs", "{{chrome}}.activeTab", "{{firefox}}.<all_urls>"],
        background: { "{{chrome}}.service_worker": "bg.js", "{{firefox}}.scripts": ["bg.js"] },
      }),
      "bg.js": "console.log(1);\n",
    });
    const result = await migrateViteWebExtProject(work);
    const config = readFileSync(join(work, "extkit.config.ts"), "utf8");
    expect(config).toContain('"host_permissions"');
    expect(config).toContain('"activeTab"');
    expect(config).not.toMatch(/\{\{|<all_urls>|webRequestBlocking/);
    // name/version/description come from package.json, as the plugin's usual generateManifest does.
    expect(config).toContain('"name": "from-pkg"');
    expect(config).toContain('"version": "2.0.0"');
    expect(existsSync(join(work, "entrypoints", "background.js"))).toBe(true);
    const scripts = JSON.parse(readFileSync(join(work, "package.json"), "utf8")).scripts;
    expect(scripts.dev).toBe("extkit dev");
    expect(scripts["dev:ff"]).toBe("pnpm i && extkit dev -b firefox");
    // Derived differences (manifest_version, background form) are silent; real ones and unmigrated options are not.
    const text = result.warnings.join("\n");
    expect(text).toContain('firefox: permissions "<all_urls>"');
    expect(text).toContain("mv2: permissions");
    expect(text).not.toContain("manifest_version");
    expect(text).toContain('"additionalInputs"');
  });

  test("with Vite's root set to src, src/public becomes public/ and public files referenced by pages stay reachable", async () => {
    const work = await project("vite-root", {
      "package.json": JSON.stringify({ name: "r", version: "1.0.0" }),
      "vite.config.ts": 'export default { root: "src", plugins: [] }; // webExtension()',
      "src/manifest.json": JSON.stringify({ manifest_version: 3, action: { default_popup: "popup.html" } }),
      "src/popup.html": '<html><head><link rel="icon" href="favicon.svg"></head><body><script type="module" src="./popup.js"></script></body></html>',
      "src/popup.js": "export {};\n",
      "src/public/favicon.svg": "<svg xmlns='http://www.w3.org/2000/svg'/>",
    });
    await migrateViteWebExtProject(work);
    expect(existsSync(join(work, "public", "favicon.svg"))).toBe(true);
    const html = readFileSync(join(work, "entrypoints", "popup.html"), "utf8");
    expect(html).toContain('href="/favicon.svg"');
    expect(html).toContain('src="../src/popup.js"');
  });
});

describe("Bedframe unfonts.css", () => {
  async function bedframe(name: string, files: Record<string, string>): Promise<string> {
    const work = join(TMP, name);
    const base: Record<string, string> = {
      "package.json": JSON.stringify({ name: "b", version: "1.0.0", devDependencies: { "@bedframe/core": "0.1.0" } }),
      "src/manifests/chrome.ts": 'import { createManifest } from "@bedframe/core"; export const chrome = createManifest({ name: "b", version: "1.0.0", manifest_version: 3, background: { service_worker: "scripts/sw.ts" } }, "chrome");',
      "src/scripts/sw.ts": "export {};\n",
    };
    for (const [rel, text] of Object.entries({ ...base, ...files })) await Bun.write(join(work, rel), text);
    return work;
  }

  test("font files become @font-face rules, with weight and italic read from the file name", async () => {
    const work = await bedframe("unfonts-faces", {
      "src/components/main.tsx": "import 'unfonts.css'\nimport \"@/styles/a.css\";\n",
      "src/components/deep/page.tsx": 'import "unfonts.css";\n',
      "src/assets/fonts/index.ts": "import 'unfonts.css'\n",
      "src/assets/fonts/open-sans/OpenSans-Light.woff2": "",
      "src/assets/fonts/open-sans/OpenSans-SemiBoldItalic.woff2": "",
      "src/assets/fonts/open-sans/OpenSans-ExtraBold.otf": "",
    });
    const result = await migrateBedframeProject(work);
    const css = readFileSync(join(work, "src", "assets", "fonts", "unfonts.css"), "utf8");
    expect(css).toContain('font-family: "Open Sans"');
    expect(css).toMatch(/OpenSans-Light\.woff2"\) format\("woff2"\);\n\s+font-weight: 300;\n\s+font-style: normal/);
    expect(css).toMatch(/OpenSans-SemiBoldItalic\.woff2"\) format\("woff2"\);\n\s+font-weight: 600;\n\s+font-style: italic/);
    expect(css).toMatch(/OpenSans-ExtraBold\.otf"\) format\("opentype"\);\n\s+font-weight: 800/);
    // Each import keeps its own quote/semicolon style and points at the file relative to itself.
    expect(readFileSync(join(work, "src/components/main.tsx"), "utf8")).toBe("import '../assets/fonts/unfonts.css'\nimport \"@/styles/a.css\";\n");
    expect(readFileSync(join(work, "src/components/deep/page.tsx"), "utf8")).toBe('import "../../assets/fonts/unfonts.css";\n');
    // A file next to the generated CSS needs an explicit ./ for the bundler to treat it as a path.
    expect(readFileSync(join(work, "src/assets/fonts/index.ts"), "utf8")).toBe("import './unfonts.css'\n");
    expect(result.warnings.join("\n")).toContain("3 import(s) now point at them");
    // A second run finds nothing left to rewrite.
    const again = await migrateBedframeProject(work);
    expect(again.warnings.join("\n")).not.toContain("unfonts");
  });

  test("with no fonts to build from, the import is removed instead of breaking the build", async () => {
    const work = await bedframe("unfonts-none", { "src/components/main.tsx": "import 'unfonts.css'\nexport const x = 1;\n" });
    const result = await migrateBedframeProject(work);
    expect(readFileSync(join(work, "src/components/main.tsx"), "utf8")).toBe("export const x = 1;\n");
    expect(existsSync(join(work, "src", "assets", "fonts", "unfonts.css"))).toBe(false);
    expect(result.warnings.join("\n")).toContain("the imports were removed");
  });

  test("a dry run reports the rewrite but leaves the source alone", async () => {
    const work = await bedframe("unfonts-dry", {
      "src/components/main.tsx": "import 'unfonts.css'\n",
      "src/assets/fonts/inter/Inter-Bold.ttf": "",
    });
    const result = await migrateBedframeProject(work, { dryRun: true });
    expect(readFileSync(join(work, "src/components/main.tsx"), "utf8")).toBe("import 'unfonts.css'\n");
    expect(existsSync(join(work, "src", "assets", "fonts", "unfonts.css"))).toBe(false);
    expect(result.actions.some((a) => a.description.includes("unfonts.css"))).toBe(true);
  });
});

describe("chrome-extension-boilerplate migration edge cases", () => {
  const source = join(FIXTURES, "chrome-extension-boilerplate", "react");

  test("is detected from its monorepo layout, and `--from boilerplate` is a known alias", () => {
    expect(detectSourceFramework(source)).toEqual({ detected: "chrome-extension-boilerplate", candidates: ["chrome-extension-boilerplate"] });
  });

  test("the manifest's build outputs map back to the sources they were built from", async () => {
    const work = join(TMP, "ceb-layout");
    cpSync(source, work, { recursive: true });
    await migrateBoilerplateProject(work);
    const entries = readdirSync(join(work, "entrypoints")).sort();
    // popup/options/new-tab/devtools/side-panel pages, the background, and one script per `content*/<name>.iife.js`.
    expect(entries).toEqual(
      expect.arrayContaining([
        "background.ts",
        "popup.html",
        "options.html",
        "newtab.html",
        "devtools.html",
        "sidepanel.html",
        "content-all.content.ts",
        "content-example.content.ts",
        "content-ui-all.content.tsx",
        "content-ui-example.content.tsx",
      ]),
    );
    // The popup page still points at the source it was built from, not at a copy.
    expect(readFileSync(join(work, "entrypoints", "popup.html"), "utf8")).toContain("../pages/popup/src/index.tsx");
    // A page the manifest does not list is still a page, at the path the devtools script opens it by.
    expect(readFileSync(join(work, "pages", "devtools", "src", "index.ts"), "utf8")).toContain("'/devtools-panel/index.html'");
    expect(readFileSync(join(work, "entrypoints", "devtools-panel", "index.html"), "utf8")).toContain(
      "../../pages/devtools-panel/src/index.tsx",
    );
    // The build outputs the manifest named are not entrypoints themselves.
    const config = readFileSync(join(work, "extkit.config.ts"), "utf8");
    expect(config).not.toMatch(/\.iife\.js|background\.js|index\.html/);
    expect(config).toContain('"default_locale": "en"');
  });

  test("per-page aliases become relative imports; the content-ui CSS import points at the page's own CSS", async () => {
    const work = join(TMP, "ceb-alias");
    cpSync(source, work, { recursive: true });
    await migrateBoilerplateProject(work);
    for (const file of ["pages/popup/src/index.tsx", "pages/options/src/index.tsx", "pages/content-ui/src/matches/all/index.tsx"]) {
      expect(readFileSync(join(work, file), "utf8"), file).not.toContain("@src/");
    }
    expect(readFileSync(join(work, "pages/popup/src/index.tsx"), "utf8")).toContain("from './Popup'");
    // The built-in `@` alias is the source folder, which would shadow the ui package's own `@/*` mapping.
    expect(readFileSync(join(work, "packages/ui/lib/components/ToggleButton.tsx"), "utf8")).not.toContain("'@/");
    expect(readFileSync(join(work, "entrypoints/content-ui-all.content.tsx"), "utf8")).toContain(
      "'../pages/content-ui/src/matches/all/index.css?inline'",
    );
  });

  test("shared packages become Bun workspaces that resolve to source, and pnpm's files are gone", async () => {
    const work = join(TMP, "ceb-workspaces");
    cpSync(source, work, { recursive: true });
    await migrateBoilerplateProject(work);
    const root = JSON.parse(readFileSync(join(work, "package.json"), "utf8"));
    expect(root.workspaces).toEqual(["packages/env", "packages/i18n", "packages/shared", "packages/storage", "packages/tailwindcss-config", "packages/tsconfig", "packages/ui"]);
    expect(root.dependencies["@extension/storage"]).toBe("workspace:*");
    // Dependencies that only the background and pages declared (webextension-polyfill) now belong to the project.
    expect(root.dependencies["webextension-polyfill"]).toBeTruthy();
    expect(root.scripts).toMatchObject({ build: "extkit build", dev: "extkit dev", zip: "extkit pack", "build:firefox": "extkit build -b firefox" });
    expect(Object.keys(root.scripts).join(" ")).not.toMatch(/clean|base-|postinstall|copy-env/);
    const shared = JSON.parse(readFileSync(join(work, "packages/shared/package.json"), "utf8"));
    expect(shared.main).toBe("./index.mts");
    expect(shared.scripts.postinstall).toBeUndefined();
    // i18n's generated lib/i18n.ts does not exist before a build; the chrome.i18n implementation is used directly.
    expect(readFileSync(join(work, "packages/i18n/lib/index.ts"), "utf8")).toContain("./i18n-prod.js");
    expect(existsSync(join(work, "pnpm-workspace.yaml"))).toBe(false);
  });

  test("it reports what ExtKitJS cannot build (Sass, on-demand content scripts), not Tailwind v3, which it now compiles", async () => {
    const work = join(TMP, "ceb-warnings");
    cpSync(source, work, { recursive: true });
    const text = (await migrateBoilerplateProject(work)).warnings.join("\n");
    expect(text).not.toMatch(/Tailwind/);
    expect(text).toMatch(/NewTab\.scss is Sass/);
    expect(text).toMatch(/content-runtime/);
  });

  test("a project whose manifest.ts cannot be evaluated says so instead of producing an empty extension", async () => {
    const work = join(TMP, "ceb-broken");
    cpSync(source, work, { recursive: true });
    await Bun.write(join(work, "chrome-extension", "manifest.ts"), "throw new Error('boom');\n");
    const result = await migrateBoilerplateProject(work);
    expect(result.warnings.join("\n")).toMatch(/Could not evaluate chrome-extension\/manifest\.ts/);
  });
});

describe("content scripts that only carry CSS", () => {
  test("a content_scripts block with css and no js still gets an entrypoint that injects the styles", async () => {
    const work = join(TMP, "css-only-content");
    mkdirSync(work, { recursive: true });
    await Bun.write(
      join(work, "manifest.json"),
      JSON.stringify({
        manifest_version: 3,
        name: "css only",
        version: "1.0.0",
        content_scripts: [{ matches: ["https://example.com/*"], css: ["inject.css"] }],
      }),
    );
    await Bun.write(join(work, "inject.css"), "body { outline: 1px solid red; }\n");
    await migrateExtensionJsProject(work);
    const entry = readFileSync(join(work, "entrypoints", "inject-style.content.ts"), "utf8");
    expect(entry).toContain('matches: ["https://example.com/*"]');
    expect(entry).toMatch(/import "\.\/0-inject\.css";/);
    expect(existsSync(join(work, "entrypoints", "0-inject.css"))).toBe(true);
  });
});

describe("Parcel migration edge cases", () => {
  const fixture = (name: string) => join(FIXTURES, "parcel", name);
  const copy = (name: string, id: string) => {
    const work = join(TMP, `parcel-edge-${id}`);
    cpSync(fixture(name), work, { recursive: true });
    return work;
  };

  test("is detected from its config package, its .parcelrc or a parcel script, wherever the manifest lives", () => {
    for (const name of ["react-ts", "basic", "legacy-mv2"]) {
      expect(detectSourceFramework(fixture(name)), name).toEqual({ detected: "parcel", candidates: ["parcel"] });
    }
    const work = copy("basic", "detect");
    // Only the script names it: no config package, no .parcelrc.
    const pkg = JSON.parse(readFileSync(join(work, "package.json"), "utf8"));
    delete pkg.devDependencies;
    writeFileSync(join(work, "package.json"), JSON.stringify(pkg));
    rmSync(join(work, ".parcelrc"));
    expect(detectSourceFramework(work).detected).toBe("parcel");
    // Each signal alone is enough: the config package, an .parcelrc that extends it, a script building a manifest.
    const only = (id: string, keep: "dep" | "rc") => {
      const dir = copy("basic", id);
      const json = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      json.scripts = { build: "echo build" };
      if (keep !== "dep") delete json.devDependencies;
      writeFileSync(join(dir, "package.json"), JSON.stringify(json));
      if (keep !== "rc") rmSync(join(dir, ".parcelrc"));
      return dir;
    };
    expect(detectSourceFramework(only("detect-dep", "dep")).detected).toBe("parcel");
    expect(detectSourceFramework(only("detect-rc", "rc")).detected).toBe("parcel");
    // An .parcelrc for another Parcel setup does not make it a web-extension project.
    const other = only("detect-other-rc", "rc");
    writeFileSync(join(other, ".parcelrc"), JSON.stringify({ extends: "@parcel/config-default" }));
    expect(detectSourceFramework(other).candidates).not.toContain("parcel");
    // A plain Extension.js-style project with a root manifest is not mistaken for Parcel.
    const plain = join(TMP, "parcel-edge-not-parcel");
    mkdirSync(plain, { recursive: true });
    writeFileSync(join(plain, "package.json"), JSON.stringify({ name: "x", scripts: { build: "vite build" } }));
    writeFileSync(join(plain, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "x", version: "1" }));
    expect(detectSourceFramework(plain).candidates).not.toContain("parcel");
  });

  test("the manifest to migrate is the one the parcel script builds", async () => {
    const work = copy("react-ts", "script-manifest");
    // Move the manifest and point the script at it: nothing else says where it is.
    mkdirSync(join(work, "ext"), { recursive: true });
    cpSync(join(work, "src"), join(work, "ext"), { recursive: true });
    rmSync(join(work, "src"), { recursive: true });
    const pkg = JSON.parse(readFileSync(join(work, "package.json"), "utf8"));
    pkg.scripts.build = "parcel build ext/manifest.json --config @parcel/config-webextension";
    writeFileSync(join(work, "package.json"), JSON.stringify(pkg));
    await migrateParcelProject(work);
    expect(existsSync(join(work, "entrypoints", "popup.html"))).toBe(true);
    expect(existsSync(join(work, "entrypoints", "background.ts"))).toBe(true);
    expect(readFileSync(join(work, "entrypoints", "popup.html"), "utf8")).toContain("../ext/popup/index.tsx");
  });

  test("flags with values do not swallow the manifest path; harmless ones are dropped quietly, the rest are reported", async () => {
    const work = copy("legacy-mv2", "flags");
    const result = await migrateParcelProject(work);
    const scripts = JSON.parse(readFileSync(join(work, "package.json"), "utf8")).scripts;
    expect(scripts.dev).toBe("extkit dev");
    expect(scripts.build).toBe("rimraf build && extkit build && echo done");
    const text = result.warnings.join("\n");
    expect(text).toContain("--port 1234");
    expect(text).toContain("--dist-dir build");
    expect(text).not.toMatch(/--no-source-maps|--host|--config/);
  });

  test("web_accessible_resources globs copy the assets they match, not the sources Parcel builds", async () => {
    const work = copy("basic", "war");
    // A catch-all glob also matches the sources Parcel builds, which are not assets.
    const manifest = JSON.parse(readFileSync(join(work, "manifest.json"), "utf8"));
    manifest.web_accessible_resources = [{ resources: ["images/*"], matches: ["https://example.com/*"] }];
    writeFileSync(join(work, "manifest.json"), JSON.stringify(manifest));
    writeFileSync(join(work, "images", "notes.ts"), "export {};\n");
    writeFileSync(join(work, "images", "frame.html"), "<p></p>\n");
    await migrateParcelProject(work);
    expect(existsSync(join(work, "public", "images", "frame.html"))).toBe(false);
    expect(existsSync(join(work, "public", "images", "banner.png"))).toBe(true);
    expect(existsSync(join(work, "public", "images", "notes.ts"))).toBe(false);
    expect(existsSync(join(work, "public", "_locales", "en", "messages.json"))).toBe(true);
  });

  test("Sass, Less and custom .parcelrc setups are reported; a plain .parcelrc is not", async () => {
    const legacy = (await migrateParcelProject(copy("legacy-mv2", "warn-legacy"))).warnings.join("\n");
    expect(legacy).toMatch(/content\.scss.*plain CSS only/);
    expect(legacy).toMatch(/\.parcelrc has more than/);
    const plain = (await migrateParcelProject(copy("react-ts", "warn-plain"))).warnings.join("\n");
    expect(plain).not.toMatch(/\.parcelrc has more than|plain CSS only/);
    // Extending a different base config counts as custom too.
    const other = copy("react-ts", "warn-other-rc");
    writeFileSync(join(other, ".parcelrc"), JSON.stringify({ extends: "@parcel/config-default" }));
    expect((await migrateParcelProject(other)).warnings.join("\n")).toMatch(/\.parcelrc has more than/);
  });

  test("a project with no manifest says so", async () => {
    const work = join(TMP, "parcel-edge-nomanifest");
    mkdirSync(work, { recursive: true });
    writeFileSync(join(work, "package.json"), JSON.stringify({ name: "x", devDependencies: { "@parcel/config-webextension": "^2" } }));
    expect((await migrateParcelProject(work)).warnings.join("\n")).toMatch(/No manifest\.json found/);
  });
});

describe("rollup-plugin-chrome-extension migration edge cases", () => {
  const make = (id: string, files: Record<string, string | object>) => {
    const work = join(TMP, `rollup-edge-${id}`);
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(work, path, ".."), { recursive: true });
      writeFileSync(join(work, path), typeof content === "string" ? content : JSON.stringify(content));
    }
    return work;
  };
  const manifest = { manifest_version: 3, name: "x", version: "1.0.0", background: { service_worker: "background.js" } };

  test("is detected from its dependency or from a rollup config calling chromeExtension(), and not for the CRXJS Vite plugin", () => {
    const dep = make("dep", { "package.json": { devDependencies: { "rollup-plugin-chrome-extension": "^3" } }, "manifest.json": manifest });
    expect(detectSourceFramework(dep).detected).toBe("rollup-chrome-extension");
    const cfg = make("cfg", { "package.json": {}, "rollup.config.js": "export default { plugins: [chromeExtension()] }", "manifest.json": manifest });
    expect(detectSourceFramework(cfg).detected).toBe("rollup-chrome-extension");
    const other = make("other", { "package.json": {}, "rollup.config.js": "export default { plugins: [somethingElse()] }", "manifest.json": manifest });
    expect(detectSourceFramework(other).candidates).not.toContain("rollup-chrome-extension");
    const crx = make("crx", { "package.json": { devDependencies: { "@crxjs/vite-plugin": "^2" } }, "vite.config.ts": "crx({ manifest })" });
    expect(detectSourceFramework(crx).detected).toBe("crxjs");
  });

  test("permissions are detected from the code as the plugin did, and `!name` keeps one out", async () => {
    const work = make("perms", {
      "package.json": { name: "p", version: "2.1.0", description: "d", devDependencies: { "rollup-plugin-chrome-extension": "^3" } },
      "rollup.config.js": "export default { input: 'src/manifest.json', plugins: [chromeExtension()] }",
      "src/manifest.json": { ...manifest, name: undefined, version: undefined, permissions: ["tabs", "!alarms"] },
      "src/background.js": "chrome.alarms.create('x'); chrome.storage.local.get(); browser . cookies.getAll(); chrome.runtime.id;",
    });
    const result = await migrateRollupExtensionProject(work);
    const config = readFileSync(join(work, "extkit.config.ts"), "utf8");
    expect(JSON.parse(/manifest: (\{[\s\S]*?\n\}),\n\}\)/.exec(config)![1]!).permissions).toEqual(["tabs", "cookies", "storage"]);
    expect(result.warnings.join("\n")).toMatch(/added permissions by scanning the code.*cookies, storage/);
    expect(result.warnings.join("\n")).toMatch(/excluded with "!".*alarms/);
    // The excluded permission was seen in the code, but it is not reported as added.
    expect(result.warnings.join("\n")).not.toMatch(/scanning the code[^:]*: [^.]*alarms/);
    // name, version and description come from package.json when the manifest has none, as the plugin did.
    expect(config).toContain('"name": "p"');
    expect(config).toContain('"version": "2.1.0"');
    expect(existsSync(join(work, "entrypoints", "background.js"))).toBe(true);
  });

  test("the manifest is the rollup input, wherever it is", async () => {
    const work = make("input", {
      "package.json": { devDependencies: { "rollup-plugin-chrome-extension": "^3" } },
      "rollup.config.js": "export default { input: 'extension/manifest.json', plugins: [chromeExtension()] }",
      "extension/manifest.json": manifest,
      "extension/background.js": "console.log(1)",
    });
    await migrateRollupExtensionProject(work);
    expect(existsSync(join(work, "entrypoints", "background.js"))).toBe(true);
  });

  test("a manifest.ts that cannot be evaluated is reported", async () => {
    const work = make("badts", {
      "package.json": { devDependencies: { "rollup-plugin-chrome-extension": "^3" } },
      "src/manifest.ts": "throw new Error('boom');",
    });
    expect((await migrateRollupExtensionProject(work)).warnings.join("\n")).toMatch(/Could not evaluate src\/manifest\.ts/);
  });

  test("rollup scripts become extkit build or dev; unknown flags are reported", async () => {
    const work = make("scripts", {
      "package.json": {
        devDependencies: { "rollup-plugin-chrome-extension": "^3" },
        scripts: { build: "rollup -c", watch: "rollup -cw", dev: "rollup --config rollup.config.js --watch", prod: "rollup -c --environment NODE_ENV:production && echo ok" },
      },
      "manifest.json": manifest,
    });
    const result = await migrateRollupExtensionProject(work);
    const scripts = JSON.parse(readFileSync(join(work, "package.json"), "utf8")).scripts;
    expect(scripts).toMatchObject({ build: "extkit build", watch: "extkit dev", dev: "extkit dev", prod: "extkit build && echo ok" });
    expect(result.warnings.join("\n")).toMatch(/Dropped rollup flags.*--environment NODE_ENV:production/);
  });

  test("plugin options without an ExtKitJS counterpart are named", async () => {
    const work = make("options", {
      "package.json": { devDependencies: { "rollup-plugin-chrome-extension": "^3" } },
      "rollup.config.js": "export default { plugins: [chromeExtension({ browserPolyfill: true, publicKey: 'K', extendManifest: (m) => m, dynamicImportWrapper: false })] }",
      "manifest.json": manifest,
    });
    const text = (await migrateRollupExtensionProject(work)).warnings.join("\n");
    for (const option of ["extendManifest", "browserPolyfill", "publicKey", "dynamicImportWrapper"]) expect(text).toContain(option);
  });

  test("a project with no manifest says so", async () => {
    const work = make("nomanifest", { "package.json": { devDependencies: { "rollup-plugin-chrome-extension": "^3" } } });
    expect((await migrateRollupExtensionProject(work)).warnings.join("\n")).toMatch(/No manifest found/);
  });
});
