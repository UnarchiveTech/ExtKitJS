import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { closestCommand, describeError } from "../src/cli/help";
import { formatInitSuccess } from "../src/cli/ui";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const PLAIN = { green: (s: string) => s, bold: (s: string) => s, cyan: (s: string) => s, dim: (s: string) => s } as never;
const TMP = join(import.meta.dir, ".tmp-cli-beginner");

beforeAll(async () => {
  await rm(TMP, { recursive: true, force: true });
  await mkdir(join(TMP, "empty"), { recursive: true });
  await mkdir(join(TMP, "proj"), { recursive: true });
  await Bun.write(join(TMP, "proj", "package.json"), JSON.stringify({ name: "p", version: "1.0.0" }));
});
afterAll(() => rm(TMP, { recursive: true, force: true }));

async function run(args: string[], env: Record<string, string> = {}) {
  const proc = Bun.spawn(["bun", CLI, ...args], { cwd: TMP, stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code: await proc.exited, out, err };
}

test("a command typed short suggests the commands that start with it", async () => {
  const commands = ["install-browser", "install-device", "init", "build"];
  expect(closestCommand("install", commands)).toBe('install-browser" or "install-device');
  expect(closestCommand("instal", commands)).toBe('install-browser" or "install-device');
  expect(closestCommand("ins", commands)).toBe('install-browser" or "install-device');
  expect(closestCommand("in", commands)?.includes("install")).not.toBe(true); // too short to be a prefix hint
  expect(closestCommand("b", commands)).toBeUndefined();
  const res = await run(["install"]);
  expect(res.code).toBe(2);
  expect(res.err).toContain('Did you mean "install-browser" or "install-device"?');
});

test("a mistyped command suggests the nearest one", async () => {
  const commands = ["build", "dev", "init", "pack", "publish", "audit", "doctor"];
  expect(closestCommand("biuld", commands)).toBe("build");
  expect(closestCommand("buld", commands)).toBe("build");
  expect(closestCommand("doctr", commands)).toBe("doctor");
  expect(closestCommand("zzzzzz", commands)).toBeUndefined();
  const res = await run(["biuld"]);
  expect(res.code).toBe(2);
  expect(res.err).toContain('Did you mean "build"?');
});

test("building in a folder that is not a project says so in one line, without a stack", async () => {
  const res = await run(["build", "empty"]);
  expect(res.code).toBe(1);
  expect(res.err).toContain("extkit build: No extension found here");
  expect(res.err).toContain("extkit init");
  expect(res.err).not.toContain("ENOENT");
  expect(res.err).not.toMatch(/\n\s+at /);
});

test("init into a folder that already has a project is refused in one line, and EXTKIT_DEBUG brings the stack back", async () => {
  const res = await run(["init", "proj"]);
  expect(res.code).toBe(1);
  expect(res.err).toContain("extkit init: Refusing to overwrite existing project files");
  expect(res.err).toContain("EXTKIT_DEBUG=1");
  const debug = await run(["init", "proj"], { EXTKIT_DEBUG: "1" });
  expect(debug.err).toMatch(/\n\s+at /);
});

test("the next steps after init name a command that works before extkit is installed, and the folder to enter", () => {
  const text = formatInitSuccess({ rootDir: "/x/my-ext", template: "vanilla-ts", cdDir: "my-ext" }, PLAIN);
  expect(text).toContain("cd my-ext");
  expect(text).toContain("bun install");
  expect(text).toContain("bun run dev");
  expect(text).not.toMatch(/^\s+extkit dev$/m);
  expect(formatInitSuccess({ rootDir: "/x", template: "vanilla-ts" }, PLAIN)).not.toContain("cd ");
});

test("a new project asks for no permission it does not use", async () => {
  const dir = join(TMP, "fresh");
  const res = await run(["init", dir, "--template", "vanilla-ts"]);
  expect(res.code).toBe(0);
  const config = await Bun.file(join(dir, "extkit.config.ts")).text();
  expect(config).toContain("permissions: []");
});

test("a syntax error says which file, line and column, and shows the code", async () => {
  const dir = join(TMP, "broken");
  expect((await run(["init", dir])).code).toBe(0);
  await Bun.write(join(dir, "entrypoints", "background.ts"), "const x = ;\n");
  const res = await run(["build", dir]);
  expect(res.code).toBe(1);
  expect(res.err).toContain("background.ts:1:11");
  expect(res.err).toContain("Unexpected ;");
  expect(res.err).toContain("const x = ;");
});

test("describeError lists every bundler problem, shortens paths, and leaves plain errors alone", () => {
  const agg = Object.assign(new Error("Bundle failed"), {
    errors: [
      { message: "Unexpected ;", position: { file: "/w/p/a.ts", line: 1, column: 3, lineText: "  x ;" } },
      { message: "Could not resolve: \"nope\"" },
    ],
  });
  expect(describeError(agg, "/w/p")).toBe('Bundle failed\n  a.ts:1:3  Unexpected ;\n    x ;\n  Could not resolve: "nope"');
  expect(describeError(new Error("plain"))).toBe("plain");
  expect(describeError("text")).toBe("text");
  const many = Object.assign(new Error("Bundle failed"), { errors: Array.from({ length: 12 }, (_, i) => ({ message: `e${i}` })) });
  expect(describeError(many)).toContain("... and 2 more");
});

test("extkit, extkit help and extkit --help show a short start-here page, and --all shows every command", async () => {
  for (const args of [[], ["help"], ["--help"]]) {
    const res = await run(args);
    expect(res.code).toBe(0);
    expect(res.out).toContain("extkit init my-ext");
    expect(res.out).toContain("extkit dev --open");
    expect(res.out).toContain("extkit help --all");
    expect(res.out.split("\n").length).toBeLessThan(30);
    expect(res.out).not.toContain("extkit parity");
  }
  const all = await run(["help", "--all"]);
  expect(all.out).toContain("extkit parity");
  expect(all.out).toContain("extkit install-browser chrome|firefox[@version]");
});

test("extkit <command> --help and extkit help <command> show that command's options and examples", async () => {
  for (const args of [["build", "--help"], ["help", "build"]]) {
    const res = await run(args);
    expect(res.code).toBe(0);
    expect(res.out).toContain("extkit build");
    expect(res.out).toContain("--analyze");
    expect(res.out).toContain("Examples");
    expect(res.out).not.toContain("extkit parity");
  }
  const init = await run(["init", "--help"]);
  expect(init.out).toContain("--template");
  expect(init.out).toContain("react-ts");
  // A command with no detail page still says what it is.
  const safari = await run(["safari", "--help"]);
  expect(safari.out).toContain("Convert a Safari build into an Xcode project");
});

test("help for a command that does not exist suggests one and exits 2", async () => {
  const res = await run(["help", "biuld"]);
  expect(res.code).toBe(2);
  expect(res.err).toContain('Did you mean "build"?');
});

test("every flag the command help documents is one the parser accepts", async () => {
  const { COMMAND_DETAILS } = await import("../src/cli/help");
  const flagsSource = await Bun.file(join(import.meta.dir, "..", "src", "cli", "flags.ts")).text();
  // `extkit test` reads its own flags (the rest go to bun test).
  const testSource = await Bun.file(join(import.meta.dir, "..", "src", "cli", "commands", "test.ts")).text();
  for (const [command, detail] of Object.entries(COMMAND_DETAILS)) {
    const source = command === "test" ? flagsSource + testSource : flagsSource;
    for (const [flag] of detail.options) {
      for (const name of flag.match(/--[a-z0-9-]+/g) ?? []) {
        expect(source.includes(`"${name}"`) || source.includes(`"${name}=`), `${command}: ${name} is not a flag the parser knows`).toBe(true);
      }
    }
  }
});

test("migrate help lists every --from value the parser accepts", async () => {
  const { COMMAND_DETAILS } = await import("../src/cli/help");
  const source = await Bun.file(join(import.meta.dir, "..", "src", "cli", "flags.ts")).text();
  const accepted = source.match(/Invalid --from[^`]*Expected: ([^`]+)`/)?.[1]?.split(", ") ?? [];
  expect(accepted.length).toBeGreaterThanOrEqual(9);
  const help = COMMAND_DETAILS.migrate!.options.find(([flag]) => flag.startsWith("--from"))![1];
  for (const name of accepted) {
    // The parser names the Extension.js value "extension"; the help spells it "extension.js".
    expect(help.includes(name === "extension" ? "extension.js" : name), `migrate help is missing --from ${name}`).toBe(true);
  }
});

test("the first-extension tutorial's code builds, hits the permission error it describes, and the fix works", async () => {
  const md = await Bun.file(join(import.meta.dir, "..", "docs", "docs", "guide", "first-extension.md")).text();
  // A file name in backticks on its own line, then the next code block, is that file.
  const files = [...md.matchAll(/^`(entrypoints\/[^`]+)`\n\n```\w+\n([\s\S]*?)```/gm)].map((m) => [m[1]!, m[2]!] as const);
  expect(files.map(([name]) => name)).toEqual(["entrypoints/popup/index.html", "entrypoints/popup/main.ts"]);
  const content = md.match(/Create `(entrypoints\/[^`]+)`:\n\n```ts\n([\s\S]*?)```/);
  expect(content?.[1]).toBe("entrypoints/highlight.content.ts");

  const dir = join(TMP, "tutorial");
  expect((await run(["init", dir])).code).toBe(0);
  for (const [name, code] of [...files, [content![1]!, content![2]!] as const]) await Bun.write(join(dir, name), code);

  const before = await run(["build", dir]);
  expect(before.code).toBe(1);
  expect(before.err).toContain("MISSING_PERMISSION");
  expect(before.err).toContain("popup/main.ts");
  // The text the tutorial shows is what the tool prints.
  expect(md).toContain("error MISSING_PERMISSION (entrypoints/popup/main.ts)");

  const fixed = await run(["audit", dir, "--fix"]);
  expect(fixed.code).toBe(0);
  expect(JSON.parse(fixed.out).appliedFixes).toEqual(["storage"]);
  expect(fixed.out).not.toContain("MISSING_PERMISSION");
  expect(await Bun.file(join(dir, "extkit.config.ts")).text()).toContain('permissions: ["storage"]');
  const after = await run(["build", dir]);
  expect(after.code).toBe(0);
  // Fixing leaves nothing to fix: a second audit agrees.
  expect((await run(["audit", dir])).code).toBe(0);
  const manifest = JSON.parse(await Bun.file(join(dir, "dist", "chrome-mv3", "manifest.json")).text());
  expect(manifest.content_scripts[0].matches).toEqual(["https://example.com/*"]);
});

test("the troubleshooting page quotes messages the tool still prints, and both new pages are in the sidebar", async () => {
  const root = join(import.meta.dir, "..");
  const page = await Bun.file(join(root, "docs", "docs", "guide", "troubleshooting.md")).text();
  const sources = await Promise.all([...new Bun.Glob("src/**/*.ts").scanSync({ cwd: root })].map((f) => Bun.file(join(root, f)).text()));
  const code = sources.join("\n");
  // [what the page says, what the source prints]
  for (const [onPage, inSource] of [
    ["No extension found here", "No extension found here"],
    ["Did you mean", "Did you mean"],
    ["is missing matches", "; specify explicit URL patterns"],
    ["MAYBE_MISSING_PERMISSION", "MAYBE_MISSING_PERMISSION"],
    ["extkit needs the Bun runtime", "extkit needs the Bun runtime"],
  ] as const) {
    expect(page, onPage).toContain(onPage);
    const found = code.includes(inSource) || (await Bun.file(join(root, "bin", "resolve-bun.mjs")).text()).includes(inSource);
    expect(found, inSource).toBe(true);
  }
  const config = await Bun.file(join(root, "docs", "bunpress.config.ts")).text();
  for (const name of ["first-extension", "troubleshooting"]) expect(config).toContain(`/guide/${name}`);
});

test("--help on a command that does not exist suggests the real one instead of printing the main help", async () => {
  const res = await run(["check", "--help"]);
  expect(res.code).toBe(2);
  expect(res.err).toContain('No command "check". Did you mean "check-wxt"?');
  expect(res.out).not.toContain("build browser extensions");
  // A real command still shows its own help.
  const ok = await run(["build", "--help"]);
  expect(ok.code).toBe(0);
  expect(ok.out).toContain("extkit build");
});
