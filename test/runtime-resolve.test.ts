import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { resolveRuntimeModule } from "../src/util/runtime-resolve";

const SRC = join(import.meta.dir, "..", "src").replaceAll("\\", "/");

test("the runtime modules the build injects into extensions are found from the source layout", () => {
  for (const name of ["client", "react", "storage", "analytics"]) {
    const path = resolveRuntimeModule(name);
    expect(path).toBe(`${SRC}/${name}.ts`);
    expect(existsSync(path)).toBe(true);
  }
});

test("a name that does not exist still returns a path (the first candidate), not an exception", () => {
  expect(resolveRuntimeModule("nope")).toContain("nope.ts");
});
