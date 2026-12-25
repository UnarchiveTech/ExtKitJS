import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initProject } from "../src";
import { runDoctor } from "../src/quality/doctor";
import { chromeTypesInstalled, prepareProject, tsconfigMissesChromeTypes } from "../src/project/prepare";

const roots: string[] = [];
afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

const OLD = JSON.stringify({ extends: "./.extkit/tsconfig.json", files: ["./.extkit/types/imports.d.ts"], include: ["./**/*"] });

async function project(tsconfig: string | undefined, withChromeTypes = true): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "extkit-tscfg-"));
  roots.push(root);
  const dir = join(root, "app");
  await initProject(dir, "vanilla-ts");
  if (withChromeTypes) {
    await Bun.write(join(dir, "node_modules", "@types", "chrome", "package.json"), JSON.stringify({ name: "@types/chrome", version: "0.0.0", types: "index.d.ts" }));
    await Bun.write(join(dir, "node_modules", "@types", "chrome", "index.d.ts"), "declare namespace chrome {}\n");
  }
  if (tsconfig !== undefined) await Bun.write(join(dir, "tsconfig.json"), tsconfig);
  return dir;
}

test("an old starter tsconfig that hides the chrome types is reported, with the fix", async () => {
  const dir = await project(OLD);
  expect(chromeTypesInstalled(dir)).toBe(true);
  const problem = tsconfigMissesChromeTypes(dir);
  expect(problem).toContain("extkit-browser.d.ts");
  expect(problem).toContain('"include": ["./**/*", "./.extkit/types/**/*.d.ts"]');
});

test("nothing is reported when the tsconfig is fine or is not ours to judge", async () => {
  // The current starter, a tsconfig that lists the file itself, and one that inherits everything.
  expect(tsconfigMissesChromeTypes(await project(undefined))).toBeUndefined();
  const listed = JSON.stringify({ extends: "./.extkit/tsconfig.json", files: ["./.extkit/types/imports.d.ts", "./.extkit/types/extkit-browser.d.ts"] });
  expect(tsconfigMissesChromeTypes(await project(listed))).toBeUndefined();
  expect(tsconfigMissesChromeTypes(await project(JSON.stringify({ extends: "./.extkit/tsconfig.json" })))).toBeUndefined();
  // Not extending ours, comments in the file, or no @types/chrome at all.
  expect(tsconfigMissesChromeTypes(await project(JSON.stringify({ files: ["a.ts"] })))).toBeUndefined();
  // Comments are allowed in a tsconfig: the file is judged like any other.
  expect(tsconfigMissesChromeTypes(await project("// mine\n" + OLD))).toContain("sets its own");
  expect(tsconfigMissesChromeTypes(await project(OLD, false))).toBeUndefined();
});

test("prepare warns about it, and doctor lists it as a warning with the fix", async () => {
  const dir = await project(OLD);
  const result = await prepareProject(dir);
  expect(result.warnings?.some((w) => w.includes("extkit-browser.d.ts"))).toBe(true);
  const report = await runDoctor(dir);
  const check = report.checks.find((c) => c.name === "tsconfig-types");
  expect(check?.status).toBe("warn");
  expect(check?.fix).toContain("./.extkit/types/**/*.d.ts");
  // The current starter has no such check.
  const ok = await runDoctor(await project(undefined));
  expect(ok.checks.find((c) => c.name === "tsconfig-types")).toBeUndefined();
});
