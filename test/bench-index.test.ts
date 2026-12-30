import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { causeKey, cleanEnv, detectTool, extractGithubRepo, findBuiltManifestDir, findOriginalOutput, isNetworkError, pickBuildScript, renderSummary, selectCandidates, summarize, validateEntry, type Candidate, type Result } from "../bench/index/index-lib";

test("validateEntry accepts owner/name and refuses anything that could reach git or a shell", () => {
  expect(validateEntry({ repo: "owner/name", tool: "wxt", sha: "a".repeat(40), subdir: "apps/ext" })).toBeUndefined();
  expect(validateEntry({ repo: "--upload-pack=x/y", tool: "wxt" })).toContain("bad repo");
  expect(validateEntry({ repo: "-x/y", tool: "wxt" })).toContain("bad repo");
  expect(validateEntry({ repo: "a/b c", tool: "wxt" })).toContain("bad repo");
  expect(validateEntry({ repo: "a/b; rm -rf", tool: "wxt" })).toContain("bad repo");
  expect(validateEntry({ repo: "../x", tool: "wxt" })).toContain("bad repo");
  expect(validateEntry({ repo: "a/b", tool: "wxt", sha: "main" })).toContain("bad sha");
  expect(validateEntry({ repo: "a/b", tool: "wxt", subdir: "../up" })).toContain("bad subdir");
  expect(validateEntry({ repo: "a/b", tool: "wxt", buildScript: "build && x" })).toContain("bad build script");
  expect(validateEntry({ repo: "a/b", tool: "wxt", buildCmd: ["bunx", "plasmo", "build"] })).toBeUndefined();
  expect(validateEntry({ repo: "a/b", tool: "wxt", buildCmd: ["sh", "-c", "x; y"] })).toContain("bad build command");
  expect(validateEntry({ repo: "a/b", tool: "wxt", buildCmd: ["bunx", "--eval"] })).toContain("bad build command");
});

test("detectTool reads the dependency that names the build tool", () => {
  expect(detectTool({ devDependencies: { wxt: "^0.21" } })).toBe("wxt");
  expect(detectTool({ dependencies: { plasmo: "0.90" } })).toBe("plasmo");
  expect(detectTool({ devDependencies: { "@crxjs/vite-plugin": "^2" } })).toBe("crxjs");
  expect(detectTool({ devDependencies: { "webextension-toolbox": "7" } })).toBe("toolbox");
  expect(detectTool({ devDependencies: { webpack: "5" } })).toBe("webpack");
  expect(detectTool({})).toBe("other");
});

