import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditExtension, buildExtension } from "../src";
import pkg from "../package.json";
import { formatMigrateReport, migrationFileLists } from "../src/cli/ui";
import { migrateWxtProject } from "../src/migrate/wxt-migrate";

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((r) => rm(r, { recursive: true, force: true })));
});

async function wxtProject(tsconfig: string) {
  const root = await mkdtemp(join(tmpdir(), "extkit-migrate-polish-"));
  roots.push(root);
  await mkdir(join(root, "entrypoints"), { recursive: true });
  await Bun.write(join(root, "wxt.config.ts"), `export default { manifest: { name: "W", description: "d", version: "1.0.0" } };\n`);
  await Bun.write(join(root, "entrypoints", "background.ts"), `export default defineBackground(() => {});\n`);
  await Bun.write(join(root, "tsconfig.json"), tsconfig);
  await Bun.write(
    join(root, "package.json"),
    JSON.stringify({ name: "w", version: "1.0.0", scripts: { dev: "wxt" }, devDependencies: { wxt: "^0.21.5", "@wxt-dev/module-react": "^1.1.0" } }, null, 2),
  );
  return root;
}

test("migrate points tsconfig extends at .extkit/tsconfig.json, and a dry run leaves it alone", async () => {
  const root = await wxtProject(`{\n  "extends": "./.wxt/tsconfig.json",\n  "include": ["entrypoints/**/*"]\n}\n`);
  const dry = await migrateWxtProject(root, { dryRun: true });
  expect(dry.actions.some((a) => a.description.includes('"extends"'))).toBe(true);
  expect(await Bun.file(join(root, "tsconfig.json")).text()).toContain("./.wxt/tsconfig.json");

  await migrateWxtProject(root, { dryRun: false });
  const text = await Bun.file(join(root, "tsconfig.json")).text();
  expect(text).toContain('"extends": "./.extkit/tsconfig.json"');
  expect(text).not.toContain(".wxt/");
});

test("migrate writes the version of the running extkit, and lists the wxt packages that are still there as a manual step", async () => {
  const root = await wxtProject(`{ "extends": ".wxt/tsconfig.json" }\n`);
  const res = await migrateWxtProject(root, { dryRun: false });
  const written = JSON.parse(await Bun.file(join(root, "package.json")).text()) as { devDependencies: Record<string, string> };
  expect(written.devDependencies["extkitjs"]).toBe(`^${pkg.version}`);
  expect(res.manualSteps.some((w) => w.includes("wxt") && w.includes("@wxt-dev/module-react") && w.includes("remove them"))).toBe(true);
  expect(res.warnings.some((w) => w.includes("still lists"))).toBe(false);
  // A tsconfig that names it without "./" is rewritten too.
  expect(await Bun.file(join(root, "tsconfig.json")).text()).toContain("./.extkit/tsconfig.json");
});

test("the migrate summary counts what the actions changed, copied and removed", () => {
  const lists = migrationFileLists(
    {
      actions: [
        { kind: "create", to: "/p/extkit.config.ts", description: "Generate config" },
        { kind: "transform", from: "/p/package.json", to: "/p/package.json", description: "Update scripts" },
        { kind: "transform", from: "/p/package.json", to: "/p/package.json", description: "Add extkitjs" },
        { kind: "copy", from: "/a", to: "/p/public/icon.png", description: "Copy icon" },
        { kind: "transform", from: "/p/old.json", to: "/p/old.json", description: "Remove old.json (replaced)" },
      ],
    },
    ["/p/.gitignore"],
  );
  expect(lists.changedFiles).toEqual(["/p/extkit.config.ts", "/p/package.json", "/p/.gitignore"]);
  expect(lists.copiedFiles).toEqual(["/p/public/icon.png"]);
  expect(lists.removedFiles).toEqual(["/p/old.json"]);
  const text = formatMigrateReport("wxt", lists);
  expect(text).toContain("3 changed, 1 copied, 1 removed");
});

test("a Firefox audit warns when data_collection_permissions is missing, and is quiet when it is set", async () => {
  async function audit(gecko: string) {
    const root = await mkdtemp(join(tmpdir(), "extkit-dcp-"));
    roots.push(root);
    await mkdir(join(root, "entrypoints"), { recursive: true });
    await Bun.write(
      join(root, "extkit.config.ts"),
      `export default { manifest: { name: "F", version: "1.0.0", description: "d", browser_specific_settings: { gecko: { id: "f@example.com"${gecko} } } } };\n`,
    );
    await Bun.write(join(root, "entrypoints", "background.ts"), `console.log("bg");\n`);
    await buildExtension(root, { browser: "firefox" });
    return (await auditExtension(root, { browser: "firefox" })).findings;
  }
  const missing = await audit("");
  const found = missing.find((f) => f.code === "FIREFOX_DATA_COLLECTION");
  expect(found?.level).toBe("warn");
  expect(found?.fix).toContain('required: ["none"]');
  const set = await audit(`, data_collection_permissions: { required: ["none"] }`);
  expect(set.some((f) => f.code === "FIREFOX_DATA_COLLECTION")).toBe(false);
});

test("the data collection warning is only for Firefox", async () => {
  const root = await mkdtemp(join(tmpdir(), "extkit-dcp-chrome-"));
  roots.push(root);
  await mkdir(join(root, "entrypoints"), { recursive: true });
  await Bun.write(join(root, "extkit.config.ts"), `export default { manifest: { name: "C", version: "1.0.0", description: "d" } };\n`);
  await Bun.write(join(root, "entrypoints", "background.ts"), `console.log("bg");\n`);
  await buildExtension(root, { browser: "chrome" });
  const { findings } = await auditExtension(root, { browser: "chrome" });
  expect(findings.some((f) => f.code === "FIREFOX_DATA_COLLECTION")).toBe(false);
});
