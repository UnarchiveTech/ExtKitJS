import { expect, test } from "bun:test";
import { createContentScriptContext, createShadowRootUi } from "../src/client";

function fakeDocument() {
  const head: unknown[] = [];
  const makeEl = () => {
    const el: any = {
      style: {},
      dataset: {},
      isConnected: false,
      appendChild(child: any) {
        child.isConnected = true;
      },
      attachShadow: () => ({ appendChild: () => {}, adoptedStyleSheets: [] }),
      remove() {
        el.isConnected = false;
        const i = head.indexOf(el);
        if (i >= 0) head.splice(i, 1);
      },
    };
    return el;
  };
  const doc = {
    body: makeEl(),
    head: {
      appendChild(el: any) {
        el.isConnected = true;
        head.push(el);
      },
    },
    createElement: makeEl,
    querySelector: () => null,
  };
  return { doc, head };
}

test("the page-level CSS comes back when a removed UI is mounted again", () => {
  const { doc, head } = fakeDocument();
  const prev = (globalThis as any).document;
  (globalThis as any).document = doc;
  try {
    const ui = createShadowRootUi({ name: "remount-ui", css: "@font-face { font-family: X; src: url(a.woff2); } .a { color: red; }", onMount: () => {} });
    expect(head.length).toBe(1);
    ui.mount();
    ui.remove();
    expect(head.length).toBe(0);
    ui.mount();
    expect(head.length).toBe(1);
    ui.remove();
  } finally {
    (globalThis as any).document = prev;
  }
});

test("mount does nothing once the content script context is invalidated", async () => {
  const { doc } = fakeDocument();
  const prev = (globalThis as any).document;
  (globalThis as any).document = doc;
  try {
    const ctx = createContentScriptContext();
    let mounted = 0;
    const ui = await createShadowRootUi(ctx, { name: "late-ui", onMount: () => void mounted++ });
    ctx.invalidate();
    ui.mount();
    expect(mounted).toBe(0);
  } finally {
    (globalThis as any).document = prev;
  }
});
