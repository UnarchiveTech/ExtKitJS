import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  detectPlasmoFeatureWarnings,
  discoverPlasmoEntrypoints,
  migratePlasmoProject,
  readPlasmoPackageManifest,
  rebasePlasmoSpecifiers,
  rewritePlasmoManifestPaths,
  wrapPlasmoFrameworkCsui,
} from "../src/compat/plasmo";

const TMP = join(import.meta.dir, ".tmp-plasmo-manifest");
beforeAll(async () => {
  await rm(TMP, { recursive: true, force: true });
  await mkdir(TMP, { recursive: true });
});
afterAll(async () => {
  await rm(TMP, { recursive: true, force: true });
});

async function manifestFor(name: string, pkg: Record<string, unknown>) {
  const dir = join(TMP, name);
  await mkdir(dir, { recursive: true });
  await Bun.write(join(dir, "package.json"), JSON.stringify(pkg));
  return readPlasmoPackageManifest(dir);
}

test("the package author becomes the manifest author, like Plasmo does", async () => {
  const m = await manifestFor("string", { name: "x", version: "1.0.0", author: "Plasmo Corp. <foss@plasmo.com>" });
  expect(m.author).toBe("Plasmo Corp. <foss@plasmo.com>");
});

test("an author object becomes 'Name <email>', or just the name without an email", async () => {
  expect((await manifestFor("obj", { name: "x", author: { name: "Ada", email: "ada@example.com" } })).author).toBe("Ada <ada@example.com>");
  expect((await manifestFor("obj2", { name: "x", author: { name: "Ada" } })).author).toBe("Ada");
});

test("an author in the manifest block wins, and no author means no key", async () => {
  expect((await manifestFor("own", { name: "x", author: "pkg", manifest: { author: "manifest" } })).author).toBe("manifest");
  expect("author" in (await manifestFor("none", { name: "x" }))).toBe(false);
  expect("author" in (await manifestFor("junk", { name: "x", author: 5 }))).toBe(false);
  expect("author" in (await manifestFor("empty", { name: "x", author: "" }))).toBe(false);
});

test("`~name` and `~/name` both point at the source folder for data-text and url imports", async () => {
  const { createPlasmoCompatPlugin } = await import("../src/compat/plasmo");
  const dir = join(TMP, "tilde");
  await mkdir(join(dir, "src"), { recursive: true });
  await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "x" }));
  await Bun.write(join(dir, "src", "style.css"), ".a{color:red}");
  await Bun.write(join(dir, "src", "logo.txt"), "logo");
  await Bun.write(
    join(dir, "src", "main.ts"),
    `import a from "data-text:~style.css";\nimport b from "data-text:~/style.css";\nimport c from "data-text:@/style.css";\nconsole.log(a, b, c);\n`,
  );
  const res = await Bun.build({ entrypoints: [join(dir, "src", "main.ts")], plugins: [createPlasmoCompatPlugin(dir)], throw: false });
  expect(res.success, res.logs.join("\n")).toBe(true);
  const text = await res.outputs[0]!.text();
  expect((text.match(/color:red/g) ?? []).length).toBeGreaterThanOrEqual(1);
});

