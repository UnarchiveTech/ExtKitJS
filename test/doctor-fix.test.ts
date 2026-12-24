import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runDoctor } from "../src/quality/doctor";

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

async function project(opts: { gitignore?: string; git?: boolean; permissions?: string[] } = {}): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "extkit-doctor-"));
  dirs.push(dir);
  await mkdir(join(dir, "entrypoints"), { recursive: true });
  await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "p", version: "1.0.0" }));
  await Bun.write(
    join(dir, "extkit.config.ts"),
    `export default { manifest: { name: "P", version: "1.0.0", description: "d", permissions: ${JSON.stringify(opts.permissions ?? ["storage"])} } };\n`,
  );
  await Bun.write(join(dir, "entrypoints", "background.ts"), `chrome.cookies.getAll({});\nchrome.storage.local.get();\nexport default () => {};\n`);
  if (opts.gitignore !== undefined) await Bun.write(join(dir, ".gitignore"), opts.gitignore);
  if (opts.git) await mkdir(join(dir, ".git"), { recursive: true });
  return dir;
}

const check = (r: Awaited<ReturnType<typeof runDoctor>>, name: string) => r.checks.find((c) => c.name === name)!;

describe("doctor without --fix", () => {
  test("reports what is wrong and changes nothing", async () => {
    const dir = await project({ gitignore: "node_modules/\n" });
    const r = await runDoctor(dir, { browser: "chrome" });
    expect(check(r, "prepared-types").status).toBe("warn");
    expect(check(r, "gitignore").status).toBe("warn");
    expect(check(r, "permissions").message).toContain("cookies");
    expect(r.fixed).toBeUndefined();
    expect(existsSync(join(dir, ".extkit"))).toBe(false);
    expect(await Bun.file(join(dir, ".gitignore")).text()).toBe("node_modules/\n");
    expect(await Bun.file(join(dir, "extkit.config.ts")).text()).not.toContain("cookies");
  });
});

describe("doctor --fix", () => {
  test("generates types, completes .gitignore, adds the missing permission", async () => {
    const dir = await project({ gitignore: "node_modules/\nsecret.txt" });
    const r = await runDoctor(dir, { browser: "chrome", fix: true });
    expect(r.fixed).toEqual(expect.arrayContaining(["prepared-types", "gitignore", "permissions"]));
    expect(check(r, "prepared-types")).toMatchObject({ status: "pass", fixed: true });
    expect(existsSync(join(dir, ".extkit", "types", "imports.d.ts"))).toBe(true);
    // The existing line without a newline at the end is kept, and only the missing entries are added.
    expect(await Bun.file(join(dir, ".gitignore")).text()).toBe("node_modules/\nsecret.txt\n.extension/\n.extkit/\n");
    expect(await Bun.file(join(dir, "extkit.config.ts")).text()).toContain(`"storage", "cookies"`);
    expect(check(r, "permissions").status).toBe("pass");
  });

  test("a second run has nothing left to fix", async () => {
    const dir = await project({ gitignore: "" });
    await runDoctor(dir, { browser: "chrome", fix: true });
    const again = await runDoctor(dir, { browser: "chrome", fix: true });
    expect(again.fixed).toBeUndefined();
    expect(check(again, "gitignore").message).toContain("covers");
    expect(check(again, "permissions").fixed).toBeUndefined();
  });

  test("a .gitignore already listing the entries in other forms is left alone", async () => {
    const dir = await project({ gitignore: "/node_modules\n.extension/*\n.extkit\n" });
    const r = await runDoctor(dir, { browser: "chrome", fix: true });
    expect(r.fixed ?? []).not.toContain("gitignore");
    expect(await Bun.file(join(dir, ".gitignore")).text()).toBe("/node_modules\n.extension/*\n.extkit\n");
  });

  test("creates .gitignore only in a git repository, never otherwise", async () => {
    const plain = await project();
    await runDoctor(plain, { browser: "chrome", fix: true });
    expect(existsSync(join(plain, ".gitignore"))).toBe(false);
    const repo = await project({ git: true });
    await runDoctor(repo, { browser: "chrome", fix: true });
    expect(await Bun.file(join(repo, ".gitignore")).text()).toBe("node_modules/\n.extension/\n.extkit/\n");
  });

  test("a permission already declared is not added twice", async () => {
    const dir = await project({ permissions: ["storage", "cookies"] });
    const r = await runDoctor(dir, { browser: "chrome", fix: true });
    expect(check(r, "permissions").message).toContain("has its permission");
    expect(await Bun.file(join(dir, "extkit.config.ts")).text()).not.toContain(`"cookies", "cookies"`);
  });
});
