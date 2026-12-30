// Picks the smallest reload that is still correct after a dev rebuild, from what the build actually rebuilt.
// File names alone cannot tell it: a shared module is imported by one page, or by the background, or by both.
// The build's pass cache knows, because a pass is rebuilt only when one of the files it imported changed.
import { classifyDevChange, type DevModeChange } from "./index";

export interface DevReloadPlan extends DevModeChange {
  /** Content script entry names to refresh, when `kind` is `content-script-reload`. */
  contentNames?: string[];
  /** One line saying why this reload was chosen, shown in the dev output. */
  reason: string;
}

export interface DevReloadInput {
  /** Files that changed, relative to the project (empty on the first build). */
  changed: string[];
  /** Passes that rebuilt (`background`, `html`, `content:<name>`, `content-batch(n)`), not the ones restored from cache. */
  ranPasses: string[];
  /** Passes known to import a changed file. A pass that rebuilt without being in this list rebuilt for no known reason. */
  affectedPasses: string[];
  /** `manifest.json` differs from the one built before this change. */
  manifestChanged: boolean;
  /** Names of the content entries that are batched into one pass, so a batch run can be mapped back to them. */
  batchedContent?: string[];
}

const CONTENT = /^content:(.+)$/;
const BATCH = /^content-batch\(/;

/**
 * - the manifest changed, or the background rebuilt: reload the extension (the browser only re-reads those on reload)
 * - only content scripts rebuilt: refresh just those scripts in open tabs
 * - only the pages (popup, options, side panel) rebuilt: reload the pages and leave the extension and its tabs running
 * - anything else, or a mix, or nothing rebuilt: the file-name rule, which reloads more rather than less
 */
export function planDevReload(input: DevReloadInput): DevReloadPlan {
  const { changed, ranPasses, manifestChanged } = input;
  const fallback = (reason: string): DevReloadPlan => ({
    ...classifyDevChange(changed.length === 1 ? changed[0] : undefined),
    ...(changed.length > 1 ? { kind: "extension-reload" as const, target: "all" } : {}),
    reason,
  });

  if (changed.length === 0) return { kind: "extension-reload", reason: "first build" };
  if (manifestChanged) return { kind: "extension-reload", target: "manifest", reason: "the manifest changed, which the browser reads only on reload" };
  // Without an earlier build to compare with, a pass that ran may only have run because nothing was cached for it.
  if (ranPasses.some((p) => !input.affectedPasses.includes(p))) return fallback("no earlier build of every pass to compare with yet");
  if (ranPasses.includes("background")) {
    return { kind: "extension-reload", target: "background", reason: "the background rebuilt" };
  }

  const contentNames = ranPasses.flatMap((p) => CONTENT.exec(p)?.[1] ?? []);
  const batched = ranPasses.some((p) => BATCH.test(p));
  const html = ranPasses.includes("html");
  const known = ranPasses.every((p) => p === "html" || CONTENT.test(p) || BATCH.test(p));

  if (!known) return fallback("a pass this planner does not know rebuilt");
  if (html && (contentNames.length > 0 || batched)) return fallback("pages and content scripts rebuilt together");
  if (html) {
    // A stylesheet-only edit to one page is swapped in place by the file-name rule; anything else reloads the pages.
    const byName = classifyDevChange(changed.length === 1 ? changed[0] : undefined);
    if (changed.length === 1 && byName.kind === "css-swap") return { ...byName, reason: "a stylesheet changed" };
    return { kind: "html-reload", target: "pages", reason: "only extension pages rebuilt; background and content scripts are untouched" };
  }
  if (contentNames.length > 0 || batched) {
    return {
      kind: "content-script-reload",
      target: "content",
      contentNames: batched ? [...contentNames, ...(input.batchedContent ?? [])] : contentNames,
      reason: "only content scripts rebuilt",
    };
  }
  return fallback("no pass rebuilt");
}
