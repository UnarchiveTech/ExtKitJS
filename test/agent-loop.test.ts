import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatLoopReport, runAgentLoop } from "../src/mcp/agent-loop";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

async function project(background: string, extra: Record<string, string> = {}): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "extkit-loop-"));
  dirs.push(dir);
  await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "p", version: "1.0.0" }));
  await Bun.write(join(dir, "extkit.config.ts"), `export default { manifest: { name: "P", version: "1.0.0", description: "A test extension." } };\n`);
  await Bun.write(join(dir, "entrypoints", "background.ts"), background);
  for (const [rel, text] of Object.entries(extra)) await Bun.write(join(dir, rel), text);
  return dir;
}

const fakeSmoke = (passed: boolean, errors: string[] = []) =>
  (async () => ({
    passed,
    popupJsBytes: 0,
    popupCssBytes: 0,
    fixture: { passed, parity: {} as never, expected: { errors } as never, actual: { errors } as never, summary: passed ? [] : ["background did not answer"] },
  })) as never;

test("a clean project passes every step it runs, and the rest say why they were skipped", async () => {
  const dir = await project("export default () => {};\n");
  const report = await runAgentLoop(dir, { smoke: false, tests: false });
  expect(report.ok).toBe(true);
  expect(report.steps.map((s) => [s.name, s.status])).toEqual([["build", "pass"], ["audit", "pass"], ["smoke", "skipped"], ["test", "skipped"]]);
  expect(report.steps.find((s) => s.name === "smoke")?.note).toBe("switched off");
  expect(report.outDir).toContain(".extension");
  expect(report.next).toBe("Nothing to fix.");
});

test("an audit error fails the loop and its fix is what to do next", async () => {
  const dir = await project("export default () => { chrome.cookies.getAll({}); };\n");
  const report = await runAgentLoop(dir, { smoke: false, tests: false });
  expect(report.ok).toBe(false);
  const issue = report.issues.find((i) => i.code === "MISSING_PERMISSION");
  expect(issue).toMatchObject({ level: "error" });
  // The build's own checks stop it on a missing permission, and each finding comes with its fix.
  expect(report.steps[0]).toMatchObject({ name: "build", status: "fail" });
  expect(issue?.fix).toBeTruthy();
  expect(report.next).toBe(issue!.fix!);
  expect(report.next).not.toBe("Nothing to fix.");
  expect(report.issues.filter((i) => i.code === "MISSING_PERMISSION" && i.message === issue!.message)).toHaveLength(1);
});

test("a build that cannot finish is one BUILD_FAILED issue, and the steps after it are skipped", async () => {
  const dir = await mkdtemp(join(tmpdir(), "extkit-loop-"));
  dirs.push(dir);
  await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "p", version: "1.0.0" }));
  await Bun.write(join(dir, "extkit.config.ts"), "export default { this is not valid };\n");
  const report = await runAgentLoop(dir, { smoke: true, tests: false, runSmoke: fakeSmoke(true) });
  expect(report.ok).toBe(false);
  expect(report.issues[0]).toMatchObject({ step: "build", code: "BUILD_FAILED", level: "error" });
  expect(report.steps.map((s) => s.status)).toEqual(["fail", "skipped", "skipped", "skipped"]);
  expect(report.outDir).toBeUndefined();
});

test("browser errors from the smoke step become issues; a passing smoke adds none", async () => {
  const dir = await project("export default () => {};\n");
  const bad = await runAgentLoop(dir, { smoke: true, tests: false, runSmoke: fakeSmoke(false, ["Uncaught ReferenceError: x is not defined\n  at a.js:1"]) });
  expect(bad.ok).toBe(false);
  expect(bad.issues.filter((i) => i.step === "smoke")).toEqual([{ step: "smoke", level: "error", code: "BROWSER_ERROR", message: "Uncaught ReferenceError: x is not defined" }]);
  const quiet = await runAgentLoop(dir, { smoke: true, tests: false, runSmoke: fakeSmoke(false) });
  expect(quiet.issues.find((i) => i.step === "smoke")).toMatchObject({ code: "SMOKE_FAILED", message: "background did not answer" });
  const good = await runAgentLoop(dir, { smoke: true, tests: false, runSmoke: fakeSmoke(true) });
  expect(good.ok).toBe(true);
  expect(good.issues.filter((i) => i.step === "smoke")).toEqual([]);
});

