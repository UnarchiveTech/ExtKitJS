import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, rm, utimes } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { resolveBrowserBinary } from "../src/browsers/browser";
import {
  assertSafeArchiveEntry,
  BrowserInstallError,
  browsersCacheDir,
  cleanPartialInstalls,
  findManagedBrowser,
  installBrowser,
  listInstalledBrowsers,
} from "../src/browsers/install";
import { zipDirectory } from "../src/publish/pack";

const TMP = join(import.meta.dir, ".tmp-browser-install");
const LINUX = { platform: "linux" as const, arch: "x64" };

let server: ReturnType<typeof Bun.serve>;
let host = "";
let chromeZip: Uint8Array<ArrayBuffer>;
const hits: string[] = [];
let truncate = false;
let firefoxBody = new TextEncoder().encode("firefox archive bytes");
let firefoxSums = "";

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

beforeAll(async () => {
  await rm(TMP, { recursive: true, force: true });
  const stage = join(TMP, "stage");
  await mkdir(join(stage, "chrome-linux64"), { recursive: true });
  await Bun.write(join(stage, "chrome-linux64", "chrome"), "#!/bin/sh\necho chrome\n");
  await zipDirectory(stage, join(TMP, "chrome.zip"));
  chromeZip = await Bun.file(join(TMP, "chrome.zip")).bytes();
  firefoxSums = `${sha(firefoxBody)}  linux-x86_64/en-US/firefox-150.0.tar.xz\n`;

  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      hits.push(path);
      const base = `http://${host}`;
      if (path === "/cft/latest.json") {
        return Response.json({
          channels: {
            Stable: { version: "150.0.1.2", downloads: { chrome: [{ platform: "linux64", url: `${base}/dl/chrome.zip` }] } },
            Beta: { version: "151.0.5.1", downloads: { chrome: [{ platform: "linux64", url: `${base}/dl/chrome.zip` }] } },
            Dev: { version: "../../evil", downloads: { chrome: [{ platform: "linux64", url: `${base}/dl/chrome.zip` }] } },
          },
        });
      }
      if (path === "/cft/known.json") {
        return Response.json({
          versions: [
            { version: "120.0.6099.109", downloads: { chrome: [{ platform: "linux64", url: `${base}/dl/chrome.zip` }] } },
            { version: "121.0.1.1", downloads: { chrome: [{ platform: "mac-arm64", url: `${base}/dl/chrome.zip` }] } },
          ],
        });
      }
      if (path === "/dl/chrome.zip") {
        return new Response(truncate ? chromeZip.slice(0, chromeZip.length - 10) : chromeZip, {
          headers: { "content-length": String(chromeZip.length) },
        });
      }
      if (path === "/ff/versions.json") return Response.json({ LATEST_FIREFOX_VERSION: "150.0" });
      if (path === "/ff/150.0/SHA256SUMS") return new Response(firefoxSums);
      if (path === "/ff/150.0/linux-x86_64/en-US/firefox-150.0.tar.xz") return new Response(firefoxBody);
      if (path === "/ff/150.0/mac/en-US/Firefox%20150.0.dmg") return new Response(firefoxBody);
      return new Response("not found", { status: 404 });
    },
  });
  host = `127.0.0.1:${server.port}`;
});

afterAll(async () => {
  server.stop(true);
  await rm(TMP, { recursive: true, force: true });
});

const endpoints = () => ({
  chromeLatest: `http://${host}/cft/latest.json`,
  chromeKnownGood: `http://${host}/cft/known.json`,
  firefoxVersions: `http://${host}/ff/versions.json`,
  firefoxReleases: `http://${host}/ff`,
});
let n = 0;
const fresh = () => join(TMP, `cache-${n++}`);
const opts = (cacheDir: string, extra: Record<string, unknown> = {}) => ({
  cacheDir,
  platform: LINUX,
  endpoints: endpoints(),
  allowHosts: [host],
  ...extra,
});
const failsWith = async (p: Promise<unknown>, re: RegExp) => {
  const err = await p.then(() => undefined, (e: unknown) => e);
  expect(err).toBeInstanceOf(BrowserInstallError);
  expect((err as Error).message).toMatch(re);
};

