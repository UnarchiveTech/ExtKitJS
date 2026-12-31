/**
 * Real-browser check of the target rules in Chrome and Firefox: a RegExp for names and text, an error for a target that finds several elements, `nth`, `within`,
 * `hasText`, open shadow roots, and iframes. Opt-in (`bun run test:e2e`).
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findBrowserExecutable, launchTestExtension } from "../../src";

const e2e = process.env.EXTKIT_E2E === "1";
const roots: string[] = [];
afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

const PAGE = `<!doctype html><title>t</title><body style="margin:0">
<ul id="list">
  <li class="row" id="a"><span>Alpha</span> <button>Delete</button></li>
  <li class="row" id="b"><span>Beta</span> <button>Delete</button></li>
</ul>
<div id="log">none</div>
<div id="host"></div>
<iframe id="panel" style="position:absolute;left:200px;top:120px;width:300px;height:100px;border:0" srcdoc="<button id='go' style='width:100px;height:30px'>In frame</button><p id='said'>quiet</p><iframe id='inner' style='width:100px;height:40px' srcdoc='<button>Deep</button>'></iframe><script>document.getElementById('go').addEventListener('click', e => { document.getElementById('said').textContent = 'clicked ' + e.isTrusted; });</script>"></iframe>
<script>
for (const b of document.querySelectorAll("#list button")) b.addEventListener("click", () => { document.getElementById("log").textContent = "deleted " + b.parentElement.id; });
document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = '<button>In open shadow</button>';
</script>`;

for (const browser of ["chrome", "firefox"] as const) {
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(`${browser}: RegExp names, strict matches, nth, within, hasText, open shadow roots and iframes`, async () => {
    const root = await mkdtemp(join(tmpdir(), "extkit-e2e-targets-"));
    roots.push(root);
    await Bun.write(join(root, "package.json"), JSON.stringify({ name: "tgt", version: "1.0.0", private: true }));
    await Bun.write(
      join(root, "extkit.config.jsonc"),
      JSON.stringify({ manifestVersion: 3, manifest: { name: "Tgt", version: "0.1.0", description: "d", browser_specific_settings: { gecko: { id: "tgt@test.dev", data_collection_permissions: { required: ["none"] } } } } }),
    );
    await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
    const server = Bun.serve({ port: 0, fetch: () => new Response(PAGE, { headers: { "content-type": "text/html" } }) });
    const ext = await launchTestExtension({ rootDir: root, browser, headless: true });
    try {
      const page = await ext.openPage(`http://127.0.0.1:${server.port}/`);
      await page.waitFor("#list");

      // RegExp: names, text and labels.
      expect(await page.count({ role: "button", name: /delete/i })).toBe(2);
      expect(await page.count({ text: /^alpha$/i })).toBe(1);
      expect(await page.count({ role: "button", name: /^Remove$/ })).toBe(0);

      // Several matches are an error that lists them; nth chooses one.
      await expect(page.click({ role: "button", name: "Delete" })).rejects.toThrow(/found 2 elements: <button> "Delete", <button> "Delete"/);
      await page.click({ role: "button", name: "Delete", nth: 1 });
      expect(await page.text("#log")).toBe("deleted b");
      await page.click({ role: "button", name: "Delete", nth: "first" });
      expect(await page.text("#log")).toBe("deleted a");
      await page.click({ role: "button", name: "Delete", nth: -1 });
      expect(await page.text("#log")).toBe("deleted b");

      // within, and hasText (which keeps the outer element).
      await page.click({ role: "button", name: "Delete", within: { css: "li", hasText: "Alpha" } });
      expect(await page.text("#log")).toBe("deleted a");
      expect(await page.count({ css: "li.row", hasText: /beta/i })).toBe(1);
      await expect(page.text({ css: "li", within: "#list" })).rejects.toThrow("found 2 elements");
      await expect(page.click({ role: "button", within: { css: "li" } })).rejects.toThrow("The scope");

      // An open shadow root is searched without asking.
      await page.click({ role: "button", name: "In open shadow" });

      // A frame: the same actions, a real click lands where the frame is, a frame inside a frame.
      const frame = page.frame("#panel");
      expect(await frame.text("#said")).toBe("quiet");
      const box = await frame.boundingBox("#go");
      expect(box.x).toBeGreaterThanOrEqual(200);
      expect(box.y).toBeGreaterThanOrEqual(120);
      await frame.click({ role: "button", name: "In frame" }, { real: true });
      expect(await frame.text("#said")).toBe("clicked true");
      expect(await frame.frame("#inner").text("button")).toBe("Deep");
      await expect(page.frame("#nothing").text("p", { timeoutMs: 300 })).rejects.toThrow("No frame matched #nothing");
      // The page itself does not see inside the frame.
      expect(await page.count("#go")).toBe(0);
    } finally {
      server.stop(true);
      await ext.close();
    }
  }, 120_000);
}

const LATER = `<!doctype html><title>l</title><button id="b" disabled>Go</button><p id="s" hidden>ready</p><input id="i" value="">
<script>
setTimeout(() => { document.getElementById("b").disabled = false; document.getElementById("s").hidden = false; document.getElementById("b").setAttribute("aria-pressed", "true"); document.getElementById("i").focus(); }, 500);
setTimeout(() => { document.getElementById("i").value = "typed"; }, 700);
</script>`;

for (const browser of ["chrome", "firefox"] as const) {
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(`${browser}: page.expect waits for what changes after a moment`, async () => {
    const root = await mkdtemp(join(tmpdir(), "extkit-e2e-expect-"));
    roots.push(root);
    await Bun.write(join(root, "package.json"), JSON.stringify({ name: "exp", version: "1.0.0", private: true }));
    await Bun.write(
      join(root, "extkit.config.jsonc"),
      JSON.stringify({ manifestVersion: 3, manifest: { name: "Exp", version: "0.1.0", description: "d", browser_specific_settings: { gecko: { id: "exp@test.dev", data_collection_permissions: { required: ["none"] } } } } }),
    );
    await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
    const server = Bun.serve({ port: 0, fetch: () => new Response(LATER, { headers: { "content-type": "text/html" } }) });
    const ext = await launchTestExtension({ rootDir: root, browser, headless: true });
    try {
      const page = await ext.openPage(`http://127.0.0.1:${server.port}/`);
      await page.expect("#b").toBeDisabled();
      await page.expect("#s").toBeHidden();
      await page.expect("#s").toBeVisible(); // not yet: it turns up after half a second
      await page.expect("#b").toBeEnabled();
      await page.expect("#b").toHaveAttribute("aria-pressed", "true");
      await page.expect("#i").toBeFocused();
      await page.expect("#i").toHaveValue("typed");
      await page.expect({ role: "button", name: /go/i }).toHaveText("Go");
      await page.expect("button").toHaveCount(1);
      await page.expect("#s").not.toBeHidden();
      await expect(page.expect("#i", { timeoutMs: 200 }).toHaveValue("other")).rejects.toThrow('to have the value "other", but it was "typed"');
    } finally {
      server.stop(true);
      await ext.close();
    }
  }, 120_000);
}

for (const browser of ["chrome", "firefox"] as const) {
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(`${browser}: a button's name is its content, and the title only when it has none`, async () => {
    const root = await mkdtemp(join(tmpdir(), "extkit-e2e-name-"));
    roots.push(root);
    await Bun.write(join(root, "package.json"), JSON.stringify({ name: "nm", version: "1.0.0", private: true }));
    await Bun.write(
      join(root, "extkit.config.jsonc"),
      JSON.stringify({ manifestVersion: 3, manifest: { name: "Nm", version: "0.1.0", description: "d", browser_specific_settings: { gecko: { id: "nm@test.dev", data_collection_permissions: { required: ["none"] } } } } }),
    );
    await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
    const page = `<!doctype html><title>n</title><button title="Revert all fields to the last saved values.">Reset changes</button><button title="Only a title"><svg width="10" height="10"></svg></button><img alt="Logo" title="Company"><input type="submit" value="Send" title="Submit the form">`;
    const server = Bun.serve({ port: 0, fetch: () => new Response(page, { headers: { "content-type": "text/html" } }) });
    const ext = await launchTestExtension({ rootDir: root, browser, headless: true });
    try {
      const p = await ext.openPage(`http://127.0.0.1:${server.port}/`);
      await p.expect({ role: "button", name: "Reset changes" }).toBeVisible();
      await p.expect({ role: "button", name: "Only a title" }).toBeVisible(); // no content: the title is the name
      await p.expect({ role: "button", name: "Revert all" }).toHaveCount(0); // the title is not the name when there is content
      await p.expect({ role: "img", name: "Logo" }).toHaveCount(1);
      await p.expect({ role: "button", name: "Send" }).toHaveCount(1);
    } finally {
      server.stop(true);
      await ext.close();
    }
  }, 120_000);
}

const SHADOW_PAGE = `<!doctype html><title>s</title><button title="Long tooltip">Reset changes</button><div id="host"></div><div id="slotted"><span>light words</span></div>
<style>.hidden-style { color: red }</style>
<script>
document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = '<style>p { color: blue }</style><p>Inside shadow</p><ul><li><button>Shadow button</button></li></ul>';
document.getElementById("slotted").attachShadow({ mode: "open" }).innerHTML = '<div class="frame"><slot></slot></div>';
</script>`;

for (const browser of ["chrome", "firefox"] as const) {
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(`${browser}: CSS selectors, within and text reach into open shadow roots`, async () => {
    const root = await mkdtemp(join(tmpdir(), "extkit-e2e-shadowcss-"));
    roots.push(root);
    await Bun.write(join(root, "package.json"), JSON.stringify({ name: "shc", version: "1.0.0", private: true }));
    await Bun.write(
      join(root, "extkit.config.jsonc"),
      JSON.stringify({ manifestVersion: 3, manifest: { name: "Shc", version: "0.1.0", description: "d", browser_specific_settings: { gecko: { id: "shc@test.dev", data_collection_permissions: { required: ["none"] } } } } }),
    );
    await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
    const server = Bun.serve({ port: 0, fetch: () => new Response(SHADOW_PAGE, { headers: { "content-type": "text/html" } }) });
    const ext = await launchTestExtension({ rootDir: root, browser, headless: true });
    try {
      const page = await ext.openPage(`http://127.0.0.1:${server.port}/`);
      await page.expect({ text: "Inside shadow" }).toBeVisible();
      // A CSS descendant, a child step, and within, across the shadow boundary.
      await page.expect("#host p").toBeVisible();
      await page.expect("#host > ul > li > button").toHaveText("Shadow button");
      await page.expect("#host ul button").toHaveCount(1);
      await page.expect({ role: "button", name: "Shadow button", within: "#host" }).toBeVisible();
      await page.expect({ role: "button", name: "Shadow button", within: { css: "#host" } }).toHaveCount(1);
      // A selector with + cannot cross a root, and says nothing wrong: it just matches in the light tree.
      await page.expect("#host + div").toHaveCount(1);
      // The text a host renders, without the shadow root's own <style>.
      await page.expect("#host").toContainText("Inside shadow");
      await page.expect("#host").toHaveText("Inside shadowShadow button");
      // Slotted light text shows through the host that slots it in.
      await page.expect("#slotted").toHaveText("light words");
      expect(await page.text({ css: "#host" })).toBe("Inside shadowShadow button");
      // The button with a title, in the same page, by its content.
      await page.expect({ role: "button", name: "Reset changes" }).toBeVisible();
      await page.click({ role: "button", name: "Shadow button" });
    } finally {
      server.stop(true);
      await ext.close();
    }
  }, 120_000);
}

const ROLES_PAGE = `<!doctype html><title>r</title>
<input type="search" aria-label="Find things"><input type="number" aria-label="Days"><input type="email" aria-label="Mail"><input list="d" aria-label="Pick"><datalist id="d"></datalist>
<fieldset><legend>Choices</legend><input type="checkbox" aria-label="one"></fieldset>
<section aria-label="Saved filters"><p>panel</p></section><section><p>plain</p></section>
<main>m</main><aside>a</aside><table><caption>Prices</caption><tr><th>Item</th><td>Tea</td></tr></table><hr>
<form aria-label="Login form"><select multiple aria-label="Many"><option>x</option></select></form>
<fieldset disabled id="fs"><input id="locked" aria-label="Locked"></fieldset>
<script>setTimeout(() => { document.getElementById("fs").disabled = false; }, 2500);</script>`;

for (const browser of ["chrome", "firefox"] as const) {
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(`${browser}: implicit ARIA roles, and fill waits for a disabled fieldset`, async () => {
    const root = await mkdtemp(join(tmpdir(), "extkit-e2e-roles-"));
    roots.push(root);
    await Bun.write(join(root, "package.json"), JSON.stringify({ name: "rol", version: "1.0.0", private: true }));
    await Bun.write(
      join(root, "extkit.config.jsonc"),
      JSON.stringify({ manifestVersion: 3, manifest: { name: "Rol", version: "0.1.0", description: "d", browser_specific_settings: { gecko: { id: "rol@test.dev", data_collection_permissions: { required: ["none"] } } } } }),
    );
    await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
    const server = Bun.serve({ port: 0, fetch: () => new Response(ROLES_PAGE, { headers: { "content-type": "text/html" } }) });
    const ext = await launchTestExtension({ rootDir: root, browser, headless: true });
    try {
      const page = await ext.openPage(`http://127.0.0.1:${server.port}/`);
      // The input is in a disabled fieldset for the first 2.5 s: fill waits instead of writing where a person cannot type.
      await page.expect("#locked").toBeDisabled();
      await page.fill("#locked", "abc");
      await page.expect("#locked").toBeEnabled();
      await page.expect("#locked").toHaveValue("abc");
      await page.expect({ role: "searchbox", name: "Find things" }).toBeVisible();
      await page.expect({ role: "spinbutton", name: "Days" }).toBeVisible();
      await page.expect({ role: "textbox", name: "Mail" }).toBeVisible();
      await page.expect({ role: "combobox", name: "Pick" }).toBeVisible();
      await page.expect({ role: "group", name: "Choices" }).toBeVisible();
      await page.expect({ role: "region", name: "Saved filters" }).toBeVisible();
      await page.expect({ role: "region" }).toHaveCount(1); // the section without a name is not a region
      await page.expect({ role: "main" }).toHaveCount(1);
      await page.expect({ role: "complementary" }).toHaveCount(1);
      await page.expect({ role: "table", name: "Prices" }).toHaveCount(1);
      await page.expect({ role: "columnheader", name: "Item" }).toHaveCount(1);
      await page.expect({ role: "separator" }).toHaveCount(1);
      await page.expect({ role: "form", name: "Login form" }).toHaveCount(1);
      await page.expect({ role: "listbox", name: "Many" }).toHaveCount(1);

    } finally {
      server.stop(true);
      await ext.close();
    }
  }, 120_000);
}

const HIDDEN_PAGE = `<!doctype html><title>h</title>
<div role="group" aria-label="X">a</div><div style="display:none"><div role="group" aria-label="X">b</div></div>
<div aria-hidden="true"><button>Behind</button></div><button>Behind</button>
<button role="switch" aria-checked="true" aria-label="sw">x</button><button role="switch" aria-checked="false" aria-label="off">y</button>
<button id="nm"><span aria-hidden="true">?</span><span>example.com</span></button>
<article class="label-card"><span>Receipts</span><button aria-label="Rename">r</button></article><article class="label-card"><span>Other</span><button aria-label="Rename">r</button></article>
<input id="k" aria-label="keys"><pre id="log"></pre>
<script>document.getElementById("k").addEventListener("keydown", (e) => { document.getElementById("log").textContent += e.key + "|" + e.code + "|" + e.shiftKey + ";"; });
document.getElementById("k").addEventListener("contextmenu", () => { document.getElementById("log").textContent += "menu;"; });
document.querySelector('[role=switch]').addEventListener("click", (e) => e.target.setAttribute("aria-checked", e.target.getAttribute("aria-checked") === "true" ? "false" : "true"));
document.querySelector('[aria-label=off]').addEventListener("click", (e) => e.target.setAttribute("aria-checked", "true"));</script>`;

for (const browser of ["chrome", "firefox"] as const) {
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(`${browser}: role targets skip hidden elements, switches, aria-hidden names, function keys, css within itself`, async () => {
    const root = await mkdtemp(join(tmpdir(), "extkit-e2e-hid-"));
    roots.push(root);
    await Bun.write(join(root, "package.json"), JSON.stringify({ name: "hid", version: "1.0.0", private: true }));
    await Bun.write(
      join(root, "extkit.config.jsonc"),
      JSON.stringify({ manifestVersion: 3, manifest: { name: "Hid", version: "0.1.0", description: "d", browser_specific_settings: { gecko: { id: "hid@test.dev", data_collection_permissions: { required: ["none"] } } } } }),
    );
    await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
    const server = Bun.serve({ port: 0, fetch: () => new Response(HIDDEN_PAGE, { headers: { "content-type": "text/html" } }) });
    const ext = await launchTestExtension({ rootDir: root, browser, headless: true });
    try {
      const page = await ext.openPage(`http://127.0.0.1:${server.port}/`);
      // A hidden element is not a match of a role query.
      await page.expect({ role: "group", name: "X" }).toBeVisible();
      await page.expect({ role: "group", name: "X" }).toHaveCount(1);
      await page.expect({ role: "group", name: "X", hidden: true }).toHaveCount(2);
      await page.expect({ role: "button", name: "Behind" }).toHaveCount(1); // the one inside aria-hidden is left out
      // A switch is checked by aria-checked, and check() turns it on.
      await page.expect({ role: "switch", name: "sw" }).toBeChecked();
      await page.expect({ role: "switch", name: "off" }).not.toBeChecked();
      await page.check({ role: "switch", name: "off" });
      await page.expect({ role: "switch", name: "off" }).toBeChecked();
      // aria-hidden text is not part of the name.
      await page.expect({ role: "button", name: "example.com", exact: true }).toBeVisible();
      // A css target that names its own within element.
      await page.click({ css: 'article.label-card [aria-label="Rename"]', within: { css: "article.label-card", hasText: "Receipts" } });
      // Function keys.
      await page.click("#k");
      await page.keyboard.press("F2");
      await page.keyboard.press("Shift+F10");
      expect(await page.text("#log")).toContain("F2|F2|false;");
      expect(await page.text("#log")).toContain("F10|F10|true;");
      if (browser === "chrome") {
        await page.keyboard.press("ContextMenu");
        expect(await page.text("#log")).toContain("ContextMenu|ContextMenu|false;");
      } else {
        await expect(page.keyboard.press("ContextMenu")).rejects.toThrow("Firefox cannot press ContextMenu");
      }
    } finally {
      server.stop(true);
      await ext.close();
    }
  }, 120_000);
}

const FOCUS_PAGE = `<!doctype html><title>f</title><input id="a" aria-label="A" value="old"><input id="b" aria-label="B"><div id="plain">x</div><pre id="log"></pre>
<script>for (const id of ["a", "b"]) document.getElementById(id).addEventListener("input", (e) => { document.getElementById("log").textContent += id + ":" + e.isTrusted + ";"; });</script>`;

for (const browser of ["chrome", "firefox"] as const) {
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(`${browser}: focus, a trusted fill, bringToFront, a long click timeout, stopBackground twice`, async () => {
    const root = await mkdtemp(join(tmpdir(), "extkit-e2e-focus-"));
    roots.push(root);
    await Bun.write(join(root, "package.json"), JSON.stringify({ name: "foc", version: "1.0.0", private: true }));
    await Bun.write(
      join(root, "extkit.config.jsonc"),
      JSON.stringify({ manifestVersion: 3, manifest: { name: "Foc", version: "0.1.0", description: "d", browser_specific_settings: { gecko: { id: "foc@test.dev", data_collection_permissions: { required: ["none"] } } } } }),
    );
    await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
    const server = Bun.serve({ port: 0, fetch: () => new Response(FOCUS_PAGE, { headers: { "content-type": "text/html" } }) });
    const ext = await launchTestExtension({ rootDir: root, browser, headless: true });
    try {
      const page = await ext.openPage(`http://127.0.0.1:${server.port}/`);
      await page.focus("#b");
      await page.expect("#b").toBeFocused();
      await page.keyboard.type("hi");
      await expect(page.focus("#plain", { timeoutMs: 500 })).rejects.toThrow("did not take the focus");
      // fill makes untrusted events; fill with real: true types with the browser's keyboard and replaces what was there.
      await page.fill("#a", "new");
      await page.fill("#a", "newer", { real: true });
      await page.expect("#a").toHaveValue("newer");
      await page.fill("#b", "", { real: true });
      await page.expect("#b").toHaveValue("");
      const log = await page.text("#log");
      expect(log).toContain("a:false;");
      expect(log).toContain("a:true;");
      expect(log).toContain("b:true;");
      // A second page hides the first; bringToFront shows it again.
      const other = await ext.openPage(`http://127.0.0.1:${server.port}/`);
      await page.bringToFront();
      expect(await page.evaluate(() => document.visibilityState)).toBe("visible");
      await other.close();
      // The action's own timeout may be longer than the protocol's old 5 s limit.
      const started = Date.now();
      await expect(page.click({ text: "does not exist" }, { timeoutMs: 6500 })).rejects.toThrow("No visible element matched");
      expect(Date.now() - started).toBeGreaterThan(6000);
      // Stopping what is already stopped is the wanted state, not an error.
      await ext.stopBackground();
      await ext.stopBackground();
      if (browser === "firefox") await expect(ext.route("moz-extension://*/*.js", () => ({ action: "continue" }) as never)).rejects.toThrow("does not report requests for the extension's own files");
    } finally {
      server.stop(true);
      await ext.close();
    }
  }, 180_000);
}

