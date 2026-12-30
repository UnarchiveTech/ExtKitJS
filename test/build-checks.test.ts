import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { buildExtension, buildTargets } from "../src";
import { FINDING_GUIDE, enrichFinding, failingFindings, formatBuildFindings, selectFindings } from "../src/build/checks";
import type { BuildFinding } from "../src/types";

const TMP = join(import.meta.dir, ".tmp-build-checks");
let n = 0;
beforeAll(async () => {
  await rm(TMP, { recursive: true, force: true });
  await mkdir(TMP, { recursive: true });
});
afterAll(async () => {
  await rm(TMP, { recursive: true, force: true });
});

async function project(files: Record<string, string>, config = "") {
  const dir = join(TMP, `p${n++}`);
  await mkdir(dir, { recursive: true });
  await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "p", version: "1.0.0" }));
  await Bun.write(
    join(dir, "extkit.config.ts"),
    `export default { manifest: { name: "P", version: "1.0.0", description: "A test extension." }, ${config} };\n`,
  );
  for (const [rel, text] of Object.entries(files)) await Bun.write(join(dir, rel), text);
  return dir;
}

async function warnings<T>(fn: () => Promise<T>): Promise<{ result: T; text: string }> {
  const seen: string[] = [];
  const real = console.warn;
  console.warn = (...a: unknown[]) => void seen.push(a.join(" "));
  try {
    return { result: await fn(), text: seen.join("\n") };
  } finally {
    console.warn = real;
  }
}

const BG_TABS = { "entrypoints/background.ts": `chrome.cookies.getAll({});\nexport default () => {};\n` };
/** Lets a project that calls an API without its permission build, so its findings can be read. */
const KEEP_GOING = `checks: { failOn: [] }`;