describe("cache location", () => {
  test("EXTKIT_BROWSERS_DIR wins, otherwise the platform's per-user cache folder", () => {
    expect(browsersCacheDir({ EXTKIT_BROWSERS_DIR: "/x/y" }, "linux")).toBe(resolve("/x/y"));
    expect(browsersCacheDir({ XDG_CACHE_HOME: "/xdg" }, "linux")).toBe(join("/xdg", "extkit", "browsers"));
    expect(browsersCacheDir({ LOCALAPPDATA: "C:\\L" }, "win32")).toBe(join("C:\\L", "extkit", "browsers"));
    expect(browsersCacheDir({}, "darwin")).toMatch(/Library[\\/]Caches[\\/]extkit[\\/]browsers$/);
    expect(browsersCacheDir({}, "linux")).toMatch(/\.cache[\\/]extkit[\\/]browsers$/);
  });
});

describe("Chrome for Testing", () => {
  test("installs the stable build into the cache, records it, and finds it afterwards", async () => {
    const cacheDir = fresh();
    const messages: string[] = [];
    const res = await installBrowser("chrome", opts(cacheDir, { onProgress: (m: string) => messages.push(m) }));
    expect(res).toMatchObject({ browser: "chrome", version: "150.0.1.2", installed: true });
    expect(res.executable).toBe(join(cacheDir, "chrome", "150.0.1.2", "chrome-linux64", "chrome"));
    expect(await Bun.file(res.executable).text()).toContain("echo chrome");
    expect(messages.join("\n")).toMatch(/Downloading chrome\.zip/);
    expect(JSON.parse(await Bun.file(join(res.dir, "install.json")).text())).toMatchObject({
      browser: "chrome",
      version: "150.0.1.2",
      executable: "chrome-linux64/chrome",
      platform: "linux64",
    });
    expect(findManagedBrowser("chromium", cacheDir)?.executable).toBe(res.executable);
    expect(findManagedBrowser("gecko", cacheDir)).toBeUndefined();
    // No working folder is left behind.
    expect(readdirSync(join(cacheDir, "chrome"))).toEqual(["150.0.1.2"]);
  });

  test("onBytes reports the download as it grows, ending at the full size", async () => {
    const seen: [number, number][] = [];
    const res = await installBrowser("chrome", opts(fresh(), { onBytes: (written: number, total: number) => seen.push([written, total]) }));
    expect(res.installed).toBe(true);
    expect(seen.length).toBeGreaterThan(0);
    const total = seen[0]![1];
    expect(total).toBeGreaterThan(0);
    // Every call names the same total, the counts only grow, and the last one is the whole file.
    expect(seen.every(([, t]) => t === total)).toBe(true);
    for (let i = 1; i < seen.length; i++) expect(seen[i]![0]).toBeGreaterThan(seen[i - 1]![0]);
    expect(seen.at(-1)![0]).toBe(total);
  });

  test("installing the same version again downloads nothing; --force reinstalls", async () => {
    const cacheDir = fresh();
    await installBrowser("chrome", opts(cacheDir));
    hits.length = 0;
    const again = await installBrowser("chrome", opts(cacheDir));
    expect(again.installed).toBe(false);
    expect(hits).not.toContain("/dl/chrome.zip");
    hits.length = 0;
    const forced = await installBrowser("chrome", opts(cacheDir, { force: true }));
    expect(forced.installed).toBe(true);
    expect(hits).toContain("/dl/chrome.zip");
  });

  test("a channel or an exact version picks that build", async () => {
    const cacheDir = fresh();
    expect((await installBrowser("chrome", opts(cacheDir, { version: "beta" }))).version).toBe("151.0.5.1");
    expect((await installBrowser("chrome", opts(cacheDir, { version: "120.0.6099.109" }))).version).toBe("120.0.6099.109");
    // Newest first, compared as numbers (151 > 150 > 120, not as text).
    expect(listInstalledBrowsers("chrome", cacheDir).map((b) => b.version)).toEqual(["151.0.5.1", "120.0.6099.109"]);
    expect(findManagedBrowser("chromium", cacheDir)?.version).toBe("151.0.5.1");
  });

  test("unknown versions, channels and missing platform builds are named errors", async () => {
    const c = fresh();
    await failsWith(installBrowser("chrome", opts(c, { version: "999.0.0.1" })), /no version 999\.0\.0\.1/);
    await failsWith(installBrowser("chrome", opts(c, { version: "nightly" })), /Unknown Chrome version "nightly"/);
    await failsWith(installBrowser("chrome", opts(c, { version: "121.0.1.1" })), /no linux64 download/);
    await failsWith(installBrowser("chrome", opts(c, { platform: { platform: "freebsd" as NodeJS.Platform, arch: "x64" } })), /no build for freebsd/);
    expect(existsSync(join(c, "chrome"))).toBe(false);
  });

  test("a version from the metadata that is not a plain version number is refused, so it cannot become a path", async () => {
    const c = fresh();
    await failsWith(installBrowser("chrome", opts(c, { version: "dev" })), /unusable version/);
    expect(existsSync(join(c, "..", "..", "evil"))).toBe(false);
  });

  test("a download shorter than its Content-Length installs nothing and leaves nothing behind", async () => {
    const c = fresh();
    const fakeFetch = (async (input: URL | string | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("latest.json")) {
        return Response.json({ channels: { Stable: { version: "150.0.1.2", downloads: { chrome: [{ platform: "linux64", url: `http://${host}/dl/chrome.zip` }] } } } });
      }
      return new Response(chromeZip.slice(0, 20), { headers: { "content-length": "5000" } });
    }) as unknown as typeof fetch;
    await failsWith(installBrowser("chrome", opts(c, { fetch: fakeFetch })), /cut short: got 20 of 5000 bytes/);
    expect(readdirSync(join(c, "chrome"))).toEqual([]);
    expect(findManagedBrowser("chromium", c)).toBeUndefined();
  });

  test("a download that is not an archive is a named error, not a raw crash", async () => {
    const c = fresh();
    truncate = true; // the server sends a zip with its tail cut off
    try {
      await failsWith(installBrowser("chrome", opts(c)), /not a readable archive/);
    } finally {
      truncate = false;
    }
    expect(readdirSync(join(c, "chrome"))).toEqual([]);
  });

  test("a download that lacks the executable is not installed", async () => {
    const c = fresh();
    await failsWith(
      installBrowser("chrome", opts(c, { platform: { platform: "darwin", arch: "arm64" }, version: "121.0.1.1" })),
      /expected executable/,
    );
    expect(readdirSync(join(c, "chrome"))).toEqual([]);
  });

  test("archive entry names: relative paths pass; absolute, drive-letter and .. paths do not", () => {
    for (const ok of ["chrome-linux64/chrome", "a/b..c/d", "dir/"]) expect(() => assertSafeArchiveEntry(ok)).not.toThrow();
    for (const bad of ["/etc/passwd", "C:/Windows/x", "c:\\x", "../x", "a/../../x", "a\\..\\x"]) {
      expect(() => assertSafeArchiveEntry(bad), bad).toThrow(/escapes the install folder/);
    }
  });

  test("an archive entry that climbs out of the install folder is refused", async () => {
    const c = fresh();
    const evil = new Bun.Archive({ "../escape.txt": "x", "chrome-linux64/chrome": "bin" }, { compress: "gzip" });
    const bytes = await evil.bytes();
    const fakeFetch = (async (input: URL | string | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("latest.json")) {
        return Response.json({ channels: { Stable: { version: "150.0.1.2", downloads: { chrome: [{ platform: "linux64", url: `http://${host}/dl/evil.tgz` }] } } } });
      }
      return new Response(bytes, { headers: { "content-length": String(bytes.length) } });
    }) as unknown as typeof fetch;
    const err = await installBrowser("chrome", opts(c, { fetch: fakeFetch })).then(() => undefined, (e: unknown) => e as Error);
    // Either Bun refuses to even list such an entry, or our check does: nothing may land outside the cache.
    expect(err).toBeDefined();
    expect(existsSync(join(c, "escape.txt"))).toBe(false);
    expect(existsSync(join(c, "chrome", "escape.txt"))).toBe(false);
    expect(findManagedBrowser("chromium", c)).toBeUndefined();
  });
});