const REAL_PAGE = `<!doctype html><title>r</title><style>
#strip { width: 300px; height: 40px; display: flex; overflow-x: auto; scroll-behavior: smooth; }
#strip button { flex: 0 0 90px; }
#cover { position: fixed; left: 0; top: 80px; width: 400px; height: 80px; background: #ccc; z-index: 5; }
#slide { position: absolute; left: 10px; top: 200px; transition: left 0.6s; }
</style>
<div id="strip">${Array.from({ length: 12 }, (_, i) => `<button id="b${i}" data-i="${i}">B${i}</button>`).join("")}</div>
<button id="under" style="position:fixed;left:20px;top:100px">Under</button><div id="cover"></div>
<button id="slide">Slide</button>
<div role="menuitem" aria-disabled="true" id="mi">Item</div>
<div role="dialog" aria-label="Virus checks"><label>L <input id="in"></label></div>
<pre id="log"></pre>
<script>
const log = (t) => { document.getElementById("log").textContent += t + ";"; };
for (const b of document.querySelectorAll("#strip button")) b.addEventListener("click", () => log("clicked" + b.dataset.i));
document.getElementById("under").addEventListener("click", () => log("under"));
document.getElementById("slide").addEventListener("click", () => log("slide"));
setTimeout(() => document.getElementById("cover").remove(), 900);
setTimeout(() => { document.getElementById("slide").style.left = "250px"; }, 300);
</script>`;

