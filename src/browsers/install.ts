// Managed browsers: `extkit install-browser chrome|firefox` downloads a browser into an isolated per-user cache, and
// `resolveBrowserBinary` finds it from there. Nothing is installed system-wide and no installer runs.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import type { BrowserFamily } from "./browser";

export type ManagedBrowser = "chrome" | "firefox";
export type ManagedChannel = "stable" | "beta" | "dev" | "canary";

export const CHROME_METADATA_URL =
  "https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json";
export const CHROME_KNOWN_GOOD_URL =
  "https://googlechromelabs.github.io/chrome-for-testing/known-good-versions-with-downloads.json";
export const FIREFOX_VERSIONS_URL = "https://product-details.mozilla.org/1.0/firefox_versions.json";
export const FIREFOX_RELEASES_BASE = "https://ftp.mozilla.org/pub/firefox/releases";

/** Hosts a download may come from. Everything else is refused, whatever a metadata file says. */
const TRUSTED_HOSTS = new Set([
  "googlechromelabs.github.io",
  "storage.googleapis.com",
  "edgedl.me.gvt1.com",
  "product-details.mozilla.org",
  "ftp.mozilla.org",
  "archive.mozilla.org",
]);

export class BrowserInstallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserInstallError";
  }
}

export interface InstallPlatform {
  platform: NodeJS.Platform;
  arch: string;
}

/** Where installs live. `EXTKIT_BROWSERS_DIR` overrides; otherwise the platform's per-user cache folder. */
export function browsersCacheDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const override = env.EXTKIT_BROWSERS_DIR?.trim();
  if (override) return resolve(override);
  if (platform === "darwin") return join(homedir(), "Library", "Caches", "extkit", "browsers");
  if (platform === "win32") return join(env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "extkit", "browsers");
  return join(env.XDG_CACHE_HOME || join(homedir(), ".cache"), "extkit", "browsers");
}

export interface InstalledBrowser {
  browser: ManagedBrowser;
  version: string;
  /** Absolute path of the executable. */
  executable: string;
  dir: string;
}

interface InstallRecord {
  browser: ManagedBrowser;
  version: string;
  /** Executable path relative to the install folder, with `/` separators. */
  executable: string;
  platform: string;
  url: string;
  sha256?: string;
  installedAt: string;
}

const VERSION = /^\d+(?:\.\d+){1,3}$/;
const CHANNELS: ReadonlySet<string> = new Set(["stable", "beta", "dev", "canary"]);

function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Every browser installed in the cache, newest version first. */
export function listInstalledBrowsers(browser?: ManagedBrowser, cacheDir = browsersCacheDir()): InstalledBrowser[] {
  const out: InstalledBrowser[] = [];
  for (const name of browser ? [browser] : (["chrome", "firefox"] as const)) {
    const root = join(cacheDir, name);
    let versions: string[];
    try {
      versions = readdirSync(root);
    } catch {
      continue;
    }
    for (const version of versions) {
      if (!VERSION.test(version)) continue;
      try {
        const record = JSON.parse(readFileSync(join(root, version, "install.json"), "utf8")) as InstallRecord;
        const dir = join(root, version);
        const executable = resolve(dir, record.executable);
        // The record is data on disk: never follow it out of its own folder.
        if (!executable.startsWith(dir + sep) || !existsSync(executable)) continue;
        out.push({ browser: name, version, executable, dir });
      } catch {
        // Half-written or foreign folder: not an install.
      }
    }
  }
  return out.sort((a, b) => compareVersions(b.version, a.version));
}

/** The newest managed browser of the family the target uses, or undefined. */
export function findManagedBrowser(
  family: BrowserFamily,
  cacheDir = browsersCacheDir(),
): InstalledBrowser | undefined {
  return listInstalledBrowsers(family === "gecko" ? "firefox" : "chrome", cacheDir)[0];
}

