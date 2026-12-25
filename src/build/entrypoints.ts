import { existsSync } from "node:fs";
import { scanSorted } from "../util/sorted-fs";
import { basename, dirname, join, relative } from "node:path";
import { discoverPlasmoEntrypoints, isPlasmoProject } from "../compat/plasmo";
import type { DiscoveredEntrypoint, EntrypointKind } from "../types";

const ENTRYPOINT_SCAN_GLOB = new Bun.Glob("**/*.{ts,tsx,js,jsx,mts,mjs,html,vue,svelte}");

function isEntrypointPath(relPath: string): boolean {
  const norm = relPath.replaceAll("\\", "/");
  if (/^background(?:\/index)?\.(ts|js|mts|mjs)$/.test(norm)) return true;
  if (/^content(?:\/index)?\.(ts|tsx|js|jsx)$/.test(norm)) return true;
  if (/(?:^|\/)[^/]+\.content(?:\.(ts|tsx|js|jsx)|\/index\.(ts|tsx|js|jsx))$/.test(norm)) return true;
  if (/(?:^|\/)[^/]+\.unlisted\.(ts|tsx|js|jsx|mts|mjs)$/.test(norm)) return true;
  if (/^entrypoint\.(ts|tsx|js|jsx|mts|mjs)$/.test(norm)) return true;
  if (/(?:^|\/)[^/]+\.dnr\.(ts|js|mts|mjs)$/.test(norm)) return true;
  if (/^(popup|options|sidepanel|newtab|devtools|sandbox|offscreen)(?:\/index)?\.(html|tsx|jsx|ts|js|vue|svelte)$/.test(norm)) {
    return true;
  }
  if (/^[^/]+\.html$/.test(norm) || /(?:^|\/)index\.html$/.test(norm)) return true;
  return false;
}

const UI_ENTRY_KINDS = new Set<EntrypointKind>([
  "popup",
  "options",
  "sidepanel",
  "newtab",
  "devtools",
  "sandbox",
  "offscreen",
]);

function classifyEntrypoint(relPath: string): { kind: EntrypointKind; name: string } {
  const normalized = relPath.replaceAll("\\", "/");
  const file = basename(normalized);

  if (
    /^background\/index\.(ts|tsx|js|jsx|mts|mjs)$/.test(normalized) ||
    /^background\.(ts|tsx|js|jsx|mts|mjs)$/.test(file)
  ) {
    return { kind: "background", name: "background" };
  }
  const uiMatch = normalized.match(
    /^(popup|options|sidepanel|newtab|devtools|sandbox|offscreen)(?:\/index)?\.(html|tsx|jsx|ts|js|vue|svelte)$/,
  );
  if (uiMatch) {
    const kind = uiMatch[1] as EntrypointKind;
    return { kind, name: kind };
  }
  if (file.includes(".dnr.")) {
    return { kind: "dnr", name: file.replace(/\.dnr\..*$/, "") };
  }
  if (file.includes(".unlisted.")) {
    return { kind: "unlisted", name: file.replace(/\.unlisted\..*$/, "") };
  }
  if (
    file.includes(".content.") ||
    normalized.includes(".content/") ||
    normalized.startsWith("content/") ||
    /^content\.(ts|tsx|js|jsx)$/.test(file)
  ) {
    const dir = basename(dirname(normalized));
    if (dir.endsWith(".content")) {
      return { kind: "content", name: dir.replace(/\.content$/, "") };
    }
    // `my.site.content.ts` is "my.site"; only a name with no `.content.` part loses its extension (`content.ts` is "content").
    const stem = file.includes(".content.") ? file.replace(/\.content\..*$/, "") : file.replace(/\..*$/, "");
    // `index.content.ts` straight in entrypoints/ has no folder to borrow a name from (dirname is "."), so it keeps "index".
    const name = stem === "index" && dir !== "." ? dir : stem;
    return { kind: "content", name: name || "content" };
  }

  const dir = basename(dirname(normalized));
  const stem = file === "index.html" ? dir : file.replace(/\.[^.]+$/, "");
  return { kind: "unlisted", name: stem || "unlisted" };
}

type ContentMeta = Pick<
  DiscoveredEntrypoint,
  | "matches"
  | "excludeMatches"
  | "includeGlobs"
  | "matchAboutBlank"
  | "matchOriginAsFallback"
  | "runAt"
  | "allFrames"
  | "world"
  | "registration"
  | "cssInjectionMode"
  | "format"
>;

/** The ESTree fields read from oxc's output; anything else is reachable only as `unknown` through the index signature. */
interface AstNode {
  type?: string;
  name?: string | undefined;
  value?: unknown;
  computed?: boolean;
  key?: AstNode;
  elements?: Array<AstNode | null>;
  properties?: AstNode[] | undefined;
  callee?: AstNode;
  arguments?: AstNode[];
  declaration?: AstNode;
  [key: string]: unknown;
}

