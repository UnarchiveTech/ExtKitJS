import { describe, expect, test } from "bun:test";
import { candidates, isReport, pageHtml, safariManifest, toSample } from "../bench/runtime-safari.bench";

describe("safari runtime benchmark harness", () => {
  test("the baseline comes first and every other candidate has its own app name", () => {
    const list = candidates();
    expect(list[0]?.id).toBe("baseline");
    expect(list[0]?.appName).toBeUndefined();
    const names = list.slice(1).map((c) => c.appName);
    expect(names.length).toBe(3);
    expect(new Set(names).size).toBe(3);
    for (const c of list.slice(1)) expect(c.dir).toBeTruthy();
  });

  test("RUNTIME_ORDER reorders the extensions and keeps the baseline first", () => {
    expect(candidates("plasmo,wxt,extkit").map((c) => c.id)).toEqual(["baseline", "plasmo", "wxt", "extkit"]);
    expect(candidates("baseline,wxt").map((c) => c.id)).toEqual(["baseline", "wxt"]);
    expect(candidates("").map((c) => c.id)).toEqual(["baseline", "extkit", "wxt", "plasmo"]);
  });

  test("the manifest is localized, renamed and given a description", () => {
    const out = safariManifest(
      { name: "x", manifest_version: 3, content_scripts: [{ matches: ["https://example.com/*"], js: ["a.js"] }], host_permissions: ["https://example.com/*"], permissions: ["storage", "https://a.com/*"] },
      "Bench Foo",
    );
    expect(out.name).toBe("Bench Foo");
    expect(out.description).toContain("Bench Foo");
    expect(out.content_scripts[0].matches).toEqual(["http://localhost/*"]);
    expect(out.host_permissions).toEqual(["http://localhost/*"]);
    expect(out.permissions).toEqual(["storage"]);
  });

  test("an existing description is kept", () => {
    expect(safariManifest({ description: "mine", content_scripts: [] }, "N").description).toBe("mine");
  });

  test("reports are validated before they are trusted", () => {
    const good = { c: "wxt", i: 3, dcl: 10, load: 20, lcp: 30, uiAt: 40, roots: 1, panel: true };
    expect(isReport(good)).toBe(true);
    expect(isReport({ ...good, c: 1 })).toBe(false);
    expect(isReport({ ...good, load: "20" })).toBe(false);
    expect(isReport({ ...good, panel: 1 })).toBe(false);
    expect(isReport(null)).toBe(false);
    expect(isReport({})).toBe(false);
  });

  test("a report becomes a sample and keeps missing metrics out", () => {
    expect(toSample({ c: "a", i: 0, dcl: 1, load: 2, lcp: 3, uiAt: 4, roots: 1, panel: true })).toEqual({ contentRan: true, panelMounted: true, domContentLoadedMs: 1, loadEventMs: 2, lcpMs: 3, uiAtMs: 4 });
    const s = toSample({ c: "a", i: 0, dcl: 1, load: 2, lcp: null, uiAt: null, roots: 0, panel: false });
    expect("lcpMs" in s).toBe(false);
    expect("uiAtMs" in s).toBe(false);
    expect(s.contentRan).toBe(false);
  });

  test("the page reloads itself until the last run, then points to the next candidate", () => {
    const base = { id: "wxt", total: 17, label: "WXT (React panel)", appName: "Bench WXT", isBaseline: false };
    const first = pageHtml({ ...base, i: 0, nextId: "plasmo", nextLabel: "Plasmo (React panel)", nextAppName: "Bench Plasmo" });
    expect(first).toContain("(1/17)");
    expect(first).toContain("Bench WXT");
    expect(first).toContain("Bench Plasmo");
    expect(first).toContain("/report");
    expect(first).toContain("MutationObserver");
    expect(pageHtml({ ...base, i: 16 })).toContain("(17/17)");
  });
});