for (const browser of ["chrome", "firefox"] as const) {
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(`${browser}: a real click waits for a smooth scroll, a cover and a moving target; aria-disabled; exact stays on its own target`, async () => {
    const root = await mkdtemp(join(tmpdir(), "extkit-e2e-realclick-"));
    roots.push(root);
    await Bun.write(join(root, "package.json"), JSON.stringify({ name: "rc", version: "1.0.0", private: true }));
    await Bun.write(
      join(root, "extkit.config.jsonc"),
      JSON.stringify({ manifestVersion: 3, manifest: { name: "Rc", version: "0.1.0", description: "d", browser_specific_settings: { gecko: { id: "rc@test.dev", data_collection_permissions: { required: ["none"] } } } } }),
    );
    await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
    const server = Bun.serve({ port: 0, fetch: () => new Response(REAL_PAGE, { headers: { "content-type": "text/html" } }) });
    const ext = await launchTestExtension({ rootDir: root, browser, headless: true });
    try {
      const page = await ext.openPage(`http://127.0.0.1:${server.port}/`);
      // The cover goes away after about 900 ms: the click waits instead of failing at once.
      await page.click("#under", { real: true, timeoutMs: 4000 });
      // The ninth button of a smooth scroller, and no neighbour is clicked.
      await page.click("#b8", { real: true });
      // A target that is still sliding is clicked where it stops.
      await page.click("#slide", { real: true });
      const log = await page.text("#log");
      expect(log).toContain("under;");
      expect(log).toContain("clicked8;");
      expect(log).not.toMatch(/clicked[0-79]|clicked1[01]/);
      expect(log).toContain("slide;");
      // aria-disabled counts as disabled.
      await page.expect({ role: "menuitem", name: "Item" }).toBeDisabled();
      // `exact` belongs to the target it is written on, not to its within.
      await page.expect({ label: "L", exact: true, within: { role: "dialog", name: "Virus" } }).toBeVisible();
    } finally {
      server.stop(true);
      await ext.close();
    }
  }, 120_000);
}