test("tests run only when asked and when there are test files; failing test names are the issues", async () => {
  const none = await project("export default () => {};\n");
  expect((await runAgentLoop(none, { smoke: false, tests: true })).steps.find((s) => s.name === "test")?.note).toBe("no test files");
  const dir = await project("export default () => {};\n", { "test/a.test.ts": "import {test} from 'bun:test'; test('x',()=>{});" });
  const failing = await runAgentLoop(dir, {
    smoke: false,
    tests: true,
    runTests: async () => ({ code: 1, timedOut: false, output: "(fail) popup > shows the title [2.1ms]\n(fail) options saves\n 1 fail" }),
  });
  expect(failing.ok).toBe(false);
  expect(failing.issues.filter((i) => i.step === "test").map((i) => i.message)).toEqual(["popup > shows the title", "options saves"]);
  const slow = await runAgentLoop(dir, { smoke: false, tests: true, testTimeoutMs: 5000, runTests: async () => ({ code: 1, timedOut: true, output: "" }) });
  expect(slow.issues.find((i) => i.code === "TEST_TIMEOUT")?.message).toContain("5s");
  const passing = await runAgentLoop(dir, { smoke: false, tests: true, runTests: async () => ({ code: 0, timedOut: false, output: "" }) });
  expect(passing.steps.find((s) => s.name === "test")?.status).toBe("pass");
});

test("the text report lists steps, issues with their fix, and what to do next", async () => {
  const dir = await project("export default () => { chrome.cookies.getAll({}); };\n");
  const report = await runAgentLoop(dir, { smoke: false, tests: false });
  const plain = { bold: (s: string) => s, green: (s: string) => s, red: (s: string) => s, yellow: (s: string) => s, dim: (s: string) => s };
  const text = formatLoopReport(report, plain);
  expect(text).toContain("ExtKit Loop FAIL (chrome)");
  expect(text).toContain("MISSING_PERMISSION");
  expect(text).toContain("next:");
});

async function cli(...args: string[]) {
  const proc = Bun.spawn([process.execPath, "run", join(import.meta.dir, "..", "src", "cli.ts"), ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, , code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { out, code };
}

test("extkit loop prints JSON when piped and exits 1 when a step failed, 0 when none did", async () => {
  const bad = await project("export default () => { chrome.cookies.getAll({}); };\n");
  const failed = await cli("loop", bad, "--no-smoke", "--no-tests");
  expect(failed.code).toBe(1);
  expect(JSON.parse(failed.out).ok).toBe(false);
  const good = await project("export default () => {};\n");
  const passed = await cli("loop", good, "--no-smoke", "--no-tests");
  expect(passed.code).toBe(0);
  expect(JSON.parse(passed.out).steps[0].name).toBe("build");
}, 60000);

test("the MCP tool extkit_loop returns the same report, and never opens a browser or runs tests", async () => {
  const { handleMcpRequest } = await import("../src/mcp/server");
  const bad = await project("export default () => { chrome.cookies.getAll({}); };\n", { "test/a.test.ts": "import {test} from 'bun:test'; test('x',()=>{});" });
  const res = (await handleMcpRequest({ id: 1, method: "tools/call", params: { name: "extkit_loop", arguments: { rootDir: bad } } }, bad))!.result as {
    content: Array<{ text: string }>;
  };
  const report = JSON.parse(res.content[0]!.text);
  expect(report.ok).toBe(false);
  expect(report.issues.some((i: { code: string }) => i.code === "MISSING_PERMISSION")).toBe(true);
  expect(report.steps.filter((s: { name: string; status: string }) => s.name === "smoke" || s.name === "test").every((s: { status: string }) => s.status === "skipped")).toBe(true);
});
