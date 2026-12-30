// Failure traces: what the pages of a test logged and requested, and how they looked, saved in a folder when a test fails, so a failure that
// only happens on a CI machine can be read afterwards. The browser-specific parts (where the events come from) live in runner.ts; this file
// keeps what was recorded and writes it.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface ConsoleEntry {
  /** Milliseconds since the trace started. */
  t: number;
  page: number;
  /** `log`, `info`, `warn`, `error`, `debug`, or `exception` for an error nothing caught. */
  level: string;
  text: string;
}

export interface NetworkEntry {
  t: number;
  page: number;
  method: string;
  url: string;
  /** The HTTP status, once there is one. */
  status?: number;
  /** Why the request failed (blocked, refused, cancelled ...), when it did. */
  failure?: string;
}

export interface TracedPage {
  index: number;
  url: string;
  title: string;
  /** Files written for this page, relative to the trace folder. */
  files: string[];
}

export interface TraceInfo {
  name: string;
  browser: string;
  extensionId?: string | undefined;
  /** The error that ended the test, if the trace was made because one was thrown. */
  error?: string | undefined;
}

/** What a script running in a page collected: console calls, uncaught errors and fetch / XMLHttpRequest calls. */
export interface PagePull {
  console: Array<{ at: number; level: string; text: string }>;
  net: Array<{ at: number; method: string; url: string; status?: number; failure?: string }>;
}

/**
 * Runs before a page's own scripts (as a WebDriver BiDi preload script) in a page the browser does not report on, and collects what a trace needs in
 * `window.__extkitTrace`: console calls, uncaught errors, unhandled rejections, and what `fetch` and `XMLHttpRequest` did.
 */
export const PAGE_TRACE_SOURCE = `() => {
  if (window.__extkitTrace) return;
  const t = (window.__extkitTrace = { console: [], net: [] });
  const errText = (e) => e.name + ": " + e.message + (e.stack ? "\\n" + e.stack : "");
  const fmt = (a) => { try { if (typeof a === "string") return a; if (a instanceof Error) return errText(a); return JSON.stringify(a); } catch (e) { return String(a); } };
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    const original = console[level];
    console[level] = function (...args) { t.console.push({ at: Date.now(), level, text: args.map(fmt).join(" ") }); return original.apply(this, args); };
  }
  window.addEventListener("error", (e) => t.console.push({ at: Date.now(), level: "exception", text: e.error instanceof Error ? errText(e.error) : e.message }));
  window.addEventListener("unhandledrejection", (e) => t.console.push({ at: Date.now(), level: "exception", text: "Unhandled rejection: " + fmt(e.reason) }));
  const realFetch = window.fetch;
  window.fetch = function (input, init) {
    const entry = { at: Date.now(), method: (init && init.method) || (input && input.method) || "GET", url: typeof input === "string" ? input : (input && input.url) || String(input) };
    t.net.push(entry);
    return realFetch.apply(this, arguments).then((res) => { entry.status = res.status; return res; }, (err) => { entry.failure = String((err && err.message) || err); throw err; });
  };
  const realOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    const entry = { at: Date.now(), method: String(method), url: String(url) };
    t.net.push(entry);
    this.addEventListener("loadend", () => { if (this.status) entry.status = this.status; else entry.failure = "failed"; });
    return realOpen.apply(this, arguments);
  };
}`;

const MAX_TEXT = 4000;
const MAX_ENTRIES = 5000;
const clip = (text: string): string => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}… (${text.length - MAX_TEXT} more characters)` : text);

/** Keeps what the pages logged and requested. The newest entries are kept when there are more than a test could want to read. */
export class TraceRecorder {
  readonly startedAt = Date.now();
  readonly console: ConsoleEntry[] = [];
  readonly network: NetworkEntry[] = [];
  private readonly byId = new Map<string, NetworkEntry>();

  private now(): number {
    return Date.now() - this.startedAt;
  }

  addConsole(page: number, level: string, text: string, at?: number): void {
    this.console.push({ t: at === undefined ? this.now() : Math.max(0, at - this.startedAt), page, level, text: clip(text) });
    if (this.console.length > MAX_ENTRIES) this.console.shift();
  }

  request(id: string, page: number, method: string, url: string): void {
    const entry: NetworkEntry = { t: this.now(), page, method, url: url.length > 500 ? `${url.slice(0, 500)}…` : url };
    this.byId.set(id, entry);
    this.network.push(entry);
    if (this.network.length > MAX_ENTRIES) this.network.shift();
  }

  private readonly pulledConsole = new Map<number, number>();

  /** Takes what a page collected itself (see `PAGE_TRACE_SOURCE`). The console entries are added once; the requests are replaced, as their status arrives later. */
  setPagePull(page: number, pull: PagePull): void {
    const seen = this.pulledConsole.get(page) ?? 0;
    for (const c of pull.console.slice(seen)) this.addConsole(page, c.level, c.text, c.at);
    this.pulledConsole.set(page, pull.console.length);
    for (let i = this.network.length - 1; i >= 0; i--) if (this.pulledNet.has(this.network[i]!)) this.network.splice(i, 1);
    this.pulledNet.clear();
    for (const n of pull.net) {
      const entry: NetworkEntry = { t: Math.max(0, n.at - this.startedAt), page, method: n.method, url: n.url.length > 500 ? `${n.url.slice(0, 500)}…` : n.url };
      if (n.status !== undefined) entry.status = n.status;
      if (n.failure !== undefined) entry.failure = n.failure;
      this.network.push(entry);
      this.pulledNet.add(entry);
    }
  }
  private readonly pulledNet = new Set<NetworkEntry>();

  response(id: string, status: number): void {
    const entry = this.byId.get(id);
    if (entry) entry.status = status;
  }

  failed(id: string, reason: string): void {
    const entry = this.byId.get(id);
    if (entry) entry.failure = reason;
  }

  /** Requests that did not succeed: a failure, or a status of 400 and over. */
  failedRequests(): NetworkEntry[] {
    return this.network.filter((n) => n.failure !== undefined || (n.status !== undefined && n.status >= 400));
  }

  /** Errors and warnings the pages logged. */
  problems(): ConsoleEntry[] {
    return this.console.filter((c) => c.level === "error" || c.level === "exception" || c.level === "warn" || c.level === "warning");
  }
}

const seconds = (t: number): string => `${(t / 1000).toFixed(2)}s`;
const fence = (text: string): string => "```\n" + text.replaceAll("```", "'''") + "\n```";

