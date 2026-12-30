// The APIs that `fakeBrowser` and `extkit preview --fake-api` share beyond storage and messages: scripting, declarativeNetRequest,
// omnibox, cookies, bookmarks, history, downloads and offscreen. They run through `createFakeBrowserApi`, the same code.
import { expect, test } from "bun:test";
import { createFakeBrowserApi } from "../src/testing/fake-browser";

const make = (manifest: Record<string, unknown> = {}) => createFakeBrowserApi("abc", { manifest }) as any;
const later = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

// --- scripting -----------------------------------------------------------------------------------------------------------

test("scripting.executeScript runs func in the page with its arguments and returns the result like the browser", async () => {
  const api = make();
  const results = await api.scripting.executeScript({ target: { tabId: 1 }, func: (a: number, b: number) => a + b, args: [2, 3] });
  expect(results).toEqual([{ frameId: 0, documentId: "extkit-preview-document", result: 5 }]);
  expect((await api.scripting.executeScript({ target: { tabId: 1 }, func: async () => ({ later: true }) }))[0].result).toEqual({ later: true });
  await expect(api.scripting.executeScript({ func: () => 1 })).rejects.toThrow("target.tabId is required");
  await expect(api.scripting.executeScript({ target: { tabId: 1 } })).rejects.toThrow("either func or files");
  await expect(api.scripting.executeScript({ target: { tabId: 1 }, func: () => { throw new Error("boom"); } })).rejects.toThrow("boom");
});

test("scripting: files are reported not run; css and content script registrations are kept with the browser's errors", async () => {
  const api = make();
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...a: unknown[]) => void warnings.push(a.join(" "));
  try {
    expect(await api.scripting.executeScript({ target: { tabId: 1 }, files: ["a.js"] })).toHaveLength(1);
  } finally {
    console.warn = original;
  }
  expect(warnings[0]).toContain("scripting.executeScript with files");
  await api.scripting.insertCSS({ target: { tabId: 1 }, css: "a{}" });
  await api.scripting.removeCSS({ target: { tabId: 1 }, css: "a{}" });
  await api.scripting.registerContentScripts([{ id: "one", js: ["a.js"], matches: ["https://a.test/*"] }]);
  await expect(api.scripting.registerContentScripts([{ id: "one", js: ["b.js"] }])).rejects.toThrow("Duplicate script ID 'one'");
  expect(await api.scripting.getRegisteredContentScripts()).toEqual([expect.objectContaining({ id: "one", persistAcrossSessions: true })]);
  expect(await api.scripting.getRegisteredContentScripts({ ids: ["nope"] })).toEqual([]);
  await api.scripting.updateContentScripts([{ id: "one", matches: ["https://b.test/*"] }]);
  expect((await api.scripting.getRegisteredContentScripts())[0].matches).toEqual(["https://b.test/*"]);
  await expect(api.scripting.updateContentScripts([{ id: "two" }])).rejects.toThrow("Nonexistent script ID 'two'");
  await expect(api.scripting.unregisterContentScripts({ ids: ["two"] })).rejects.toThrow("Nonexistent script ID 'two'");
  await api.scripting.unregisterContentScripts();
  expect(await api.scripting.getRegisteredContentScripts()).toEqual([]);
});

// --- declarativeNetRequest -------------------------------------------------------------------------------------------------