export interface InstallOptions {
  /** `stable` (default), another channel (Chrome only), or an exact version such as `137.0.7151.68`. */
  version?: string | undefined;
  cacheDir?: string;
  force?: boolean;
  fetch?: typeof fetch;
  /** Runs a system tool (`tar`, `hdiutil`, `7z`) for formats Bun cannot unpack. */
  run?: (cmd: string[]) => Promise<{ ok: boolean; stderr: string }>;
  platform?: InstallPlatform;
  /** Override the metadata endpoints (tests). Downloads are still limited to `allowHosts`. */
  endpoints?: { chromeLatest?: string; chromeKnownGood?: string; firefoxVersions?: string; firefoxReleases?: string };
  /** Extra hosts a download may come from (tests use a local server). */
  allowHosts?: string[];
  onProgress?: (message: string) => void;
  /** Called after each chunk of the download with the bytes written so far and the expected total (0 when the server sent no length). */
  onBytes?: (written: number, total: number) => void;
}

export interface InstallResult extends InstalledBrowser {
  /** False when that version was already installed. */
  installed: boolean;
}

function defaultRun(cmd: string[]) {
  return Promise.resolve().then(() => {
    const p = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" });
    return { ok: p.exitCode === 0, stderr: p.stderr.toString().trim() };
  });
}

function assertTrustedUrl(raw: string, allowHosts: string[]): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BrowserInstallError(`Refusing a malformed download URL: ${raw}`);
  }
  const local = allowHosts.includes(url.host);
  if (!local && (url.protocol !== "https:" || !TRUSTED_HOSTS.has(url.hostname))) {
    throw new BrowserInstallError(`Refusing to download from ${url.origin}: not an official browser host.`);
  }
  return url;
}

async function getJson<T>(f: typeof fetch, raw: string, allowHosts: string[]): Promise<T> {
  const url = assertTrustedUrl(raw, allowHosts);
  const res = await f(url, { redirect: "follow" });
  if (!res.ok) throw new BrowserInstallError(`${url.origin}${url.pathname} answered ${res.status}.`);
  return (await res.json()) as T;
}

/** Downloads to `dest`, checks the byte count against Content-Length, and returns the SHA-256 of what was written. */
async function download(
  f: typeof fetch,
  raw: string,
  dest: string,
  allowHosts: string[],
  onProgress?: (m: string) => void,
  onBytes?: (written: number, total: number) => void,
) {
  const url = assertTrustedUrl(raw, allowHosts);
  const res = await f(url, { redirect: "follow" });
  if (!res.ok || !res.body) throw new BrowserInstallError(`Download failed: ${url.href} answered ${res.status}.`);
  // A redirect must not leave the trusted hosts either.
  if (res.url) assertTrustedUrl(res.url, allowHosts);
  const expected = Number(res.headers.get("content-length") ?? 0);
  onProgress?.(`Downloading ${url.pathname.split("/").pop()}${expected ? ` (${(expected / 1048576).toFixed(1)} MB)` : ""}`);
  const hash = createHash("sha256");
  const sink = Bun.file(dest).writer();
  let written = 0;
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      hash.update(chunk);
      sink.write(chunk);
      written += chunk.byteLength;
      onBytes?.(written, expected);
    }
  } finally {
    await sink.end();
  }
  if (expected && written !== expected) {
    throw new BrowserInstallError(`Download was cut short: got ${written} of ${expected} bytes.`);
  }
  return hash.digest("hex");
}

/** Refuses an archive entry that is absolute, has a drive letter, or climbs out with `..`. */
export function assertSafeArchiveEntry(name: string): void {
  const norm = name.replaceAll("\\", "/");
  if (norm.startsWith("/") || /^[a-zA-Z]:/.test(norm) || norm.split("/").includes("..")) {
    throw new BrowserInstallError(`Archive entry escapes the install folder: ${name}`);
  }
}

