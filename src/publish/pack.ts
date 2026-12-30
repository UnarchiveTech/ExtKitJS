import { existsSync } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { auditExtension } from "../quality";
import type { BrowserTarget } from "../types";
import { DEFAULT_OUT_ROOT } from "../build/out-dir";
import { collectSourcePackages, type PackPackage } from "./source-packages";

function resolveDosTimestamp(): { time: number; date: number } {
  const epochEnv = process.env.SOURCE_DATE_EPOCH;
  if (!epochEnv || !/^\d+$/.test(epochEnv.trim())) {
    return { time: 0, date: 0x5421 };
  }
  const d = new Date(Number(epochEnv.trim()) * 1000);
  const year = Math.min(2107, Math.max(1980, d.getUTCFullYear()));
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const hours = d.getUTCHours();
  const mins = d.getUTCMinutes();
  const secs = Math.floor(d.getUTCSeconds() / 2);
  const time = ((hours & 0x1f) << 11) | ((mins & 0x3f) << 5) | (secs & 0x1f);
  const date = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { time, date };
}

/** Key and credential files that must never end up in a package: `.env` (not the `.example` kinds), npm and netrc credentials, private keys, certificates. */
export function isSecretFile(base: string): boolean {
  if (base === "key.pem" || base === ".npmrc" || base === ".netrc" || base === ".pypirc") return true;
  if (base === ".env" || (base.startsWith(".env.") && !/\.(example|sample|template|dist)$/i.test(base))) return true;
  if (/^id_(rsa|dsa|ecdsa|ed25519)$/.test(base)) return true;
  if (/^AuthKey_.+\.p8$/.test(base)) return true;
  return /\.(pfx|p12)$/i.test(base);
}

function isExcludedFromPack(rel: string): boolean {
  const base = basename(rel);
  if (
    rel.startsWith(".extkit/") ||
    rel.includes("/.extkit/") ||
    rel.startsWith(".git/") ||
    rel.includes("/.git/") ||
    rel.startsWith("node_modules/") ||
    rel.includes("/node_modules/")
  ) {
    return true;
  }
  if (/\.(js|mjs|cjs|css)\.map$/.test(rel) || base === ".DS_Store" || base === "Thumbs.db") {
    return true;
  }
  return false;
}

export function getPackFileExtension(browser: BrowserTarget): "xpi" | "crx" | "zip" {
  if (browser === "firefox" || browser === "firefox-android") return "xpi";
  if (browser === "opera") return "crx";
  return "zip";
}

/**
 * Formats an archive filename template supporting `[vendor]`/`{vendor}`, `[name]`/`{name}`,
 * and `[version]`/`{version}` placeholders, appending `.xpi`/`.crx`/`.zip` if omitted.
 */
export function formatPackFilename(
  template: string,
  meta: { name: string; version: string; vendor: string; ext: string },
): string {
  const safeName = meta.name.replace(/[^a-zA-Z0-9._-]/g, "-");
  let out = template
    .replace(/\[vendor\]|\{vendor\}/g, meta.vendor)
    .replace(/\[name\]|\{name\}/g, safeName)
    .replace(/\[version\]|\{version\}/g, meta.version);
  if (!out.endsWith(`.${meta.ext}`)) {
    out = `${out}.${meta.ext}`;
  }
  return out;
}

/**
 * Zero-dependency ZIP creator powered by `Bun.deflateSync()` and `Bun.hash.crc32()`.
 * Enforces secret guards (`key.pem`, `.env*`), excludes sourcemaps/metadata, and honors `SOURCE_DATE_EPOCH`.
 */