function extractObjectProperties(
  obj: AstNode,
  meta: ContentMeta,
  filePath: string,
): void {
  if (!Array.isArray(obj.properties)) return;
  let hasSpread = false;
  for (const prop of obj.properties) {
    if (prop?.type === "SpreadElement") {
      hasSpread = true;
      continue;
    }
    if (prop?.type !== "Property" || prop.computed) continue;
    const key = prop.key?.name ?? prop.key?.value;
    const val = prop.value as AstNode | undefined;
    if (!key || !val) continue;

    if (key === "matches") {
      if (val.type !== "ArrayExpression") {
        throw new Error(
          `Content script "${filePath}" uses a non-literal \`matches\` expression; specify literal URL patterns instead of falling back to <all_urls>. Write the array inline, for example matches: ["https://example.com/*"]: the manifest is read from your source without running it, so a constant cannot be used.`,
        );
      }
      const elements = (val.elements ?? []) as AstNode[];
      const hasNonLiteral = elements.some(
        (el) => el?.type !== "Literal" || typeof el.value !== "string",
      );
      if (hasNonLiteral || elements.length === 0) {
        throw new Error(
          `Content script "${filePath}" must specify non-empty literal string patterns in \`matches\`, such as matches: ["https://example.com/*"]. Constants and spreads are not read, because the manifest is built without running your code.`,
        );
      }
      meta.matches = elements.map((el) => el.value as string);
    } else if (key === "excludeMatches" && val.type === "ArrayExpression") {
      meta.excludeMatches = ((val.elements ?? []) as AstNode[])
        .filter((el) => el?.type === "Literal" && typeof el.value === "string")
        .map((el) => el.value as string);
    } else if (key === "includeGlobs" && val.type === "ArrayExpression") {
      meta.includeGlobs = ((val.elements ?? []) as AstNode[])
        .filter((el) => el?.type === "Literal" && typeof el.value === "string")
        .map((el) => el.value as string);
    } else if (key === "matchAboutBlank" && val.type === "Literal" && typeof val.value === "boolean") {
      meta.matchAboutBlank = val.value;
    } else if (
      key === "matchOriginAsFallback" &&
      val.type === "Literal" &&
      typeof val.value === "boolean"
    ) {
      meta.matchOriginAsFallback = val.value;
    } else if (key === "runAt" && val.type === "Literal" && typeof val.value === "string") {
      meta.runAt = val.value as ContentMeta["runAt"];
    } else if (key === "allFrames" && val.type === "Literal" && typeof val.value === "boolean") {
      meta.allFrames = val.value;
    } else if (key === "world" && val.type === "Literal" && typeof val.value === "string") {
      meta.world = val.value as ContentMeta["world"];
    } else if (key === "registration" && val.type === "Literal" && typeof val.value === "string") {
      meta.registration = val.value as ContentMeta["registration"];
    } else if (
      key === "cssInjectionMode" &&
      val.type === "Literal" &&
      typeof val.value === "string"
    ) {
      meta.cssInjectionMode = val.value as ContentMeta["cssInjectionMode"];
    } else if (key === "format" && val.type === "Literal" && typeof val.value === "string") {
      meta.format = val.value as ContentMeta["format"];
    }
  }
  if (hasSpread && !meta.matches) {
    throw new Error(
      `Content script "${filePath}" uses object spread without literal \`matches\`; specify literal URL patterns instead of falling back to <all_urls>.`,
    );
  }
}

function walkAstForContentMeta(node: unknown, meta: ContentMeta, filePath: string): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) walkAstForContentMeta(item, meta, filePath);
    return;
  }

  const record = node as AstNode;
  if (
    record.type === "CallExpression" &&
    record.callee?.type === "Identifier" &&
    record.callee.name === "defineContentScript" &&
    record.arguments?.[0]?.type === "ObjectExpression"
  ) {
    extractObjectProperties(record.arguments[0], meta, filePath);
    return;
  }

  if (record.type === "ExportDefaultDeclaration" && record.declaration?.type === "ObjectExpression") {
    extractObjectProperties(record.declaration, meta, filePath);
  }

  for (const val of Object.values(record)) {
    if (val && typeof val === "object") walkAstForContentMeta(val, meta, filePath);
  }
}

