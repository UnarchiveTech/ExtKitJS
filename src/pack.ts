import { existsSync } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { auditExtension } from "./audit";
import type { BrowserTarget } from "./types";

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

function isExcludedFromPack(rel: string): boolean {
  const base = basename(rel);
  if (
    rel.startsWith(".bunext/") ||
    rel.includes("/.bunext/") ||
    rel.startsWith(".git/") ||
    rel.includes("/.git/") ||
    rel.startsWith("node_modules/") ||
    rel.includes("/node_modules/")
  ) {
    return true;
  }
  if (rel.endsWith(".map") || base === ".DS_Store" || base === "Thumbs.db") {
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
  options: { excludePrefixes?: string[] } = {},
): Promise<string> {
  const glob = new Bun.Glob("**/*");
  const files: string[] = [];
  const extraExcluded = options.excludePrefixes ?? [];
  for await (const rawRel of glob.scan({ cwd: sourceDir, onlyFiles: true, dot: true })) {
    const rel = rawRel.replaceAll("\\", "/");
    const base = basename(rel);
    if (base === "key.pem" || base === ".env" || base.startsWith(".env.")) {
      throw new Error(`Refusing to pack sensitive file "${rel}" into ${outZipPath}.`);
    }
    if (isExcludedFromPack(rel) || extraExcluded.some((p) => rel.startsWith(p))) continue;
    files.push(rel);
  }
  files.sort();

  if (files.length > 0xffff) {
    throw new Error(`ZIP entry limit exceeded (${files.length} > 65535); ZIP64 is not supported.`);
  }

  const { time: dosTime, date: dosDate } = resolveDosTimestamp();
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let offset = 0;

  for (const relPath of files) {
    const raw = await Bun.file(join(sourceDir, relPath)).bytes();
    const compressed = Bun.deflateSync(raw, { level: 6 });
    if (offset + 30 + relPath.length + compressed.length > 0xffffffff) {
      throw new Error(`ZIP 4 GiB offset limit exceeded at "${relPath}"; ZIP64 is not supported.`);
    }
    const crc = Bun.hash.crc32(raw) >>> 0;
    const nameBytes = new TextEncoder().encode(relPath);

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
  browser?: "chrome" | "firefox";
  outPath?: string;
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
 * Reads a single entry from a standard (non-ZIP64) `.zip` / `.xpi` archive.
 */
export async function readZipEntry(zipPath: string, entryName: string): Promise<Uint8Array | null> {
  const bytes = await Bun.file(zipPath).bytes();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const target = entryName.replace(/^\/+/, "").replaceAll("\\", "/");
  const dec = new TextDecoder();

  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return null;

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);
  for (let idx = 0; idx < totalEntries && cdOffset + 46 <= bytes.length; idx++) {
    if (view.getUint32(cdOffset, true) !== 0x02014b50) break;
    const method = view.getUint16(cdOffset + 10, true);
    const compSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localHeaderOffset = view.getUint32(cdOffset + 42, true);
    const name = dec.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen)).replaceAll("\\", "/");
    if (name === target) {
      if (localHeaderOffset + 30 > bytes.length || view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
        return null;
      }
      const lNameLen = view.getUint16(localHeaderOffset + 26, true);
      const lExtraLen = view.getUint16(localHeaderOffset + 28, true);
      const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
      const compressed = bytes.subarray(dataStart, dataStart + compSize);
      if (method === 0) return compressed;
      if (method === 8) return Bun.inflateSync(compressed);
      throw new Error(`Unsupported ZIP compression method ${method} for "${target}"`);
    }
    cdOffset += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

export interface SubmissionBundleOptions {
  rootDir?: string;
  archivePath: string;
  outDir?: string;
  browser?: BrowserTarget;
  prevManifestPath?: string;
  includeSource?: boolean;
}

export interface SubmissionBundleResult {
  bundleDir: string;
  archivePath: string;
  archiveSha256: string;
  sourceArchivePath?: string;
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
  const bundleDir = resolve(options.outDir ?? join(absRoot, "dist", "submission-bundle"));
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
  const shouldIncludeSource = options.includeSource ?? options.browser === "firefox";
  if (shouldIncludeSource) {
    sourceArchivePath = join(bundleDir, "source.zip");
    await zipDirectory(absRoot, sourceArchivePath, {
      excludePrefixes: ["dist/", ".output/", "test/", "tests/", "bench/"],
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

## Build Steps

\`\`\`bash
bun install --frozen-lockfile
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