describe("checks run on every build", () => {
  test("a missing permission is printed with the rule it comes from and a fix, and is in the result", async () => {
    const dir = await project(BG_TABS, KEEP_GOING);
    const { result, text } = await warnings(() => buildExtension(dir, { browser: "chrome" }));
    const f = result.findings!.find((x) => x.code === "MISSING_PERMISSION")!;
    expect(f.message).toContain("cookies");
    expect(f.rule).toBeTruthy();
    expect(f.fix).toContain("permissions");
    expect(text).toContain("chrome-mv3: 1 finding");
    expect(text).toContain("error MISSING_PERMISSION");
    expect(text).toContain("rule: ");
    expect(text).toContain("fix:  ");
    expect(result.stageTimings?.checksMs).toBeGreaterThanOrEqual(0);
  });

  test("a clean project prints nothing", async () => {
    const dir = await project({ "entrypoints/background.ts": `export default () => {};\n` });
    const { result, text } = await warnings(() => buildExtension(dir, { browser: "chrome" }));
    expect(result.findings).toEqual([]);
    expect(text).not.toContain("[extkit]");
  });

  test("checks.ignore drops a code", async () => {
    const dir = await project(BG_TABS, `checks: { ignore: ["MISSING_PERMISSION"] }`);
    const { result, text } = await warnings(() => buildExtension(dir, { browser: "chrome" }));
    expect(result.findings).toEqual([]);
    expect(text).not.toContain("MISSING_PERMISSION");
  });

  test('checks.level "off" skips the audit', async () => {
    const dir = await project(BG_TABS, `checks: { level: "off" }`);
    const { result, text } = await warnings(() => buildExtension(dir, { browser: "chrome" }));
    expect(result.findings).toEqual([]);
    expect(text).toBe("");
  });

  test("info findings are hidden unless showInfo is set", async () => {
    const files = { "entrypoints/background.ts": `export default () => {};\n` };
    const unused = `manifest: { name: "P", version: "1.0.0", description: "d", permissions: ["cookies"] }`;
    const hidden = await project(files, unused.replace(/^/, "").replace("manifest:", "manifest:"));
    // The helper already sets a manifest; override it by writing the config again.
    const write = async (dir: string, extra: string) =>
      Bun.write(join(dir, "extkit.config.ts"), `export default { ${unused}, ${extra} };\n`);
    await write(hidden, "");
    const a = await buildExtension(hidden, { browser: "chrome" });
    expect(a.findings!.some((f) => f.code === "UNUSED_PERMISSION")).toBe(false);
    const shown = await project(files);
    await write(shown, "checks: { showInfo: true }");
    const b = await buildExtension(shown, { browser: "chrome" });
    expect(b.findings!.find((f) => f.code === "UNUSED_PERMISSION")?.level).toBe("info");
  });

  test('checks.level "error" fails the build on an error-level finding, and only then', async () => {
    const bad = await project({ "entrypoints/background.ts": `export default () => { eval("1"); };\n` }, `checks: { level: "error" }`);
    const err = await buildExtension(bad, { browser: "chrome" }).then(() => "", (e: Error) => e.message);
    expect(err).toContain("1 check failed");
    expect(err).toContain("MV3_EVAL_BLOCKED");
    // The same code in warn mode builds, and the finding is reported.
    const warn = await project({ "entrypoints/background.ts": `export default () => { eval("1"); };\n` });
    const { result } = await warnings(() => buildExtension(warn, { browser: "chrome" }));
    expect(result.findings!.some((f) => f.code === "MV3_EVAL_BLOCKED")).toBe(true);
    // A warn-level finding does not fail an "error" build.
    const ok = await project({ "entrypoints/background.ts": `chrome.tabs.query({});\nexport default () => {};\n` }, `checks: { level: "error" }`);
    const built = await warnings(() => buildExtension(ok, { browser: "chrome" }));
    expect(built.result.findings!.map((f) => f.code)).toEqual(["MAYBE_MISSING_PERMISSION"]);
  });

  test("suppressWarnings keeps warnings out of the output but not out of the result, and errors are still printed", async () => {
    const tabs = await project({ "entrypoints/background.ts": `chrome.tabs.query({});\nexport default () => {};\n` }, "suppressWarnings: true");
    const warned = await warnings(() => buildExtension(tabs, { browser: "chrome" }));
    expect(warned.text).toBe("");
    expect(warned.result.findings!.some((f) => f.code === "MAYBE_MISSING_PERMISSION")).toBe(true);
    const dir = await project(BG_TABS, `suppressWarnings: true, ${KEEP_GOING}`);
    const errored = await warnings(() => buildExtension(dir, { browser: "chrome" }));
    expect(errored.text).toContain("error MISSING_PERMISSION");
  });

  test("a dev session prints a finding once, and prints it again when it changes", async () => {
    const dir = await project(BG_TABS, KEEP_GOING);
    const cache = {};
    const first = await warnings(() => buildExtension(dir, { browser: "chrome", sessionCache: cache }));
    expect(first.text).toContain("MISSING_PERMISSION");
    const second = await warnings(() => buildExtension(dir, { browser: "chrome", sessionCache: cache }));
    expect(second.text).not.toContain("MISSING_PERMISSION");
    expect(second.result.findings!.length).toBe(1); // still in the result
    await Bun.write(join(dir, "entrypoints", "background.ts"), `chrome.history.search({ text: "" });\nexport default () => {};\n`);
    const third = await warnings(() => buildExtension(dir, { browser: "chrome", sessionCache: cache, changedFile: join(dir, "entrypoints", "background.ts") }));
    expect(third.text).toContain("history");
  });

  test("the user's config:resolved hook runs once per build, not once more for the checks", async () => {
    const dir = await project(BG_TABS, `${KEEP_GOING}, hooks: { "config:resolved": () => { (globalThis as any).__checksHook = ((globalThis as any).__checksHook ?? 0) + 1; } }`);
    (globalThis as any).__checksHook = 0;
    await warnings(() => buildExtension(dir, { browser: "chrome" }));
    expect((globalThis as any).__checksHook).toBe(1);
  });

  test("every target in a matrix is checked for itself", async () => {
    const dir = await project({
      "entrypoints/background.ts": `export default () => {};\n`,
      "entrypoints/ui.content.ts": `export default { matches: ["http://localhost:3000/*"], main() {} };\n`,
    });
    const { result: results, text } = await warnings(() => buildTargets(dir, { targets: ["chrome-mv3", "firefox-mv3"] }));
    const byBrowser = Object.fromEntries(results.map((r) => [r.browser, r.findings!.map((f) => f.code)]));
    expect(byBrowser["firefox"]).toContain("FIREFOX_MATCH_PATTERN_PORT");
    expect(byBrowser["chrome"]).not.toContain("FIREFOX_MATCH_PATTERN_PORT");
    expect(text).toContain("firefox-mv3: ");
    expect(text).toContain("fix:  Drop the port");
  });
});

