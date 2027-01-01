import { expect, test } from "bun:test";
import { stopBackgroundExpression, stopFirefoxBackground, selectFirefoxTab, selectTabExpression, CLOSE_SIDEBAR_EXPRESSION, closeFirefoxSidebar } from "../src/testing/firefox-system";

test("the stop script names the extension, asks again until Firefox says stopped, and is plain JavaScript", () => {
  const source = stopBackgroundExpression('a"b@test.dev', 4000);
  expect(source).toContain('WebExtensionPolicy.getByID("a\\"b@test.dev")');
  expect(source).toContain("terminateBackground");
  expect(source).toContain('backgroundState !== "stopped"');
  expect(source).toContain("Date.now() + 4000");
  expect(() => new Function(`return ${source}`)).not.toThrow(); // it parses
});

test("stopFirefoxBackground runs the script in the browser's own window, and says what went wrong", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> | undefined }> = [];
  const bidi = (answer: unknown) => ({
    send: async (method: string, params?: Record<string, unknown>) => {
      calls.push({ method, params });
      return method === "browsingContext.getTree" ? { contexts: [{ context: "chrome-1" }] } : answer;
    },
  });
  await stopFirefoxBackground(bidi({ type: "success" }) as never, "x@test.dev");
  expect(calls[0]).toEqual({ method: "browsingContext.getTree", params: { "moz:scope": "chrome" } });
  expect(calls[1]!.method).toBe("script.evaluate");
  expect(calls[1]!.params).toMatchObject({ target: { context: "chrome-1" }, awaitPromise: true });

  await expect(stopFirefoxBackground(bidi({ exceptionDetails: { text: "Error: no extension" } }) as never, "x@test.dev")).rejects.toThrow("Could not stop the background: Error: no extension");
  const none = { send: async () => ({ contexts: [] }) };
  await expect(stopFirefoxBackground(none as never, "x@test.dev")).rejects.toThrow("no window of its own");
});

test("selecting a tab marks the page, asks the browser's own context for it, and puts the name back", async () => {
  expect(selectTabExpression("m1")).toContain('context.name === "m1"');
  expect(() => new Function(selectTabExpression("m1"))).not.toThrow();
  const calls: Array<[string, Record<string, unknown> | undefined]> = [];
  const bidi = {
    send: async (method: string, params?: Record<string, unknown>) => {
      calls.push([method, params]);
      return method === "browsingContext.getTree" ? { contexts: [{ context: "chrome-window" }] } : { result: { value: true } };
    },
  };
  const names: string[] = [];
  const found = await selectFirefoxTab(bidi as never, async (name) => void names.push(name), async () => void names.push("restored"));
  expect(found).toBe(true);
  expect(names[0]).toMatch(/^extkit-front-/);
  expect(names[1]).toBe("restored");
  expect(calls[0]).toEqual(["browsingContext.getTree", { "moz:scope": "chrome" }]);
  expect(calls[1]![1]).toMatchObject({ target: { context: "chrome-window" } });
  expect(String(calls[1]![1]!["expression"])).toContain(names[0]!);
});

test("the sidebar is closed from the browser's own context, and the answer says whether one was open", async () => {
  expect(() => new Function(CLOSE_SIDEBAR_EXPRESSION)).not.toThrow();
  const calls: string[] = [];
  const bidi = {
    send: async (method: string, params?: Record<string, unknown>) => {
      calls.push(method + (params?.["moz:scope"] ? ":chrome" : ""));
      return method === "browsingContext.getTree" ? { contexts: [{ context: "w" }] } : { result: { value: true } };
    },
  };
  expect(await closeFirefoxSidebar(bidi as never)).toBe(true);
  expect(calls).toEqual(["browsingContext.getTree:chrome", "script.evaluate"]);
});