/** Unpacks a zip or tar.gz with Bun, refusing entries that would land outside `dir`. */
async function extractArchive(file: string, dir: string): Promise<void> {
  let archive: InstanceType<typeof Bun.Archive>;
  let names: string[];
  try {
    archive = new Bun.Archive(await Bun.file(file).bytes());
    names = [...(await archive.files()).keys()];
  } catch (err) {
    throw new BrowserInstallError(`The download is not a readable archive: ${err instanceof Error ? err.message : String(err)}`);
  }
  for (const name of names) assertSafeArchiveEntry(name);
  await mkdir(dir, { recursive: true });
  try {
    await archive.extract(dir);
  } catch (err) {
    throw new BrowserInstallError(`Could not unpack the download: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// ---- Chrome for Testing ----------------------------------------------------------------------------------------------

function chromePlatform({ platform, arch }: InstallPlatform): { key: string; folder: string; exe: string } {
  if (platform === "darwin") {
    const key = arch === "arm64" ? "mac-arm64" : "mac-x64";
    return {
      key,
      folder: `chrome-${key}`,
      exe: `chrome-${key}/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`,
    };
  }
  if (platform === "win32") {
    const key = arch === "ia32" || arch === "x86" ? "win32" : "win64";
    return { key, folder: `chrome-${key}`, exe: `chrome-${key}/chrome.exe` };
  }
  if (platform === "linux" && (arch === "x64" || arch === "x86_64")) {
    return { key: "linux64", folder: "chrome-linux64", exe: "chrome-linux64/chrome" };
  }
  throw new BrowserInstallError(
    `Chrome for Testing has no build for ${platform}/${arch}. Install Chromium yourself and pass --chromium-binary.`,
  );
}

interface CftVersion {
  version: string;
  downloads?: { chrome?: Array<{ platform: string | undefined; url: string }> };
}

async function planChrome(wanted: string, o: Required<Pick<InstallOptions, "fetch" | "allowHosts">> & InstallOptions, p: InstallPlatform) {
  const plat = chromePlatform(p);
  let entry: CftVersion | undefined;
  if (VERSION.test(wanted)) {
    const list = await getJson<{ versions?: CftVersion[] | undefined }>(o.fetch, o.endpoints?.chromeKnownGood ?? CHROME_KNOWN_GOOD_URL, o.allowHosts);
    entry = list.versions?.find((v) => v.version === wanted);
    if (!entry) throw new BrowserInstallError(`Chrome for Testing has no version ${wanted}. Run \`extkit install-browser chrome\` for the latest stable.`);
  } else if (CHANNELS.has(wanted)) {
    const channels = await getJson<{ channels?: Record<string, CftVersion> }>(o.fetch, o.endpoints?.chromeLatest ?? CHROME_METADATA_URL, o.allowHosts);
    const key = wanted[0]!.toUpperCase() + wanted.slice(1);
    entry = channels.channels?.[key];
    if (!entry) throw new BrowserInstallError(`Chrome for Testing has no "${wanted}" channel.`);
  } else {
    throw new BrowserInstallError(`Unknown Chrome version "${wanted}". Use stable, beta, dev, canary or an exact version like 137.0.7151.68.`);
  }
  if (!VERSION.test(entry.version)) throw new BrowserInstallError(`Chrome for Testing reported an unusable version "${entry.version}".`);
  const dl = entry.downloads?.chrome?.find((d) => d.platform === plat.key);
  if (!dl) throw new BrowserInstallError(`Chrome for Testing ${entry.version} has no ${plat.key} download.`);
  return { version: entry.version, url: dl.url, exe: plat.exe, platform: plat.key };
}

// ---- Firefox ---------------------------------------------------------------------------------------------------------