test("declarativeNetRequest: dynamic and session rules are checked like the browser does, and updates are all or nothing", async () => {
  const api = make();
  const dnr = api.declarativeNetRequest;
  const rule = (id: number) => ({ id, action: { type: "block" }, condition: { urlFilter: `x${id}`, resourceTypes: ["script"] } });
  await dnr.updateDynamicRules({ addRules: [rule(1), rule(2)] });
  expect((await dnr.getDynamicRules()).map((r: { id: number; priority: number }) => [r.id, r.priority])).toEqual([[1, 1], [2, 1]]);
  expect(await dnr.getDynamicRules({ ruleIds: [2] })).toEqual([expect.objectContaining({ id: 2 })]);
  await expect(dnr.updateDynamicRules({ addRules: [rule(3), rule(1)] })).rejects.toThrow("Rule with id 1 does not have a unique ID");
  expect((await dnr.getDynamicRules()).map((r: { id: number }) => r.id)).toEqual([1, 2]); // rule 3 was not added either
  await dnr.updateDynamicRules({ removeRuleIds: [1], addRules: [rule(1)] }); // removed first, then added: not a duplicate
  await expect(dnr.updateDynamicRules({ addRules: [{ id: 0, action: { type: "block" }, condition: {} }] })).rejects.toThrow("integer id of at least 1");
  await expect(dnr.updateSessionRules({ addRules: [{ id: 5, condition: {} }] })).rejects.toThrow("must have an action");
  await expect(dnr.updateSessionRules({ addRules: [{ id: 5, action: { type: "block" } }] })).rejects.toThrow("must have a condition");
  await dnr.updateSessionRules({ addRules: [rule(9)] });
  expect(await dnr.getSessionRules()).toEqual([expect.objectContaining({ id: 9 })]);
  expect((await dnr.getDynamicRules()).map((r: { id: number }) => r.id).sort()).toEqual([1, 2]); // the two kinds are separate
  await expect(dnr.updateSessionRules({ addRules: Array.from({ length: 5001 }, (_, i) => rule(i + 100)) })).rejects.toThrow("Rule count exceeded");
  expect(dnr.MAX_NUMBER_OF_DYNAMIC_RULES).toBe(30000);
  expect(dnr.RuleActionType.BLOCK).toBe("block");
  expect(await dnr.isRegexSupported({ regex: "a(b" })).toEqual({ isSupported: false, reason: "syntaxError" });
  expect(await dnr.isRegexSupported({ regex: "^a.*b$" })).toEqual({ isSupported: true });
  expect(await dnr.getAvailableStaticRuleCount()).toBe(30000);
});

test("declarativeNetRequest: static rulesets come from the manifest and can be switched", async () => {
  const api = make({ declarative_net_request: { rule_resources: [{ id: "ads", enabled: true, path: "ads.json" }, { id: "extra", enabled: false, path: "extra.json" }] } });
  expect(await api.declarativeNetRequest.getEnabledRulesets()).toEqual(["ads"]);
  await api.declarativeNetRequest.updateEnabledRulesets({ enableRulesetIds: ["extra"], disableRulesetIds: ["ads"] });
  expect(await api.declarativeNetRequest.getEnabledRulesets()).toEqual(["extra"]);
  await expect(api.declarativeNetRequest.updateEnabledRulesets({ enableRulesetIds: ["nope"] })).rejects.toThrow("Invalid ruleset id: nope");
  api.reset();
  expect(await api.declarativeNetRequest.getEnabledRulesets()).toEqual(["ads"]);
});

// --- omnibox ---------------------------------------------------------------------------------------------------------------

test("omnibox: the default suggestion is kept, and the input events are fired through emit-style access", async () => {
  const api = make();
  await api.omnibox.setDefaultSuggestion({ description: "Search %s" });
  const typed: unknown[] = [];
  api.omnibox.onInputChanged.addListener((text: string, suggest: (s: unknown[]) => void) => {
    typed.push(text);
    suggest([{ content: "a", description: "A" }]);
  });
  const suggestions: unknown[] = [];
  api.omnibox.onInputChanged.fire("hel", (s: unknown[]) => suggestions.push(s));
  expect(typed).toEqual(["hel"]);
  expect(suggestions).toEqual([[{ content: "a", description: "A" }]]);
  expect(api.omnibox.OnInputEnteredDisposition.NEW_FOREGROUND_TAB).toBe("newForegroundTab");
});

// --- cookies ---------------------------------------------------------------------------------------------------------------