(e2e && findBrowserExecutable("chrome") ? test : test.skip)("chrome: ext.route sees the extension's own script files", async () => {
  const root = await mkdtemp(join(tmpdir(), "extkit-e2e-extroute-"));
  roots.push(root);
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "er", version: "1.0.0", private: true }));
  await Bun.write(join(root, "extkit.config.jsonc"), JSON.stringify({ manifestVersion: 3, manifest: { name: "Er", version: "0.1.0", description: "d" } }));
  await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
  await Bun.write(join(root, "entrypoints", "popup", "index.html"), `<!doctype html><title>p</title><script type="module" src="./main.ts"></script>`);
  await Bun.write(join(root, "entrypoints", "popup", "main.ts"), `import("./lazy").then((m) => { document.title = m.name; });\n`);
  await Bun.write(join(root, "entrypoints", "popup", "lazy.ts"), `export const name = "lazy loaded";\n`);
  const ext = await launchTestExtension({ rootDir: root, browser: "chrome", headless: true });
  try {
    const page = await ext.openPage("popup");
    const handle = await ext.route(/\.js$/, () => undefined);
    await page.reload();
    await page.waitFor("title", { state: "hidden" }).catch(() => {});
    await Bun.sleep(1000);
    expect(handle.requests.length).toBeGreaterThan(0);
    expect(handle.requests.every((r) => r.url.startsWith("chrome-extension://"))).toBe(true);
  } finally {
    await ext.close();
  }
}, 90_000);