function firefoxPlatform({ platform, arch }: InstallPlatform) {
  if (platform === "darwin") return { dir: "mac", file: (v: string) => `Firefox ${v}.dmg`, kind: "dmg" as const, exe: "Firefox.app/Contents/MacOS/firefox" };
  if (platform === "win32") {
    return { dir: arch === "arm64" ? "win64-aarch64" : arch === "ia32" || arch === "x86" ? "win32" : "win64", file: (v: string) => `Firefox Setup ${v}.exe`, kind: "exe" as const, exe: "core/firefox.exe" };
  }
  if (platform === "linux") {
    return { dir: arch === "arm64" ? "linux-aarch64" : arch === "ia32" || arch === "x86" ? "linux-i686" : "linux-x86_64", file: (v: string) => `firefox-${v}.tar.xz`, kind: "tarxz" as const, exe: "firefox/firefox" };
  }
  throw new BrowserInstallError(`No Firefox build for ${platform}/${arch}. Install Firefox yourself and pass --gecko-binary.`);
}

async function planFirefox(wanted: string, o: Required<Pick<InstallOptions, "fetch" | "allowHosts">> & InstallOptions, p: InstallPlatform) {
  const plat = firefoxPlatform(p);
  let version = wanted;
  if (wanted === "stable") {
    const v = await getJson<Record<string, string>>(o.fetch, o.endpoints?.firefoxVersions ?? FIREFOX_VERSIONS_URL, o.allowHosts);
    version = String(v.LATEST_FIREFOX_VERSION ?? "");
  } else if (!VERSION.test(wanted)) {
    throw new BrowserInstallError(`Unknown Firefox version "${wanted}". Use stable or an exact version like 140.0.`);
  }
  if (!VERSION.test(version)) throw new BrowserInstallError(`Mozilla reported an unusable Firefox version "${version}".`);
  const base = (o.endpoints?.firefoxReleases ?? FIREFOX_RELEASES_BASE).replace(/\/+$/, "");
  const file = plat.file(version);
  const rel = `${plat.dir}/en-US/${file}`;
  return { version, url: `${base}/${version}/${encodeURI(rel)}`, sumsUrl: `${base}/${version}/SHA256SUMS`, rel, plat };
}

/** Looks the file's hash up in Mozilla's SHA256SUMS (`<hash>  <path>` lines). */
function sumFor(sums: string, rel: string): string | undefined {
  for (const line of sums.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line.trim());
    if (m && m[2] === rel) return m[1]!.toLowerCase();
  }
  return undefined;
}

// ---- Installing ------------------------------------------------------------------------------------------------------

/**
 * Installs a browser into the cache and returns where. Re-running is a no-op unless `force`.
 * Chrome comes from Chrome for Testing (a zip, unpacked here); Firefox comes from Mozilla's release server, checked
 * against its published SHA-256, and unpacked with `tar` (Linux), `hdiutil` (macOS) or `7z` (Windows).
 */