test("cookies: set, get, getAll with filters, host-only against domain cookies, secure and path, remove, and onChanged", async () => {
  const api = make();
  const changes: unknown[] = [];
  api.cookies.onChanged.addListener((c: unknown) => changes.push(c));
  const host = await api.cookies.set({ url: "https://app.example.com/a/b", name: "sid", value: "1" });
  expect(host).toEqual(expect.objectContaining({ name: "sid", value: "1", domain: "app.example.com", hostOnly: true, path: "/a", secure: false, session: true }));
  await api.cookies.set({ url: "https://app.example.com/", name: "pref", value: "dark", domain: "example.com", path: "/", secure: true, expirationDate: 4102444800 });
  await api.cookies.set({ url: "http://other.test/", name: "x", value: "y" });

  expect((await api.cookies.get({ url: "https://app.example.com/a/b/c", name: "sid" })).value).toBe("1");
  expect(await api.cookies.get({ url: "https://app.example.com/other", name: "sid" })).toBeNull(); // the path does not match
  expect((await api.cookies.getAll({ url: "https://www.example.com/" })).map((c: { name: string }) => c.name)).toEqual(["pref"]); // the domain cookie reaches a subdomain
  expect(await api.cookies.getAll({ url: "http://www.example.com/" })).toEqual([]); // secure only over https
  expect((await api.cookies.getAll({ domain: "example.com" })).map((c: { name: string }) => c.name).sort()).toEqual(["pref", "sid"]);
  expect((await api.cookies.getAll({ session: false })).map((c: { name: string }) => c.name)).toEqual(["pref"]);
  expect((await api.cookies.getAll({ name: "x" }))).toHaveLength(1);
  await expect(api.cookies.set({ url: "https://app.example.com/", name: "bad", value: "1", domain: "other.org" })).rejects.toThrow('Failed to parse or set cookie named "bad"');
  await expect(api.cookies.get({ name: "x" })).rejects.toThrow("url is required");

  await api.cookies.set({ url: "https://app.example.com/a/b", name: "sid", value: "2" }); // overwrite
  expect((await api.cookies.get({ url: "https://app.example.com/a/b", name: "sid" })).value).toBe("2");
  expect(await api.cookies.remove({ url: "https://app.example.com/a/b", name: "sid" })).toEqual({ url: "https://app.example.com/a/b", name: "sid", storeId: "0" });
  expect(await api.cookies.remove({ url: "https://app.example.com/a/b", name: "sid" })).toBeNull();
  await later();
  expect(changes.map((c: any) => [c.cookie.name, c.removed, c.cause])).toEqual([
    ["sid", false, "explicit"],
    ["pref", false, "explicit"],
    ["x", false, "explicit"],
    ["sid", true, "overwrite"],
    ["sid", false, "explicit"],
    ["sid", true, "explicit"],
  ]);
  expect(await api.cookies.getAllCookieStores()).toEqual([{ id: "0", tabIds: [1] }]);
});

// --- bookmarks -------------------------------------------------------------------------------------------------------------