(e2e && findBrowserExecutable("chrome") ? test : test.skip)("chrome: pages share one window, and the page a test uses is in front (animation frames, visibility)", async () => {
  const root = await mkdtemp(join(tmpdir(), "extkit-e2e-frames-"));
  roots.push(root);
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "fr", version: "1.0.0", private: true }));
  await Bun.write(join(root, "extkit.config.jsonc"), JSON.stringify({ manifestVersion: 3, manifest: { name: "Fr", version: "0.1.0", description: "d" } }));
  await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
  await Bun.write(join(root, "entrypoints", "popup", "index.html"), `<!doctype html><title>p</title>`);
  const ext = await launchTestExtension({ rootDir: root, browser: "chrome", headless: true });
  try {
    const first = await ext.openPage("popup");
    const second = await ext.openPage("popup");
    const frame = () => first.evaluate(() => new Promise<string>((resolve) => { const t = setTimeout(() => resolve("none"), 1500); requestAnimationFrame(() => { clearTimeout(t); resolve("frame"); }); }));
    // Using the first page brings it to the front, so it is visible and gets frames; the second is behind it then.
    expect(await frame()).toBe("frame");
    expect(await first.evaluate(() => document.visibilityState)).toBe("visible");
    expect(await second.evaluate(() => document.visibilityState)).toBe("visible");
    expect(await first.evaluate(() => document.visibilityState)).toBe("visible");
    // One window: what an extension sees with currentWindow is the same for both pages.
    const windows = await first.evaluate(() => ((globalThis as unknown as { chrome: unknown }).chrome as { tabs: { query: (q: object) => Promise<Array<{ windowId: number }>> } }).tabs.query({}).then((tabs) => [...new Set(tabs.map((tab) => tab.windowId))].length));
    expect(windows).toBe(1);
    // Escape reaches the page as a key, and does not open a tab (a native key code of the wrong system made Chrome on a Mac do that).
    const tabCount = () => first.evaluate(() => ((globalThis as unknown as { chrome: unknown }).chrome as { tabs: { query: (q: object) => Promise<unknown[]> } }).tabs.query({}).then((tabs) => tabs.length));
    const tabsBefore = await tabCount();
    await first.keyboard.press("Escape");
    await Bun.sleep(300);
    expect(await tabCount()).toBe(tabsBefore);
    expect(await first.evaluate(() => document.visibilityState)).toBe("visible");
    await second.close();
  } finally {
    await ext.close();
  }
}, 90_000);

