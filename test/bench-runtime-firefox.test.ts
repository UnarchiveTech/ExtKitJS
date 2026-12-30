import { expect, test } from "bun:test";
import { deserialize, firefoxManifest, summarizeFx, userPrefs, UI_SELECTOR, type FxSample } from "../bench/runtime-firefox.bench";

test("firefoxManifest keeps an existing add-on id, adds one otherwise, and localizes patterns", () => {
  const withId = firefoxManifest({ browser_specific_settings: { gecko: { id: "mine@x", strict_min_version: "140.0" } }, content_scripts: [{ matches: ["https://a.test/*"] }] }, "bench@extkit.test");
  expect(withId.browser_specific_settings.gecko.strict_min_version).toBe("140.0");
  expect(withId.browser_specific_settings.gecko.id).toBe("bench@extkit.test");
  const plain = firefoxManifest({ name: "n" }, "bench@extkit.test");
  expect(plain.browser_specific_settings).toEqual({ gecko: { id: "bench@extkit.test" } });
  expect(withId.content_scripts[0].matches).toEqual(["http://localhost/*"]);
});

test("firefoxManifest makes pages web accessible to the local page and keeps existing entries", () => {
  const out = firefoxManifest({ web_accessible_resources: [{ resources: ["a.png"], matches: ["https://x.test/*"] }] }, "b@x");
  expect(out.web_accessible_resources).toEqual([
    { resources: ["a.png"], matches: ["https://x.test/*"] },
    { resources: ["*"], matches: ["http://localhost/*"] },
  ]);
  expect(firefoxManifest({}, "b@x").web_accessible_resources).toEqual([{ resources: ["*"], matches: ["http://localhost/*"] }]);
});

test("userPrefs pins the uuid for the add-on id as a JSON string and quiets the browser", () => {
  const prefs = userPrefs("bench@extkit.test", "11111111-2222-3333-4444-555555555555");
  expect(prefs).toContain(`user_pref("extensions.webextensions.uuids", "{\\"bench@extkit.test\\":\\"11111111-2222-3333-4444-555555555555\\"}");`);
  expect(prefs).toContain('user_pref("app.update.auto", false);');
  expect(prefs.endsWith("\n")).toBe(true);
});

test("deserialize turns BiDi remote values back into plain objects", () => {
  expect(
    deserialize({
      type: "object",
      value: [
        ["dcl", { type: "number", value: 12.5 }],
        ["ran", { type: "boolean", value: true }],
        ["name", { type: "string", value: "x" }],
        ["gone", { type: "undefined" }],
        ["list", { type: "array", value: [{ type: "number", value: 1 }, { type: "null" }] }],
      ],
    }),
  ).toEqual({ dcl: 12.5, ran: true, name: "x", gone: undefined, list: [1, undefined] });
  expect(deserialize({ type: "undefined" })).toBeUndefined();
});

test("the UI selector covers the React panel, Plasmo's badge and the marker attribute", () => {
  for (const part of ["#xb-root aside", "#extkit-bench-badge", "[data-xb-ran]"]) expect(UI_SELECTOR).toContain(part);
});

test("summarizeFx takes medians and counts runs where the script ran and the panel rendered", () => {
  const s = (over: Partial<FxSample>): FxSample => ({ contentRan: true, domContentLoadedMs: 1, loadEventMs: 10, ...over });
  const row = summarizeFx("x", [s({ loadEventMs: 30, uiAtMs: 90, panelMounted: true }), s({ loadEventMs: 10, contentRan: false, panelMounted: false }), s({ loadEventMs: 20, uiAtMs: 70, panelMounted: true, popupLoadMs: 4 })]);
  expect(row.load).toBe(20);
  expect(row.uiAt).toBe(80);
  expect(row.injected).toBe("2/3 (ui 2)");
  expect(row.popupLoad).toBe(4);
  expect(summarizeFx("y", [s({})]).injected).toBe("1/1");
});
