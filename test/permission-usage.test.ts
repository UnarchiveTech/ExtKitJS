import { describe, expect, test } from "bun:test";
import { analyzeApiUsage, isSoftUse, permissionForApi } from "../src/quality/permission-usage";

const perms = (code: string) => {
  const u = analyzeApiUsage("a.ts", code);
  return { perms: [...new Set(u.uses.map((x) => permissionForApi(x.path)).filter(Boolean))].sort(), dynamic: u.dynamic, uses: u.uses };
};

describe("analyzeApiUsage", () => {
  test("direct calls on chrome and browser, including optional chaining and TypeScript", () => {
    const r = perms(`chrome.cookies?.getAll({} as any); browser.alarms.create("a", {}); const x: number = 1;`);
    expect(r.perms).toEqual(["alarms", "cookies"]);
  });

  test("an alias of the API object, or of one namespace, is followed", () => {
    const r = perms(`const api = browser; const cs = chrome.cookies; api.history.search({}); cs.getAll({});`);
    expect(r.perms).toEqual(["cookies", "history"]);
  });

  test("destructuring the object or a namespace is followed, and a bare tabs namespace needs nothing", () => {
    expect(perms(`const { storage } = chrome;`).perms).toEqual(["storage"]);
    expect(perms(`const { tabs: t } = chrome; t.sendMessage(1, {});`).perms).toEqual([]);
    expect(perms(`const { create } = chrome.alarms; create("a", {});`).perms).toEqual(["alarms"]);
    expect(perms(`export const { cookies } = chrome;`).perms).toEqual(["cookies"]);
  });

  test("globalThis, self and window prefixes, and string-literal brackets", () => {
    expect(perms(`globalThis.chrome.scripting.executeScript({}); self.browser.bookmarks.getTree(); chrome["downloads"].download({});`).perms).toEqual(["bookmarks", "downloads", "scripting"]);
  });

  test("a name built at runtime is dynamic and adds nothing", () => {
    const r = perms(`chrome[name].get(); chrome.runtime.id;`);
    expect(r.dynamic).toBe(true);
    expect(r.perms).toEqual([]);
  });

  test("comments, strings and unrelated objects are not uses", () => {
    expect(perms(`// chrome.cookies.getAll\nconst s = "chrome.history.search"; myChrome.cookies.getAll(); other.chrome.history.x();`).perms).toEqual([]);
  });

  test("records the line of a use", () => {
    const r = perms(`\n\nchrome.cookies.getAll({});`);
    expect(r.uses[0]).toEqual({ path: ["cookies", "getAll"], line: 3 });
  });

  test("a file that does not parse throws, so the audit can fall back", () => {
    expect(() => analyzeApiUsage("a.ts", "const = = ;")).toThrow("cannot parse");
  });

  test("JSX and TSX files parse", () => {
    expect(analyzeApiUsage("a.tsx", `export const A = () => <b onClick={() => chrome.tabs.create({})}>x</b>;`).uses[0]!.path).toEqual(["tabs", "create"]);
  });
});

describe("permissionForApi", () => {
  test("namespaces that are their own permission", () => {
    for (const api of ["storage", "cookies", "scripting", "sidePanel", "webNavigation", "publicSuffix", "declarativeNetRequest", "alarms"]) {
      expect(permissionForApi([api, "x"])).toBe(api);
    }
  });

  test("APIs that need no permission", () => {
    for (const path of [["runtime", "sendMessage"], ["i18n", "getMessage"], ["action", "setIcon"], ["windows", "create"], ["extension", "getURL"], ["permissions", "request"], ["commands", "onCommand"], ["foo", "bar"], []]) {
      expect(permissionForApi(path)).toBeUndefined();
    }
  });

  test("tabs: most members need none, reading tab details needs tabs", () => {
    expect(permissionForApi(["tabs", "create"])).toBeUndefined();
    expect(permissionForApi(["tabs", "sendMessage"])).toBeUndefined();
    expect(permissionForApi(["tabs"])).toBeUndefined();
    expect(permissionForApi(["tabs", "query"])).toBe("tabs");
    expect(isSoftUse(["tabs", "query"])).toBe(true);
    expect(isSoftUse(["tabs", "onUpdated"])).toBe(true);
    expect(isSoftUse(["tabs", "executeScript"])).toBe(false);
    expect(isSoftUse(["cookies", "get"])).toBe(false);
    // These need host permissions or activeTab, not the "tabs" permission.
    for (const member of ["executeScript", "insertCSS", "removeCSS", "discard", "group", "setZoom", "detectLanguage", "onZoomChange"]) {
      expect(permissionForApi(["tabs", member])).toBeUndefined();
    }
    expect(permissionForApi(["tabs", "getSelected"])).toBe("tabs");
    expect(isSoftUse(["tabs", "getAllInWindow"])).toBe(true);
  });

  test("special cases: native messaging, system.*, Firefox menus", () => {
    expect(permissionForApi(["runtime", "connectNative"])).toBe("nativeMessaging");
    expect(permissionForApi(["runtime", "sendNativeMessage"])).toBe("nativeMessaging");
    expect(permissionForApi(["system", "cpu", "getInfo"])).toBe("system.cpu");
    expect(permissionForApi(["system", "other"])).toBeUndefined();
    expect(permissionForApi(["menus", "create"])).toBe("menus");
  });
});

describe("analyzeApiUsageCached", () => {
  test("the same text is read once and the result is shared; a change is read again", async () => {
    const { analyzeApiUsageCached, apiUsageCache } = await import("../src/quality/permission-usage");
    apiUsageCache.clear();
    const a = analyzeApiUsageCached("c.ts", "chrome.cookies.getAll({});");
    expect(analyzeApiUsageCached("c.ts", "chrome.cookies.getAll({});")).toBe(a);
    expect(apiUsageCache.size()).toBe(1);
    const b = analyzeApiUsageCached("c.ts", "chrome.history.search({});");
    expect(b).not.toBe(a);
    expect(b.uses[0]!.path[0]).toBe("history");
    // The same text under another name is another file (a different language mode may apply).
    expect(analyzeApiUsageCached("d.ts", "chrome.cookies.getAll({});")).not.toBe(a);
  });

  test("a file that does not parse keeps throwing, without being read again", async () => {
    const { analyzeApiUsageCached, apiUsageCache } = await import("../src/quality/permission-usage");
    apiUsageCache.clear();
    expect(() => analyzeApiUsageCached("x.ts", "const = = ;")).toThrow("cannot parse");
    expect(apiUsageCache.size()).toBe(1);
    expect(() => analyzeApiUsageCached("x.ts", "const = = ;")).toThrow("cannot parse");
    expect(apiUsageCache.size()).toBe(1);
  });
});
