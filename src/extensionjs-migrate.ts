import { existsSync, readdirSync, readFileSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";

const REL_CHECK_EXTS = ["", ".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs", ".cjs", ".css", ".json", "/index.ts", "/index.tsx", "/index.js"];

function rewriteRelativeRef(spec: string, fromDir: string, toDir: string): string {
  const absTarget = resolve(fromDir, spec);
  const existsOnDisk = REL_CHECK_EXTS.some((ext) => existsSync(absTarget + ext));
  if (!existsOnDisk) return spec;
  let rel = relative(toDir, absTarget).replaceAll("\\", "/");
  if (!rel.startsWith(".")) rel = `./${rel}`;
  return rel;
}

function rewriteRelativeRefs(content: string, fromDir: string, toDir: string, isHtml: boolean): string {
  if (resolve(fromDir) === resolve(toDir)) return content;
  if (isHtml) {
    return content.replace(
      /\b(src|href)\s*=\s*(["'])([^"']+)\2/gi,
      (full, attr: string, quote: string, val: string) => {
        if (
          !val ||
          val.startsWith("/") ||
          val.startsWith("#") ||
          /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(val)
        ) {
          return full;
        }
        return `${attr}=${quote}${rewriteRelativeRef(val, fromDir, toDir)}${quote}`;
      },
    );
  }
  return content.replace(
    /(\bfrom\s+|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(["'])(\.[^"']+)\2/g,
    (_full, prefix: string, quote: string, spec: string) =>
      `${prefix}${quote}${rewriteRelativeRef(spec, fromDir, toDir)}${quote}`,
  );
}
import { isPlasmoProject } from "./plasmo";

export type SourceFramework =
  | "wxt"
  | "plasmo"
  | "extension"
  | "crxjs"
  | "vite-web-extension"
  | "bedframe";

export interface FrameworkDetectionResult {
  detected: SourceFramework | null;
  candidates: SourceFramework[];
}

export interface ExtensionJsMigrationAction {
  kind: "create" | "copy" | "transform";
  from?: string;
  to: string;
  description: string;
}

export interface ExtensionJsMigrateResult {
  rootDir: string;
  dryRun: boolean;
  isExtensionJs: boolean;
  actions: ExtensionJsMigrationAction[];
  warnings: string[];
}

function readPkg(rootDir: string): Record<string, any> | undefined {
  const pkgPath = join(rootDir, "package.json");
  if (!existsSync(pkgPath)) return undefined;
  try {
    return JSON.parse(readFileSync(pkgPath, "utf8")) as Record<string, any>;
  } catch {
    return undefined;
  }
}

export function isCrxjsProject(rootDir: string): boolean {
  const pkg = readPkg(rootDir);
  if (pkg?.dependencies?.["@crxjs/vite-plugin"] || pkg?.devDependencies?.["@crxjs/vite-plugin"]) {
    return true;
  }
  for (const vf of ["vite.config.ts", "vite.config.js", "vite.config.mts", "vite.config.mjs"]) {
    const vp = join(rootDir, vf);
    if (existsSync(vp) && readFileSync(vp, "utf8").includes("@crxjs/vite-plugin")) {
      return true;
    }
  }
  return false;
}

export function isViteWebExtProject(rootDir: string): boolean {
  const pkg = readPkg(rootDir);
  if (pkg?.dependencies?.["vite-plugin-web-extension"] || pkg?.devDependencies?.["vite-plugin-web-extension"]) {
    return true;
  }
  for (const vf of ["vite.config.ts", "vite.config.js", "vite.config.mts", "vite.config.mjs"]) {
    const vp = join(rootDir, vf);
    if (existsSync(vp) && readFileSync(vp, "utf8").includes("vite-plugin-web-extension")) {
      return true;
    }
  }
  return false;
}

export function isBedframeProject(rootDir: string): boolean {
  const pkg = readPkg(rootDir);
  if (
    pkg?.dependencies?.["@bedframe/core"] ||
    pkg?.devDependencies?.["@bedframe/core"] ||
    pkg?.dependencies?.["@bedframe/cli"] ||
    pkg?.devDependencies?.["@bedframe/cli"]
  ) {
    return true;
  }
  return [
    "bedframe.config.ts",
    "bedframe.config.js",
    join("src", "_config", "bedframe.config.ts"),
    join("src", "_config", "bedframe.config.js"),
  ].some((p) => existsSync(join(rootDir, p)));
}

/**
 * Upgrades an MV2 manifest object to MV3 (`browser_action` -> `action`,
 * host permissions split, `web_accessible_resources` object array, `extension_pages` CSP).
 */
export function upgradeManifestMv2ToMv3(raw: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = { ...raw, manifest_version: 3 };
  if (out.browser_action && !out.action) {
    out.action = out.browser_action;
  }
  delete out.browser_action;
  if (out.page_action && !out.action) {
    out.action = out.page_action;
  }
  delete out.page_action;

  if (Array.isArray(out.permissions)) {
    const apiPerms: string[] = [];
    const hostPerms: string[] = Array.isArray(out.host_permissions) ? [...out.host_permissions] : [];
    for (const p of out.permissions) {
      if (typeof p === "string" && (p.includes("://") || p === "<all_urls>")) {
        if (!hostPerms.includes(p)) hostPerms.push(p);
      } else if (typeof p === "string") {
        apiPerms.push(p);
      }
    }
    out.permissions = apiPerms;
    if (hostPerms.length > 0) out.host_permissions = hostPerms;
  }

  if (
    Array.isArray(out.web_accessible_resources) &&
    out.web_accessible_resources.length > 0 &&
    typeof out.web_accessible_resources[0] === "string"
  ) {
    out.web_accessible_resources = [
      { resources: out.web_accessible_resources, matches: ["<all_urls>"] },
    ];
  }

  if (typeof out.content_security_policy === "string") {
    out.content_security_policy = { extension_pages: out.content_security_policy };
  }

  return out;
}

export function detectExtensionJsRspackWarning(rootDir: string): string | undefined {
  const absRoot = resolve(rootDir);
  for (const f of ["extension.config.js", "extension.config.mjs", "extension.config.cjs", "extension.config.ts"]) {
    const p = join(absRoot, f);
    if (!existsSync(p)) continue;
    try {
      const txt = readFileSync(p, "utf8");
      if (/\bconfig\s*[:(]|\brspack\b/.test(txt)) {
        return (
          `[extkit/extension.js] Detected custom Rspack hook in "${f}". ` +
          `Rspack-specific plugins/loaders are not executed by Bun.build; port custom transforms to extkit.config.ts plugins or set bundler: "vite".`
        );
      }
    } catch {}
  }
  return undefined;
}

export function isExtensionJsProject(rootDir: string): boolean {
  const pkg = readPkg(rootDir);
  if (pkg?.dependencies?.extension || pkg?.devDependencies?.extension) return true;
  if (
    ["extension.config.js", "extension.config.mjs", "extension.config.cjs", "extension.config.ts"].some((f) =>
      existsSync(join(rootDir, f)),
    )
  ) {
    return true;
  }
  const manifestPath = join(rootDir, "manifest.json");
  if (existsSync(manifestPath) && !existsSync(join(rootDir, "entrypoints")) && !existsSync(join(rootDir, "src", "entrypoints"))) {
    return true;
  }
  return false;
}

/**
 * Resolves the extension package root when given a monorepo root
 * (e.g. `apps/extension`, `packages/extension`, `extension`, or `wxt`).
 */
export function resolveExtensionPackageRoot(rootDir = process.cwd()): string {
  const absRoot = resolve(rootDir);
  const hasRootExt = (dir: string) =>
    ["wxt.config.ts", "wxt.config.mts", "wxt.config.js", "wxt.config.mjs"].some((f) =>
      existsSync(join(dir, f)),
    ) ||
    existsSync(join(dir, "entrypoints")) ||
    existsSync(join(dir, "src", "entrypoints")) ||
    isPlasmoProject(dir) ||
    isCrxjsProject(dir) ||
    isExtensionJsProject(dir);

  if (hasRootExt(absRoot)) return absRoot;

  const directSubs = ["extension", "wxt", "ext"];
  for (const sub of directSubs) {
    const candidate = join(absRoot, sub);
    if (existsSync(candidate) && hasRootExt(candidate)) return candidate;
  }
  for (const parent of ["apps", "packages", "extensions"]) {
    const parentDir = join(absRoot, parent);
    if (!existsSync(parentDir)) continue;
    try {
      for (const entry of readdirSync(parentDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const candidate = join(parentDir, entry.name);
        if (hasRootExt(candidate)) return candidate;
      }
    } catch {}
  }
  return absRoot;
}

/**
 * Auto-detects whether `rootDir` is a WXT, Plasmo, or Extension.js project.
 * Returns `detected: null` when none or multiple frameworks match unambiguously.
 */
export function detectSourceFramework(rootDir = process.cwd()): FrameworkDetectionResult {
  const absRoot = resolveExtensionPackageRoot(rootDir);
  const pkg = readPkg(absRoot);
  const candidates: SourceFramework[] = [];

  const hasWxt =
    Boolean(pkg?.dependencies?.wxt || pkg?.devDependencies?.wxt) ||
    ["wxt.config.ts", "wxt.config.mts", "wxt.config.js", "wxt.config.mjs"].some((f) =>
      existsSync(join(absRoot, f)),
    ) ||
    existsSync(join(absRoot, "entrypoints")) ||
    existsSync(join(absRoot, "src", "entrypoints"));
  if (hasWxt) candidates.push("wxt");

  if (isPlasmoProject(absRoot)) candidates.push("plasmo");
  if (isCrxjsProject(absRoot)) candidates.push("crxjs");
  else if (isViteWebExtProject(absRoot)) candidates.push("vite-web-extension");
  else if (isBedframeProject(absRoot)) candidates.push("bedframe");
  else if (isExtensionJsProject(absRoot)) candidates.push("extension");

  return {
    detected: candidates.length === 1 ? candidates[0]! : null,
    candidates,
  };
}

function stripPrefixedManifestKeys(raw: Record<string, any>): Record<string, any> {
  const clean: Record<string, any> = {};
  for (const [k, v] of Object.entries(raw)) {
    const colon = k.indexOf(":");
    if (colon > 0) {
      const prefix = k.slice(0, colon).toLowerCase();
      const bare = k.slice(colon + 1);
      if (prefix === "chromium" || prefix === "chrome") {
        clean[bare] ??= v;
      }
      continue;
    }
    clean[k] = v;
  }
  return clean;
}

/**
 * Migrates an Extension.js / raw `manifest.json` project into `entrypoints/` + `extkit.config.ts`.
 */
export async function migrateExtensionJsProject(
  rootDir = process.cwd(),
  options: {
    dryRun?: boolean;
    mv2ToMv3?: boolean;
    manifestOverride?: Record<string, any>;
    baseRootOverride?: string;
  } = {},
): Promise<ExtensionJsMigrateResult> {
  const absRoot = resolve(rootDir);
  const dryRun = options.dryRun ?? false;
  const isExtensionJs = isExtensionJsProject(absRoot);
  const actions: ExtensionJsMigrationAction[] = [];
  const warnings: string[] = [];
  const rspackWarn = detectExtensionJsRspackWarning(absRoot);
  if (rspackWarn) warnings.push(rspackWarn);

  const manifestPath = existsSync(join(absRoot, "manifest.json"))
    ? join(absRoot, "manifest.json")
    : join(absRoot, "src", "manifest.json");
  const baseRoot = options.baseRootOverride ?? dirname(manifestPath);
  let rawManifest: Record<string, any> = {};
  if (options.manifestOverride) {
    rawManifest = options.manifestOverride;
  } else if (existsSync(manifestPath)) {
    try {
      rawManifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, any>;
    } catch {
      warnings.push("Failed to parse manifest.json; generating empty extkit.config.ts manifest.");
    }
  } else {
    warnings.push("No manifest.json found; scanning Extension.js conventions anyway.");
  }

  const stripped = stripPrefixedManifestKeys(rawManifest);
  const cleanManifest = options.mv2ToMv3 ? upgradeManifestMv2ToMv3(stripped) : stripped;
  const entryHandledKeys = new Set([
    "$schema",
    "manifest_version",
    "background",
    "action",
    "browser_action",
    "options_ui",
    "options_page",
    "side_panel",
    "sidebar_action",
    "chrome_url_overrides",
    "devtools_page",
    "content_scripts",
  ]);
  const configManifest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(cleanManifest)) {
    if (!entryHandledKeys.has(k)) configManifest[k] = v;
  }

  const configOut = join(absRoot, "extkit.config.ts");
  if (!existsSync(configOut)) {
    const hasLocalExtkit = existsSync(join(absRoot, "node_modules", "extkitjs"));
    const header = hasLocalExtkit
      ? `import { defineConfig } from "extkitjs";\n\n`
      : `const defineConfig = <T,>(c: T): T => c;\n\n`;
    const code = `${header}export default defineConfig({\n  manifest: ${JSON.stringify(configManifest, null, 2)},\n});\n`;
    actions.push({ kind: "create", to: configOut, description: "Generate extkit.config.ts from manifest.json" });
    if (!dryRun) await writeFile(configOut, code, "utf8");
  }

  const outEntryDir = join(absRoot, "entrypoints");
  if (!dryRun) await mkdir(outEntryDir, { recursive: true });

  const copyEntry = async (relSrc: string | undefined, destName: string, description: string) => {
    if (!relSrc) return;
    const src = existsSync(join(baseRoot, relSrc)) ? join(baseRoot, relSrc) : join(absRoot, relSrc);
    if (!existsSync(src)) return;
    const dest = join(outEntryDir, destName);
    if (existsSync(dest)) return;
    actions.push({ kind: "copy", from: src, to: dest, description });
    if (!dryRun) {
      await mkdir(dirname(dest), { recursive: true });
      const isHtml = /\.(html|htm)$/i.test(src);
      const isTextCode = isHtml || /\.(ts|tsx|js|jsx|mts|mjs|css)$/i.test(src);
      if (isTextCode) {
        const raw = await readFile(src, "utf8");
        const rewritten = isHtml || !src.endsWith(".css")
          ? rewriteRelativeRefs(raw, dirname(src), dirname(dest), isHtml)
          : raw;
        await writeFile(dest, rewritten, "utf8");
      } else {
        await copyFile(src, dest);
      }
    }
  };

  const bgPath = cleanManifest.background?.service_worker ?? cleanManifest.background?.scripts?.[0];
  if (typeof bgPath === "string") {
    const ext = bgPath.slice(bgPath.lastIndexOf("."));
    await copyEntry(bgPath, `background${ext}`, `Migrate background entrypoint -> entrypoints/background${ext}`);
  }

  const uiMappings: Array<[unknown, string]> = [
    [cleanManifest.action?.default_popup ?? cleanManifest.browser_action?.default_popup, "popup"],
    [cleanManifest.options_ui?.page ?? cleanManifest.options_page, "options"],
    [cleanManifest.side_panel?.default_path ?? cleanManifest.sidebar_action?.default_panel, "sidepanel"],
    [cleanManifest.chrome_url_overrides?.newtab, "newtab"],
    [cleanManifest.devtools_page, "devtools"],
  ];
  for (const [rawPath, kind] of uiMappings) {
    if (typeof rawPath !== "string") continue;
    const ext = rawPath.slice(rawPath.lastIndexOf("."));
    await copyEntry(rawPath, `${kind}${ext}`, `Migrate ${kind} entrypoint -> entrypoints/${kind}${ext}`);
  }

  if (Array.isArray(cleanManifest.content_scripts)) {
    let idx = 0;
    for (const cs of cleanManifest.content_scripts) {
      const jsFiles = Array.isArray(cs?.js) ? cs.js : [];
      const cssFiles = Array.isArray(cs?.css) ? cs.css : [];
      const copiedCssImports: string[] = [];

      for (const cssFile of cssFiles) {
        if (typeof cssFile !== "string") continue;
        const cssSrc = existsSync(join(baseRoot, cssFile)) ? join(baseRoot, cssFile) : join(absRoot, cssFile);
        if (!existsSync(cssSrc)) continue;
        const cssDestName = `${idx}-${basename(cssFile)}`;
        const cssDest = join(outEntryDir, cssDestName);
        if (!existsSync(cssDest)) {
          actions.push({
            kind: "copy",
            from: cssSrc,
            to: cssDest,
            description: `Copy content script CSS -> entrypoints/${cssDestName}`,
          });
          if (!dryRun) await copyFile(cssSrc, cssDest);
        }
        copiedCssImports.push(`import "./${cssDestName}";`);
      }

      const matches = Array.isArray(cs?.matches) ? cs.matches : ["<all_urls>"];
      const propLines = [`  matches: ${JSON.stringify(matches)},`];
      if (Array.isArray(cs?.exclude_matches) && cs.exclude_matches.length > 0) {
        propLines.push(`  excludeMatches: ${JSON.stringify(cs.exclude_matches)},`);
      }
      if (Array.isArray(cs?.include_globs) && cs.include_globs.length > 0) {
        propLines.push(`  includeGlobs: ${JSON.stringify(cs.include_globs)},`);
      }
      if (Array.isArray(cs?.exclude_globs) && cs.exclude_globs.length > 0) {
        propLines.push(`  excludeGlobs: ${JSON.stringify(cs.exclude_globs)},`);
      }
      if (cs?.run_at) propLines.push(`  runAt: ${JSON.stringify(cs.run_at)},`);
      if (typeof cs?.all_frames === "boolean") propLines.push(`  allFrames: ${JSON.stringify(cs.all_frames)},`);
      if (cs?.world) propLines.push(`  world: ${JSON.stringify(cs.world)},`);

      let attachedCss = false;
      for (const jsFile of jsFiles) {
        if (typeof jsFile !== "string") continue;
        const src = existsSync(join(baseRoot, jsFile)) ? join(baseRoot, jsFile) : join(absRoot, jsFile);
        if (!existsSync(src)) continue;
        const ext = jsFile.slice(jsFile.lastIndexOf("."));
        const stem = basename(jsFile, ext).replace(/\.content$/, "");
        const name = idx === 0 ? stem : `${stem}-${idx}`;
        idx++;
        const dest = join(outEntryDir, `${name}.content${ext}`);
        if (existsSync(dest)) continue;
        const rawCode = rewriteRelativeRefs(await readFile(src, "utf8"), dirname(src), dirname(dest), false);
        const cssHeader = !attachedCss && copiedCssImports.length > 0 ? `${copiedCssImports.join("\n")}\n` : "";
        attachedCss = true;
        let wrapped: string;
        if (/\bdefineContentScript\b/.test(rawCode)) {
          wrapped = `${cssHeader}${rawCode}`;
        } else {
          const hoistedImports: string[] = [];
          const bodyLines: string[] = [];
          let inMultiLineImport = false;
          for (const line of rawCode.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (inMultiLineImport) {
              hoistedImports.push(line);
              if (trimmed.includes("from ") || trimmed.endsWith(";")) {
                inMultiLineImport = false;
              }
            } else if (/^import\b/.test(trimmed)) {
              hoistedImports.push(line);
              if (!trimmed.includes("from ") && !/^import\s+["'`]/.test(trimmed) && !trimmed.endsWith(";")) {
                inMultiLineImport = true;
              }
            } else {
              bodyLines.push(line);
            }
          }
          const importsBlock =
            hoistedImports.length > 0 ? `${hoistedImports.join("\n")}\n` : "";
          let bodyText = bodyLines.join("\n");
          let defaultCallLine = "";
          const namedDefaultFn = bodyText.match(/^\s*export\s+default\s+(async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/m);
          if (namedDefaultFn) {
            bodyText = bodyText.replace(
              /^(\s*)export\s+default\s+(async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/m,
              "$1$2function $3(",
            );
            defaultCallLine = `\n    return ${namedDefaultFn[2]}();`;
          } else if (/^\s*export\s+default\s+(async\s+)?function\s*\(/m.test(bodyText)) {
            bodyText = bodyText.replace(
              /^(\s*)export\s+default\s+(async\s+)?function\s*\(/m,
              "$1const __extkitDefaultMain = $2function(",
            );
            defaultCallLine = `\n    return __extkitDefaultMain();`;
          } else if (/^\s*export\s+default\b/m.test(bodyText)) {
            bodyText = bodyText.replace(/^(\s*)export\s+default\s+/m, "$1const __extkitDefaultMain = ");
            defaultCallLine = `\n    return typeof __extkitDefaultMain === "function" ? __extkitDefaultMain() : __extkitDefaultMain;`;
          }
          bodyText = bodyText
            .replace(/^\s*export\s*\{\s*\}\s*;?\s*$/gm, "")
            .replace(/^(\s*)export\s+(?=(?:async\s+)?(?:function|const|let|var|class)\b)/gm, "$1");
          const bodyIndented = bodyText.split(/\r?\n/).map((l) => `    ${l}`).join("\n");
          const isAsyncMain = /\bawait\b/.test(bodyText);
          const mainSig = isAsyncMain ? "async main()" : "main()";
          wrapped = `import { defineContentScript } from "extkitjs/client";\n${cssHeader}${importsBlock}\nexport default defineContentScript({\n${propLines.join("\n")}\n  ${mainSig} {\n${bodyIndented}${defaultCallLine}\n  },\n});\n`;
        }
        actions.push({
          kind: "transform",
          from: src,
          to: dest,
          description: `Migrate content script -> entrypoints/${name}.content${ext}`,
        });
        if (!dryRun) await writeFile(dest, wrapped, "utf8");
      }
    }
  }

  return {
    rootDir: absRoot,
    dryRun,
    isExtensionJs,
    actions,
    warnings,
  };
}

async function evaluateCrxjsManifestConfig(
  configPath: string,
): Promise<Record<string, any> | undefined> {
  const tmpOut = join(dirname(configPath), ".extkit-crxjs-eval");
  try {
    const res = await Bun.build({
      entrypoints: [configPath],
      outdir: tmpOut,
      target: "bun",
      format: "esm",
      plugins: [
        {
          name: "extkit-crxjs-shim",
          setup(builder) {
            builder.onResolve({ filter: /^@crxjs\/vite-plugin$/ }, () => ({
              path: "@crxjs/vite-plugin",
              namespace: "crxjs-shim",
            }));
            builder.onLoad({ filter: /.*/, namespace: "crxjs-shim" }, () => ({
              contents: `export const defineManifest = (v) => typeof v === "function" ? v({ mode: "production", command: "build" }) : v;
export const crx = () => ({ name: "crx" });
`,
              loader: "js",
            }));
          },
        },
      ],
    });
    if (!res.success || !res.outputs[0]) return undefined;
    const mod = (await import(`${res.outputs[0].path}?t=${Date.now()}`)) as {
      default?: unknown;
    };
    const val = typeof mod.default === "function"
      ? await mod.default({ mode: "production", command: "build" })
      : mod.default;
    return val && typeof val === "object" ? (val as Record<string, any>) : undefined;
  } catch {
    return undefined;
  } finally {
    await rm(tmpOut, { recursive: true, force: true }).catch(() => {});
  }
}

async function rewriteToolScripts(
  absRoot: string,
  dryRun: boolean,
  tool: "vite" | "bedframe",
  actions: ExtensionJsMigrationAction[],
): Promise<void> {
  const pkgPath = join(absRoot, "package.json");
  if (!existsSync(pkgPath)) return;
  try {
    const pkg = JSON.parse(await readFile(pkgPath, "utf8")) as { scripts?: Record<string, string> };
    if (!pkg.scripts) return;
    let changed = false;
    const nextScripts: Record<string, string> = {};
    for (const [k, cmd] of Object.entries(pkg.scripts)) {
      let next = cmd;
      if (tool === "vite") {
        if (/\bvite\s+build\b/.test(next)) next = next.replace(/\bvite\s+build\b/g, "extkit build");
        if (/\bvite\s+dev\b/.test(next)) next = next.replace(/\bvite\s+dev\b/g, "extkit dev");
        if (/^\s*(?:bunx\s+|npx\s+)?vite(?:\s+--.*)?\s*$/.test(next)) {
          next = next.replace(/\bvite\b/, "extkit dev");
        }
      } else {
        next = next
          .replace(/\bbedframe\s+build\b/g, "extkit build")
          .replace(/\bbedframe\s+dev\b/g, "extkit dev")
          .replace(/\bbedframe\s+zip\b/g, "extkit pack");
      }
      if (next !== cmd) changed = true;
      nextScripts[k] = next;
    }
    if (changed) {
      actions.push({
        kind: "transform",
        from: pkgPath,
        to: pkgPath,
        description: `Update package.json scripts from ${tool} to extkit`,
      });
      if (!dryRun) {
        pkg.scripts = nextScripts;
        await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + "\n", "utf8");
      }
    }
  } catch {}
}

/**
 * Migrates a `@crxjs/vite-plugin` project (`manifest.json` or `manifest.config.ts`)
 * into `entrypoints/` + `extkit.config.ts` and updates `vite` scripts in `package.json`.
 */
export async function migrateCrxjsProject(
  rootDir = process.cwd(),
  options: { dryRun?: boolean; mv2ToMv3?: boolean } = {},
): Promise<ExtensionJsMigrateResult> {
  const absRoot = resolve(rootDir);
  const dryRun = options.dryRun ?? false;
  let manifestOverride: Record<string, any> | undefined;
  let baseRootOverride: string | undefined;
  const extraActions: ExtensionJsMigrationAction[] = [];

  if (!existsSync(join(absRoot, "manifest.json")) && !existsSync(join(absRoot, "src", "manifest.json"))) {
    const configCandidates = [
      join(absRoot, "manifest.config.ts"),
      join(absRoot, "manifest.config.mts"),
      join(absRoot, "manifest.config.js"),
      join(absRoot, "manifest.config.mjs"),
      join(absRoot, "src", "manifest.config.ts"),
      join(absRoot, "src", "manifest.config.js"),
    ];
    const found = configCandidates.find((p) => existsSync(p));
    if (found) {
      manifestOverride = await evaluateCrxjsManifestConfig(found);
      baseRootOverride = dirname(found);
      if (manifestOverride) {
        extraActions.push({
          kind: "transform",
          from: found,
          to: join(absRoot, "extkit.config.ts"),
          description: `Evaluate CRXJS manifest from ${relative(absRoot, found).replaceAll("\\", "/")}`,
        });
      }
    }
  }

  await rewriteToolScripts(absRoot, dryRun, "vite", extraActions);

  const res = await migrateExtensionJsProject(absRoot, {
    ...options,
    manifestOverride,
    baseRootOverride,
  });
  return {
    ...res,
    actions: [...extraActions, ...res.actions],
  };
}

/**
 * Migrates a `vite-plugin-web-extension` project into `entrypoints/` + `extkit.config.ts`.
 */
export async function migrateViteWebExtProject(
  rootDir = process.cwd(),
  options: { dryRun?: boolean; mv2ToMv3?: boolean } = {},
): Promise<ExtensionJsMigrateResult> {
  const absRoot = resolve(rootDir);
  const dryRun = options.dryRun ?? false;
  const extraActions: ExtensionJsMigrationAction[] = [];
  await rewriteToolScripts(absRoot, dryRun, "vite", extraActions);
  const res = await migrateExtensionJsProject(absRoot, options);
  return {
    ...res,
    actions: [...extraActions, ...res.actions],
  };
}

async function evaluateBedframeConfig(
  configPath: string,
): Promise<Record<string, any> | undefined> {
  const tmpOut = join(dirname(configPath), ".extkit-bedframe-eval");
  try {
    const res = await Bun.build({
      entrypoints: [configPath],
      outdir: tmpOut,
      target: "bun",
      format: "esm",
      plugins: [
        {
          name: "extkit-bedframe-shim",
          setup(builder) {
            builder.onResolve({ filter: /^@bedframe\/core$/ }, () => ({
              path: "@bedframe/core",
              namespace: "bedframe-shim",
            }));
            builder.onLoad({ filter: /.*/, namespace: "bedframe-shim" }, () => ({
              contents: `export const createBedframe = (cfg) => cfg;
export const createManifest = (m) => m;
export const getManifest = (m) => m;
`,
              loader: "js",
            }));
          },
        },
      ],
    });
    if (!res.success || !res.outputs[0]) return undefined;
    const mod = (await import(`${res.outputs[0].path}?t=${Date.now()}`)) as {
      default?: { browser?: Array<Record<string, any>>; manifest?: Record<string, any> };
    };
    const cfg = mod.default;
    if (!cfg || typeof cfg !== "object") return undefined;
    if (Array.isArray(cfg.browser) && cfg.browser[0] && typeof cfg.browser[0] === "object") {
      return cfg.browser[0];
    }
    if (cfg.manifest && typeof cfg.manifest === "object") {
      return cfg.manifest;
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    await rm(tmpOut, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Migrates a Bedframe (`@bedframe/core` / `bedframe.config.ts`) project into
 * `entrypoints/` + `extkit.config.ts` and updates `bedframe` scripts in `package.json`.
 */
export async function migrateBedframeProject(
  rootDir = process.cwd(),
  options: { dryRun?: boolean; mv2ToMv3?: boolean } = {},
): Promise<ExtensionJsMigrateResult> {
  const absRoot = resolve(rootDir);
  const dryRun = options.dryRun ?? false;
  const extraActions: ExtensionJsMigrationAction[] = [];

  const configCandidates = [
    join(absRoot, "src", "_config", "bedframe.config.ts"),
    join(absRoot, "src", "_config", "bedframe.config.js"),
    join(absRoot, "bedframe.config.ts"),
    join(absRoot, "bedframe.config.js"),
  ];
  const found = configCandidates.find((p) => existsSync(p));
  let manifestOverride: Record<string, any> | undefined;
  if (found) {
    manifestOverride = await evaluateBedframeConfig(found);
    if (manifestOverride) {
      extraActions.push({
        kind: "transform",
        from: found,
        to: join(absRoot, "extkit.config.ts"),
        description: `Evaluate Bedframe manifest from ${relative(absRoot, found).replaceAll("\\", "/")}`,
      });
    }
  }

  await rewriteToolScripts(absRoot, dryRun, "bedframe", extraActions);

  const res = await migrateExtensionJsProject(absRoot, {
    ...options,
    manifestOverride,
    baseRootOverride: absRoot,
  });
  return {
    ...res,
    actions: [...extraActions, ...res.actions],
  };
}