test("bookmarks: a tree with the usual folders; create, get, search, update, move, remove, removeTree and the events", async () => {
  const api = make();
  const events: string[] = [];
  api.bookmarks.onCreated.addListener((id: string) => events.push("created " + id));
  api.bookmarks.onChanged.addListener((id: string) => events.push("changed " + id));
  api.bookmarks.onMoved.addListener((id: string, info: { index: number }) => events.push("moved " + id + " to " + info.index));
  api.bookmarks.onRemoved.addListener((id: string) => events.push("removed " + id));

  const tree = await api.bookmarks.getTree();
  expect(tree[0].children.map((c: { title: string }) => c.title)).toEqual(["Bookmarks bar", "Other bookmarks"]);
  const folder = await api.bookmarks.create({ parentId: "1", title: "Work" });
  const a = await api.bookmarks.create({ parentId: folder.id, title: "A", url: "https://a.test/" });
  const b = await api.bookmarks.create({ parentId: folder.id, title: "B", url: "https://b.test/", index: 0 });
  expect(b.index).toBe(0);
  expect((await api.bookmarks.getChildren(folder.id)).map((n: { title: string }) => n.title)).toEqual(["B", "A"]);
  expect((await api.bookmarks.get(a.id))[0]).toEqual(expect.objectContaining({ title: "A", url: "https://a.test/", parentId: folder.id }));
  expect((await api.bookmarks.search("b.test")).map((n: { title: string }) => n.title)).toEqual(["B"]);
  expect((await api.bookmarks.search({ title: "A" })).map((n: { id: string }) => n.id)).toEqual([a.id]);
  expect((await api.bookmarks.search({ url: "https://a.test/" }))).toHaveLength(1);
  expect((await api.bookmarks.getRecent(1))).toHaveLength(1);

  await api.bookmarks.update(a.id, { title: "A2" });
  await api.bookmarks.move(a.id, { parentId: "2" });
  expect((await api.bookmarks.getChildren(folder.id)).map((n: { title: string }) => n.title)).toEqual(["B"]);
  expect((await api.bookmarks.getChildren("2"))[0].title).toBe("A2");
  expect((await api.bookmarks.getSubTree(folder.id))[0].children).toHaveLength(1);

  await expect(api.bookmarks.remove(folder.id)).rejects.toThrow("non-empty folder");
  await expect(api.bookmarks.remove("1")).rejects.toThrow("root bookmark folders");
  await expect(api.bookmarks.get("999")).rejects.toThrow("Can't find bookmark");
  await expect(api.bookmarks.create({ parentId: a.id, title: "x" })).rejects.toThrow("not a folder");
  await api.bookmarks.remove(a.id);
  await api.bookmarks.removeTree(folder.id);
  expect(await api.bookmarks.search("b.test")).toEqual([]);
  await later();
  expect(events).toEqual([`created ${folder.id}`, `created ${a.id}`, `created ${b.id}`, `changed ${a.id}`, `moved ${a.id} to 0`, `removed ${a.id}`, `removed ${folder.id}`]);
});

// --- history, downloads --------------------------------------------------------------------------------------------------------

test("history: addUrl counts visits, search filters and orders, getVisits, delete and the events", async () => {
  const api = make();
  const events: string[] = [];
  api.history.onVisited.addListener((item: { url: string }) => events.push("visited " + item.url));
  api.history.onVisitRemoved.addListener((r: { allHistory: boolean }) => events.push("removed " + r.allHistory));
  await api.history.addUrl({ url: "https://a.test/" });
  await api.history.addUrl({ url: "https://a.test/" });
  await later(2);
  await api.history.addUrl({ url: "https://b.test/page" });
  const all = await api.history.search({ text: "" });
  expect(all.map((h: { url: string }) => h.url)).toEqual(["https://b.test/page", "https://a.test/"]);
  expect(all[1].visitCount).toBe(2);
  expect((await api.history.search({ text: "b.test" }))).toHaveLength(1);
  expect((await api.history.search({ text: "", maxResults: 1 }))).toHaveLength(1);
  expect((await api.history.search({ text: "", startTime: Date.now() + 1000 }))).toEqual([]);
  expect(await api.history.getVisits({ url: "https://a.test/" })).toHaveLength(2);
  await expect(api.history.addUrl({})).rejects.toThrow("url is required");
  await api.history.deleteUrl({ url: "https://a.test/" });
  expect(await api.history.search({ text: "" })).toHaveLength(1);
  await api.history.deleteAll();
  expect(await api.history.search({ text: "" })).toEqual([]);
  await later();
  expect(events).toEqual(["visited https://a.test/", "visited https://a.test/", "visited https://b.test/page", "removed false", "removed true"]);
});

