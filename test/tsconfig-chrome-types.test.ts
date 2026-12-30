import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initProject } from "../src";
import { runDoctor } from "../src/quality/doctor";
import { chromeTypesInstalled, prepareProject, tsconfigMissesChromeTypes, UNTYPED_BROWSER_HINT } from "../src/project/prepare";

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

test("prepare says how to get the types when @types/chrome is missing, and stays quiet when it is there", async () => {
  const without = await prepareProject(await project(undefined, false));
  expect(without.warnings).toContain(UNTYPED_BROWSER_HINT);
  const withTypes = await prepareProject(await project(undefined, true));
  expect(withTypes.warnings ?? []).not.toContain(UNTYPED_BROWSER_HINT);
});

test("`browser` from extkitjs/client is typed with @types/chrome: a right call compiles, a wrong one does not", async () => {
  const dir = await project(undefined);
  await Bun.write(
    join(dir, "node_modules", "@types", "chrome", "index.d.ts"),
    "declare namespace chrome { namespace tabs { interface Tab { id?: number; url?: string } function query(q: { active?: boolean }): Promise<Tab[]>; } }\n",
  );
  await prepareProject(dir);
  const repo = join(import.meta.dir, "..");
  const check = async (source: string) => {
    await Bun.write(join(dir, "check.ts"), source);
    await Bun.write(
      join(dir, "tsconfig.check.json"),
      JSON.stringify({
        compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "bundler", strict: true, noEmit: true, skipLibCheck: true, types: [], paths: { extkitjs: [join(repo, "src/index.ts")], "extkitjs/client": [join(repo, "src/client.ts")] } },
        files: ["check.ts", ".extkit/types/extkit-browser.d.ts"],
      }),
    );
    const proc = Bun.spawn([join(repo, "node_modules/.bin/tsc"), "-p", "tsconfig.check.json"], { cwd: dir, stdout: "pipe", stderr: "pipe" });
    // The stand-in types are smaller than the real ones, so extkitjs's own sources report errors too: only the lines about the checked file count.
    const out = (await new Response(proc.stdout).text()).split("\n").filter((line) => line.startsWith("check.ts(")).join("\n");
    return { code: await proc.exited, out };
  };
  const good = await check(`import { browser } from "extkitjs/client";\nconst tabs = await browser.tabs.query({ active: true });\nconst id: number | undefined = tabs[0]?.id;\nexport { id };\n`);
  expect(good.out).toBe("");
  const bad = await check(`import { browser } from "extkitjs/client";\nawait browser.tabs.query(5);\nawait browser.tabs.nope();\n`);
  // The Firefox-only APIs are typed too: a right call compiles, a wrong one does not.
  const fx = await check(`import { browser } from "extkitjs/client";\nawait browser.sidebarAction.open();\nconst id = browser.menus.create({ id: "x", title: "X", contexts: ["page"] });\nconst info: string = (await browser.runtime.getBrowserInfo()).version;\nawait browser.theme.update({ colors: { frame: "#000" } });\nbrowser.menus.onClicked.addListener((click) => void click.menuItemId);\nexport { id, info };\n`);
  expect(fx.out).toBe("");
  const fxBad = await check(`import { browser } from "extkitjs/client";\nawait browser.sidebarAction.nope();\nawait browser.menus.create({ title: 5 });\nawait browser.theme.update(5);\n`);
  expect(fxBad.out).toContain("check.ts(2,");
  expect(fxBad.out).toContain("check.ts(3,");
  expect(fxBad.out).toContain("check.ts(4,");
  expect(bad.out).toContain("check.ts(2,"); // browser.tabs.query(5)
  expect(bad.out).toContain("check.ts(3,"); // browser.tabs.nope()
}, 60_000);
