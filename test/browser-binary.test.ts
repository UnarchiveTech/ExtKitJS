import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { BrowserBinaryError, browserFamily, resolveBrowserBinary, systemBrowserCandidates } from "../src/browsers/browser";

const cwd = resolve("/work/project");
const all = () => true;
const none = () => false;
const base = { cwd, rootDir: cwd, findSystem: () => "/usr/bin/system-browser", findManaged: () => undefined };

test("browserFamily maps targets to chromium or gecko", () => {
  expect(browserFamily("chrome")).toBe("chromium");
  expect(browserFamily("edge")).toBe("chromium");
  expect(browserFamily("opera")).toBe("chromium");
  expect(browserFamily("firefox")).toBe("gecko");
  expect(browserFamily("safari")).toBeUndefined();
});

test("falls back to the system browser when nothing is configured", () => {
  const r = resolveBrowserBinary("chrome", { ...base, env: {}, isFile: all });
  expect(r).toEqual({ path: "/usr/bin/system-browser", source: "system", origin: "system" });
});

test("returns undefined when nothing is configured and no system browser exists", () => {
  expect(resolveBrowserBinary("chrome", { ...base, env: {}, isFile: all, findSystem: () => undefined })).toBeUndefined();
});

test("the flag wins over EXTKIT env, config and generic env", () => {
  const r = resolveBrowserBinary("chrome", {
    ...base,
    flag: "/opt/flag-chrome",
    env: { EXTKIT_CHROMIUM_BINARY: "/opt/extkit-env", CHROME_FOR_TESTING_PATH: "/opt/generic" },
    webExt: { binaries: { chrome: "/opt/config" } },
    isFile: all,
  });
  expect(r).toMatchObject({ path: resolve("/opt/flag-chrome"), source: "flag", origin: "--chromium-binary" });
});

test("EXTKIT_*_BINARY (set when `extkit test` spawns bun) beats config", () => {
  const r = resolveBrowserBinary("firefox", {
    ...base,
    env: { EXTKIT_GECKO_BINARY: "/opt/ff-env", FIREFOX_BINARY: "/opt/generic" },
    webExt: { binaries: { firefox: "/opt/config" } },
    isFile: all,
  });
  expect(r).toMatchObject({ path: resolve("/opt/ff-env"), source: "extkit-env" });
});

test("config beats generic environment variables", () => {
  const r = resolveBrowserBinary("chrome", {
    ...base,
    env: { CHROME_FOR_TESTING_PATH: "/opt/generic" },
    webExt: { binaries: { chrome: "/opt/config" } },
    isFile: all,
  });
  expect(r).toMatchObject({ path: resolve("/opt/config"), source: "config", origin: "webExt.binaries.chrome" });
});

test("generic env vars are used, and Edge also reads EDGE_BINARY first", () => {
  expect(
    resolveBrowserBinary("chrome", { ...base, env: { CHROMIUM_BINARY: "/opt/chromium" }, isFile: all }),
  ).toMatchObject({ path: resolve("/opt/chromium"), source: "env", origin: "CHROMIUM_BINARY" });
  expect(
    resolveBrowserBinary("edge", {
      ...base,
      env: { EDGE_BINARY: "/opt/edge", CHROMIUM_BINARY: "/opt/chromium" },
      isFile: all,
    }),
  ).toMatchObject({ path: resolve("/opt/edge"), origin: "EDGE_BINARY" });
  // A Chromium variable must never be used for Firefox.
  expect(
    resolveBrowserBinary("firefox", { ...base, env: { CHROMIUM_BINARY: "/opt/chromium" }, isFile: all }),
  ).toMatchObject({ source: "system" });
});