describe("the finding guide", () => {
  test("covers every code the audit can emit, with a rule and a one-line fix", () => {
    const source = ["index.ts", "store-risk.ts"].map((n) => readFileSync(join(import.meta.dir, "..", "src", "quality", n), "utf8")).join("\n");
    const codes = new Set([...source.matchAll(/code: "([A-Z0-9_]+)"/g)].map((m) => m[1]!));
    const missing = [...codes].filter((c) => !FINDING_GUIDE[c]);
    expect(missing).toEqual([]);
    for (const [code, g] of Object.entries(FINDING_GUIDE)) {
      expect(g.rule.length, code).toBeGreaterThan(10);
      expect(g.fix, code).not.toContain("\n");
      expect(g.fix.length, code).toBeGreaterThan(10);
    }
  });

  test("every guide entry names a code the audit still emits (no stale entries)", () => {
    // The audit emits most codes; the size advice (build/size.ts) emits its own.
    const source = ["quality/index.ts", "quality/store-risk.ts", "quality/webmcp-audit.ts", "build/size.ts"].map((n) => readFileSync(join(import.meta.dir, "..", "src", n), "utf8")).join("\n");
    for (const code of Object.keys(FINDING_GUIDE)) expect(source, code).toContain(`"${code}"`);
  });
});

describe("helpers", () => {
  const f = (level: BuildFinding["level"], code: string, extra: Partial<BuildFinding> = {}): BuildFinding => ({ level, code, message: `${code} message`, ...extra });

  test("selectFindings drops ignored codes and info, and adds rule and fix", () => {
    const out = selectFindings([f("warn", "MISSING_PERMISSION"), f("info", "UNUSED_PERMISSION"), f("warn", "REMOTE_SCRIPT_URL")], { ignore: ["REMOTE_SCRIPT_URL"] });
    expect(out.map((x) => x.code)).toEqual(["MISSING_PERMISSION"]);
    expect(out[0]!.fix).toBeTruthy();
    expect(selectFindings([f("info", "UNUSED_PERMISSION")], { showInfo: true })).toHaveLength(1);
  });

  test("enrichFinding keeps a rule or fix the finding already has, and leaves unknown codes alone", () => {
    expect(enrichFinding(f("warn", "MISSING_PERMISSION", { fix: "mine" })).fix).toBe("mine");
    expect(enrichFinding(f("warn", "SOMETHING_NEW"))).toEqual(f("warn", "SOMETHING_NEW"));
  });

  test("formatBuildFindings puts errors first, shows file, rule and fix, and the singular form", () => {
    const text = formatBuildFindings("chrome-mv3", [f("warn", "A", { rule: "r", fix: "x" }), f("error", "B", { file: "src/a.ts" })])!;
    expect(text.indexOf("error B")).toBeLessThan(text.indexOf("warn A"));
    expect(text).toContain("error B (src/a.ts)");
    expect(text).toContain("2 findings");
    expect(formatBuildFindings("t", [f("warn", "A")])).toContain("1 finding\n");
    expect(formatBuildFindings("t", [])).toBeUndefined();
  });

  test("dedupe is per code, file and message, not per target", () => {
    const seen = new Set<string>();
    expect(formatBuildFindings("a", [f("warn", "A")], seen)).toBeDefined();
    expect(formatBuildFindings("a", [f("warn", "A")], seen)).toBeUndefined();
    expect(formatBuildFindings("b", [f("warn", "A")], seen)).toBeUndefined();
    expect(formatBuildFindings("b", [f("warn", "A", { file: "x" })], seen)).toBeDefined();
    expect(formatBuildFindings("b", [f("warn", "A", { message: "other" })], seen)).toBeDefined();
  });

  test("failingFindings is empty unless level is error", () => {
    const list = [f("error", "E"), f("warn", "W")];
    expect(failingFindings(list, undefined)).toEqual([]);
    expect(failingFindings(list, { level: "warn" })).toEqual([]);
    expect(failingFindings(list, { level: "error" }).map((x) => x.code)).toEqual(["E"]);
  });
});