function extractContentScriptMetaRegex(text: string): ContentMeta {
  const meta: ContentMeta = {};
  const matchesBlock = text.match(/matches\s*:\s*\[([^\]]*)\]/s);
  if (matchesBlock?.[1]) {
    const items = [...matchesBlock[1].matchAll(/["'`]([^"'`]+)["'`]/g)].flatMap((m) => (m[1] ? [m[1]] : []));
    if (items.length > 0) meta.matches = items;
  }
  const runAtMatch = text.match(/runAt\s*:\s*["'`](document_start|document_end|document_idle)["'`]/);
  if (runAtMatch?.[1]) meta.runAt = runAtMatch[1] as ContentMeta["runAt"];
  const allFramesMatch = text.match(/allFrames\s*:\s*(true|false)/);
  if (allFramesMatch?.[1]) meta.allFrames = allFramesMatch[1] === "true";
  const worldMatch = text.match(/world\s*:\s*["'`](ISOLATED|MAIN)["'`]/);
  if (worldMatch?.[1]) meta.world = worldMatch[1] as ContentMeta["world"];
  const regMatch = text.match(/registration\s*:\s*["'`](manifest|runtime)["'`]/);
  if (regMatch?.[1]) meta.registration = regMatch[1] as ContentMeta["registration"];
  const cssModeMatch = text.match(/cssInjectionMode\s*:\s*["'`](manifest|ui|manual)["'`]/);
  if (cssModeMatch?.[1]) meta.cssInjectionMode = cssModeMatch[1] as ContentMeta["cssInjectionMode"];
  const formatMatch = text.match(/format\s*:\s*["'`](iife|esm)["'`]/);
  if (formatMatch?.[1]) meta.format = formatMatch[1] as ContentMeta["format"];
  return meta;
}

/**
 * Extracts `defineContentScript({ ... })` metadata using `oxc-parser` AST,
 * with a zero-dependency fallback when running inside a compiled binary without `.node` bindings.
 */
async function extractContentScriptMeta(filePath: string): Promise<ContentMeta> {
  const text = await Bun.file(filePath).text();
  try {
    const { parseSync } = await import("oxc-parser");
    const meta: ContentMeta = {};
    const parsed = parseSync(filePath, text);
    walkAstForContentMeta(parsed.program, meta, filePath);
    return meta;
  } catch (err) {
    if (err instanceof Error && err.message.includes("matches")) throw err;
    return extractContentScriptMetaRegex(text);
  }
}

export async function discoverEntrypoints(entrypointsDir: string): Promise<DiscoveredEntrypoint[]> {
  if (!existsSync(entrypointsDir)) {
    const parent = dirname(entrypointsDir);
    const plasmoRoot = isPlasmoProject(parent) ? parent : isPlasmoProject(dirname(parent)) ? dirname(parent) : undefined;
    if (plasmoRoot) return discoverPlasmoEntrypoints(plasmoRoot);
    throw new Error(
      `No extension found here: there is no entrypoints folder at ${entrypointsDir}. Run \`extkit init\` to start a project, or pass the folder of an existing one (\`extkit build <dir>\`).`,
    );
  }
  const seen = new Set<string>();
  const outputOwners = new Map<string, string>();
  const discovered: DiscoveredEntrypoint[] = [];

  for (const relPath of await scanSorted(ENTRYPOINT_SCAN_GLOB, { cwd: entrypointsDir })) {
    if (!isEntrypointPath(relPath)) continue;
    const inputPath = join(entrypointsDir, relPath);
    if (seen.has(inputPath)) continue;
    seen.add(inputPath);

    const { kind, name } = classifyEntrypoint(relative(entrypointsDir, inputPath));
    const isHtml = inputPath.endsWith(".html");

    const outputKey =
      kind === "background"
        ? `${kind}:${name}`
        : !isHtml && (kind === "content" || kind === "unlisted" || kind === "dnr")
          ? `${kind}:${name}`
          : `${kind}:${name}:${isHtml ? "html" : "script"}`;
    // Compared without case: `Popup.html` and `popup.html` are one file on macOS and Windows.
    const ownerKey = outputKey.toLowerCase();
    const prev = outputOwners.get(ownerKey);
    if (prev) {
      throw new Error(
        `Entrypoint output collision for "${outputKey}": "${prev}" and "${inputPath}" would overwrite each other${prev.toLowerCase() === inputPath.toLowerCase() ? "" : " (names that differ only by letter case count as the same)"}.`,
      );
    }
    outputOwners.set(ownerKey, inputPath);

    const entry: DiscoveredEntrypoint = { kind, name, inputPath, isHtml };
    if (kind === "content") {
      Object.assign(entry, await extractContentScriptMeta(inputPath));
    }
    discovered.push(entry);
  }

  // If an explicit .html entrypoint exists for a UI kind (e.g. popup.html + popup.tsx),
  // keep the .html entrypoint and drop the sibling script/component entry.
  const htmlKinds = new Set(
    discovered.filter((e) => e.isHtml && UI_ENTRY_KINDS.has(e.kind)).map((e) => e.kind),
  );
  const filtered = discovered.filter(
    (e) => e.isHtml || !UI_ENTRY_KINDS.has(e.kind) || !htmlKinds.has(e.kind),
  );

  return filtered.sort((a, b) => a.name.localeCompare(b.name));
}