describe("download safety", () => {
  const meta = (url: string) =>
    Response.json({ channels: { Stable: { version: "150.0.1.2", downloads: { chrome: [{ platform: "linux64", url }] } } } });

  test("a download URL on a host that is not an official browser host is refused before any request to it", async () => {
    const requested: string[] = [];
    const fakeFetch = (async (input: URL | string | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      requested.push(url);
      return meta("https://evil.example.com/chrome.zip");
    }) as unknown as typeof fetch;
    await failsWith(
      installBrowser("chrome", { cacheDir: fresh(), platform: LINUX, fetch: fakeFetch }),
      /not an official browser host/,
    );
    expect(requested.every((u) => u.startsWith("https://googlechromelabs.github.io/"))).toBe(true);
  });

  test("plain http is refused for official hosts too", async () => {
    const fakeFetch = (async () => meta("http://storage.googleapis.com/x.zip")) as unknown as typeof fetch;
    await failsWith(installBrowser("chrome", { cacheDir: fresh(), platform: LINUX, fetch: fakeFetch }), /not an official browser host/);
  });

  test("a redirect to another host is refused", async () => {
    let call = 0;
    const fakeFetch = (async () => {
      if (call++ === 0) return meta("https://storage.googleapis.com/x.zip");
      const res = new Response("zip", { headers: { "content-length": "3" } });
      Object.defineProperty(res, "url", { value: "https://evil.example.com/x.zip" });
      return res;
    }) as unknown as typeof fetch;
    await failsWith(installBrowser("chrome", { cacheDir: fresh(), platform: LINUX, fetch: fakeFetch }), /not an official browser host/);
  });

  test("a malformed URL and an HTTP error are reported, not thrown raw", async () => {
    const bad = (async () => meta("not a url")) as unknown as typeof fetch;
    await failsWith(installBrowser("chrome", { cacheDir: fresh(), platform: LINUX, fetch: bad }), /malformed download URL/);
    const down = (async () => new Response("no", { status: 503 })) as unknown as typeof fetch;
    await failsWith(installBrowser("chrome", { cacheDir: fresh(), platform: LINUX, fetch: down }), /answered 503/);
  });
});