for (const browser of ["chrome", "firefox"] as const) {
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(`${browser}: bringToFront works on an extension page, and isolatedDisplay says where it cannot work`, async () => {
    const root = await mkdtemp(join(tmpdir(), "extkit-e2e-front-"));
    roots.push(root);
    await Bun.write(join(root, "package.json"), JSON.stringify({ name: "fp", version: "1.0.0", private: true }));
    await Bun.write(
      join(root, "extkit.config.jsonc"),
      JSON.stringify({ manifestVersion: 3, manifest: { name: "Fp", version: "0.1.0", description: "d", browser_specific_settings: { gecko: { id: "fp@test.dev", data_collection_permissions: { required: ["none"] } } } } }),
    );
    await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
    await Bun.write(join(root, "entrypoints", "popup", "index.html"), `<!doctype html><title>p</title>`);
    if (process.platform !== "linux") await expect(launchTestExtension({ rootDir: root, browser, headless: true, isolatedDisplay: true })).rejects.toThrow("needs Linux with Xvfb");
    const ext = await launchTestExtension({ rootDir: root, browser, headless: true });
    try {
      const first = await ext.openPage("popup");
      const second = await ext.openPage("popup");
      await first.bringToFront();
      expect(await first.evaluate(() => document.visibilityState)).toBe("visible");
      await second.close();
    } finally {
      await ext.close();
    }
  }, 120_000);
}