export async function installBrowser(browser: ManagedBrowser, options: InstallOptions = {}): Promise<InstallResult> {
  const f = options.fetch ?? fetch;
  const p = options.platform ?? { platform: process.platform, arch: process.arch };
  const cacheDir = options.cacheDir ?? browsersCacheDir();
  const allowHosts = options.allowHosts ?? [];
  const run = options.run ?? defaultRun;
  const say = options.onProgress;
  const wanted = (options.version ?? "stable").trim().toLowerCase();
  const ctx = { ...options, fetch: f, allowHosts };

  let version: string;
  let url: string;
  let exe: string;
  let platformLabel: string;
  let expectedSha: string | undefined;
  let unpack: (archive: string, dir: string) => Promise<void>;

  if (browser === "chrome") {
    const plan = await planChrome(wanted, ctx, p);
    ({ version, url, exe } = plan);
    platformLabel = plan.platform;
    unpack = (archive, dir) => extractArchive(archive, dir);
  } else {
    const plan = await planFirefox(wanted, ctx, p);
    ({ version, url } = plan);
    exe = plan.plat.exe;
    platformLabel = plan.plat.dir;
    const sumsRes = await f(assertTrustedUrl(plan.sumsUrl, allowHosts));
    if (!sumsRes.ok) throw new BrowserInstallError(`Could not fetch Mozilla's SHA256SUMS for Firefox ${version} (${sumsRes.status}).`);
    expectedSha = sumFor(await sumsRes.text(), plan.rel);
    if (!expectedSha) throw new BrowserInstallError(`Mozilla's SHA256SUMS has no entry for ${plan.rel}; not installing an unverified download.`);
    unpack = async (archive, dir) => {
      await mkdir(dir, { recursive: true });
      if (plan.plat.kind === "tarxz") {
        const r = await run(["tar", "-xJf", archive, "-C", dir]);
        if (!r.ok) throw new BrowserInstallError(`tar could not unpack Firefox (xz support is needed): ${r.stderr}`);
      } else if (plan.plat.kind === "dmg") {
        const mount = join(dirname(archive), "mount");
        await mkdir(mount, { recursive: true });
        const att = await run(["hdiutil", "attach", "-nobrowse", "-readonly", "-noverify", "-mountpoint", mount, archive]);
        if (!att.ok) throw new BrowserInstallError(`hdiutil could not open the Firefox disk image: ${att.stderr}`);
        try {
          const cp = await run(["cp", "-R", join(mount, "Firefox.app"), dir]);
          if (!cp.ok) throw new BrowserInstallError(`Could not copy Firefox.app out of the disk image: ${cp.stderr}`);
        } finally {
          await run(["hdiutil", "detach", "-quiet", mount]);
        }
      } else {
        const r = await run(["7z", "x", "-y", `-o${dir}`, archive]);
        if (!r.ok) {
          throw new BrowserInstallError(
            `Unpacking the Firefox installer needs 7-Zip on PATH (7z): ${r.stderr || "not found"}. Install Firefox yourself and pass --gecko-binary.`,
          );
        }
      }
    };
  }

  const root = join(cacheDir, browser);
  const finalDir = join(root, version);
  const existing = listInstalledBrowsers(browser, cacheDir).find((b) => b.version === version);
  if (existing && !options.force) return { ...existing, installed: false };

  await mkdir(root, { recursive: true });
  const work = join(root, `.tmp-${process.pid}-${Date.now()}`);
  await mkdir(work, { recursive: true });
  try {
    const archive = join(work, "download");
    const sha256 = await download(f, url, archive, allowHosts, say, options.onBytes);
    if (expectedSha && sha256 !== expectedSha) {
      throw new BrowserInstallError(`Checksum mismatch for Firefox ${version}: expected ${expectedSha}, got ${sha256}. Nothing was installed.`);
    }
    say?.(`Unpacking ${browser === "chrome" ? "Chrome for Testing" : "Firefox"} ${version}`);
    const staging = join(work, "files");
    await unpack(archive, staging);
    const executable = join(staging, exe);
    if (!existsSync(executable)) {
      throw new BrowserInstallError(`The download did not contain the expected executable (${exe}).`);
    }
    const record: InstallRecord = { browser, version, executable: exe, platform: platformLabel, url, ...(sha256 ? { sha256 } : {}), installedAt: new Date().toISOString() };
    await writeFile(join(staging, "install.json"), JSON.stringify(record, null, 2) + "\n");
    if (existsSync(finalDir)) await rm(finalDir, { recursive: true, force: true });
    await rename(staging, finalDir);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  const done = listInstalledBrowsers(browser, cacheDir).find((b) => b.version === version);
  if (!done) throw new BrowserInstallError(`Installed ${browser} ${version} but could not find it afterwards in ${finalDir}.`);
  return { ...done, installed: true };
}

/** Removes leftover half-finished installs (from an interrupted run) older than a minute. */
export async function cleanPartialInstalls(cacheDir = browsersCacheDir()): Promise<number> {
  let n = 0;
  for (const name of ["chrome", "firefox"]) {
    const root = join(cacheDir, name);
    for (const entry of await readdir(root).catch(() => [] as string[])) {
      if (entry.startsWith(".tmp-")) {
        const stamp = Number(entry.split("-").pop());
        if (Number.isFinite(stamp) && Date.now() - stamp > 60_000) {
          await rm(join(root, entry), { recursive: true, force: true });
          n++;
        }
      }
    }
  }
  return n;
}
