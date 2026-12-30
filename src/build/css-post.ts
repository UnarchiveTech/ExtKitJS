// CSS post-processing helpers for build output. Split out of build.ts.
import { mkdir } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
export const BUN_RTL_LANG_LIST =
  ":lang(ae),:lang(ar),:lang(arc),:lang(bcc),:lang(bqi),:lang(ckb),:lang(dv),:lang(fa),:lang(glk),:lang(he),:lang(ku),:lang(mzn),:lang(nqo),:lang(pnb),:lang(ps),:lang(sd),:lang(ug),:lang(ur),:lang(yi)";

/**
 * Collapses Bun's legacy `:dir(rtl)`/`:dir(ltr)` lowering (`:-webkit-any(:lang(...))` + `:is(:lang(...))`)
 * back to native `:dir(rtl)`/`:dir(ltr)` for modern MV3 extension browsers (Chrome 120+, Firefox 49+).
 */
export function compactDirCssSelectors(css: string): string {
  if (!css.includes(":lang(ae)")) return css;
  const escaped = BUN_RTL_LANG_LIST.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return css
    .replace(
      new RegExp(
        `([^,{};]+):not\\(:-webkit-any\\(${escaped}\\)\\)(\\{[^}]*\\})\\1:not\\(:is\\(${escaped}\\)\\)\\2`,
        "g",
      ),
      "$1:dir(ltr)$2",
    )
    .replace(
      new RegExp(
        `([^,{};]+):-webkit-any\\(${escaped}\\)(\\{[^}]*\\})\\1:is\\(${escaped}\\)\\2`,
        "g",
      ),
      "$1:dir(rtl)$2",
    )
    .replace(new RegExp(`:not\\(:(?:is|-webkit-any|-moz-any)\\(${escaped}\\)\\)`, "g"), ":dir(ltr)")
    .replace(new RegExp(`:(?:is|-webkit-any|-moz-any)\\(${escaped}\\)`, "g"), ":dir(rtl)");
}

export function splitTopLevelCssRules(css: string): string[] {
  const rules: string[] = [];
  let depth = 0;
  let start = 0;
  let inQuote: string | null = null;
  let inComment = false;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i]!;
    const next = css[i + 1];
    if (inComment) {
      if (ch === "*" && next === "/") {
        inComment = false;
        i++;
      }
      continue;
    }
    if (inQuote) {
      if (ch === "\\") {
        i++;
      } else if (ch === inQuote) {
        inQuote = null;
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      inComment = true;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      continue;
    }
    if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth = Math.max(0, depth - 1);
      if (depth === 0) {
        const chunk = css.slice(start, i + 1).trim();
        if (chunk) rules.push(chunk);
        start = i + 1;
      }
    } else if (ch === ";" && depth === 0) {
      const chunk = css.slice(start, i + 1).trim();
      if (chunk) rules.push(chunk);
      start = i + 1;
    }
  }
  const tail = css.slice(start).trim();
  if (tail) rules.push(tail);
  return rules;
}

/**
 * Extracts identical CSS rules duplicated across >=2 split UI chunk stylesheets into
 * a single `chunks/shared-styles.css` imported by those chunks.
 */
export async function deduplicateSharedCssChunks(
  cssPaths: string[],
  outDir: string,
): Promise<string | undefined> {
  const chunkCss = cssPaths.filter((p) => {
    const rel = relative(outDir, p).replaceAll("\\", "/");
    return rel.startsWith("chunks/") && !rel.endsWith("/shared-styles.css");
  });
  if (chunkCss.length < 2) return undefined;

  const parsed = new Map<string, string[]>();
  const ruleFileCount = new Map<string, number>();
  for (const p of chunkCss) {
    const rules = splitTopLevelCssRules(await Bun.file(p).text());
    parsed.set(p, rules);
    const seenInFile = new Set<string>();
    for (const r of rules) {
      if (r.startsWith("@import") || r.startsWith("@charset") || r.length < 48) continue;
      if (!seenInFile.has(r)) {
        seenInFile.add(r);
        ruleFileCount.set(r, (ruleFileCount.get(r) ?? 0) + 1);
      }
    }
  }

  const sharedSet = new Set<string>();
  const sharedOrdered: string[] = [];
  let savedBytes = 0;
  for (const rules of parsed.values()) {
    for (const r of rules) {
      if ((ruleFileCount.get(r) ?? 0) >= 2 && !sharedSet.has(r)) {
        sharedSet.add(r);
        sharedOrdered.push(r);
        savedBytes += r.length * ((ruleFileCount.get(r) ?? 2) - 1);
      }
    }
  }
  if (sharedOrdered.length === 0 || savedBytes < 256) return undefined;

  const sharedPath = join(outDir, "chunks", "shared-styles.css");
  await mkdir(dirname(sharedPath), { recursive: true });
  await Bun.write(sharedPath, sharedOrdered.join("\n") + "\n");

  for (const [p, rules] of parsed.entries()) {
    if (!rules.some((r) => sharedSet.has(r))) continue;
    const remaining = rules.filter((r) => !sharedSet.has(r));
    await Bun.write(p, `@import "./shared-styles.css";\n${remaining.join("\n")}\n`);
  }
  return sharedPath;
}