test("downloads: download records an item, search and erase work, and the events fire", async () => {
  const api = make();
  const events: string[] = [];
  api.downloads.onCreated.addListener((i: { id: number }) => events.push("created " + i.id));
  api.downloads.onErased.addListener((id: number) => events.push("erased " + id));
  const id = await api.downloads.download({ url: "https://files.test/report.pdf", filename: "report.pdf" });
  const other = await api.downloads.download({ url: "https://files.test/data.csv" });
  expect(other).toBe(id + 1);
  expect(await api.downloads.search({ id })).toEqual([expect.objectContaining({ url: "https://files.test/report.pdf", filename: "report.pdf", state: "complete" })]);
  expect((await api.downloads.search({ query: ["csv"] })).map((i: { id: number }) => i.id)).toEqual([other]);
  expect(await api.downloads.search({ state: "in_progress" })).toEqual([]);
  await expect(api.downloads.download({})).rejects.toThrow("url is required");
  expect(await api.downloads.erase({ id })).toEqual([id]);
  expect(await api.downloads.search({})).toHaveLength(1);
  await later();
  expect(events).toEqual([`created ${id}`, `created ${other}`, `erased ${id}`]);
});

// --- offscreen, contexts, the rest ---------------------------------------------------------------------------------------------

test("offscreen: one document at a time, the browser's errors, and runtime.getContexts lists it", async () => {
  const api = make();
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...a: unknown[]) => void warnings.push(a.join(" "));
  try {
    expect(await api.offscreen.hasDocument()).toBe(false);
    await expect(api.offscreen.closeDocument()).rejects.toThrow("No current offscreen document.");
    await expect(api.offscreen.createDocument({ url: "o.html" })).rejects.toThrow("reasons and justification are required");
    await api.offscreen.createDocument({ url: "o.html", reasons: ["CLIPBOARD"], justification: "copy" });
    await expect(api.offscreen.createDocument({ url: "p.html", reasons: ["CLIPBOARD"], justification: "again" })).rejects.toThrow("Only a single offscreen document");
  } finally {
    console.warn = original;
  }
  expect(await api.offscreen.hasDocument()).toBe(true);
  const contexts = await api.runtime.getContexts({});
  expect(contexts.map((c: { contextType: string }) => c.contextType)).toEqual(["TAB", "OFFSCREEN_DOCUMENT"]);
  expect(await api.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).toEqual([expect.objectContaining({ documentUrl: "chrome-extension://abc/o.html" })]);
  await api.offscreen.closeDocument();
  expect((await api.runtime.getContexts({})).map((c: { contextType: string }) => c.contextType)).toEqual(["TAB"]);
});

test("reset() empties all of them, and they are listed in state for a test to read", async () => {
  const api = make();
  await api.cookies.set({ url: "https://a.test/", name: "c", value: "1" });
  await api.bookmarks.create({ title: "x", url: "https://x.test/" });
  await api.history.addUrl({ url: "https://h.test/" });
  await api.downloads.download({ url: "https://d.test/f" });
  await api.declarativeNetRequest.updateDynamicRules({ addRules: [{ id: 1, action: { type: "block" }, condition: {} }] });
  await api.scripting.registerContentScripts([{ id: "s", js: ["a.js"] }]);
  api.reset();
  expect(await api.cookies.getAll({})).toEqual([]);
  expect(await api.bookmarks.search("x")).toEqual([]);
  expect(await api.history.search({ text: "" })).toEqual([]);
  expect(await api.downloads.search({})).toEqual([]);
  expect(await api.declarativeNetRequest.getDynamicRules()).toEqual([]);
  expect(await api.scripting.getRegisteredContentScripts()).toEqual([]);
});

test("topSites, sessions, tabGroups and browsingData answer, so code that calls them does not break", async () => {
  const api = make();
  expect(await api.topSites.get()).toEqual([]);
  expect(await api.sessions.getRecentlyClosed()).toEqual([]);
  expect(await api.tabGroups.query({})).toEqual([]);
  expect(await api.browsingData.remove({}, { cache: true })).toBeUndefined();
});