describe("Firefox", () => {
  const okRun = (calls: string[][], files: string[]) => async (cmd: string[]) => {
    calls.push(cmd);
    if (cmd[0] === "tar") {
      const dir = cmd[cmd.indexOf("-C") + 1]!;
      await mkdir(join(dir, "firefox"), { recursive: true });
      await Bun.write(join(dir, "firefox", "firefox"), "ff");
      files.push(dir);
    }
    return { ok: true, stderr: "" };
  };

  test("downloads, checks Mozilla's SHA-256, unpacks with tar and records the install", async () => {
    const cacheDir = fresh();
    const calls: string[][] = [];
    const res = await installBrowser("firefox", opts(cacheDir, { run: okRun(calls, []) }));
    expect(res).toMatchObject({ browser: "firefox", version: "150.0", installed: true });
    expect(res.executable).toBe(join(cacheDir, "firefox", "150.0", "firefox", "firefox"));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.slice(0, 2)).toEqual(["tar", "-xJf"]);
    const record = JSON.parse(await Bun.file(join(res.dir, "install.json")).text());
    expect(record.sha256).toBe(sha(firefoxBody));
    expect(findManagedBrowser("gecko", cacheDir)?.version).toBe("150.0");
  });

  test("a checksum mismatch installs nothing", async () => {
    const c = fresh();
    const good = firefoxSums;
    firefoxSums = `${"0".repeat(64)}  linux-x86_64/en-US/firefox-150.0.tar.xz\n`;
    try {
      const calls: string[][] = [];
      await failsWith(installBrowser("firefox", opts(c, { run: okRun(calls, []) })), /Checksum mismatch/);
      expect(calls).toHaveLength(0); // never unpacked an unverified file
      expect(readdirSync(join(c, "firefox"))).toEqual([]);
    } finally {
      firefoxSums = good;
    }
  });

  test("a download Mozilla publishes no checksum for is not installed", async () => {
    const good = firefoxSums;
    firefoxSums = `${sha(firefoxBody)}  linux-x86_64/en-US/some-other-file\n`;
    try {
      await failsWith(installBrowser("firefox", opts(fresh(), { run: okRun([], []) })), /no entry for linux-x86_64/);
    } finally {
      firefoxSums = good;
    }
  });

  test("tar failing is reported with the likely cause", async () => {
    const run = async () => ({ ok: false, stderr: "xz: not found" });
    await failsWith(installBrowser("firefox", opts(fresh(), { run })), /xz support is needed\): xz: not found/);
  });

  test("macOS: mounts the disk image read-only, copies Firefox.app, and always detaches", async () => {
    const cacheDir = fresh();
    const calls: string[][] = [];
    const run = async (cmd: string[]) => {
      calls.push(cmd);
      if (cmd[0] === "cp") {
        const dest = cmd[3]!;
        await mkdir(join(dest, "Firefox.app", "Contents", "MacOS"), { recursive: true });
        await Bun.write(join(dest, "Firefox.app", "Contents", "MacOS", "firefox"), "ff");
      }
      return { ok: true, stderr: "" };
    };
    const sums = firefoxSums;
    firefoxSums = `${sha(firefoxBody)}  mac/en-US/Firefox 150.0.dmg\n`;
    try {
      const res = await installBrowser("firefox", opts(cacheDir, { run, platform: { platform: "darwin", arch: "arm64" } }));
      expect(res.executable).toBe(join(cacheDir, "firefox", "150.0", "Firefox.app", "Contents", "MacOS", "firefox"));
      expect(calls.map((c) => c[0] + " " + (c[1] ?? ""))).toEqual(["hdiutil attach", "cp -R", "hdiutil detach"]);
      expect(calls[0]).toContain("-readonly");
      expect(calls[0]).toContain("-nobrowse");

      // Even when the copy fails the image is detached.
      const failing: string[][] = [];
      const failRun = async (cmd: string[]) => {
        failing.push(cmd);
        return { ok: cmd[0] !== "cp", stderr: "copy broke" };
      };
      await failsWith(installBrowser("firefox", opts(fresh(), { run: failRun, platform: { platform: "darwin", arch: "arm64" } })), /Could not copy Firefox\.app/);
      expect(failing.at(-1)![0]).toBe("hdiutil");
      expect(failing.at(-1)![1]).toBe("detach");
    } finally {
      firefoxSums = sums;
    }
  });

  test("Windows without 7-Zip says what to do", async () => {
    const sums = firefoxSums;
    firefoxSums = `${sha(firefoxBody)}  win64/en-US/Firefox Setup 150.0.exe\n`;
    const body = firefoxBody;
    try {
      const run = async () => ({ ok: false, stderr: "" });
      // The fake server has no win64 file; a fetch stub serves it.
      const f = (async (input: URL | string | Request) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.endsWith("versions.json")) return Response.json({ LATEST_FIREFOX_VERSION: "150.0" });
        if (url.endsWith("SHA256SUMS")) return new Response(firefoxSums);
        return new Response(body);
      }) as unknown as typeof fetch;
      await failsWith(
        installBrowser("firefox", opts(fresh(), { run, fetch: f, platform: { platform: "win32", arch: "x64" } })),
        /needs 7-Zip on PATH.*--gecko-binary/,
      );
    } finally {
      firefoxSums = sums;
    }
  });

  test("bad versions and unsupported platforms are named errors", async () => {
    await failsWith(installBrowser("firefox", opts(fresh(), { version: "beta" })), /Unknown Firefox version "beta"/);
    await failsWith(installBrowser("firefox", opts(fresh(), { platform: { platform: "aix" as NodeJS.Platform, arch: "ppc64" } })), /No Firefox build for aix/);
  });
});

