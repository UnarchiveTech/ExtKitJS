import { expect, test } from "bun:test";
import { autoImportsSource } from "../src/build/bundler-plugins";
import { createViteAutoImportsPlugin } from "../src/compat/vite-fallback";

test("the vite fallback resolves #imports to the runtime helpers and nothing else", () => {
  const plugin = createViteAutoImportsPlugin();
  const id = plugin.resolveId("#imports");
  expect(id).toBe("\0extkit-virtual-imports");
  expect(plugin.resolveId("./imports")).toBeNull();
  expect(plugin.resolveId("react")).toBeNull();
  const source = plugin.load(id!)!;
  for (const name of ["defineBackground", "defineContentScript", "defineUnlistedScript", "createShadowRootUi", "storage", "browser", "i18n"]) {
    expect(source, name).toMatch(new RegExp(`\\b${name}\\b`));
  }
  expect(plugin.load("/some/other/file.ts")).toBeNull();
  expect(plugin.enforce).toBe("pre");
});

test("both bundlers get the same #imports exports from one source", () => {
  const source = autoImportsSource("/abs/client.js");
  expect(source).toContain('from "/abs/client.js"');
  expect(createViteAutoImportsPlugin().load("\0extkit-virtual-imports")).toContain("defineContentScript");
});