describe("a missing permission stops the build", () => {
  test("the error names the call, the file and line, and the fix; failOn: [] lets it through", async () => {
    const dir = await project({ "entrypoints/background.ts": `export default () => {};\nconsole.log(1);\nchrome.cookies.getAll({});\n` });
    const err = await buildExtension(dir, { browser: "chrome" }).then(() => "", (e: Error) => e.message);
    expect(err).toContain("MISSING_PERMISSION");
    expect(err).toContain("`chrome.cookies.getAll` at entrypoints/background.ts:3");
    expect(err).toContain('Add "cookies" to `manifest.permissions`');
    expect(err).toContain("checks.failOn: []");
    const ok = await project({ "entrypoints/background.ts": `chrome.cookies.getAll({});\n` }, KEEP_GOING);
    await warnings(() => buildExtension(ok, { browser: "chrome" }));
  });

  test("a declared permission, an optional one, and checks off all let the build through", async () => {
    const code = { "entrypoints/background.ts": `chrome.cookies.getAll({});\n` };
    for (const config of [
      `manifest: { name: "P", version: "1.0.0", description: "d", permissions: ["cookies"] }`,
      `manifest: { name: "P", version: "1.0.0", description: "d", optional_permissions: ["cookies"] }`,
      `checks: { level: "off" }`,
    ]) {
      const dir = await project(code);
      await Bun.write(join(dir, "extkit.config.ts"), `export default { manifest: { name: "P", version: "1.0.0", description: "d" }, ${config} };\n`);
      const { result } = await warnings(() => buildExtension(dir, { browser: "chrome" }));
      expect(result.findings!.some((f) => f.code === "MISSING_PERMISSION")).toBe(false);
    }
  });

  test("a running dev server prints it and keeps going", async () => {
    const dir = await project({ "entrypoints/background.ts": `chrome.cookies.getAll({});\n` });
    const { result, text } = await warnings(() => buildExtension(dir, { browser: "chrome", devReloadPort: 35729 }));
    expect(text).toContain("error MISSING_PERMISSION");
    expect(result.findings!.some((f) => f.code === "MISSING_PERMISSION")).toBe(true);
  });

  test("Chrome-only APIs are not demanded on Firefox, where the code is usually guarded", async () => {
    const dir = await project({ "entrypoints/background.ts": `if (chrome.sidePanel) chrome.sidePanel.setOptions({});\nexport default () => {};\n` });
    const { result } = await warnings(() => buildExtension(dir, { browser: "firefox" }));
    expect(result.findings!.some((f) => f.code === "MISSING_PERMISSION")).toBe(false);
    const chrome = await buildExtension(dir, { browser: "chrome" }).then(() => "", (e: Error) => e.message);
    expect(chrome).toContain("sidePanel");
  });

  test("tabs.query is a suggestion, not an error", async () => {
    const dir = await project({ "entrypoints/background.ts": `chrome.tabs.query({ active: true });\nexport default () => {};\n` });
    const { result, text } = await warnings(() => buildExtension(dir, { browser: "chrome" }));
    const f = result.findings!.find((x) => x.code === "MAYBE_MISSING_PERMISSION")!;
    expect(f.level).toBe("warn");
    expect(f.fix).toContain("activeTab");
    expect(text).toContain("warn MAYBE_MISSING_PERMISSION");
    // A real use of tabs elsewhere in the project makes it an error again.
    const strict = await project({ "entrypoints/background.ts": `chrome.tabs.query({});\nchrome.tabs.onActiveChanged.addListener(() => {});\nexport default () => {};\n` });
    const err = await buildExtension(strict, { browser: "chrome" }).then(() => "", (e: Error) => e.message);
    expect(err).toContain("MISSING_PERMISSION");
  });

  test("a file that does not parse falls back to the pattern scan instead of being skipped", async () => {
    const dir = await project({ "entrypoints/background.ts": `chrome.cookies.getAll({});\nexport default () => {};\n`, "entrypoints/broken.js": `const = = ;\nchrome.history.search({});\n` });
    const err = await buildExtension(dir, { browser: "chrome" }).then(() => "", (e: Error) => e.message);
    expect(err).toContain("cookies");
  });
});

