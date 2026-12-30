import { expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const yaml = (p: string) => Bun.YAML.parse(read(p)) as any;

test("issue templates are valid forms with a required description, and blank issues are off", () => {
  const dir = ".github/ISSUE_TEMPLATE";
  const forms = readdirSync(join(root, dir)).filter((f) => f !== "config.yml");
  expect(forms.sort()).toEqual(["bug_report.yml", "feature_request.yml", "showcase.yml"]);
  for (const f of forms) {
    const t = yaml(`${dir}/${f}`);
    expect(t.name, f).toBeTruthy();
    expect(t.description, f).toBeTruthy();
    const ids = t.body.filter((b: any) => b.id).map((b: any) => b.id);
    expect(new Set(ids).size, `${f} has a repeated id`).toBe(ids.length);
    expect(t.body.some((b: any) => b.validations?.required), `${f} requires nothing`).toBe(true);
    for (const b of t.body) {
      if (b.type === "dropdown") expect(b.attributes.options.every((o: unknown) => typeof o === "string" && o.length > 0)).toBe(true);
    }
  }
  const cfg = yaml(`${dir}/config.yml`);
  expect(cfg.blank_issues_enabled).toBe(false);
  for (const l of cfg.contact_links) expect(l.url).toMatch(/^https:\/\/(github\.com\/UnarchiveTech\/ExtKitJS|docs\.extkitjs\.dev)/);
  // Security reports must go to the private form, never a public issue.
  expect(cfg.contact_links.some((l: any) => l.url.endsWith("/security/advisories/new"))).toBe(true);
});

test("the bug template asks for what a maintainer needs to reproduce", () => {
  const ids = yaml(".github/ISSUE_TEMPLATE/bug_report.yml").body.map((b: any) => b.id);
  expect(ids).toEqual(expect.arrayContaining(["what", "steps", "version", "browser", "system"]));
});

test("the conduct code, support file and pull request template exist and point to private reporting", () => {
  for (const f of ["CODE_OF_CONDUCT.md", "SUPPORT.md", ".github/PULL_REQUEST_TEMPLATE.md"]) expect(existsSync(join(root, f)), f).toBe(true);
  expect(read("CODE_OF_CONDUCT.md")).toContain("security/advisories/new");
  expect(read("SUPPORT.md")).toContain("SECURITY.md");
  const pr = read(".github/PULL_REQUEST_TEMPLATE.md");
  for (const cmd of ["bun run typecheck:tsc", "bun lint src", "bun run coverage"]) expect(pr).toContain(cmd);
});

test("the PR checklist commands exist in package.json", () => {
  const scripts = JSON.parse(read("package.json")).scripts;
  expect(scripts["typecheck:tsc"]).toBeTruthy();
  expect(scripts.coverage).toBeTruthy();
  expect(scripts.lint).toBeTruthy();
});

test("README and CONTRIBUTING link the new files, and every relative link resolves", () => {
  // README is also rendered on npm, where a relative link breaks: it links the repository and the docs site by full URL.
  const repo = "https://github.com/UnarchiveTech/ExtKitJS/blob/main/";
  const readme = read("README.md");
  expect(readme).toContain(`(${repo}CODE_OF_CONDUCT.md)`);
  expect(readme).toContain(`(${repo}CONTRIBUTING.md#your-first-contribution)`);
  expect(readme).toContain("(https://docs.extkitjs.dev/guide/showcase)");
  expect(readme).not.toMatch(/\]\((?!https?:|#|mailto:)/);
  for (const f of ["CODE_OF_CONDUCT.md", "CONTRIBUTING.md", "docs/docs/guide/showcase.md"]) expect(existsSync(join(root, f)), f).toBe(true);
  for (const [file, links] of [
    ["CONTRIBUTING.md", ["CODE_OF_CONDUCT.md", "docs/docs/guide/showcase.md"]],
  ] as const) {
    const text = read(file);
    for (const l of links) {
      expect(text, `${file} -> ${l}`).toContain(`(${l})`);
      expect(existsSync(join(root, l.split("#")[0]!)), l).toBe(true);
    }
  }
  expect(read("CONTRIBUTING.md")).toContain("## Your first contribution");
});

test("the contributing ideas name files that exist", () => {
  const text = read("CONTRIBUTING.md");
  for (const m of text.matchAll(/`((?:docs|bench|test)\/[\w./-]+)`/g)) expect(existsSync(join(root, m[1]!)), m[1]).toBe(true);
});

test("the showcase page is in the sidebar and llms.txt, lists the migrated starters, and links the issue form that exists", () => {
  expect(read("docs/bunpress.config.ts")).toContain('link: "/guide/showcase"');
  expect(read("docs/docs/public/llms.txt")).toContain("/guide/showcase");
  const page = read("docs/docs/guide/showcase.md");
  expect(page).toContain("issues/new?template=showcase.yml");
  expect(existsSync(join(root, ".github/ISSUE_TEMPLATE/showcase.yml"))).toBe(true);
  const ids = JSON.parse(read("bench/case-studies.json")).results.map((r: { id: string }) => r.id) as string[];
  const tools = new Set(ids.map((i) => i.split("/")[0]));
  expect(page).toContain("WXT");
  expect(page).toContain("CRXJS");
  expect(tools.has("wxt") && tools.has("crxjs")).toBe(true);
});

test("the Safari job and the store sandbox workflow exist and are wired to real tests", () => {
  const ci = read(".github/workflows/ci.yml");
  const job = yaml(".github/workflows/ci.yml").jobs["e2e-safari"];
  expect(job["runs-on"]).toBe("macos-latest");
  expect(ci).toContain("EXTKIT_E2E=1 bun test test/e2e/safari.e2e.test.ts");
  expect(existsSync(join(root, "test/e2e/safari.e2e.test.ts"))).toBe(true);

  const wf = read(".github/workflows/store-sandbox.yml");
  const y = yaml(".github/workflows/store-sandbox.yml");
  expect(Object.keys(y.on)).toEqual(["workflow_dispatch"]); // never a pull request or a push
  expect(y.permissions).toEqual({ contents: "read" });
  expect(y.jobs.stores.environment).toBe("store-sandbox");
  expect(wf).toContain("test/e2e/publish-live.e2e.test.ts");
  for (const line of wf.split("\n").filter((l) => /\buses:/.test(l))) expect(line).toMatch(/@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
  // Every secret the workflow passes is one the live test reads, and the other way round.
  const passed = new Set([...wf.matchAll(/^\s+([A-Z_]+): \$\{\{ contains/gm)].map((m) => m[1]));
  const live = read("test/e2e/publish-live.e2e.test.ts");
  const read_ = new Set([...live.matchAll(/\b((?:CWS|AMO|EDGE)_[A-Z_]+)\b/g)].map((m) => m[1]));
  expect([...passed].sort()).toEqual([...read_].sort());
  // A store test only runs with its credentials, so a plain run skips it.
  expect(live).toContain('process.env.EXTKIT_E2E_STORES === "1"');
});

const model = () => read("docs/THREAT_MODEL.md");

{
  test("names the main sections and points at SECURITY.md", () => {
    for (const heading of ["## Scope and assumptions", "## Control bridge", "## Dev server", "## MCP server", "## Running project code", "## Packing and publishing", "## Supply chain", "## Not covered"]) {
      expect(model()).toContain(heading);
    }
    expect(model()).toContain("SECURITY.md");
  });

  test("every source file and workflow it names exists", () => {
    const paths = [...model().matchAll(/`((?:src|test)\/[\w./-]+\.ts|[\w-]+\.yml)`/g)].map((m) => m[1]!);
    expect(paths.length).toBeGreaterThan(5);
    for (const p of paths) {
      const full = p.endsWith(".yml") ? `.github/workflows/${p}` : p;
      expect(existsSync(join(root, full))).toBe(true);
    }
  });
}

test("discussion templates are valid forms with a required first field", () => {
  const dir = ".github/DISCUSSION_TEMPLATE";
  const files = readdirSync(join(root, dir)).sort();
  expect(files).toEqual(["ideas.yml", "q-a.yml"]);
  for (const f of files) {
    const t = yaml(`${dir}/${f}`);
    const ids = t.body.filter((b: any) => b.id).map((b: any) => b.id);
    expect(new Set(ids).size, `${f} has a repeated id`).toBe(ids.length);
    expect(t.body.some((b: any) => b.validations?.required), `${f} requires nothing`).toBe(true);
    for (const b of t.body) {
      if (b.type !== "markdown") expect(b.attributes?.label, `${f}: ${b.id}`).toBeTruthy();
    }
  }
});

test("the CodeQL job can read its own workflow run, which a private repository needs", () => {
  const perms = yaml(".github/workflows/codeql.yml").jobs.analyze.permissions;
  expect(perms["actions"]).toBe("read");
  expect(perms["security-events"]).toBe("write");
  // Scanning a private repository needs Advanced Security; skip it there, as Scorecard does.
  expect(yaml(".github/workflows/codeql.yml").jobs.analyze.if).toContain("!github.event.repository.private");
});

test("while ExtKitJS is a pre-release, the first-run commands in the docs ask for the canary tag", () => {
  const version = JSON.parse(read("package.json")).version as string;
  const files = ["README.md", "docs/docs/guide/installation.md", "docs/docs/guide/essentials/frontend-frameworks.md"];
  for (const file of files) {
    for (const line of read(file).split("\n").filter((l) => /extkitjs(@\S+)? init /.test(l))) {
      // npm's "latest" tag can sit on an old pre-release; the newest build is on "canary".
      if (version.includes("-")) expect(line, `${file}: ${line}`).toContain("extkitjs@canary init");
      else expect(line, `${file}: ${line}`).not.toContain("@canary");
    }
  }
});

test("CI runs both live-reload tests against a real Chrome", () => {
  const ci = read(".github/workflows/ci.yml");
  const pkg = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
  expect(ci).toContain("bun run test:e2e:dev");
  // The script names the tests that exist, and the step is inside the real-Chrome job rather than another one.
  expect(pkg.scripts["test:e2e:dev"]).toContain("dev-reload.e2e.test.ts");
  expect(pkg.scripts["test:e2e:dev"]).toContain("dev-reload-launched.e2e.test.ts");
  const chromeJob = ci.slice(ci.indexOf("e2e-chrome:"), ci.indexOf("e2e-safari:"));
  expect(chromeJob).toContain("bun run test:e2e:dev");
});

test("CI runs the Firefox live-reload test in its own job", () => {
  const ci = read(".github/workflows/ci.yml");
  const pkg = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
  expect(pkg.scripts["test:e2e:firefox"]).toContain("dev-reload-firefox.e2e.test.ts");
  const job = ci.slice(ci.indexOf("e2e-firefox:"), ci.indexOf("e2e-safari:"));
  expect(job).toContain("bun run test:e2e:firefox");
  // Actions stay pinned by full commit SHA.
  for (const line of job.split("\n").filter((l) => l.includes("uses:"))) expect(line).toMatch(/@[0-9a-f]{40}/);
});

test("the real Chrome and Firefox jobs run on Linux, macOS and Windows", () => {
  const jobs = yaml(".github/workflows/ci.yml").jobs as Record<string, { strategy?: { matrix?: { os?: string[] } } }>;
  for (const name of ["e2e-chrome", "e2e-firefox"]) {
    expect(jobs[name]?.strategy?.matrix?.os).toEqual(["ubuntu-latest", "macos-latest", "windows-latest"]);
  }
});

test("the mirror pushes without force, except when run by hand with force ticked", () => {
  const text = read(".github/workflows/mirror.yml");
  const on = yaml(".github/workflows/mirror.yml").on as { workflow_dispatch?: { inputs?: { force?: { type?: string; default?: boolean } } } };
  expect(on.workflow_dispatch?.inputs?.force).toMatchObject({ type: "boolean", default: false });
  // Every force push sits behind the FORCE check; the plain push is the default.
  expect(text.match(/push --force/g)?.length).toBe(2);
  expect(text.match(/if \[ "\$FORCE" = "true" \]/g)?.length).toBe(2);
  expect(text.match(/FORCE: \$\{\{ inputs\.force \}\}/g)?.length).toBe(2);
});

test("the canary workflow moves latest after publishing, but never off a stable release", async () => {
  const steps = yaml(".github/workflows/canary.yml").jobs.canary.steps as Array<{ name: string; run?: string }>;
  const names = steps.map((s) => s.name);
  const move = steps.find((s) => s.name === "Point latest at this canary");
  expect(move?.run).toContain("npm dist-tag add");
  expect(names.indexOf("Point latest at this canary")).toBeGreaterThan(names.indexOf("Publish canary to npm (OIDC)"));
  if (process.platform === "win32") return; // the step is bash; it only ever runs on Linux
  const { mkdtemp, rm, chmod } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const dir = await mkdtemp(join(tmpdir(), "extkit-canary-step-"));
  try {
    await Bun.write(join(dir, "package.json"), JSON.stringify({ name: "extkitjs", version: "1.0.0-canary.7" }));
    // A stand-in npm: `view` prints $FAKE_LATEST, `dist-tag add` is recorded.
    const fake = join(dir, "bin", "npm");
    await Bun.write(fake, '#!/bin/sh\nif [ "$1" = "view" ]; then echo "$FAKE_LATEST"; else echo "$@" >> "$CALLS"; fi\n');
    await chmod(fake, 0o755);
    const run = async (latest: string) => {
      const calls = join(dir, `calls-${latest || "none"}`);
      await Bun.write(calls, "");
      Bun.spawnSync(["bash", "-c", move!.run!], { cwd: dir, env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}`, FAKE_LATEST: latest, CALLS: calls } });
      return (await Bun.file(calls).text()).trim();
    };
    expect(await run("1.0.0-canary.6")).toBe("dist-tag add extkitjs@1.0.0-canary.7 latest");
    expect(await run("")).toBe("dist-tag add extkitjs@1.0.0-canary.7 latest");
    expect(await run("1.0.0")).toBe(""); // a stable release stays latest
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