export async function zipDirectory(
  sourceDir: string,
  outZipPath: string,
  options: {
    excludePrefixes?: string[];
    secrets?: "throw" | "skip";
    /** Files that are added, or that replace the file of the same path on disk (path inside the archive -> content). */
    extraFiles?: Record<string, Uint8Array | string>;
    /** Paths on disk that are left out. */
    skipFiles?: string[];
  } = {},
): Promise<string> {
  const glob = new Bun.Glob("**/*");
  const files: string[] = [];
  const extraExcluded = options.excludePrefixes ?? [];
  for await (const rawRel of glob.scan({ cwd: sourceDir, onlyFiles: true, dot: true })) {
    const rel = rawRel.replaceAll("\\", "/");
    const base = basename(rel);
    // Files that are left out anyway (node_modules, .git, the excluded folders) are not secrets to refuse.
    if (isExcludedFromPack(rel) || extraExcluded.some((p) => rel.startsWith(p))) continue;
    if (isSecretFile(base)) {
      // A source archive for review leaves secrets out; an extension package that contains one is a mistake to stop on.
      if (options.secrets === "skip") continue;
      throw new Error(`Refusing to pack sensitive file "${rel}" into ${outZipPath}.`);
    }
    if (options.skipFiles?.includes(rel)) continue;
    files.push(rel);
  }
  const extra = options.extraFiles ?? {};
  for (const path of Object.keys(extra)) if (!files.includes(path)) files.push(path);
  files.sort();

  if (files.length > 0xffff) {
    throw new Error(`ZIP entry limit exceeded (${files.length} > 65535); ZIP64 is not supported.`);
  }

  const { time: dosTime, date: dosDate } = resolveDosTimestamp();
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let offset = 0;

  for (const relPath of files) {
    const added = extra[relPath];
    const raw = added === undefined ? await Bun.file(join(sourceDir, relPath)).bytes() : typeof added === "string" ? new TextEncoder().encode(added) : new Uint8Array(added);
    const compressed = Bun.deflateSync(raw, { level: 6 });
    const nameBytes = new TextEncoder().encode(relPath);
    if (offset + 30 + nameBytes.length + compressed.length > 0xffffffff) {
      throw new Error(`ZIP 4 GiB offset limit exceeded at "${relPath}"; ZIP64 is not supported.`);
    }
    const crc = Bun.hash.crc32(raw) >>> 0;

    // Local file header (30 bytes + filename)
    const localHeader = new ArrayBuffer(30 + nameBytes.length);
    const lv = new DataView(localHeader);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0x0800, true); // UTF-8 flag
    lv.setUint16(8, 8, true); // deflate
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, compressed.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    new Uint8Array(localHeader, 30).set(nameBytes);

    localChunks.push(new Uint8Array(localHeader), compressed);

    // Central directory header (46 bytes + filename)
    const centralHeader = new ArrayBuffer(46 + nameBytes.length);
    const cv = new DataView(centralHeader);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 8, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, compressed.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    new Uint8Array(centralHeader, 46).set(nameBytes);

    centralChunks.push(new Uint8Array(centralHeader));
    offset += 30 + nameBytes.length + compressed.length;
  }

  const centralSize = centralChunks.reduce((acc, c) => acc + c.length, 0);
  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const total = offset + centralSize + 22;
  const archive = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of [...localChunks, ...centralChunks, new Uint8Array(eocd)]) {
    archive.set(chunk, cursor);
    cursor += chunk.length;
  }

  await Bun.write(outZipPath, archive);
  return outZipPath;
}

export interface UpdateManifestOptions {
  extensionId: string;
  version: string;
  codebaseUrl: string;
  browser?: "chrome" | "firefox" | undefined;
  outPath?: string | undefined;
}

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("'", "&apos;");
}

/**
 * Generates a self-hosted Chrome `updates.xml` (`<gupdate>`) or Firefox `updates.json`
 * manifest for enterprise / non-store extension distribution.
 */
export async function generateUpdateManifest(options: UpdateManifestOptions): Promise<string> {
  const isFirefox = options.browser === "firefox";
  const content = isFirefox
    ? JSON.stringify(
        {
          addons: {
            [options.extensionId]: {
              updates: [{ version: options.version, update_link: options.codebaseUrl }],
            },
          },
        },
        null,
        2,
      ) + "\n"
    : `<?xml version="1.0" encoding="UTF-8"?>
<gupdate xmlns="http://www.google.com/update2/response" protocol="2.0">
  <app appid="${escapeXmlAttr(options.extensionId)}">
    <updatecheck codebase="${escapeXmlAttr(options.codebaseUrl)}" version="${escapeXmlAttr(options.version)}" />
  </app>
</gupdate>
`;
  if (options.outPath) {
    await Bun.write(options.outPath, content);
  }
  return content;
}

/**
 * Reads a single entry from a `.zip` / `.xpi` archive using `Bun.Archive`.
 */
export async function readZipEntry(zipPath: string, entryName: string): Promise<Uint8Array | null> {
  const bytes = await Bun.file(zipPath).bytes();
  const target = entryName.replace(/^\/+/, "").replaceAll("\\", "/");
  try {
    const archive = new Bun.Archive(bytes);
    const files = await archive.files(target);
    const entry = files.get(target);
    if (!entry) return null;
    return await entry.bytes();
  } catch {
    return null;
  }
}

export interface SubmissionBundleOptions {
  rootDir?: string;
  archivePath: string;
  outDir?: string;
  browser?: BrowserTarget | undefined;
  prevManifestPath?: string | undefined;
  includeSource?: boolean;
  /** Dependencies (private or linked ones) that are packed into the source archive, so a reviewer can build without access to them. */
  sourcePackages?: string[] | undefined;
  /** Test hook: how a package is packed. */
  packPackage?: PackPackage | undefined;
}

export interface SubmissionBundleResult {
  bundleDir: string;
  archivePath: string;
  archiveSha256: string;
  sourceArchivePath?: string | undefined;
  manifestSummaryPath: string;
  instructionsPath: string;
  escalatedPermissions: string[];
  escalatedHostPermissions: string[];
}