for (const browser of ["chrome", "firefox"] as const) {
  (e2e && findBrowserExecutable(browser) ? test : test.skip)(`${browser}: a real click lands on the part of a button that nothing covers`, async () => {
    const root = await mkdtemp(join(tmpdir(), "extkit-e2e-cover-"));
    roots.push(root);
    await Bun.write(join(root, "package.json"), JSON.stringify({ name: "cv", version: "1.0.0", private: true }));
    await Bun.write(
      join(root, "extkit.config.jsonc"),
      JSON.stringify({ manifestVersion: 3, manifest: { name: "Cv", version: "0.1.0", description: "d", browser_specific_settings: { gecko: { id: "cv@test.dev", data_collection_permissions: { required: ["none"] } } } } }),
    );
    await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() {} };\n`);
    await Bun.write(
      join(root, "entrypoints", "popup", "index.html"),
      `<!doctype html><title>p</title><body style="margin:0"><div id="dlg" style="height:150px;overflow:auto;position:relative">
<div style="height:200px"></div>
<div style="position:relative;height:40px"><button id="b" style="height:40px;width:100px">Save</button>
<div style="position:absolute;left:0;top:14px;width:100px;height:40px;background:#ccc">next row</div></div>
<div style="height:300px"></div></div>`,
    );
    const ext = await launchTestExtension({ rootDir: root, browser, headless: true });
    try {
      const page = await ext.openPage("popup");
      // (An extension page allows no inline handlers, so the listener is added from the test.)
      await page.evaluate(() => document.getElementById("b")!.addEventListener("click", () => (document.title = "clicked")));
      await page.click("#b", { real: true });
      expect(await page.evaluate(() => document.title)).toBe("clicked");
    } finally {
      await ext.close();
    }
  }, 120_000);
}
