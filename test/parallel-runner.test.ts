import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findTestFiles, matchesSerial, mayStart, nextFile, projectFingerprint, readRunState, runTestFiles, selectFiles, writeRunState } from "../src/testing/parallel-runner";

let root = "";
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "extkit-parallel-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

test("a serial file waits for the other serial file, and the next free file goes first", () => {
  const isSerial = (f: string) => f.startsWith("clip");
  const queue = ["clip-a.test.ts", "plain.test.ts"];
  expect(nextFile(queue, isSerial, { count: 1, serial: 1 }, 4, 0, 8)).toBe(1); // one serial runs: the plain file goes
  expect(nextFile(queue, isSerial, { count: 0, serial: 0 }, 4, 0, 8)).toBe(0);
  expect(nextFile(["clip-b.test.ts"], isSerial, { count: 1, serial: 1 }, 4, 0, 8)).toBe(-1);
  expect(nextFile(queue, isSerial, { count: 4, serial: 0 }, 4, 0, 8)).toBe(-1); // at the most
  expect(nextFile([], isSerial, { count: 0, serial: 0 }, 4, 0, 8)).toBe(-1);
});

test("the load limit can be set or turned off", () => {
  expect(mayStart(2, 4, 16, 8)).toBe(false); // 2 per CPU, over the default
  expect(mayStart(2, 4, 16, 8, 0)).toBe(true); // check off
  expect(mayStart(2, 4, 16, 8, 3)).toBe(true);
  expect(mayStart(4, 4, 0, 8, 0)).toBe(false); // the most at once still holds
  expect(nextFile(["a"], () => false, { count: 2, serial: 0 }, 4, 16, 8, 0)).toBe(0);
});

test("a file that runs past the time limit is stopped and counted as failed", async () => {
  await writeFile(join(root, "hang.test.ts"), `import { test } from "bun:test"; test("hang", async () => { await new Promise((r) => setTimeout(r, 60000)); }, 120000);\n`);
  const lines: string[] = [];
  const started = Date.now();
  const res = await runTestFiles({ root, files: ["hang.test.ts"], fileTimeoutMs: 1500, log: (l) => void lines.push(l) });
  expect(res.code).toBe(1);
  expect(res.failed).toEqual(["hang.test.ts"]);
  expect(Date.now() - started).toBeLessThan(20_000);
  expect(lines.join("\n")).toContain("Stopped after 2 s");
}, 60_000);

test("serial patterns are a part of the path or a glob", () => {
  expect(matchesSerial("test/e2e/clipboard.e2e.test.ts", ["clipboard"])).toBe(true);
  expect(matchesSerial("test/e2e/clipboard.e2e.test.ts", ["**/*.e2e.test.ts"])).toBe(true);
  expect(matchesSerial("test/e2e/clipboard.e2e.test.ts", ["*.e2e.test.ts"])).toBe(true);
  expect(matchesSerial("test/a.test.ts", ["clipboard", "**/b.test.ts"])).toBe(false);
  expect(matchesSerial("test\\clipboard.test.ts", ["test/clip"])).toBe(true);
});

test("failed and unchanged files are picked from the last run", () => {
  const state = { files: { "a.test.ts": { passed: true, fingerprint: "f1", at: "" }, "b.test.ts": { passed: false, fingerprint: "f1", at: "" } } };
  const files = ["a.test.ts", "b.test.ts", "c.test.ts"];
  expect(selectFiles(files, state, "f1", {})).toEqual({ run: files, skipped: [] });
  expect(selectFiles(files, state, "f1", { failed: true })).toEqual({ run: ["b.test.ts"], skipped: ["a.test.ts", "c.test.ts"] });
  expect(selectFiles(files, state, "f1", { skipUnchanged: true })).toEqual({ run: ["b.test.ts", "c.test.ts"], skipped: ["a.test.ts"] });
  expect(selectFiles(files, state, "f2", { skipUnchanged: true }).run).toEqual(files); // the project changed
});

test("the fingerprint follows the content of the project and not what a build makes", async () => {
  await writeFile(join(root, "a.ts"), "1");
  const first = await projectFingerprint(root);
  expect(await projectFingerprint(root)).toBe(first);
  await mkdir(join(root, "dist"), { recursive: true });
  await mkdir(join(root, "node_modules", "x"), { recursive: true });
  await mkdir(join(root, ".extkit"), { recursive: true });
  await writeFile(join(root, "dist", "out.js"), "built");
  await writeFile(join(root, "node_modules", "x", "i.js"), "dep");
  await writeFile(join(root, ".extkit", "test-runs.json"), "{}");
  expect(await projectFingerprint(root)).toBe(first);
  await writeFile(join(root, "a.ts"), "2");
  expect(await projectFingerprint(root)).not.toBe(first);
});

test("the run state is kept in .extkit and a broken file reads as empty", async () => {
  expect(await readRunState(root)).toEqual({ files: {} });
  await writeRunState(root, { files: { "a.test.ts": { passed: true, fingerprint: "x", at: "t" } } });
  expect((await readRunState(root)).files["a.test.ts"]?.passed).toBe(true);
  await writeFile(join(root, ".extkit", "test-runs.json"), "not json");
  expect(await readRunState(root)).toEqual({ files: {} });
});