/**
 * Creates a store submission bundle containing the tested extension archive, its SHA-256
 * checksum, permission diff / audit summary, reproducible build instructions, and an
 * optional source archive (`source.zip`, enabled by default for Firefox).
 */
export async function createSubmissionBundle(
  options: SubmissionBundleOptions,
): Promise<SubmissionBundleResult> {
  const absRoot = resolve(options.rootDir ?? process.cwd());
  const absArchive = resolve(options.archivePath);
  if (!existsSync(absArchive)) {
    throw new Error(`Extension archive not found: ${absArchive}`);
  }
  const bundleDir = resolve(options.outDir ?? join(absRoot, DEFAULT_OUT_ROOT, "submission-bundle"));
  await mkdir(bundleDir, { recursive: true });

  const archiveBytes = await Bun.file(absArchive).bytes();
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(archiveBytes);
  const archiveSha256 = hasher.digest("hex");

  const destArchive = join(bundleDir, basename(absArchive));
  if (resolve(destArchive) !== absArchive) {
    await copyFile(absArchive, destArchive);
  }

  const audit = await auditExtension(absRoot, {
    browser: options.browser,
    archivePath: absArchive,
    prevManifestPath: options.prevManifestPath,
  });

  const manifestEntry = await readZipEntry(absArchive, "manifest.json");
  const parsedManifest = manifestEntry
    ? (JSON.parse(new TextDecoder().decode(manifestEntry)) as Record<string, unknown>)
    : {};

  let sourceArchivePath: string | undefined;
  let sourcePackageList: Array<{ name: string; version: string; file: string }> = [];
  const shouldIncludeSource = options.includeSource ?? options.browser === "firefox";
  if (shouldIncludeSource) {
    sourceArchivePath = join(bundleDir, "source.zip");
    const packed = await collectSourcePackages(absRoot, options.sourcePackages ?? [], options.packPackage);
    sourcePackageList = packed.packages;
    await zipDirectory(absRoot, sourceArchivePath, {
      secrets: "skip",
      excludePrefixes: [".extension/", "dist/", ".output/", "test/", "tests/", "bench/"],
      extraFiles: packed.files,
      // The lockfile names the registry copies, which the archive no longer uses.
      ...(packed.packages.length > 0 ? { skipFiles: ["bun.lock", "bun.lockb"] } : {}),
    });
  }

  const manifestSummaryPath = join(bundleDir, "submission-manifest.json");
  await Bun.write(
    manifestSummaryPath,
    JSON.stringify(
      {
        createdAt: new Date().toISOString(),
        bunVersion: Bun.version,
        browser: options.browser ?? "chrome",
        archive: basename(destArchive),
        archiveSha256,
        ...(sourceArchivePath ? { sourceArchive: basename(sourceArchivePath) } : {}),
        ...(sourcePackageList.length > 0 ? { sourcePackages: sourcePackageList } : {}),
        name: parsedManifest.name,
        version: parsedManifest.version,
        declaredPermissions: audit.declaredPermissions,
        escalatedPermissions: audit.escalatedPermissions,
        escalatedHostPermissions: audit.escalatedHostPermissions,
        auditOk: audit.ok,
      },
      null,
      2,
    ) + "\n",
  );

  const instructionsPath = join(bundleDir, "BUILD_INSTRUCTIONS.md");
  const hasLockfile = existsSync(join(absRoot, "bun.lock")) || existsSync(join(absRoot, "bun.lockb"));
  await Bun.write(
    instructionsPath,
    `# Reproducible Build & Verification Instructions

- **Bun version:** \`${Bun.version}\`
- **Target browser:** \`${options.browser ?? "chrome"}\`
- **Extension archive:** \`${basename(destArchive)}\`
- **SHA-256:** \`${archiveSha256}\`
${sourceArchivePath ? `- **Source archive:** \`${basename(sourceArchivePath)}\`\n` : ""}- **Lockfile present:** ${hasLockfile ? "Yes (`bun.lock`)" : "No"}
${sourcePackageList.length > 0 ? `- **Packages stored in the source archive:** ${sourcePackageList.map((p) => `\`${p.name}@${p.version}\``).join(", ")} (in \`downloaded-packages/\`; the source archive's package.json uses them and has no lockfile)\n` : ""}
## Build Steps

\`\`\`bash
${sourcePackageList.length > 0 ? "bun install" : "bun install --frozen-lockfile"}
bunx extkitjs build --browser ${options.browser ?? "chrome"}
bunx extkitjs pack --from-build dist/${options.browser ?? "chrome"}-mv3
\`\`\`
`,
  );

  return {
    bundleDir,
    archivePath: destArchive,
    archiveSha256,
    sourceArchivePath,
    manifestSummaryPath,
    instructionsPath,
    escalatedPermissions: audit.escalatedPermissions,
    escalatedHostPermissions: audit.escalatedHostPermissions,
  };
}
