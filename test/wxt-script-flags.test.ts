import { expect, test } from "bun:test";
import { translateWxtFlags } from "../src/migrate/wxt-migrate";

test("WXT flags are rewritten to the extkit spelling", () => {
  expect(translateWxtFlags("extkit dev --mv2")).toBe("extkit dev --mv 2");
  expect(translateWxtFlags("extkit build --mv3 -b firefox")).toBe("extkit build --mv 3 -b firefox");
  expect(translateWxtFlags("extkit build -m staging")).toBe("extkit build --mode staging");
  expect(translateWxtFlags("extkit pack --sources -b firefox")).toBe("extkit pack -b firefox");
  expect(translateWxtFlags("extkit dev --browser=firefox")).toBe("extkit dev --browser=firefox");
});