/** The report to read first: the error, the pages, what went wrong in them. */
export function renderReport(info: TraceInfo, recorder: TraceRecorder, pages: TracedPage[]): string {
  const lines: string[] = [`# Trace: ${info.name}`, "", `Browser: ${info.browser}${info.extensionId ? `, extension ${info.extensionId}` : ""}`, ""];
  if (info.error) lines.push("## Error", "", fence(info.error), "");
  lines.push("## Pages", "");
  if (pages.length === 0) lines.push("No page was open.", "");
  for (const p of pages) lines.push(`- **Page ${p.index}** ${p.url}${p.title ? ` (${p.title})` : ""}: ${p.files.join(", ") || "nothing could be read from it"}`);
  if (pages.length) lines.push("");
  const problems = recorder.problems();
  lines.push(`## Errors and warnings in the console (${problems.length})`, "");
  if (problems.length === 0) lines.push("None.", "");
  for (const c of problems.slice(-40)) lines.push(`- ${seconds(c.t)} page ${c.page} **${c.level}**: ${c.text.split("\n")[0]}`);
  if (problems.length) lines.push("");
  const failed = recorder.failedRequests();
  lines.push(`## Requests that failed (${failed.length} of ${recorder.network.length})`, "");
  if (failed.length === 0) lines.push("None.", "");
  for (const n of failed.slice(-40)) lines.push(`- ${seconds(n.t)} page ${n.page} ${n.method} ${n.url}: ${n.failure ?? n.status}`);
  if (failed.length) lines.push("");
  lines.push("Everything the pages logged and requested is in `console.json` and `network.json`.", "");
  return lines.join("\n");
}

/** A name that is safe as a folder name on every system. */
export function traceFolderName(name: string, at = new Date()): string {
  const safe = name.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "trace";
  return `${at.toISOString().replace(/[:.]/g, "-")}-${safe}`;
}

/** Writes the trace into `<dir>/<time>-<name>/` and gives that folder. `capture` lists what is read from each open page. */
export async function writeTrace(
  dir: string,
  info: TraceInfo,
  recorder: TraceRecorder,
  pages: Array<{ index: number; read: () => Promise<{ url: string; title: string; png?: Uint8Array | undefined; html?: string | undefined }> }>,
): Promise<string> {
  const folder = join(dir, traceFolderName(info.name));
  await mkdir(folder, { recursive: true });
  const traced: TracedPage[] = [];
  for (const page of pages) {
    const files: string[] = [];
    let seen: { url: string; title: string; png?: Uint8Array | undefined; html?: string | undefined } = { url: "(unreadable)", title: "" };
    try {
      seen = await page.read();
    } catch {
      /* a page that is closed or hung is listed without files */
    }
    if (seen.png) {
      await writeFile(join(folder, `page-${page.index}.png`), seen.png);
      files.push(`page-${page.index}.png`);
    }
    if (seen.html !== undefined) {
      await writeFile(join(folder, `page-${page.index}.html`), seen.html);
      files.push(`page-${page.index}.html`);
    }
    traced.push({ index: page.index, url: seen.url, title: seen.title, files });
  }
  recorder.console.sort((a, b) => a.t - b.t);
  recorder.network.sort((a, b) => a.t - b.t);
  await writeFile(join(folder, "console.json"), JSON.stringify(recorder.console, null, 2));
  await writeFile(join(folder, "network.json"), JSON.stringify(recorder.network, null, 2));
  await writeFile(join(folder, "trace.json"), JSON.stringify({ ...info, savedAt: new Date().toISOString(), pages: traced }, null, 2));
  await writeFile(join(folder, "report.md"), renderReport(info, recorder, traced));
  return folder;
}