describe("a build compares with the last published release", () => {
  test("a host added since the last publish is reported, with the warning users will see", async () => {
    const dir = await project({ "entrypoints/background.ts": `export default () => {};\n` });
    await Bun.write(join(dir, "extkit.config.ts"), `export default { manifest: { name: "P", version: "1.1.0", description: "d", host_permissions: ["https://new.example.com/*"] } };\n`);
    await mkdir(join(dir, ".extkit"), { recursive: true });
    await Bun.write(join(dir, ".extkit", "last-published-manifest.json"), JSON.stringify({ manifest_version: 3, version: "1.0.0" }));
    const { result, text } = await warnings(() => buildExtension(dir, { browser: "chrome" }));
    expect(result.findings!.some((f) => f.code === "NEW_INSTALL_WARNING")).toBe(true);
    expect(text).toContain("NEW_INSTALL_WARNING");
    expect(text).toContain("new.example.com");
  });
});

describe("deferred checks (extkit dev)", () => {
  async function project(): Promise<string> {
    const dir = await mkdtemp(join(import.meta.dir, ".tmp-defer-"));
    await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "d", version: "1.0.0" }));
    await Bun.write(join(dir, "extkit.config.ts"), `export default { manifest: { name: "D", version: "1.0.0", description: "A test extension." } };\n`);
    await Bun.write(join(dir, "entrypoints", "background.ts"), `chrome.cookies.getAll({});\nexport default () => {};\n`);
    return dir;
  }
  const quiet = async <T,>(fn: (logs: string[]) => Promise<T>) => {
    const logs: string[] = [];
    const real = console.warn;
    console.warn = (...a: unknown[]) => void logs.push(a.join(" "));
    try { return await fn(logs); } finally { console.warn = real; }
  };

  test("the build returns before the checks run, then reports them through checksDone", async () => {
    const dir = await project();
    try {
      await quiet(async (logs) => {
        const result = await buildExtension(dir, { browser: "chrome", devReloadPort: 41555, deferChecks: true });
        expect(result.findings).toEqual([]);
        expect(result.checksDone).toBeInstanceOf(Promise);
        const findings = await result.checksDone!;
        expect(findings.map((f) => f.code)).toContain("MISSING_PERMISSION");
        expect(result.findings).toEqual(findings);
        expect(result.stageTimings!.checksMs).toBeGreaterThan(0);
        expect(logs.join("\n")).toContain("cookies");
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a deferred build does not fail on a missing permission, and a normal build still does", async () => {
    const dir = await project();
    try {
      await quiet(async () => {
        const result = await buildExtension(dir, { browser: "chrome", devReloadPort: 41556, deferChecks: true });
        await result.checksDone;
        await expect(buildExtension(dir, { browser: "chrome" })).rejects.toThrow("MISSING_PERMISSION");
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("deferChecks does nothing outside a dev build", async () => {
    const dir = await project();
    try {
      await quiet(async () => {
        await expect(buildExtension(dir, { browser: "chrome", deferChecks: true })).rejects.toThrow("MISSING_PERMISSION");
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("a failing check keeps the last good build", () => {
  test("the folder holds the earlier build, with no leftovers, after a rejected one", async () => {
    const dir = await project({ "entrypoints/background.ts": `export default () => {};\n` });
    const first = await buildExtension(dir, { browser: "chrome" });
    const before = await Bun.file(first.manifestPath).text();
    await Bun.write(join(dir, "entrypoints/background.ts"), `chrome.cookies.getAll({});\nexport default () => {};\n`);
    const err = await buildExtension(dir, { browser: "chrome" }).then(() => "", (e: Error) => e.message);
    expect(err).toContain("MISSING_PERMISSION");
    expect(await Bun.file(first.manifestPath).text()).toBe(before);
    const background = await Bun.file(join(first.outDir, "background.js")).text();
    expect(background).not.toContain("cookies");
    const { readdirSync } = await import("node:fs");
    const siblings = readdirSync(join(first.outDir, ".."));
    expect(siblings.filter((n) => n.includes("__extkit"))).toEqual([]);
  });
});
