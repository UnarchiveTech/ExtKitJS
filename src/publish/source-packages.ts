// Firefox reviewers (AMO) build the extension from the source archive on their own machine, without access to a private registry or to the
// workspace the project lives in. `sourcePackages` lists the dependencies they could not install: each is packed into a `.tgz`, stored in the
// archive under `downloaded-packages/`, and the archive's package.json is changed to use that file. The project's own package.json is not touched.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, sep } from "node:path";

export const SOURCE_PACKAGES_DIR = "downloaded-packages";

export interface SourcePackage {
  name: string;
  version: string;
  /** The installed copy, followed through links. */
  dir: string;
  /** True when it lives outside `node_modules` (a workspace or linked package), so there is no registry copy to download. */
  linked: boolean;
}

/** Packs one package into `destDir` and returns the path of the `.tgz`. */
export type PackPackage = (pkg: SourcePackage, destDir: string) => Promise<string>;

export interface SourcePackagesResult {
  /** Files to add to the source archive, by path inside it. */
  files: Record<string, Uint8Array | string>;
  packages: Array<{ name: string; version: string; file: string }>;
}

/** Finds an installed dependency by name, walking up from `rootDir` the way Node does. */
export function findInstalledPackage(rootDir: string, name: string): SourcePackage {
  let dir = rootDir;
  for (;;) {
    const candidate = join(dir, "node_modules", ...name.split("/"));
    if (existsSync(join(candidate, "package.json"))) {
      const real = realpathSync(candidate);
      const version = (JSON.parse(readFileSync(join(real, "package.json"), "utf8")) as { version?: string }).version;
      if (!version) throw new Error(`[extkit] "${name}" has no version in its package.json, so it cannot be put in the source archive.`);
      return { name, version, dir: real, linked: !real.split(sep).includes("node_modules") };
    }
    const parent = join(dir, "..");
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(`[extkit] sourcePackages lists "${name}", but it is not installed. Run \`bun install\` first.`);
}

/** `@scope/name` + `1.2.3` -> `scope-name-1.2.3.tgz`, the name `npm pack` gives the file. */
export function tarballName(name: string, version: string): string {
  return `${name.replace(/^@/, "").replace("/", "-")}-${version}.tgz`;
}

/** The default packer: `bun pm pack` for a linked package, `npm pack name@version` (the user's own registry login) for an installed one. */
export const packWithTools: PackPackage = async (pkg, destDir) => {
  const cmd = pkg.linked
    ? [process.execPath, "pm", "pack", "--destination", destDir]
    : [Bun.which("npm") ?? "npm", "pack", `${pkg.name}@${pkg.version}`, "--pack-destination", destDir, "--silent"];
  const proc = Bun.spawn(cmd, { cwd: pkg.linked ? pkg.dir : destDir, stdout: "pipe", stderr: "pipe" });
  const [code, err] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
  if (code !== 0) {
    throw new Error(`[extkit] Could not pack ${pkg.name}@${pkg.version} (${cmd.slice(0, 3).join(" ")} exited with ${code}). ${err.trim().split("\n")[0] ?? ""}`.trim());
  }
  const expected = join(destDir, tarballName(pkg.name, pkg.version));
  if (existsSync(expected)) return expected;
  const found = (await readdir(destDir)).filter((f) => f.endsWith(".tgz"));
  if (found.length === 1) return join(destDir, found[0]!);
  throw new Error(`[extkit] Packing ${pkg.name}@${pkg.version} produced no ${basename(expected)}.`);
};

/** The package.json for the source archive: each package is an override (and a direct dependency, if it is one) that points at its `.tgz`. */
export function withPackageOverrides(packageJsonText: string, files: Record<string, string>): string {
  const pkg = JSON.parse(packageJsonText) as Record<string, Record<string, string> | unknown>;
  const overrides = { ...((pkg.overrides as Record<string, string> | undefined) ?? {}) };
  for (const [name, file] of Object.entries(files)) {
    const spec = `file:./${file}`;
    overrides[name] = spec;
    for (const section of ["dependencies", "devDependencies", "optionalDependencies"]) {
      const deps = pkg[section] as Record<string, string> | undefined;
      if (deps && name in deps) deps[name] = spec;
    }
  }
  pkg.overrides = overrides;
  return JSON.stringify(pkg, null, 2) + "\n";
}

/**
 * Packs the listed dependencies and returns what to add to the source archive: the `.tgz` files and the changed package.json. The lockfile no
 * longer matches, so the caller leaves it out of the archive.
 */
export async function collectSourcePackages(
  rootDir: string,
  names: string[],
  pack: PackPackage = packWithTools,
): Promise<SourcePackagesResult> {
  const unique = [...new Set(names)];
  const files: Record<string, Uint8Array | string> = {};
  const packages: SourcePackagesResult["packages"] = [];
  if (unique.length === 0) return { files, packages };
  const packageJsonPath = join(rootDir, "package.json");
  if (!existsSync(packageJsonPath)) throw new Error(`[extkit] sourcePackages needs a package.json in ${rootDir}.`);
  const work = await mkdtemp(join(tmpdir(), "extkit-source-packages-"));
  try {
    const names2file: Record<string, string> = {};
    for (const name of unique) {
      const pkg = findInstalledPackage(rootDir, name);
      const dest = join(work, name.replace("/", "__"));
      await mkdir(dest, { recursive: true });
      const tgz = await pack(pkg, dest);
      const inArchive = `${SOURCE_PACKAGES_DIR}/${tarballName(name, pkg.version)}`;
      files[inArchive] = new Uint8Array(await Bun.file(tgz).arrayBuffer());
      names2file[name] = inArchive;
      packages.push({ name, version: pkg.version, file: inArchive });
    }
    files["package.json"] = withPackageOverrides(readFileSync(packageJsonPath, "utf8"), names2file);
    return { files, packages };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
