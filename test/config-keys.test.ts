import { expect, test } from "bun:test";
import { CONFIG_KEYS, closestConfigKey, unknownConfigKeyWarnings } from "../src/config-keys";

test("a misspelled option is named, with the nearest real one", () => {
  expect(closestConfigKey("brwoser")).toBe("browser");
  expect(closestConfigKey("manifestversion")).toBe("manifestVersion");
  expect(closestConfigKey("zzzzzzzz")).toBeUndefined();
  const [w] = unknownConfigKeyWarnings({ brwoser: "firefox", browser: "chrome" }, "extkit.config.ts");
  expect(w).toContain('unknown option "brwoser"');
  expect(w).toContain('Did you mean "browser"?');
  expect(unknownConfigKeyWarnings({ browser: "chrome", $schema: "x", _note: 1 }, "f")).toEqual([]);
});

test("every option has an entry (the list is checked against ExtkitConfig by the compiler)", () => {
  expect(CONFIG_KEYS).toContain("manifest");
  expect(CONFIG_KEYS).toContain("i18n");
  expect(new Set(CONFIG_KEYS).size).toBe(CONFIG_KEYS.length);
});