describe("Plasmo content scripts that are not plain React files", () => {
  async function project(name: string, files: Record<string, string>) {
    const dir = join(TMP, name);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    await Bun.write(join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0", dependencies: { plasmo: "0.90.5" } }));
    for (const [rel, text] of Object.entries(files)) await Bun.write(join(dir, rel), text);
    return dir;
  }
  const vue = `<template><b>hi</b></template>
<script lang="ts">
import type { PlasmoCSConfig } from "plasmo"
export const config: PlasmoCSConfig = {
  matches: ["https://example.com/*"],
}
export default { plasmo: { getStyle: () => document.createElement("style") } }
</script>
`;
  const svelte = `<script context="module" lang="ts">
  export const config: import("plasmo").PlasmoCSConfig = { matches: ["https://svelte.example/*"] }
</script>
<b>hi</b>
`;

  test("contents/*.vue and contents/*.svelte are found, with the matches of their typed config", async () => {
    const dir = await project("sfc", { "contents/a.vue": vue, "contents/b.svelte": svelte });
    const found = await discoverPlasmoEntrypoints(dir, { writeAutoBg: false });
    const byName = Object.fromEntries(found.filter((e) => e.kind === "content").map((e) => [e.name, e]));
    expect(byName["a"]!.matches).toEqual(["https://example.com/*"]);
    expect(byName["b"]!.matches).toEqual(["https://svelte.example/*"]);
  });

  test("a build-time wrapper mounts the component; migration writes it into entrypoints with the right matches", async () => {
    const dir = await project("sfc-migrate", { "contents/a.vue": vue, "popup.vue": "<template><i>p</i></template>\n" });
    const res = await migratePlasmoProject(dir, { dryRun: false });
    expect(res.warnings).toEqual([]);
    const wrapper = await Bun.file(join(dir, "entrypoints", "a.content.ts")).text();
    expect(wrapper).toContain('import { defineContentScript, mountPlasmoCsui } from "extkitjs/client"');
    expect(wrapper).toContain('"https://example.com/*"');
    expect(wrapper).toContain('import * as __PlasmoMod from "../contents/a.vue"');
    expect(wrapper).toContain("createApp");
    expect(wrapper).toContain("plasmo ?? {}"); // Vue keeps Plasmo's hooks under default.plasmo
    expect(wrapper).not.toContain("/src/plasmo-runtime"); // no path of this machine
  });

  test("a dry run lists the component without writing a wrapper", async () => {
    const dir = await project("sfc-dry", { "contents/a.svelte": svelte });
    const res = await migratePlasmoProject(dir, { dryRun: true });
    expect(res.actions.some((a) => String((a as { to?: string }).to).endsWith("a.content.svelte"))).toBe(true);
    expect(await Bun.file(join(dir, "entrypoints", "a.content.ts")).exists()).toBe(false);
  });

  test("the Svelte wrapper works with Svelte 4 and 5", () => {
    const code = wrapPlasmoFrameworkCsui("svelte", "../contents/b.svelte", '"extkitjs/client"', { matches: ["https://x/*"], runAt: "document_end" });
    expect(code).toContain('typeof (svelte as any).mount === "function"');
    expect(code).toContain("new component({ target: container, props })");
    expect(code).toContain('runAt: "document_end"');
    expect(code).toContain('matches: ["https://x/*"]');
  });

  test("content.tsx beside popup.tsx is a content script named content", async () => {
    const dir = await project("single", { "content.tsx": `export const config = { matches: ["<all_urls>"] }\nexport default () => null\n`, "src/ignored.ts": "" });
    const found = await discoverPlasmoEntrypoints(dir, { writeAutoBg: false });
    expect(found.filter((e) => e.kind === "content").map((e) => e.name)).toEqual(["content"]);
  });

  test("a plain script with no config runs on every page, written explicitly", async () => {
    const dir = await project("plain", { "contents/hello.ts": `export {}\nconsole.log("HELLO")\n` });
    await migratePlasmoProject(dir, { dryRun: false });
    const out = await Bun.file(join(dir, "entrypoints", "hello.content.ts")).text();
    expect(out).toContain('import { defineContentScript } from "extkitjs/client"');
    expect(out).toContain('matches: ["<all_urls>"]');
    expect(out).toContain('console.log("HELLO")');
  });

  test("a plain script keeps the run_at and matches of its config", async () => {
    const dir = await project("plain-cfg", {
      "contents/hello.ts": `export const config = { matches: ["https://a.example/*"], run_at: "document_start", all_frames: true }\nconsole.log("x")\n`,
    });
    await migratePlasmoProject(dir, { dryRun: false });
    const out = await Bun.file(join(dir, "entrypoints", "hello.content.ts")).text();
    expect(out).toContain('matches: ["https://a.example/*"]');
    expect(out).toContain('runAt: "document_start"');
    expect(out).toContain("allFrames: true");
  });
});

describe("mountPlasmoCsui with a component that is not a React function", () => {
  const { mountPlasmoCsui } = require("../src/runtime/plasmo-runtime") as typeof import("../src/runtime/plasmo-runtime");
  const bridge = () => {
    const calls: Array<{ component: unknown }> = [];
    return {
      calls,
      createElement: (component: unknown) => ({ component }),
      createRoot: () => ({ render: (el: { component: unknown }) => void calls.push(el) }),
    };
  };
  const container = {} as Element;

  test("a Vue component (an object) is mounted", async () => {
    const b = bridge();
    const vueComponent = { setup() {} };
    await mountPlasmoCsui({ default: vueComponent, getRootContainer: () => container }, b);
    expect(b.calls).toEqual([{ component: vueComponent }]);
  });

  test("a Svelte component (a function or class) is mounted", async () => {
    const b = bridge();
    class Svelte4 {}
    await mountPlasmoCsui({ default: Svelte4, getRootContainer: () => container }, b);
    expect(b.calls).toEqual([{ component: Svelte4 }]);
  });

  test("a module with no component, a null one or a string mounts nothing", async () => {
    for (const def of [undefined, null, "text", 5]) {
      const b = bridge();
      const cleanup = await mountPlasmoCsui({ default: def, getRootContainer: () => container }, b);
      expect(b.calls, String(def)).toEqual([]);
      expect(typeof cleanup).toBe("function");
    }
  });
});

describe("what Plasmo adds or understands that extkit has to be told", () => {
  async function project(name: string, pkg: Record<string, unknown>, files: Record<string, string> = {}) {
    const dir = join(TMP, name);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    await Bun.write(join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0", ...pkg }));
    for (const [rel, text] of Object.entries(files)) await Bun.write(join(dir, rel), text);
    return dir;
  }

  test("storage permission", async () => {
    const dep = await project("perm-a", { dependencies: { "@plasmohq/storage": "1.0.0" } });
    expect(readPlasmoPackageManifest(dep).permissions).toEqual(["storage"]);
    const dup = await project("perm-b", { dependencies: { "@plasmohq/storage": "1.0.0" }, manifest: { permissions: ["tabs", "storage"] } });
    expect(readPlasmoPackageManifest(dup).permissions).toEqual(["tabs", "storage"]);
    const keep = await project("perm-c", { devDependencies: { "@plasmohq/storage": "1.0.0" }, manifest: { permissions: ["tabs"] } });
    expect(readPlasmoPackageManifest(keep).permissions).toEqual(["tabs", "storage"]);
    const none = await project("perm-d", { dependencies: { react: "18.0.0" } });
    expect("permissions" in readPlasmoPackageManifest(none)).toBe(false);
  });

  test("the scripting permission comes from code that calls chrome.scripting or browser.scripting", async () => {
    const used = await project("script-a", {}, { "background.ts": `chrome.scripting.executeScript({ target: { tabId: 1 }, func() {} })\n` });
    expect(readPlasmoPackageManifest(used).permissions).toEqual(["scripting"]);
    const viaBrowser = await project("script-b", { manifest: { permissions: ["tabs"] } }, { "popup.tsx": `browser.scripting.insertCSS({})\n` });
    expect(readPlasmoPackageManifest(viaBrowser).permissions).toEqual(["tabs", "scripting"]);
    const already = await project("script-c", { manifest: { permissions: ["scripting"] } }, { "background.ts": `chrome.scripting.x()\n` });
    expect(readPlasmoPackageManifest(already).permissions).toEqual(["scripting"]);
    const unrelated = await project("script-d", {}, { "background.ts": `console.log("scripting")\n`, "node_modules/x/index.js": `chrome.scripting.y()\n`, "build/out.js": `chrome.scripting.z()\n` });
    expect("permissions" in readPlasmoPackageManifest(unrelated)).toBe(false);
  });

  test("relative imports and scheme imports move with the file, other specifiers stay", () => {
    const code = [
      `import a from "./a"`,
      `import b from "../b"`,
      `import page from "url:./panels/p.html"`,
      `import css from "data-text:./x.css"`,
      `import img from "data-base64:../img.png"`,
      `import pkg from "react"`,
      `import alias from "url:~assets/logo.png"`,
      `import abs from "data-text:~/style.css"`,
      `const lazy = import("./lazy")`,
    ].join("\n");
    const out = rebasePlasmoSpecifiers(code, join(TMP, "src", "ui"), join(TMP, "entrypoints"));
    expect(out).toContain(`from "../src/ui/a"`);
    expect(out).toContain(`from "../src/b"`);
    expect(out).toContain(`from "url:../src/ui/panels/p.html"`);
    expect(out).toContain(`from "data-text:../src/ui/x.css"`);
    expect(out).toContain(`from "data-base64:../src/img.png"`);
    expect(out).toContain(`from "react"`);
    expect(out).toContain(`from "url:~assets/logo.png"`);
    expect(out).toContain(`from "data-text:~/style.css"`);
    expect(out).toContain(`import("../src/ui/lazy")`);
  });

  test("a manifest path with Plasmo's ~ alias becomes a public file, and the file is copied by the migration", async () => {
    const dir = await project(
      "tilde-manifest",
      {
        dependencies: { plasmo: "0.90.5" },
        manifest: {
          permissions: ["declarativeNetRequest"],
          declarative_net_request: { rule_resources: [{ id: "r", enabled: true, path: "~rules/test.json" }] },
          other: ["~missing/none.json", "~~/keep.json", "plain.json"],
        },
      },
      { "rules/test.json": `[]`, "popup.tsx": `export default () => null\n` },
    );
    const files: Array<{ from: string; rel: string }> = [];
    const rewritten = rewritePlasmoManifestPaths(readPlasmoPackageManifest(dir), dir, files) as any;
    expect(rewritten.declarative_net_request.rule_resources[0].path).toBe("rules/test.json");
    expect(rewritten.other).toEqual(["~missing/none.json", "~~/keep.json", "plain.json"]);
    expect(files).toEqual([{ from: join(dir, "rules", "test.json"), rel: "rules/test.json" }]);

    await migratePlasmoProject(dir, { dryRun: false });
    expect(await Bun.file(join(dir, "public", "rules", "test.json")).text()).toBe("[]");
    expect(await Bun.file(join(dir, "extkit.config.ts")).text()).toContain('"path": "rules/test.json"');
  });

  test("a src folder is searched first for ~ files", () => {
    const files: Array<{ from: string; rel: string }> = [];
    return project("tilde-src", {}, { "src/data/a.json": `{}`, "data/a.json": `{"root":1}` }).then((dir) => {
      rewritePlasmoManifestPaths({ file: "~/data/a.json" }, dir, files);
      expect(files[0]!.from).toBe(join(dir, "src", "data", "a.json"));
    });
  });

  test("raw-env: and react: imports are reported once each, with the file", async () => {
    const dir = await project("schemes", {}, {
      "popup.tsx": `import data from "raw-env:./test.json"\nimport Logo from "react:~assets/logo.svg"\n`,
      "other.tsx": `import more from "raw-env:./b.json"\n`,
      "node_modules/x/i.js": `import y from "react:z"\n`,
    });
    const warnings = detectPlasmoFeatureWarnings(dir);
    const raw = warnings.filter((w) => w.includes("`raw-env:`"));
    const react = warnings.filter((w) => w.includes("`react:`"));
    expect(raw).toHaveLength(1);
    expect(react).toHaveLength(1);
    expect(raw[0]).toMatch(/\((?:in )?(popup|other)\.tsx\)/);
    expect(react[0]).toContain("popup.tsx");
    expect(detectPlasmoFeatureWarnings(await project("clean", {}, { "popup.tsx": `export default () => null\n` }))).toEqual([]);
  });
});

test("a ~ file named twice in the manifest is copied once", async () => {
  const dir = join(TMP, "tilde-dup");
  await mkdir(join(dir, "rules"), { recursive: true });
  await Bun.write(join(dir, "rules", "a.json"), "[]");
  const files: Array<{ from: string; rel: string }> = [];
  const out = rewritePlasmoManifestPaths({ a: "~rules/a.json", b: ["~rules/a.json"] }, dir, files) as any;
  expect(out).toEqual({ a: "rules/a.json", b: ["rules/a.json"] });
  expect(files).toHaveLength(1);
});

test("a Plasmo project without a popup keeps the toolbar button Plasmo gives every extension", async () => {
  const dir = join(TMP, "no-popup-action");
  await mkdir(dir, { recursive: true });
  await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "x", version: "1.0.0", dependencies: { plasmo: "0.90.5" } }));
  await Bun.write(join(dir, "background.ts"), "export {};\n");
  await migratePlasmoProject(dir, { dryRun: false });
  expect(await Bun.file(join(dir, "extkit.config.ts")).text()).toContain('"action": {}');
  // ...but not when there is a popup (the popup page makes the action) or the project already says what it wants.
  const withPopup = join(TMP, "popup-action");
  await mkdir(withPopup, { recursive: true });
  await Bun.write(join(withPopup, "package.json"), JSON.stringify({ name: "x", version: "1.0.0", dependencies: { plasmo: "0.90.5" } }));
  await Bun.write(join(withPopup, "popup.tsx"), "export default function P() { return null }\n");
  await migratePlasmoProject(withPopup, { dryRun: false });
  expect(await Bun.file(join(withPopup, "extkit.config.ts")).text()).not.toContain('"action"');
});