test("findOriginalOutput returns the first output folder that has a manifest", () => {
  const dir = mkdtempSync(join(tmpdir(), "extkit-index-"));
  try {
    mkdirSync(join(dir, "dist"), { recursive: true });
    expect(findOriginalOutput(dir)).toBeUndefined();
    mkdirSync(join(dir, ".output", "chrome-mv3"), { recursive: true });
    writeFileSync(join(dir, ".output", "chrome-mv3", "manifest.json"), "{}");
    expect(findOriginalOutput(dir)).toBe(join(dir, ".output", "chrome-mv3"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("causeKey groups the same failure from different projects", () => {
  expect(causeKey("Error: Cannot find /Users/a/x/foo.ts at 12")).toBe(causeKey("Error: Cannot find /home/b/y/foo.ts at 99"));
  expect(causeKey("\n\n  deadbeef1234 failed")).toContain("<hash>");
});

test("summarize leaves original, install and clone failures out of the pass rate and ranks causes", () => {
  const r = (repo: string, verdict: Result["verdict"], extra: Partial<Result> = {}): Result => ({ repo, tool: "wxt", verdict, ...extra });
  const s = summarize([
    r("a/1", "pass", { originalMs: 600, extkitMs: 100, originalBytes: 1000, extkitBytes: 800 }),
    r("a/2", "pass", { originalMs: 900, extkitMs: 100, originalBytes: 1000, extkitBytes: 900 }),
    r("a/3", "migrate-failed", { cause: "no entrypoints found in /x/y" }),
    r("a/4", "migrate-failed", { cause: "no entrypoints found in /z" }),
    r("a/5", "original-failed", { cause: "tsc failed" }),
    r("a/6", "clone-failed", { cause: "not found" }),
  ]);
  expect(s.total).toBe(6);
  expect(s.passRate).toBeCloseTo(0.5); // 2 of the 4 that ExtKit is responsible for
  expect(s.medianSpeedup).toBeCloseTo(7.5);
  expect(s.medianSizeRatio).toBeCloseTo(0.85);
  expect(s.causes[0]).toMatchObject({ count: 2 });
  expect(s.causes[0]!.cause).toStartWith("migrate-failed: no entrypoints");
  expect(summarize([]).passRate).toBeUndefined();
  expect(renderSummary(s)).toContain("Migration pass rate: 50.0%");
});

test("cleanEnv passes on only what a build needs and points HOME at the project's own folder", () => {
  const env = cleanEnv({ PATH: "/bin", GITHUB_TOKEN: "secret", NPM_TOKEN: "secret", AWS_SECRET_ACCESS_KEY: "secret", TERM: "xterm" }, "/work/home");
  expect(env).toEqual({ HOME: "/work/home", CI: "1", NO_COLOR: "1", PATH: "/bin", TERM: "xterm" });
  const withCache = cleanEnv({ PATH: "/bin", NPM_TOKEN: "secret" }, "/work/home", "/work/.bun-cache");
  expect(withCache).toEqual({ HOME: "/work/home", CI: "1", NO_COLOR: "1", BUN_INSTALL_CACHE_DIR: "/work/.bun-cache", PATH: "/bin" });
});

test("extractGithubRepo finds the repository in a link and skips non-repository pages", () => {
  expect(extractGithubRepo("Source: https://github.com/owner/some-ext.git and more")).toBe("owner/some-ext");
  expect(extractGithubRepo('{"url":"https://github.com/sponsors/x","b":"https://github.com/a/b."}')).toBe("a/b");
  expect(extractGithubRepo("no link here")).toBeUndefined();
  expect(extractGithubRepo(undefined)).toBeUndefined();
});

test("selectCandidates applies the rule: drops archived, stale and unknown-tool repos, ranks by users then stars, and honours the quota", () => {
  const now = new Date("2026-12-26");
  const c = (repo: string, over: Partial<Candidate> = {}): Candidate => ({ repo, tool: "wxt", stars: 10, pushed: "2026-12-01T00:00:00Z", archived: false, ...over });
  const picked = selectCandidates(
    [
      c("a/old", { pushed: "2024-01-01T00:00:00Z" }),
      c("a/arch", { archived: true }),
      c("a/none", { tool: "other" }),
      c("a/low", { stars: 5 }),
      c("a/high", { stars: 500 }),
      c("a/users", { stars: 1, users: 9000 }),
      c("A/HIGH", { stars: 500 }),
      c("b/plasmo", { tool: "plasmo" }),
    ],
    { wxt: 2 },
    now,
  );
  expect(picked.map((x) => x.repo)).toEqual(["a/users", "a/high"]); // plasmo has no quota; low is over the wxt quota; the duplicate is dropped
});

test("pickBuildScript prefers `build`, then the Chrome and production variants", () => {
  expect(pickBuildScript({ build: "x", "build:chrome": "y" })).toBe("build");
  expect(pickBuildScript({ "build:chrome": "y", package: "z" })).toBe("build:chrome");
  expect(pickBuildScript({ test: "x" })).toBeUndefined();
  expect(pickBuildScript(undefined)).toBeUndefined();
});

test("findBuiltManifestDir returns the newest built manifest, prefers Chrome, and ignores sources and old files", () => {
  const dir = mkdtempSync(join(tmpdir(), "extkit-built-"));
  try {
    for (const p of ["src/manifest.json", "node_modules/x/manifest.json", "dist/firefox/manifest.json", "dist/chrome/manifest.json"]) {
      mkdirSync(join(dir, p, ".."), { recursive: true });
      writeFileSync(join(dir, p), "{}");
    }
    const old = new Date(Date.now() - 3_600_000);
    utimesSync(join(dir, "dist/firefox/manifest.json"), old, old);
    expect(findBuiltManifestDir(dir, Date.now() - 60_000)).toBe(join(dir, "dist/chrome"));
    expect(findBuiltManifestDir(dir, Date.now() + 60_000)).toBeUndefined();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("isNetworkError recognises download and DNS failures but not a project's own install errors", () => {
  expect(isNetworkError("error: DNSResolveFailed downloading tarball jiti@1.21.7")).toBe(true);
  expect(isNetworkError("fatal: unable to access 'x': Could not resolve host: github.com")).toBe(true);
  expect(isNetworkError("error: Integrity check failed for tarball: stylus-lang-bundle")).toBe(true);
  expect(isNetworkError("error: @plasmo/foo@workspace:* failed to resolve")).toBe(false);
  expect(isNetworkError("error: No version matching ^99 found for package x")).toBe(false);
});
