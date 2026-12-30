import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACTION_PINS, GENERATED_WORKFLOW_BUN_VERSION } from "../src/publish";
import { generateSafariPublishWorkflow, SAFARI_WORKFLOW_SECRETS } from "../src/publish/safari-workflow";

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

type Step = { name?: string; uses?: string; if?: string; env?: Record<string, string>; run?: string };
const parse = (yaml: string) => Bun.YAML.parse(yaml) as { on: Record<string, unknown>; permissions: Record<string, string>; jobs: { safari: { "runs-on": string; env?: unknown; steps: Step[] } } };

test("a valid workflow on a macOS runner with read-only permissions", async () => {
  const { yaml } = await generateSafariPublishWorkflow();
  const wf = parse(yaml);
  expect(wf.jobs.safari["runs-on"]).toBe("macos-latest");
  expect(wf.permissions).toEqual({ contents: "read" });
  expect(Object.keys(wf.on)).toEqual(expect.arrayContaining(["push", "pull_request", "workflow_dispatch"]));
});

test("actions are pinned to full SHAs matching the other generated workflow, and Bun is pinned", async () => {
  const { yaml } = await generateSafariPublishWorkflow();
  const uses = parse(yaml).jobs.safari.steps.flatMap((s) => (s.uses ? [s.uses] : []));
  expect(uses).toHaveLength(2);
  for (const u of uses) expect(u).toMatch(/@[0-9a-f]{40}$/);
  expect(yaml).toContain(`actions/checkout@${ACTION_PINS.checkout}`);
  expect(yaml).toContain(`oven-sh/setup-bun@${ACTION_PINS.setupBun}`);
  expect(yaml).toContain(`bun-version: "${GENERATED_WORKFLOW_BUN_VERSION}"`);
  expect(yaml).not.toContain("latest\"");
});

test("secrets are on the steps that use them only, never the job, install or checkout", async () => {
  const { yaml } = await generateSafariPublishWorkflow();
  const wf = parse(yaml);
  expect(wf.jobs.safari.env).toBeUndefined();
  const withSecrets = wf.jobs.safari.steps.filter((s) => JSON.stringify(s).includes("secrets."));
  expect(withSecrets.map((s) => s.name)).toEqual(["Write the App Store Connect key", "Archive and upload to App Store Connect"]);
  for (const s of SAFARI_WORKFLOW_SECRETS) expect(yaml).toContain(`secrets.${s}`);
});

test("pull requests only dry-run with placeholders; uploads and the key never run for a pull request", async () => {
  const steps = parse((await generateSafariPublishWorkflow()).yaml).jobs.safari.steps;
  const dry = steps.find((s) => s.name?.startsWith("Dry run"))!;
  expect(dry.if).toBe("github.event_name == 'pull_request'");
  expect(dry.run).toContain("--dry-run");
  expect(JSON.stringify(dry)).not.toContain("secrets.");
  for (const name of ["Write the App Store Connect key", "Archive and upload to App Store Connect", "Remove the App Store Connect key"]) {
    expect(steps.find((s) => s.name === name)!.if).toContain("github.event_name != 'pull_request'");
  }
});

test("the key file lives in the runner temp dir, is mode 600, is handed to extkit, and is removed even on failure", async () => {
  const steps = parse((await generateSafariPublishWorkflow()).yaml).jobs.safari.steps;
  const write = steps.find((s) => s.name === "Write the App Store Connect key")!;
  expect(write.run).toContain("$RUNNER_TEMP/AuthKey.p8");
  expect(write.run).toContain("chmod 600");
  expect(write.run).toContain("APPSTORE_API_KEY_PATH=");
  const remove = steps.find((s) => s.name === "Remove the App Store Connect key")!;
  expect(remove.if).toContain("always()");
  expect(remove.run).toContain("rm -f");
});

test("the publish step does not pin a build number, so the timestamp default keeps rising", async () => {
  const { yaml } = await generateSafariPublishWorkflow();
  expect(yaml).not.toContain("--build-number");
  expect(yaml).not.toContain("run_number");
});

test("write puts it at .github/workflows/safari-publish.yml and not otherwise", async () => {
  const root = await mkdtemp(join(tmpdir(), "extkit-safari-wf-"));
  dirs.push(root);
  const dry = await generateSafariPublishWorkflow({ rootDir: root });
  expect(dry.written).toBe(false);
  expect(existsSync(dry.path)).toBe(false);
  const wrote = await generateSafariPublishWorkflow({ rootDir: root, write: true });
  expect(wrote.path.endsWith(".github/workflows/safari-publish.yml")).toBe(true);
  expect(await Bun.file(wrote.path).text()).toBe(wrote.yaml);
});

test("extkit publish --init-ci --target safari writes it", async () => {
  const root = await mkdtemp(join(tmpdir(), "extkit-safari-wf-"));
  dirs.push(root);
  const p = Bun.spawnSync(["bun", join(import.meta.dir, "..", "src", "cli.ts"), "publish", "--init-ci", "--target", "safari", root], { stdout: "pipe", stderr: "pipe" });
  expect(p.exitCode).toBe(0);
  expect(p.stdout.toString()).toContain("APPSTORE_API_KEY_P8");
  expect(existsSync(join(root, ".github", "workflows", "safari-publish.yml"))).toBe(true);
});

test("extkit publish --init-ci still writes the multi-store workflow (the flag used to be rejected as unknown)", async () => {
  const root = await mkdtemp(join(tmpdir(), "extkit-store-wf-"));
  dirs.push(root);
  const p = Bun.spawnSync(["bun", join(import.meta.dir, "..", "src", "cli.ts"), "publish", "--init-ci", root], { stdout: "pipe", stderr: "pipe" });
  expect(p.exitCode).toBe(0);
  expect(existsSync(join(root, ".github", "workflows", "store-publish.yml"))).toBe(true);
});