describe("what is in the cache", () => {
  test("half-written folders and records that point outside their folder are not installs", async () => {
    const c = fresh();
    await mkdir(join(c, "chrome", "140.0.0.1"), { recursive: true }); // no install.json
    await mkdir(join(c, "chrome", "141.0.0.1"), { recursive: true });
    await Bun.write(
      join(c, "chrome", "141.0.0.1", "install.json"),
      JSON.stringify({ browser: "chrome", version: "141.0.0.1", executable: "../../../../etc/passwd", platform: "x", url: "u", installedAt: "t" }),
    );
    await mkdir(join(c, "chrome", "142.0.0.1"), { recursive: true });
    await Bun.write(join(c, "chrome", "142.0.0.1", "install.json"), "{ not json");
    await mkdir(join(c, "chrome", "not-a-version"), { recursive: true });
    await Bun.write(join(c, "chrome", "143.0.0.1.txt"), "x");
    // A record that names a real file outside its own folder is still not followed.
    await Bun.write(join(c, "outside-bin"), "x");
    await mkdir(join(c, "chrome", "144.0.0.1"), { recursive: true });
    await Bun.write(
      join(c, "chrome", "144.0.0.1", "install.json"),
      JSON.stringify({ browser: "chrome", version: "144.0.0.1", executable: "../../outside-bin", platform: "x", url: "u", installedAt: "t" }),
    );
    expect(listInstalledBrowsers("chrome", c)).toEqual([]);
    expect(listInstalledBrowsers(undefined, join(c, "missing"))).toEqual([]);
  });

  test("versions sort as numbers: 100 is newer than 99", async () => {
    const c = fresh();
    for (const version of ["99.0.0.1", "100.0.0.1", "9.9.9.9"]) {
      await mkdir(join(c, "chrome", version), { recursive: true });
      await Bun.write(join(c, "chrome", version, "bin"), "x");
      await Bun.write(
        join(c, "chrome", version, "install.json"),
        JSON.stringify({ browser: "chrome", version, executable: "bin", platform: "x", url: "u", installedAt: "t" }),
      );
    }
    expect(listInstalledBrowsers("chrome", c).map((b) => b.version)).toEqual(["100.0.0.1", "99.0.0.1", "9.9.9.9"]);
  });

  test("old working folders from an interrupted run are cleaned, recent ones are left", async () => {
    const c = fresh();
    const old = join(c, "chrome", `.tmp-1-${Date.now() - 10 * 60_000}`);
    const recent = join(c, "chrome", `.tmp-2-${Date.now()}`);
    await mkdir(old, { recursive: true });
    await mkdir(recent, { recursive: true });
    expect(await cleanPartialInstalls(c)).toBe(1);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(recent)).toBe(true);
    await utimes(recent, new Date(), new Date());
  });
});