test("test files are found without node_modules and dist", async () => {
  await mkdir(join(root, "test"), { recursive: true });
  await mkdir(join(root, "node_modules", "p"), { recursive: true });
  await mkdir(join(root, "dist"), { recursive: true });
  await writeFile(join(root, "test", "b.test.ts"), "");
  await writeFile(join(root, "a.spec.ts"), "");
  await writeFile(join(root, "node_modules", "p", "x.test.ts"), "");
  await writeFile(join(root, "dist", "y.test.ts"), "");
  expect(await findTestFiles(root)).toEqual(["a.spec.ts", "test/b.test.ts"]);
});

test("files run as their own bun test; --failed reruns only the one that failed; --changed skips the passed ones", async () => {
  await writeFile(join(root, "ok.test.ts"), `import { test, expect } from "bun:test"; test("ok", () => expect(1).toBe(1));\n`);
  await writeFile(join(root, "bad.test.ts"), `import { test, expect } from "bun:test"; test("bad", () => expect(1).toBe(2));\n`);
  const lines: string[] = [];
  const log = (l: string) => void lines.push(l);
  const first = await runTestFiles({ root, files: ["ok.test.ts", "bad.test.ts"], max: 2, log });
  expect(first.code).toBe(1);
  expect(first.failed).toEqual(["bad.test.ts"]);
  expect(first.ran.sort()).toEqual(["bad.test.ts", "ok.test.ts"]);
  expect(lines.join("\n")).toContain("Failed: bad.test.ts");

  const again = await runTestFiles({ root, files: ["ok.test.ts", "bad.test.ts"], failed: true, log });
  expect(again.ran).toEqual(["bad.test.ts"]);
  expect(again.skipped).toEqual(["ok.test.ts"]);

  const changed = await runTestFiles({ root, files: ["ok.test.ts", "bad.test.ts"], skipUnchanged: true, log });
  expect(changed.ran).toEqual(["bad.test.ts"]);
  await writeFile(join(root, "other.txt"), "new");
  const afterChange = await runTestFiles({ root, files: ["ok.test.ts", "bad.test.ts"], skipUnchanged: true, log });
  expect(afterChange.ran.sort()).toEqual(["bad.test.ts", "ok.test.ts"]);
}, 60_000);

test("the fingerprint counts an included folder and the named environment values", async () => {
  await writeFile(join(root, "a.ts"), "1");
  await mkdir(join(root, ".output"), { recursive: true });
  await writeFile(join(root, ".output", "bundle.js"), "one");
  const plain = await projectFingerprint(root);
  expect(await projectFingerprint(root, { include: [".output"] })).not.toBe(plain);
  const built = await projectFingerprint(root, { include: [".output"] });
  await writeFile(join(root, ".output", "bundle.js"), "two");
  expect(await projectFingerprint(root)).toBe(plain); // left out by default
  expect(await projectFingerprint(root, { include: [".output"] })).not.toBe(built);
  const env = await projectFingerprint(root, { env: { EXTKIT_GECKO_BINARY: "/a" } });
  expect(await projectFingerprint(root, { env: { EXTKIT_GECKO_BINARY: "/b" } })).not.toBe(env);
  expect(await projectFingerprint(root, { env: { MY_FLAG: "1" }, envNames: ["MY_FLAG"] })).not.toBe(await projectFingerprint(root, { env: { MY_FLAG: "2" }, envNames: ["MY_FLAG"] }));
});

test("each file runs once per browser with the browser set, and a pass in one does not skip the other", async () => {
  await writeFile(join(root, "b.test.ts"), `import { test, expect } from "bun:test"; test("b", () => expect(process.env.EXTKIT_TEST_BROWSER).not.toBe("firefox"));\n`);
  const log = () => undefined;
  const first = await runTestFiles({ root, files: ["b.test.ts"], browsers: ["chrome", "firefox"], max: 2, log });
  expect(first.ran.sort()).toEqual(["b.test.ts [chrome]", "b.test.ts [firefox]"]);
  expect(first.failed).toEqual(["b.test.ts [firefox]"]);
  const changed = await runTestFiles({ root, files: ["b.test.ts"], browsers: ["chrome", "firefox"], skipUnchanged: true, log });
  expect(changed.skipped).toEqual(["b.test.ts [chrome]"]);
  expect(changed.ran).toEqual(["b.test.ts [firefox]"]);
  const labelled = await runTestFiles({ root, files: ["b.test.ts"], browsers: ["chrome"], skipUnchanged: true, label: "other", log });
  expect(labelled.ran).toEqual(["b.test.ts [chrome] #other"]); // another label, another state
}, 60_000);

test("failed files run again alone, and only the last result counts", async () => {
  await writeFile(join(root, "flaky.test.ts"), `import { test, expect } from "bun:test"; import { existsSync, writeFileSync } from "node:fs";
test("flaky", () => { const m = "seen"; if (!existsSync(m)) { writeFileSync(m, "1"); throw new Error("first time"); } expect(1).toBe(1); });\n`);
  await writeFile(join(root, "ok.test.ts"), `import { test, expect } from "bun:test"; test("ok", () => expect(1).toBe(1));\n`);
  const lines: string[] = [];
  const res = await runTestFiles({ root, files: ["flaky.test.ts", "ok.test.ts"], max: 2, retry: 1, log: (l) => void lines.push(l) });
  expect(res.code).toBe(0);
  expect(res.failed).toEqual([]);
  expect(lines.join("\n")).toContain("Running 1 failed file again (1 of 1)");
  expect((await readRunState(root)).files["flaky.test.ts"]?.passed).toBe(true);
}, 60_000);
