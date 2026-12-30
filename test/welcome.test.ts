import { afterAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { buildExtension } from "../src";
import { renderWelcome, welcomeName, welcomeText, type WelcomeEnv } from "../src/modules/welcome-page";
import { WELCOME_LANGUAGES, WELCOME_STRINGS, pickWelcomeLanguage } from "../src/modules/welcome-strings";
import { welcomePageHtml, welcomeTriggerCode } from "../src/modules/welcome";

const TMP = join(import.meta.dir, ".tmp-welcome");
afterAll(async () => rm(TMP, { recursive: true, force: true }));

describe("texts", () => {
  test("every language has every text, and the ones that mention the extension name it with {name}", () => {
    expect(WELCOME_LANGUAGES.length).toBeGreaterThanOrEqual(25);
    for (const lang of WELCOME_LANGUAGES) {
      const s = WELCOME_STRINGS[lang]!;
      expect(Object.keys(s).sort(), lang).toEqual(["hello", "pin", "settings", "thanks", "updated"]);
      for (const v of Object.values(s)) expect(v.trim().length, lang).toBeGreaterThan(1);
      for (const k of ["thanks", "pin", "updated"] as const) expect(s[k], `${lang}.${k}`).toContain("{name}");
    }
  });

  test("a browser language tag picks the nearest built-in language, and English when there is none", () => {
    expect(pickWelcomeLanguage("pt-BR")).toBe("pt");
    expect(pickWelcomeLanguage("zh-Hant-TW")).toBe("zh-TW");
    expect(pickWelcomeLanguage("zh-CN")).toBe("zh");
    expect(pickWelcomeLanguage("no")).toBe("nb");
    expect(pickWelcomeLanguage("de_AT")).toBe("de");
    expect(pickWelcomeLanguage("xx")).toBe("en");
    expect(pickWelcomeLanguage(undefined)).toBe("en");
  });
});

/** The few DOM calls the page makes, enough to read back what it wrote. */
class Node_ {
  lang = ""; dir = ""; className = ""; textContent = ""; src = ""; alt = ""; type = ""; value = ""; selected = false; children: Node_[] = [];
  attrs: Record<string, string> = {};
  constructor(public tag: string) {}
  append(...n: Node_[]) { this.children.push(...n); }
  replaceChildren(...n: Node_[]) { this.children = n; }
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  getAttribute(k: string) { return this.attrs[k] ?? null; }
  addEventListener() {}
  all(): Node_[] { return [this, ...this.children.flatMap((c) => c.all())]; }
  querySelectorAll(sel: string) { return this.all().filter((n) => n.className === sel.slice(1)); }
}
function fakeEnv(over: { manifest?: Record<string, any>; lang?: string; messages?: Record<string, string>; query?: string; pinned?: boolean | "none"; custom?: string } = {}) {
  const body = new Node_("body");
  const root = new Node_("html");
  if (over.custom) root.attrs["data-mascot"] = over.custom;
  const doc = { body, documentElement: root, createElement: (t: string) => new Node_(t), createElementNS: (_: string, t: string) => new Node_(t), title: "", defaultView: null } as unknown as Document;
  const env: WelcomeEnv = {
    api: {
      runtime: { getManifest: () => over.manifest ?? { name: "Cool Ext", icons: { "16": "i16.png", "128": "i128.png" } }, getURL: (p) => `chrome-extension://abc/${p}` },
      i18n: { getUILanguage: () => over.lang ?? "fr", getMessage: (k) => over.messages?.[k] ?? "" },
      ...(over.pinned === "none" ? {} : { action: { getUserSettings: async () => ({ isOnToolbar: over.pinned === true }) } }),
    },
    document: doc,
    query: new URLSearchParams(over.query ?? ""),
  };
  return { env, body, root, texts: () => body.all().map((n) => n.textContent).filter(Boolean) };
}

describe("page", () => {
  test("shows hello and thanks in the browser language, with the extension's name, and the pin hint when the button is not on the toolbar", async () => {
    const t = fakeEnv({ lang: "fr", pinned: false });
    await renderWelcome(t.env);
    expect(t.texts()).toContain("Bonjour !");
    expect(t.texts()).toContain("Merci d'avoir installé Cool Ext");
    expect(t.texts().some((x) => x.startsWith("Épinglez Cool Ext"))).toBe(true);
    expect(t.root.lang).toBe("fr");
  });

  test("no pin hint when the button is already on the toolbar or the browser cannot say", async () => {
    for (const pinned of [true, "none"] as const) {
      const t = fakeEnv({ pinned });
      await renderWelcome(t.env);
      expect(t.body.querySelectorAll(".pin").length, String(pinned)).toBe(0);
    }
  });

  test("the extension's name is written as text, so markup in it stays text", async () => {
    const t = fakeEnv({ manifest: { name: "<img src=x onerror=alert(1)>" } });
    await renderWelcome(t.env);
    expect(t.texts().some((x) => x.includes("<img src=x onerror=alert(1)>"))).toBe(true);
    expect(t.body.all().some((n) => n.tag === "img" && n.src.includes("onerror"))).toBe(false);
  });

  test("a `welcome_*` message in _locales replaces the built-in text, and a __MSG_name__ is looked up", async () => {
    const t = fakeEnv({ manifest: { name: "__MSG_appName__" }, messages: { welcome_hello: "Howdy!", appName: "Localized" } });
    await renderWelcome(t.env);
    expect(t.texts()).toContain("Howdy!");
    expect(welcomeName(t.env)).toBe("Localized");
    expect(welcomeText(t.env, "en", "settings", "x")).toBe("Open settings");
  });

  test("?lang= overrides the browser language, ?update=1 says it was updated, ?preview=1 adds a picker and the hint", async () => {
    const t = fakeEnv({ lang: "en", query: "lang=de&update=1&preview=1", pinned: "none" });
    await renderWelcome(t.env);
    expect(t.texts()).toContain("Hallo!");
    expect(t.texts()).toContain("Cool Ext wurde aktualisiert");
    expect(t.body.querySelectorAll(".lang-picker").length).toBe(1);
    expect(t.body.querySelectorAll(".pin").length).toBe(1);
  });

  test("right-to-left languages set the page direction, and the mascot uses the icon (or the project's own image)", async () => {
    const ar = fakeEnv({ lang: "ar" });
    await renderWelcome(ar.env);
    expect(ar.root.dir).toBe("rtl");
    expect(ar.body.all().find((n) => n.tag === "img")?.src).toBe("chrome-extension://abc/i128.png");
    const own = fakeEnv({ custom: "welcome-mascot.svg" });
    await renderWelcome(own.env);
    expect(own.body.all().find((n) => n.tag === "img")?.src).toBe("chrome-extension://abc/welcome-mascot.svg");
  });
});

describe("module", () => {
  const write = async (name: string, config: string) => {
    const dir = join(TMP, name);
    await Bun.write(join(dir, "entrypoints", "background.ts"), "export default defineBackground(() => { console.log('bg'); });\n");
    await Bun.write(join(dir, "extkit.config.ts"), `import { welcome } from ${JSON.stringify(join(import.meta.dir, "..", "src", "modules", "welcome"))};\nexport default { manifest: { name: 'W', version: '1.0.0' }, modules: [${config}] };\n`);
    return dir;
  };
  const bgText = async (outDir: string) => (await Bun.file(join(outDir, "background.js")).text());

  test("a production build writes the page, script and style, with no inline script, and adds the install trigger to the background", async () => {
    const dir = await write("on", "welcome()");
    const res = await buildExtension(dir, { mode: "production" });
    for (const f of ["welcome.html", "welcome.js", "welcome.css"]) expect(existsSync(join(res.outDir, f)), f).toBe(true);
    const html = await Bun.file(join(res.outDir, "welcome.html")).text();
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/);
    expect(html).not.toMatch(/\son\w+=|<style/i);
    expect((await Bun.file(join(res.outDir, "welcome.js")).text()).length).toBeLessThan(10_000 + 6_000); // page script with the 27-language table
    const bg = await bgText(res.outDir);
    expect(bg).toContain("onInstalled");
    expect(bg).toContain("welcome.html");
    expect(bg).toContain("console.log"); // the project's own background is still there
  });

  test("openOnInstall: false and enabled: false leave the background alone; a development build stays quiet unless asked", async () => {
    for (const [name, cfg, mode, expected] of [
      ["off1", "welcome({ openOnInstall: false })", "production", false],
      ["off2", "welcome({ enabled: false })", "production", false],
      ["dev", "welcome()", "development", false],
      ["devon", "welcome({ openInDevelopment: true })", "development", true],
    ] as const) {
      const dir = await write(name, cfg);
      const res = await buildExtension(dir, { mode });
      expect((await bgText(res.outDir)).includes("onInstalled") && (await bgText(res.outDir)).includes("welcome.html"), name).toBe(expected);
    }
  });

  test("the trigger opens the page only for an install (or an update when asked) and not for an admin install", () => {
    const code = welcomeTriggerCode({ install: true, update: false });
    expect(code).toContain('install&&true');
    expect(code).toContain('update&&false');
    expect(code).toContain('installType!=="admin"');
    expect(code).not.toMatch(/chrome\.management|browser\.management/); // would need the management permission in the permission check
    expect(welcomePageHtml("welcome-mascot.svg")).toContain('data-mascot="welcome-mascot.svg"');
  });

  test("a mascot that is missing or not an image is refused with a message", async () => {
    const dir = await write("badmascot", "welcome({ mascot: 'nope.svg' })");
    await expect(buildExtension(dir, { mode: "production" })).rejects.toThrow(/mascot not found/);
    await Bun.write(join(TMP, "badmascot", "doc.txt"), "x");
    await Bun.write(join(TMP, "badmascot", "extkit.config.ts"), `import { welcome } from ${JSON.stringify(join(import.meta.dir, "..", "src", "modules", "welcome"))};\nexport default { manifest: { name: 'W', version: '1.0.0' }, modules: [welcome({ mascot: 'doc.txt' })] };\n`);
    await expect(buildExtension(join(TMP, "badmascot"), { mode: "production" })).rejects.toThrow(/use SVG, PNG/);
  });
});
