// The page of a Safari test: the WebDriver commands it sends, checked against a stand-in that runs the script it is given (there is no Safari here).
import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSafariPage, type SafariRequest } from "../src/safari-page";

interface Sent {
  method: string;
  path: string;
  body?: unknown;
}

/** A stand-in for the session: runs `execute/async` scripts in this process, and keeps everything else it was sent. */
function fakeSession(): { request: SafariRequest; sent: Sent[] } {
  const sent: Sent[] = [];
  const request: SafariRequest = async (method, path, body) => {
    sent.push({ method, path, body });
    if (path === "/execute/async") {
      const { script, args } = body as { script: string; args: unknown[] };
      return new Promise((resolve) => new Function(script)(...args, resolve));
    }
    if (path === "/screenshot") return Buffer.from("png-bytes").toString("base64");
    return null;
  };
  return { request, sent };
}

test("evaluate runs an expression and a function with its arguments, and waits for a promise", async () => {
  const { request } = fakeSession();
  const page = createSafariPage(request);
  expect(await page.evaluate("1 + 1")).toBe(2);
  expect(await page.evaluate((a: number, b: number) => a + b, 2, 3)).toBe(5);
  expect(await page.evaluate(async (word: string) => `${word}!`, "done")).toBe("done!");
  expect(await page.evaluate("undefined")).toBeNull();
});

test("evaluate throws what the page's code threw, whether at once or later", async () => {
  const { request } = fakeSession();
  const page = createSafariPage(request);
  await expect(page.evaluate(() => { throw new Error("at once"); })).rejects.toThrow("at once");
  await expect(page.evaluate(async () => { throw new Error("later"); })).rejects.toThrow("later");
  // A returned object that looks like an error marker is data, not a failure.
  expect(await page.evaluate("({ value: 1 })")).toEqual({ value: 1 });
});

test("evaluate runs a list of statements when the text is not one expression", async () => {
  const { request } = fakeSession();
  const page = createSafariPage(request);
  expect(await page.evaluate("globalThis.__safariPageTry = 1; globalThis.__safariPageTry += 1")).toBeNull();
  expect((globalThis as { __safariPageTry?: number }).__safariPageTry).toBe(2);
  // A function is never tried twice, and a real error in an expression is not turned into something else.
  await expect(page.evaluate("nothingIsDefinedHere")).rejects.toThrow();
});

test("the real mouse sends WebDriver pointer actions", async () => {
  const { request, sent } = fakeSession();
  const page = createSafariPage(request);
  await page.mouse.click(10.4, 20.6);
  const click = sent.find((s) => s.method === "POST" && s.path === "/actions")!.body as { actions: Array<{ type: string; parameters: unknown; actions: Array<{ type: string; x?: number; y?: number }> }> };
  expect(click.actions[0]?.type).toBe("pointer");
  expect(click.actions[0]?.parameters).toEqual({ pointerType: "mouse" });
  expect(click.actions[0]?.actions.map((a) => a.type)).toEqual(["pointerMove", "pointerDown", "pointerUp"]);
  expect(click.actions[0]?.actions[0]).toMatchObject({ x: 10, y: 21 });
});

test("the real keyboard sends WebDriver key actions, Enter as the Return code that Safari acts on", async () => {
  const { request, sent } = fakeSession();
  const page = createSafariPage(request);
  await page.keyboard.press("Enter");
  await page.keyboard.type("a");
  const calls = sent.filter((s) => s.method === "POST" && s.path === "/actions").map((s) => (s.body as { actions: Array<{ actions: Array<{ type: string; value: string }> }> }).actions[0]!.actions);
  expect(calls).toEqual([
    [{ type: "keyDown", value: "\uE006" }, { type: "keyUp", value: "\uE006" }],
    [{ type: "keyDown", value: "a" }],
    [{ type: "keyUp", value: "a" }],
  ]);
});

test("a page of the extension cannot be named, because Safari's address for it changes in every session", async () => {
  const { request } = fakeSession();
  const page = createSafariPage(request);
  await expect(page.goto("popup")).rejects.toThrow("new address in every session");
});

test("a screenshot is the PNG that the driver sent, written to a file on request; a full page is not offered", async () => {
  const { request } = fakeSession();
  const page = createSafariPage(request);
  expect(new TextDecoder().decode(await page.screenshot())).toBe("png-bytes");
  const dir = await mkdtemp(join(tmpdir(), "extkit-safari-page-"));
  try {
    const path = join(dir, "shot.png");
    await page.screenshot({ path });
    expect(await readFile(path, "utf8")).toBe("png-bytes");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  await expect(page.screenshot({ fullPage: true })).rejects.toThrow("full-page");
});

test("a key combination is one call, so Safari releases its modifier", async () => {
  const { request, sent } = fakeSession();
  const page = createSafariPage(request);
  await page.keyboard.press("Shift+A");
  const calls = sent.filter((s) => s.path === "/actions");
  expect(calls.map((c) => c.method)).toEqual(["POST"]);
  const sequence = (calls[0]!.body as { actions: Array<{ actions: Array<{ type: string; value: string }> }> }).actions[0]!.actions;
  expect(sequence).toEqual([
    { type: "keyDown", value: "\uE008" },
    { type: "keyDown", value: "A" },
    { type: "keyUp", value: "A" },
    { type: "keyUp", value: "\uE008" },
  ]);
});

test("waitForFunction runs the function again until it is truthy, with arguments, and says the last error when the time runs out", async () => {
  const { request } = fakeSession();
  const page = createSafariPage(request);
  (globalThis as { __waitTries?: number }).__waitTries = 0;
  const value = await page.waitForFunction(() => { const g = globalThis as { __waitTries?: number }; g.__waitTries = (g.__waitTries ?? 0) + 1; return g.__waitTries >= 3 ? "ready" : ""; }, { pollMs: 5 });
  expect(value).toBe("ready");
  expect(await page.waitForFunction((a: number, b: number) => a + b, { args: [1, 2] })).toBe(3);
  await expect(page.waitForFunction("nothingIsDefinedHere", { timeoutMs: 100, pollMs: 10 })).rejects.toThrow(/did not give a truthy value within 100 ms.*nothingIsDefinedHere/);
  await expect(page.waitForFunction(() => 0, { timeoutMs: 50, pollMs: 10 })).rejects.toThrow("did not give a truthy value");
});
