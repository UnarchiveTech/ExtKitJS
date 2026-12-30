import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyShadowCss } from "../src/runtime/css";
import { createShadowRootUi } from "../src";

const g = globalThis as Record<string, unknown>;
const saved = { CSSStyleSheet: g["CSSStyleSheet"], document: g["document"] };
afterEach(() => {
  g["CSSStyleSheet"] = saved.CSSStyleSheet;
  g["document"] = saved.document;
});

class FakeSheet {
  css = "";
  replaceSync(css: string) {
    this.css = css;
  }
}

function fakeShadow(sheets: unknown[] | null = []) {
  const children: Array<{ tag: string; textContent: string }> = [];
  const shadow: Record<string, unknown> = {
    ...(sheets ? { adoptedStyleSheets: sheets } : {}),
    appendChild: (el: { tag: string; textContent: string }) => void children.push(el),
  };
  return { shadow: shadow as unknown as ShadowRoot, children, raw: shadow };
}

function fakeDocument() {
  return { createElement: (tag: string) => ({ tag, textContent: "", dataset: {}, style: {}, appendChild() {} }) };
}

test("applyShadowCss adopts a constructed stylesheet, keeping existing ones, and adds no <style> element", () => {
  g["CSSStyleSheet"] = FakeSheet;
  g["document"] = fakeDocument();
  const existing = new FakeSheet();
  const { shadow, children, raw } = fakeShadow([existing]);
  expect(applyShadowCss(shadow, ".a { color: red }")).toBeUndefined();
  const adopted = raw["adoptedStyleSheets"] as FakeSheet[];
  expect(adopted).toHaveLength(2);
  expect(adopted[0]).toBe(existing);
  expect(adopted[1]?.css).toBe(".a { color: red }");
  expect(children).toHaveLength(0);
});

test("applyShadowCss falls back to a <style> element without constructable stylesheets or adoptedStyleSheets", () => {
  g["document"] = fakeDocument();
  g["CSSStyleSheet"] = undefined;
  const none = fakeShadow();
  const el = applyShadowCss(none.shadow, ".b {}");
  expect(el?.textContent).toBe(".b {}");
  expect(none.children).toHaveLength(1);

  g["CSSStyleSheet"] = FakeSheet;
  const noAdopt = fakeShadow(null);
  expect(applyShadowCss(noAdopt.shadow, ".c {}")?.textContent).toBe(".c {}");
  expect(noAdopt.children).toHaveLength(1);
});

test("applyShadowCss falls back when replaceSync or assigning adoptedStyleSheets throws (older Firefox Xray)", () => {
  g["document"] = fakeDocument();
  g["CSSStyleSheet"] = class {
    replaceSync() {
      throw new Error("blocked");
    }
  };
  const a = fakeShadow();
  expect(applyShadowCss(a.shadow, ".d {}")?.textContent).toBe(".d {}");
  expect(a.children).toHaveLength(1);
  expect(a.raw["adoptedStyleSheets"]).toEqual([]);

  g["CSSStyleSheet"] = FakeSheet;
  const b = fakeShadow();
  Object.defineProperty(b.raw, "adoptedStyleSheets", {
    get: () => [],
    set: () => {
      throw new Error("Permission denied to access property");
    },
  });
  expect(applyShadowCss(b.shadow, ".e {}")?.textContent).toBe(".e {}");
  expect(b.children).toHaveLength(1);
});

test("createShadowRootUi puts the shadow CSS in an adopted stylesheet and hoists @font-face to the document", () => {
  g["CSSStyleSheet"] = FakeSheet;
  const headChildren: Array<{ textContent: string }> = [];
  const shadowFake = fakeShadow();
  const hostFake = { attachShadow: () => shadowFake.shadow, style: {}, remove() {}, appendChild() {} };
  g["document"] = {
    head: { appendChild: (el: { textContent: string }) => void headChildren.push(el) },
    body: { appendChild() {} },
    createElement: (tag: string) => (tag === "div" ? { tag, style: {}, appendChild() {} } : tag === "style" ? { tag, textContent: "", dataset: {} } : hostFake),
  };
  const ui = createShadowRootUi({ name: "x-ui", css: `@font-face { font-family: A; src: url(a.woff2); } .btn { color: red; }`, onMount: () => {} });
  const adopted = shadowFake.raw["adoptedStyleSheets"] as FakeSheet[];
  expect(adopted).toHaveLength(1);
  expect(adopted[0]?.css).toContain(".btn");
  expect(adopted[0]?.css).not.toContain("@font-face");
  expect(headChildren.some((c) => c.textContent.includes("@font-face"))).toBe(true);
  expect(shadowFake.children.some((c) => c.tag === "style")).toBe(false);
  expect(typeof ui.remove).toBe("function");
});

test("the shadow-css-csp example serves a plain page and a strict style-src page, and builds for Chrome and Safari", async () => {
  const { handle } = await import("../examples/shadow-css-csp/serve");
  const plain = handle(new Request("http://localhost:4173/"));
  expect(plain.status).toBe(200);
  expect(plain.headers.get("content-security-policy")).toBeNull();
  const strict = handle(new Request("http://localhost:4173/strict"));
  expect(strict.headers.get("content-security-policy")).toContain("style-src 'none'");
  expect(handle(new Request("http://localhost:4173/nope")).status).toBe(404);

  const { buildExtension } = await import("../src");
  const dir = fileURLToPath(new URL("../examples/shadow-css-csp", import.meta.url));
  for (const browser of ["chrome", "safari"] as const) {
    const res = await buildExtension(dir, { browser });
    const manifest = JSON.parse(await Bun.file(res.manifestPath).text());
    expect(manifest.content_scripts[0].matches).toEqual(["http://localhost/*"]);
    expect(manifest.description).toBeTruthy();
    const js = await Bun.file(join(res.manifestPath, "..", "content-scripts", "probe.js")).text();
    expect(js).toContain("adoptedStyleSheets");
  }
});
