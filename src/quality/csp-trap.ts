// Real-browser CSP & runtime trap helper for `extkit smoke` / `rehearse`.
// Captures DOM `securitypolicyviolation` events from the first script byte as well as
// service-worker / console CSP errors reported over CDP.
import type { WebDriverBiDiClient } from "../browsers/bidi";

export interface CspViolation {
  /** Which extension surface reported the violation (e.g. `popup`, `options`, `sidepanel`, `background`, `content:<url>`). */
  context: string;
  violatedDirective: string;
  blockedURI: string;
  effectiveDirective?: string | undefined;
  sourceFile?: string | undefined;
  lineNumber?: number | undefined;
  columnNumber?: number | undefined;
  message?: string | undefined;
}

/**
 * Injected via `Page.addScriptToEvaluateOnNewDocument` so violations triggered during
 * initial script parse/execution are captured before any extension code runs.
 */
export const CSP_TRAP_INIT_SCRIPT = `(() => {
  const key = "__extkitCspViolations";
  if (!Array.isArray(globalThis[key])) globalThis[key] = [];
  if (typeof document !== "undefined" && !globalThis.__extkitCspInstalled) {
    globalThis.__extkitCspInstalled = true;
    document.addEventListener("securitypolicyviolation", (e) => {
      globalThis[key].push({
        violatedDirective: e.violatedDirective || e.effectiveDirective || "unknown",
        effectiveDirective: e.effectiveDirective || undefined,
        blockedURI: e.blockedURI || "inline",
        sourceFile: e.sourceFile || undefined,
        lineNumber: typeof e.lineNumber === "number" ? e.lineNumber : undefined,
        columnNumber: typeof e.columnNumber === "number" ? e.columnNumber : undefined,
      });
    }, true);
  }
})();`;

const CSP_TEXT_RE = /Content Security Policy|Refused to (?:load|execute|evaluate|connect|apply|frame)/i;
const DIRECTIVE_RE = /violates the following Content Security Policy directive:\s*"([^"]+)"/i;
const BLOCKED_URI_RE = /Refused to (?:load|execute|connect to|apply|frame)[^"']*["']([^"']+)["']/i;

/**
 * Extracts a structured `CspViolation` from a CDP console/log/exception message string.
 * Returns `undefined` for non-CSP messages.
 */
export function parseCspViolationFromText(
  text: string,
  context: string,
  source?: { url?: string | undefined; lineNumber?: number | undefined; columnNumber?: number | undefined },
): CspViolation | undefined {
  if (!CSP_TEXT_RE.test(text)) return undefined;
  const dirMatch = DIRECTIVE_RE.exec(text);
  const uriMatch = BLOCKED_URI_RE.exec(text);
  return {
    context,
    violatedDirective: dirMatch?.[1] ?? "content-security-policy",
    blockedURI: uriMatch?.[1] ?? "unknown",
    ...(source?.url ? { sourceFile: source.url } : {}),
    ...(typeof source?.lineNumber === "number" ? { lineNumber: source.lineNumber } : {}),
    ...(typeof source?.columnNumber === "number" ? { columnNumber: source.columnNumber } : {}),
    message: text.slice(0, 300),
  };
}

/** Formats a single CSP violation into a crisp one-line error message. */
export function formatCspViolation(v: CspViolation): string {
  const loc = v.sourceFile
    ? ` at ${v.sourceFile}${v.lineNumber !== undefined ? `:${v.lineNumber}${v.columnNumber !== undefined ? `:${v.columnNumber}` : ""}` : ""}`
    : "";
  return `CSP(${v.context}): violated "${v.violatedDirective}" (blocked: ${v.blockedURI})${loc}`;
}

/**
 * Attaches the DOM `securitypolicyviolation` listener and CDP log/exception listeners to a page target socket.
 * Returns a `collect()` function that returns all unique violations seen on that target.
 */
export async function attachCspTrap(
  client: WebDriverBiDiClient,
  context: string,
): Promise<{ collect: () => Promise<CspViolation[]> }> {
  const captured: CspViolation[] = [];

  client.onEvent("Log.entryAdded", (params) => {
    const entry = (params as { entry?: { text?: string; url?: string; lineNumber?: number } }).entry;
    if (!entry?.text) return;
    const v = parseCspViolationFromText(entry.text, context, { url: entry.url, lineNumber: entry.lineNumber });
    if (v) captured.push(v);
  });

  client.onEvent("Runtime.exceptionThrown", (params) => {
    const details = (params as {
      exceptionDetails?: {
        text?: string;
        url?: string;
        lineNumber?: number;
        columnNumber?: number;
        exception?: { description?: string };
      };
    }).exceptionDetails;
    const text = details?.exception?.description ?? details?.text ?? "";
    if (!text) return;
    const v = parseCspViolationFromText(text, context, {
      url: details?.url,
      lineNumber: details?.lineNumber,
      columnNumber: details?.columnNumber,
    });
    if (v) captured.push(v);
  });

  await client.send("Page.enable").catch(() => {});
  await client.send("Page.addScriptToEvaluateOnNewDocument", { source: CSP_TRAP_INIT_SCRIPT }).catch(() => {});
  await client.send("Log.enable").catch(() => {});
  await client.send("Runtime.enable").catch(() => {});

  return {
    async collect(): Promise<CspViolation[]> {
      const domRes = await client
        .send<{ result?: { value?: Array<Omit<CspViolation, "context">> } }>("Runtime.evaluate", {
          expression: "Array.isArray(globalThis.__extkitCspViolations) ? globalThis.__extkitCspViolations : []",
          returnByValue: true,
        })
        .catch(() => undefined);
      const fromDom: CspViolation[] = (domRes?.result?.value ?? []).map((v) => ({
        ...v,
        context,
      }));
      const seen = new Set<string>();
      const out: CspViolation[] = [];
      for (const v of [...fromDom, ...captured]) {
        const key = `${v.context}|${v.violatedDirective}|${v.blockedURI}|${v.sourceFile ?? ""}|${v.lineNumber ?? ""}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(v);
      }
      return out;
    },
  };
}
