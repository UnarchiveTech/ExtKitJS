import { expect, test } from "bun:test";
import { defineBackground, defineContentScript, defineUnlistedScript } from "../src/runtime/runtime";

// bun test sets NODE_ENV=test, so importing an entrypoint file only returns its definition, as with WXT.
test("under a test runner the define functions return the definition and do not run main", () => {
  expect(process.env.NODE_ENV).toBe("test");
  let ran = 0;
  const cs = defineContentScript({ matches: ["<all_urls>"], main: () => void ran++ });
  const bg = defineBackground(() => void ran++);
  const un = defineUnlistedScript({ main: () => void ran++ });
  expect(ran).toBe(0);
  expect(typeof cs.main).toBe("function");
  expect(typeof bg).toBe("function");
  expect(typeof (un as { main: unknown }).main).toBe("function");
});

test("outside a test runner main runs once, with ctx for a content script", () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    let seen: unknown;
    let bgRan = 0;
    defineContentScript({ matches: ["<all_urls>"], main: (ctx) => void (seen = ctx) });
    defineBackground(() => void bgRan++);
    expect(typeof (seen as { onInvalidated?: unknown }).onInvalidated).toBe("function");
    expect(bgRan).toBe(1);
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});