test("a Chromium flag does not apply to Firefox, and vice versa", () => {
  const r = resolveBrowserBinary("firefox", { ...base, flag: "/opt/x", env: {}, isFile: all });
  // The CLI only passes the matching flag; the resolver still treats `flag` as authoritative for its caller.
  expect(r?.source).toBe("flag");
  const chromiumEnvOnly = resolveBrowserBinary("firefox", {
    ...base,
    env: { EXTKIT_CHROMIUM_BINARY: "/opt/chrome" },
    isFile: all,
  });
  expect(chromiumEnvOnly?.source).toBe("system");
});

test("relative flag paths resolve against cwd; config paths against the project root", () => {
  const r = resolveBrowserBinary("chrome", { ...base, cwd: resolve("/a"), flag: "bin/chrome", env: {}, isFile: all });
  expect(r?.path).toBe(resolve("/a", "bin/chrome"));
  const c = resolveBrowserBinary("chrome", {
    ...base,
    cwd: resolve("/a"),
    rootDir: resolve("/proj"),
    webExt: { binaries: { chrome: "tools/chrome" } },
    env: {},
    isFile: all,
  });
  expect(c?.path).toBe(resolve("/proj", "tools/chrome"));
});

test("a missing explicit path is an error naming the path and its source, never a silent fallback", () => {
  const fromFlag = () => resolveBrowserBinary("chrome", { ...base, flag: "/nope/chrome", env: {}, isFile: none });
  expect(fromFlag).toThrow(BrowserBinaryError);
  expect(fromFlag).toThrow(/--chromium-binary/);
  expect(fromFlag).toThrow(/nope/);
  expect(() =>
    resolveBrowserBinary("firefox", { ...base, env: { FIREFOX_BINARY: "/nope/ff" }, isFile: none }),
  ).toThrow(/FIREFOX_BINARY/);
  expect(() =>
    resolveBrowserBinary("chrome", { ...base, webExt: { binaries: { chrome: "/nope" } }, env: {}, isFile: none }),
  ).toThrow(/webExt\.binaries\.chrome/);
});

test("blank values are ignored", () => {
  const r = resolveBrowserBinary("chrome", { ...base, flag: "  ", env: { CHROMIUM_BINARY: "" }, isFile: none });
  expect(r?.source).toBe("system");
});

test("a directory is not accepted as an executable (real filesystem)", () => {
  expect(() => resolveBrowserBinary("chrome", { flag: import.meta.dir, env: {} })).toThrow(BrowserBinaryError);
});

test("Edge and Opera are looked up in their own install locations, never Chrome's", () => {
  for (const platform of ["win32", "darwin", "linux"]) {
    const edge = systemBrowserCandidates("edge", platform);
    expect(edge.length, `edge on ${platform}`).toBeGreaterThan(0);
    expect(edge.every((p) => /edge/i.test(p)), `edge on ${platform}`).toBe(true);
    const opera = systemBrowserCandidates("opera", platform);
    expect(opera.length, `opera on ${platform}`).toBeGreaterThan(0);
    expect(opera.every((p) => /opera/i.test(p)), `opera on ${platform}`).toBe(true);
  }
  expect(systemBrowserCandidates("safari", "darwin")).toEqual([]);
});

test("an installed Edge or Opera wins over the Chrome for Testing that extkit installs, which only stands in when none is found", () => {
  const managed = { cwd, rootDir: cwd, env: {}, isFile: all, findManaged: () => "/cache/chrome-for-testing" };
  for (const b of ["edge", "opera"] as const) {
    expect(resolveBrowserBinary(b, { ...managed, findSystem: () => `/apps/${b}` })).toEqual({ path: `/apps/${b}`, source: "system", origin: "system" });
    expect(resolveBrowserBinary(b, { ...managed, findSystem: () => undefined })).toMatchObject({ source: "managed" });
  }
  // Chrome keeps the old order: the managed one first.
  expect(resolveBrowserBinary("chrome", { ...managed, findSystem: () => "/apps/chrome" })).toMatchObject({ source: "managed" });
  expect(resolveBrowserBinary("opera", { ...managed, findSystem: () => undefined, flag: "/opt/opera" })).toMatchObject({ source: "flag" });
});