describe("binary resolution", () => {
  const base = { cwd: TMP, rootDir: TMP, env: {} as NodeJS.ProcessEnv, findSystem: () => "/usr/bin/system-chrome" };

  test("a managed browser beats the system one", () => {
    const r = resolveBrowserBinary("chrome", { ...base, findManaged: () => "/cache/chrome" });
    expect(r).toEqual({ path: "/cache/chrome", source: "managed", origin: "extkit install-browser" });
    expect(resolveBrowserBinary("chrome", { ...base, findManaged: () => undefined })?.source).toBe("system");
  });

  test("a flag, config or environment variable beats the managed browser", () => {
    const managed = { ...base, findManaged: () => "/cache/chrome", isFile: () => true };
    expect(resolveBrowserBinary("chrome", { ...managed, flag: "/flag/chrome" })?.source).toBe("flag");
    expect(resolveBrowserBinary("chrome", { ...managed, env: { CHROME_BINARY: "/env/chrome" } })?.source).toBe("env");
    expect(resolveBrowserBinary("chrome", { ...managed, webExt: { binaries: { chrome: "/cfg/chrome" } } })?.source).toBe("config");
  });

  test("the family decides: Edge uses the managed chromium, Firefox the managed gecko, Safari none", () => {
    const seen: string[] = [];
    const findManaged = (family: string) => (seen.push(family), `/cache/${family}`);
    expect(resolveBrowserBinary("edge", { ...base, findSystem: () => undefined, findManaged })?.path).toBe("/cache/chromium");
    expect(resolveBrowserBinary("firefox", { ...base, findManaged })?.path).toBe("/cache/gecko");
    expect(resolveBrowserBinary("safari", { ...base, findManaged })?.source).toBe("system");
    expect(seen).toEqual(["chromium", "gecko"]);
  });

  test("the default lookup reads the cache in EXTKIT_BROWSERS_DIR", async () => {
    const cacheDir = fresh();
    const res = await installBrowser("chrome", opts(cacheDir));
    const r = resolveBrowserBinary("chrome", { ...base, env: { EXTKIT_BROWSERS_DIR: cacheDir } });
    expect(r).toEqual({ path: res.executable, source: "managed", origin: "extkit install-browser" });
    expect(resolveBrowserBinary("chrome", { ...base, env: { EXTKIT_BROWSERS_DIR: join(cacheDir, "empty") } })?.source).toBe("system");
  });
});

