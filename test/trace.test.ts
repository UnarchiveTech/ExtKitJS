// Failure traces: what is recorded, how the report reads, and what is written.
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderReport, TraceRecorder, traceFolderName, writeTrace } from "../src/testing/trace";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

test("requests are matched to their answers, and the ones that failed are told apart", () => {
  const r = new TraceRecorder();
  r.request("1", 1, "GET", "https://a.test/ok");
  r.request("2", 1, "POST", "https://a.test/missing");
  r.request("3", 2, "GET", "https://a.test/down");
  r.response("1", 200);
  r.response("2", 404);
  r.failed("3", "net::ERR_CONNECTION_REFUSED");
  r.response("nobody", 500); // an answer for a request that was never seen is ignored
  expect(r.failedRequests().map((n) => n.url)).toEqual(["https://a.test/missing", "https://a.test/down"]);
});

test("the console keeps errors and warnings apart, cuts long text, and a page's own collection is added once", () => {
  const r = new TraceRecorder();
  r.addConsole(1, "log", "fine");
  r.addConsole(1, "warn", "careful");
  r.addConsole(1, "exception", "x".repeat(5000));
  expect(r.problems().map((c) => c.level)).toEqual(["warn", "exception"]);
  expect(r.console[2]!.text).toContain("more characters");
  const pull = { console: [{ at: r.startedAt + 10, level: "error", text: "from the page" }], net: [{ at: r.startedAt + 20, method: "GET", url: "https://b.test/", failure: "refused" }] };
  r.setPagePull(2, pull);
  r.setPagePull(2, pull); // read again at the next save: not doubled
  expect(r.console.filter((c) => c.text === "from the page")).toHaveLength(1);
  expect(r.network.filter((n) => n.url === "https://b.test/")).toHaveLength(1);
  r.setPagePull(2, { ...pull, net: [{ at: r.startedAt + 20, method: "GET", url: "https://b.test/", status: 200 }] });
  expect(r.network.find((n) => n.url === "https://b.test/")).toMatchObject({ status: 200 });
  expect(r.network.find((n) => n.url === "https://b.test/")!.failure).toBeUndefined();
});

test("a folder name is safe and starts with the time", () => {
  expect(traceFolderName("popup saves: 3/4 items?", new Date("2026-12-30T10:11:12.345Z"))).toBe("2026-12-30T10-11-12-345Z-popup-saves-3-4-items");
  expect(traceFolderName("///", new Date("2026-12-30T10:11:12.345Z"))).toEndWith("-trace");
});

test("the trace is a folder with a report, the logs, and for each page what could be read from it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-trace-"));
  dirs.push(dir);
  const r = new TraceRecorder();
  r.addConsole(1, "error", "boom");
  r.request("1", 1, "GET", "https://a.test/x");
  r.failed("1", "blocked");
  const folder = await writeTrace(dir, { name: "demo", browser: "chrome", extensionId: "abc", error: "Error: nope" }, r, [
    { index: 1, read: async () => ({ url: "chrome-extension://abc/popup.html", title: "Popup", png: new Uint8Array([0x89, 0x50]), html: "<p>hi</p>" }) },
    { index: 2, read: async () => { throw new Error("page is gone"); } },
  ]);
  expect((await readdir(folder)).sort()).toEqual(["console.json", "network.json", "page-1.html", "page-1.png", "report.md", "trace.json"]);
  const report = await readFile(join(folder, "report.md"), "utf8");
  expect(report).toContain("Error: nope");
  expect(report).toContain("**Page 1** chrome-extension://abc/popup.html (Popup): page-1.png, page-1.html");
  expect(report).toContain("**Page 2** (unreadable): nothing could be read from it");
  expect(report).toContain("**error**: boom");
  expect(report).toContain("GET https://a.test/x: blocked");
  const meta = JSON.parse(await readFile(join(folder, "trace.json"), "utf8")) as { name: string; pages: unknown[] };
  expect(meta.name).toBe("demo");
  expect(meta.pages).toHaveLength(2);
});

test("a report with nothing in it says so, and cannot be broken by a code fence in the error", () => {
  const text = renderReport({ name: "empty", browser: "firefox", error: "has ``` inside" }, new TraceRecorder(), []);
  expect(text).toContain("No page was open.");
  expect(text).toContain("None.");
  expect(text).not.toContain("has ``` inside");
});
