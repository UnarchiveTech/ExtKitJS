import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { convertSafariExtension, resolveSafariProjectLocation, runSafariApp } from "../src/publish/safari";

const realPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
const realPath = process.env.PATH;
const isWindows = process.platform === "win32";
let root = "";
let built = "";

function setPlatform(value: NodeJS.Platform) {
  Object.defineProperty(process, "platform", { ...realPlatform, value });
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "extkit-safari-"));
  built = join(root, ".extension", "safari-mv3");
  await mkdir(built, { recursive: true });
  await writeFile(join(built, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "S", version: "1.0.0" }));
});

afterEach(() => {
  Object.defineProperty(process, "platform", realPlatform);
  process.env.PATH = realPath;
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Puts a fake `xcrun` first on PATH. It records its arguments and exits with `code`. */
async function fakeXcrun(code: number, stderr = ""): Promise<string> {
  const bin = await mkdtemp(join(root, "bin-"));
  const argsFile = join(bin, "args.txt");
  await writeFile(
    join(bin, "xcrun"),
    `#!/bin/sh\nprintf '%s\\n' "$@" > "${argsFile}"\n${stderr ? `echo "${stderr}" >&2\n` : ""}exit ${code}\n`,
  );
  await chmod(join(bin, "xcrun"), 0o755);
  process.env.PATH = `${bin}${delimiter}${realPath ?? ""}`;
  return argsFile;
}

test("safari: missing output folder reports assets-missing and how to fix it", async () => {
  const res = await convertSafariExtension({ outDir: join(root, "nope"), appName: "App" });
  expect(res.ok).toBe(false);
  expect(res.stage).toBe("assets-missing");
  expect(res.message).toContain("extkit build --browser safari");
  expect(res.manifestPath).toBe(join(root, "nope", "manifest.json"));
});

test("safari: an output folder without manifest.json is also assets-missing", async () => {
  const empty = join(root, "empty");
  await mkdir(empty, { recursive: true });
  const res = await convertSafariExtension({ outDir: empty, appName: "App", projectLocation: "/p" });
  expect(res.stage).toBe("assets-missing");
  expect(res.projectLocation).toBe("/p");
});

test("safari: dry-run returns the exact converter command without running it", async () => {
  const res = await convertSafariExtension({
    outDir: built,
    appName: "My App",
    bundleIdentifier: "com.example.app",
    projectLocation: join(root, "xcode"),
    developmentTeam: "TEAM123",
    macOsOnly: true,
    forceRegenerate: true,
    dryRun: true,
  });
  expect(res.ok).toBe(true);
  expect(res.stage).toBe("xcode-ready");
  expect(res.commandArgs).toEqual([
    "safari-web-extension-converter",
    built,
    "--app-name",
    "My App",
    "--no-open",
    "--no-prompt",
    "--bundle-identifier",
    "com.example.app",
    "--project-location",
    join(root, "xcode"),
    "--macos-only",
    "--force",
  ]);
  expect(res.developmentTeam).toBe("TEAM123");
  expect(res.message).toStartWith("Dry-run: xcrun safari-web-extension-converter");
});

test("safari: dry-run omits optional flags that were not asked for", async () => {
  const res = await convertSafariExtension({ outDir: built, appName: "App", dryRun: true });
  expect(res.commandArgs).toEqual([
    "safari-web-extension-converter",
    built,
    "--app-name",
    "App",
    "--no-open",
    "--no-prompt",
  ]);
  expect(res.bundleIdentifier).toBeUndefined();
  expect(res.projectLocation).toBeUndefined();
});

test("safari: dry-run and requiresMacOS follow the host platform", async () => {
  setPlatform("linux");
  expect((await convertSafariExtension({ outDir: built, appName: "App", dryRun: true })).requiresMacOS).toBe(true);
  setPlatform("darwin");
  expect((await convertSafariExtension({ outDir: built, appName: "App", dryRun: true })).requiresMacOS).toBe(false);
});

test("safari: off macOS the assets are verified but Xcode wrapping is refused, without spawning anything", async () => {
  setPlatform("linux");
  const argsFile = await fakeXcrun(0);
  const res = await convertSafariExtension({ outDir: built, appName: "App" });
  expect(res.ok).toBe(false);
  expect(res.stage).toBe("assets-ready-macos-required");
  expect(res.requiresMacOS).toBe(true);
  expect(res.message).toContain("requires macOS");
  expect(await Bun.file(argsFile).exists()).toBe(false);
});

test.skipIf(isWindows)("safari: on macOS a successful converter run reports xcode-ready and passes the flags through", async () => {
  setPlatform("darwin");
  const argsFile = await fakeXcrun(0);
  const res = await convertSafariExtension({
    outDir: built,
    appName: "App",
    bundleIdentifier: "com.example.app",
    projectLocation: join(root, "xcode"),
    developmentTeam: "TEAM123",
  });
  expect(res.ok).toBe(true);
  expect(res.stage).toBe("xcode-ready");
  expect(res.requiresMacOS).toBe(false);
  expect(res.message).toContain(join(root, "xcode"));
  const seen = (await Bun.file(argsFile).text()).trim().split("\n");
  expect(seen.slice(0, 2)).toEqual(["safari-web-extension-converter", built]);
  expect(seen).toContain("--bundle-identifier");
  expect(seen).toContain("com.example.app");
});

test.skipIf(isWindows)("safari: a failing converter reports xcode-error with its stderr", async () => {
  setPlatform("darwin");
  await fakeXcrun(2, "no signing identity found");
  const res = await convertSafariExtension({ outDir: built, appName: "App", bundleIdentifier: "com.example.app" });
  expect(res.ok).toBe(false);
  expect(res.stage).toBe("xcode-error");
  expect(res.message).toContain("no signing identity found");
  expect(res.commandArgs?.[0]).toBe("safari-web-extension-converter");
  expect(res.bundleIdentifier).toBe("com.example.app");
});

test.skipIf(isWindows)("safari: a failing converter with no output still explains the exit code", async () => {
  setPlatform("darwin");
  await fakeXcrun(3);
  const res = await convertSafariExtension({ outDir: built, appName: "App" });
  expect(res.stage).toBe("xcode-error");
  expect(res.message).toBe("xcrun exited with code 3");
});

test.skipIf(isWindows)("safari: an abort with no output and an existing project says so and names --force", async () => {
  setPlatform("darwin");
  await fakeXcrun(134);
  const location = join(root, "existing-project");
  await mkdir(join(location, "App", "App.xcodeproj"), { recursive: true });
  const res = await convertSafariExtension({ outDir: built, appName: "App", projectLocation: location });
  expect(res.ok).toBe(false);
  expect(res.stage).toBe("xcode-error");
  expect(res.message).toContain("already exists");
  expect(res.message).toContain(join(location, "App", "App.xcodeproj"));
  expect(res.message).toContain("--force");
});

test.skipIf(isWindows)("safari: that explanation is only for an abort, an empty stderr, and a project that is really there", async () => {
  setPlatform("darwin");
  const location = join(root, "existing-project-2");
  await mkdir(join(location, "App", "App.xcodeproj"), { recursive: true });
  // Another exit code keeps the plain message.
  await fakeXcrun(3);
  expect((await convertSafariExtension({ outDir: built, appName: "App", projectLocation: location })).message).toBe("xcrun exited with code 3");
  // An abort when --force was already given has another cause, so it is not blamed on the existing project.
  await fakeXcrun(134);
  expect((await convertSafariExtension({ outDir: built, appName: "App", projectLocation: location, forceRegenerate: true })).message).toBe("xcrun exited with code 134");
  // No project in that folder: nothing to blame.
  const empty = join(root, "no-project-here");
  await mkdir(empty, { recursive: true });
  expect((await convertSafariExtension({ outDir: built, appName: "App", projectLocation: empty })).message).toBe("xcrun exited with code 134");
  // No project location at all.
  expect((await convertSafariExtension({ outDir: built, appName: "App" })).message).toBe("xcrun exited with code 134");
});

test.skipIf(isWindows)("safari: the converter's own message still wins over the explanation", async () => {
  setPlatform("darwin");
  await fakeXcrun(134, "something specific went wrong");
  const location = join(root, "existing-project-3");
  await mkdir(join(location, "App", "App.xcodeproj"), { recursive: true });
  const res = await convertSafariExtension({ outDir: built, appName: "App", projectLocation: location });
  expect(res.message).toContain("something specific went wrong");
  expect(res.message).not.toContain("already exists");
});

test("safari: the Xcode project defaults to the git-ignored .extkit/safari, and relative overrides resolve from the project root", () => {
  const rootDir = join(root, "proj");
  expect(resolveSafariProjectLocation(rootDir)).toBe(join(rootDir, ".extkit", "safari"));
  expect(resolveSafariProjectLocation(rootDir, "")).toBe(join(rootDir, ".extkit", "safari"));
  expect(resolveSafariProjectLocation(rootDir, "apple/xcode")).toBe(join(rootDir, "apple", "xcode"));
  expect(resolveSafariProjectLocation(rootDir, join(root, "elsewhere"))).toBe(join(root, "elsewhere"));
});

test("extkit safari --dry-run passes the default, the config value and the --project-location flag to the converter", async () => {
  const proj = join(root, "cli-proj");
  await mkdir(join(proj, ".extension", "safari-mv3"), { recursive: true });
  await writeFile(join(proj, ".extension", "safari-mv3", "manifest.json"), JSON.stringify({ manifest_version: 3, name: "S", version: "1.0.0" }));
  await mkdir(join(proj, "entrypoints"), { recursive: true });
  await writeFile(join(proj, "entrypoints", "background.ts"), "console.log(1);\n");
  const cli = join(import.meta.dir, "..", "src", "cli.ts");
  const run = async (config: string, ...flags: string[]) => {
    await writeFile(join(proj, "extkit.config.ts"), `export default { manifest: { name: "S", version: "1.0.0" }${config} };\n`);
    const p = Bun.spawn(["bun", cli, "safari", proj, "--dry-run", "--json", ...flags], { stdout: "pipe", stderr: "pipe" });
    const out = await new Response(p.stdout).text();
    await p.exited;
    const args = (JSON.parse(out) as { commandArgs: string[] }).commandArgs;
    return args[args.indexOf("--project-location") + 1];
  };
  expect(await run("")).toBe(join(proj, ".extkit", "safari"));
  expect(await run(`, safari: { projectLocation: "apple" }`)).toBe(join(proj, "apple"));
  expect(await run(`, safari: { projectLocation: "apple" }`, "--project-location", "flag-dir")).toBe(join(proj, "flag-dir"));
});

/** Fake `xcodebuild` (records its args, creates the .app unless told not to) and `open` (records its arg). */
async function fakeXcodeTools(opts: { buildCode?: number; buildStderr?: string; makeApp?: boolean; openCode?: number } = {}) {
  const bin = await mkdtemp(join(root, "run-bin-"));
  const log = join(bin, "log.txt");
  await writeFile(
    join(bin, "xcodebuild"),
    `#!/bin/sh
printf '%s\\n' "$@" > "${log}.build"
echo "Compiling Probe (noise)"\n${opts.buildStderr ? `echo "${opts.buildStderr}" >&2\n` : ""}${opts.buildCode ? `exit ${opts.buildCode}\n` : ""}while [ $# -gt 0 ]; do [ "$1" = "-derivedDataPath" ] && D="$2"; shift; done
${opts.makeApp === false ? "" : 'mkdir -p "$D/Build/Products/Debug/Probe.app"'}
`,
  );
  await writeFile(join(bin, "open"), `#!/bin/sh\nprintf '%s\\n' "$@" > "${log}.open"\nexit ${opts.openCode ?? 0}\n`);
  await chmod(join(bin, "xcodebuild"), 0o755);
  await chmod(join(bin, "open"), 0o755);
  process.env.PATH = `${bin}${delimiter}${realPath ?? ""}`;
  return { build: `${log}.build`, open: `${log}.open` };
}

async function fakeProject(name = "run-proj") {
  const loc = join(root, name);
  await mkdir(join(loc, "Probe", "Probe.xcodeproj"), { recursive: true });
  return loc;
}

test.skipIf(isWindows)("safari --run: builds the macOS scheme ad hoc, opens the app, and lists what Safari still needs", async () => {
  const loc = await fakeProject("run-ok");
  const tools = await fakeXcodeTools();
  const res = await runSafariApp({ projectLocation: loc });
  expect(res.ok).toBe(true);
  expect(res.stage).toBe("opened");
  expect(res.appPath).toBe(join(loc, "build", "Build", "Products", "Debug", "Probe.app"));
  const args = (await Bun.file(tools.build).text()).trim().split("\n");
  expect(args).toContain(join(loc, "Probe", "Probe.xcodeproj"));
  expect(args).toContain("Probe (macOS)");
  expect(args).toContain("CODE_SIGN_IDENTITY=-");
  expect((await Bun.file(tools.open).text()).trim()).toBe(res.appPath!);
  expect(res.nextSteps).toHaveLength(3);
  expect(res.message).toContain("Allow Unsigned Extensions");
});

test.skipIf(isWindows)("safari --run: with a development team it signs with it and skips the unsigned-extension steps", async () => {
  const loc = await fakeProject("run-team");
  const tools = await fakeXcodeTools();
  const res = await runSafariApp({ projectLocation: loc, developmentTeam: "TEAM123" });
  expect(res.ok).toBe(true);
  const args = (await Bun.file(tools.build).text()).trim().split("\n");
  expect(args).toContain("DEVELOPMENT_TEAM=TEAM123");
  expect(args).not.toContain("CODE_SIGN_IDENTITY=-");
  expect(res.nextSteps).toHaveLength(1);
  expect(res.message).not.toContain("Allow Unsigned Extensions");
});

test.skipIf(isWindows)("safari --run: reports a missing project, a failed build, a missing app and a failed open", async () => {
  await fakeXcodeTools();
  const none = await runSafariApp({ projectLocation: join(root, "no-such-project") });
  expect(none).toMatchObject({ ok: false, stage: "no-project" });
  expect(none.message).toContain("extkit safari");

  const loc = await fakeProject("run-fail");
  await fakeXcodeTools({ buildCode: 65, buildStderr: "/x/App.swift:1: error: signing needed" });
  const failed = await runSafariApp({ projectLocation: loc });
  expect(failed).toMatchObject({ ok: false, stage: "build-error" });
  expect(failed.message).toContain("exit 65");
  expect(failed.message).toContain("error: signing needed");
  expect(failed.message).not.toContain("noise");

  await fakeXcodeTools({ makeApp: false });
  expect((await runSafariApp({ projectLocation: loc })).stage).toBe("no-app");

  await fakeXcodeTools({ openCode: 1 });
  const noOpen = await runSafariApp({ projectLocation: loc });
  expect(noOpen).toMatchObject({ ok: false, stage: "open-error" });
});
