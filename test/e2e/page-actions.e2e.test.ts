/**
 * Real-browser check of the page actions of `launchTestExtension` (`click`, `fill`, `select`, `check`, `press`, `waitFor`, `text`, ...),
 * in Chrome and in Firefox. Opt-in (`bun run test:e2e`).
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findBrowserExecutable, launchTestExtension } from "../../src";

const enabled = process.env.EXTKIT_E2E === "1";
const roots: string[] = [];
afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

const HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Actions probe</title></head><body>
<h1>Settings</h1>
<form id="form">
  <label for="name">Your name</label><input id="name" type="text">
  <label>Favourite colour <select id="color"><option value="r">Red</option><option value="g">Green</option><option value="b">Blue</option></select></label>
  <label><input id="agree" type="checkbox"> I agree</label>
  <input id="aria" aria-label="Search box" type="text">
  <button type="button" id="save">Save</button>
  <button type="button" id="locked" disabled>Locked</button>
</form>
<p id="status">idle</p><p id="echo"></p>
<div id="late" hidden>Loaded late</div>
<button type="button" id="hide" data-testid="hide-late">Hide it</button>
<a href="#top">Top link</a>
<script type="module" src="./main.ts"></script></body></html>
`;
const SCRIPT = `const $ = (id: string) => document.getElementById(id)!;
const val = (id: string) => ($(id) as HTMLInputElement).value;
$("save").onclick = () => { $("status").textContent = "Saved " + val("name") + " / " + val("color") + " / " + ($("agree") as HTMLInputElement).checked; };
$("name").addEventListener("input", () => { $("echo").textContent = "typing: " + val("name"); });
$("form").addEventListener("submit", (e) => { e.preventDefault(); $("status").textContent = "Submitted " + val("name"); });
$("hide").onclick = () => { $("late").hidden = true; };
setTimeout(() => { $("late").hidden = false; }, 700);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") $("status").textContent = "Escaped"; });
`;

async function project(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "extkit-e2e-actions-"));
  roots.push(root);
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "actions-e2e", version: "1.0.0", private: true }));
  await Bun.write(
    join(root, "extkit.config.ts"),
    `export default { manifest: { name: "Actions probe", version: "0.1.0", description: "Probe", browser_specific_settings: { gecko: { id: "actions@extkit.test", data_collection_permissions: { required: ["none"] } } } } };\n`,
  );
  await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() { console.log("bg"); } };\n`);
  await Bun.write(join(root, "entrypoints", "popup", "index.html"), HTML);
  await Bun.write(join(root, "entrypoints", "popup", "main.ts"), SCRIPT);
  return root;
}

async function check(browser: "chrome" | "firefox") {
  const ext = await launchTestExtension({ rootDir: await project(), browser });
  try {
    const page = await ext.openPage("popup");
    // Find and count, by CSS, label, text, role and test id.
    expect(await page.find("#save")).toBe(true);
    expect(await page.find({ label: "Your name" })).toBe(true);
    expect(await page.find({ label: "Search box" })).toBe(true); // aria-label
    expect(await page.find({ label: "favourite colour" })).toBe(true); // a wrapping label, any case
    expect(await page.find({ role: "button", name: "Save" })).toBe(true);
    expect(await page.find({ role: "heading", name: "Settings" })).toBe(true);
    expect(await page.find({ role: "link", name: "Top link" })).toBe(true);
    expect(await page.find({ text: "Settings", exact: true })).toBe(true);
    expect(await page.count({ role: "button" })).toBe(3); // Save, Locked, Hide it
    expect(await page.find({ testId: "hide-late" })).toBe(true);
    expect(await page.find({ text: "no such text anywhere" })).toBe(false);
    expect(await page.find("#late")).toBe(false); // hidden for now

    // Filling in a field fires the page's own input handler, and clicking runs the click handler.
    await page.fill({ label: "Your name" }, "Ada");
    expect(await page.text("#echo")).toBe("typing: Ada");
    expect(await page.value({ label: "Your name" })).toBe("Ada");
    await page.select({ label: "Favourite colour" }, "Green");
    await page.check({ label: "I agree" });
    await page.click({ role: "button", name: "Save" });
    expect(await page.text("#status")).toBe("Saved Ada / g / true");
    await page.check({ label: "I agree" }, false);
    // `{ text: "Save" }` would also match the status line ("Saved Ada ..."): several matches are an error now.
    await expect(page.click({ text: "Save" })).rejects.toThrow("found 2 elements");
    await page.click({ text: "Save", nth: 0 });
    expect(await page.text("#status")).toBe("Saved Ada / g / false");

    // Enter in a field submits its form; Escape reaches the page's key handler.
    await page.press("Enter", { label: "Your name" });
    expect(await page.text("#status")).toBe("Submitted Ada");
    await page.press("Escape");
    expect(await page.text("#status")).toBe("Escaped");

    // An element that appears later is waited for, and one that goes away too.
    await page.waitFor("#late");
    expect(await page.text("#late")).toBe("Loaded late");
    await page.click({ testId: "hide-late" });
    await page.waitFor("#late", { state: "hidden" });

    // evaluate returns the same data in both browsers.
    expect(await page.evaluate(() => ["a", "b"])).toEqual(["a", "b"]);
    expect(await page.evaluate(() => ({ a: 1, b: { c: [1, 2, { d: null }] } }))).toEqual({ a: 1, b: { c: [1, 2, { d: null }] } });
    expect(await page.evaluate(() => null)).toBeNull();
    expect(await page.evaluate(() => undefined)).toBeUndefined();
    expect(await page.evaluate(() => true)).toBe(true);
    expect(await page.evaluate(() => 0.5)).toBe(0.5);
    expect(await page.evaluate(() => Number.NaN)).toBeNaN();
    expect(await page.evaluate(() => 10n)).toBe(10n);
    expect(await page.evaluate("[document.title, location.protocol.length > 0]")).toEqual(["Actions probe", true]);

    // The errors say what was looked for.
    await expect(page.click({ role: "button", name: "Nonexistent" }, { timeoutMs: 400 })).rejects.toThrow('No visible element matched {"role":"button","name":"Nonexistent"} within 400 ms');
    await expect(page.click("#locked", { timeoutMs: 400 })).rejects.toThrow("they are disabled");
    await expect(page.select({ label: "Favourite colour" }, "Purple")).rejects.toThrow('has no option "Purple" (it has: r, g, b)');
    await expect(page.fill("#save", "x")).rejects.toThrow("not a field that can be filled in");
    await expect(page.check("#save")).rejects.toThrow("not a checkbox, a radio button or a switch");
    await page.close();
  } finally {
    await ext.close();
  }
}

const chrome = enabled && findBrowserExecutable("chrome") ? test : test.skip;
const firefox = enabled && findBrowserExecutable("firefox") ? test : test.skip;

chrome("Chrome: page actions find, wait for, click, fill and submit on an extension page", () => check("chrome"), 90_000);
firefox("Firefox: page actions find, wait for, click, fill and submit on an extension page", async () => {
  process.env.MOZ_HEADLESS = "1"; // no display on a CI runner
  try {
    await check("firefox");
  } finally {
    delete process.env.MOZ_HEADLESS;
  }
}, 120_000);