describe("extkit install-browser (CLI)", () => {
  const cli = join(import.meta.dir, "..", "src", "cli.ts");
  const run = (...args: string[]) =>
    Bun.spawnSync(["bun", "run", cli, "install-browser", ...args], {
      env: { ...process.env, EXTKIT_BROWSERS_DIR: join(TMP, "cli-cache") },
      stdout: "pipe",
      stderr: "pipe",
    });

  test("an unknown version stops with a message and exit code 1, before any download", () => {
    const r = run("chrome@nightly");
    expect(r.exitCode).toBe(1);
    expect(r.stderr.toString()).toMatch(/extkit install-browser: Unknown Chrome version "nightly"/);
    // A message, not a crash with a stack trace.
    expect(r.stderr.toString()).not.toMatch(/\n\s+at |Bun v\d/);
  });

  test("a missing or unknown browser name is a usage error that points at install-device", () => {
    const r = run("opera");
    expect(r.exitCode).toBe(2);
    expect(r.stderr.toString()).toContain("install-device");
  });

  test("a firefox version that is not a version number is refused the same way", () => {
    const r = run("firefox@latest-ish");
    expect(r.exitCode).toBe(1);
    expect(r.stderr.toString()).toMatch(/Unknown Firefox version/);
  });

  test("the help lists the browser form", () => {
    const r = Bun.spawnSync(["bun", "run", cli, "--help", "--all"], { stdout: "pipe", stderr: "pipe" });
    expect(r.stdout.toString()).toMatch(/install-browser chrome\|firefox\[@version\]/);
  });
});
