import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { parseFlags } from "../src/cli/flags";

type Parsed = Record<string, unknown>;

/** Thrown in place of `process.exit`, so a flag parser that exits is a failed assertion and not the end of the test run. */
class Exit extends Error {
  constructor(
    readonly code: number,
    readonly output: string,
  ) {
    super(`exit ${code}: ${output}`);
  }
}

function withoutExit<T>(fn: () => T): T {
  const exit = process.exit;
  const error = console.error;
  let output = "";
  console.error = (...a: unknown[]) => {
    output += a.join(" ") + "\n";
  };
  process.exit = ((code?: number) => {
    throw new Exit(code ?? 0, output.trim());
  }) as typeof process.exit;
  try {
    return fn();
  } finally {
    process.exit = exit;
    console.error = error;
  }
}

const parse = (args: string[], command = "build", allowUnknown = false): Parsed =>
  withoutExit(() => parseFlags(command, args, allowUnknown) as unknown as Parsed);

/** The exit code and what was printed when the parser refuses `fn`. */
function failure(fn: () => unknown): { code: number; message: string } {
  try {
    fn();
  } catch (e) {
    if (e instanceof Exit) return { code: e.code, message: e.output };
    throw e;
  }
  throw new Error("expected the flag parser to exit");
}

describe("flags that switch something on", () => {
  const booleans: Array<[string[], string]> = [
    [["--strict"], "strict"],
    [["--all"], "all"],
    [["--matrix"], "matrix"],
    [["--analyze"], "analyze"],
    [["--force"], "force"],
    [["-f"], "force"],
    [["--json"], "json"],
    [["--check"], "checkCompat"],
    [["--probe"], "probe"],
    [["--debug"], "debug"],
    [["--run"], "run"],
    [["--macos-only"], "macOsOnly"],
    [["--init-ci"], "initCi"],
    [["--no-upload"], "noUpload"],
    [["--ios"], "ios"],
    [["--dry-run"], "dryRun"],
    [["--write"], "write"],
    [["--headed"], "headed"],
    [["--keep-output-dir"], "keepOutputDir"],
    [["--native-host"], "nativeHost"],
    [["--fix"], "fix"],
    [["--profile"], "profile"],
    [["--drop-console"], "dropConsole"],
    [["--mv2-to-mv3"], "mv2ToMv3"],
    [["--save"], "saveDefaults"],
    [["--reviewer-notes"], "reviewerNotes"],
    [["--verify"], "verify"],
    [["--affected"], "affected"],
    [["--allow-escalation"], "allowEscalation"],
    [["--poll"], "poll"],
    [["--serve"], "serve"],
  ];

  test("each one is off by default and on when given", () => {
    const none = parse([]);
    for (const [args, key] of booleans) {
      expect(none[key], `${key} default`).toBeFalsy();
      expect(parse(args)[key], args.join(" ")).toBe(true);
    }
  });

  test("--smoke / --no-smoke and --tests / --no-tests are three-state: unset, on, off", () => {
    expect(parse([]).smokeFlag).toBeUndefined();
    expect(parse(["--smoke"]).smokeFlag).toBe(true);
    expect(parse(["--no-smoke"]).smokeFlag).toBe(false);
    expect(parse([]).testsFlag).toBeUndefined();
    expect(parse(["--tests"]).testsFlag).toBe(true);
    expect(parse(["--no-tests"]).testsFlag).toBe(false);
  });
});

describe("flags that take a value", () => {
  test("text values are kept as written", () => {
    expect(parse(["--bundle-id", "com.example.app"]).bundleId).toBe("com.example.app");
    expect(parse(["--team", "ABCDE12345"]).developmentTeam).toBe("ABCDE12345");
    expect(parse(["--app-name", "My App"]).appName).toBe("My App");
    expect(parse(["--project-location", "out/xcode"]).projectLocation).toBe("out/xcode");
    expect(parse(["--build-number", "42"]).buildNumber).toBe("42");
    expect(parse(["--level", "warn"]).logLevelFilter).toBe("warn");
    expect(parse(["--format", "json"]).logFormatFlag).toBe("json");
    expect(parse(["--vendor-version", "128"]).vendorVersion).toBe("128");
    expect(parse(["--filename", "{name}-{version}"]).filenameTemplate).toBe("{name}-{version}");
    expect(parse(["--changed", "a.ts,b.ts"]).changedRaw).toBe("a.ts,b.ts");
  });

  test("paths are made absolute", () => {
    expect(parse(["--prev", "old/manifest.json"]).prevManifestPath).toBe(resolve("old/manifest.json"));
    expect(parse(["--baseline", "base.json"]).baselinePath).toBe(resolve("base.json"));
    expect(parse(["--zip", "out/a.zip"]).zipPath).toBe(resolve("out/a.zip"));
    expect(parse(["--from-build", "dist/chrome-mv3"]).fromBuildDir).toBe(resolve("dist/chrome-mv3"));
  });

  test("--limit is a number and --port must be a positive one", () => {
    expect(parse(["--limit", "25"]).logLimit).toBe(25);
    expect(parse(["--port", "8123"]).port).toBe(8123);
    expect(parse(["-p", "9000"]).port).toBe(9000);
  });

  test("bundle, audit and wait flags", () => {
    expect(parse(["--source-package", "@acme/ui", "--source-package", "shared"]).sourcePackages).toEqual(["@acme/ui", "shared"]);
    expect(parse([]).sourcePackages).toEqual([]);
    expect(parse(["--addon-lint"]).addonLint).toBe(true);
    expect(parse([]).addonLint).toBe(false);
    expect(parse(["--timeout", "45"]).timeoutSeconds).toBe(45);
    expect(parse([]).timeoutSeconds).toBeUndefined();
    expect(parse(["--tax"]).tax).toBe(true);
    expect(parse(["--static"]).staticOnly).toBe(true);
    expect(parse(["--kill-sw"]).killSw).toBe(true);
    expect(parse(["--call", "search", "--input", '{"q":"x"}'])).toMatchObject({ mcpCall: "search", mcpInput: '{"q":"x"}' });
    expect(parse([])).toMatchObject({ tax: false, staticOnly: false, killSw: false, mcpCall: undefined, mcpInput: undefined });
    expect(parse(["--split"]).split).toBe(true);
    expect(parse([]).split).toBe(false);
    expect(parse(["--app", "alpha"]).app).toBe("alpha");
    expect(parse(["--all-apps"]).allApps).toBe(true);
    expect(parse([]).allApps).toBe(false);
  });

  test("ignore lists and entrypoint filters can be repeated or comma separated", () => {
    expect(parse(["--copy-ignore", "*.map", "--copy-ignore", "docs/**"]).copyIgnore).toEqual(["*.map", "docs/**"]);
    expect(parse(["--compile-ignore", "legacy/**"]).compileIgnore).toEqual(["legacy/**"]);
    expect(parse(["--filter-entrypoint", "popup, options ,"]).filterEntrypoints).toEqual(["popup", "options"]);
    expect(parse(["--targets", "chrome-mv3, firefox-mv2"]).targetsList).toEqual(["chrome-mv3", "firefox-mv2"]);
  });

  test("browser and gecko binaries accept --flag value and --flag=value", () => {
    expect(parse(["--chromium-binary", "/opt/chrome"]).chromiumBinary).toBe("/opt/chrome");
    expect(parse(["--chromium-binary=/opt/chrome2"]).chromiumBinary).toBe("/opt/chrome2");
    expect(parse(["--gecko-binary", "/opt/firefox"]).geckoBinary).toBe("/opt/firefox");
    expect(parse(["--gecko-binary=C:/Firefox/firefox.exe"]).geckoBinary).toBe("C:/Firefox/firefox.exe");
  });

  test("a missing value is reported by flag name, whether the line ends or another flag follows", () => {
    for (const args of [["--bundle-id"], ["--bundle-id", "--json"], ["--port"], ["--prev", "--strict"]]) {
      const r = failure(() => parse(args));
      expect(r.code).toBe(2);
      expect(r.message).toBe(`Missing value for ${args[0]}`);
    }
  });
});

describe("flags with a fixed set of values", () => {
  test("--browser takes one or several, in order, without repeats", () => {
    const one = parse(["--browser", "firefox"]);
    expect(one.browser).toBe("firefox");
    expect(one.browsersList).toEqual(["firefox"]);
    const many = parse(["-b", "chrome, firefox,chrome,edge"]);
    expect(many.browser).toBe("chrome");
    expect(many.browsersList).toEqual(["chrome", "firefox", "edge"]);
    for (const b of ["chrome", "firefox", "firefox-android", "safari", "edge", "opera"]) expect(parse(["-b", b]).browser).toBe(b);
  });

  test("--mv is 2 or 3", () => {
    expect(parse(["--mv", "2"]).manifestVersion).toBe(2);
    expect(parse(["--mv", "3"]).manifestVersion).toBe(3);
  });

  test("--template and its short form, and whether it was explicit", () => {
    expect(parse([]).template).toBe("vanilla-ts");
    expect(parse([]).templateExplicit).toBe(false);
    for (const t of ["vanilla-ts", "react-ts", "vue-ts", "svelte-ts", "solid-ts", "webmcp", "workflow"]) {
      const f = parse(["--template", t], "init");
      expect(f.template).toBe(t);
      expect(f.templateExplicit).toBe(true);
    }
    expect(parse(["-t", "react-ts"], "init").template).toBe("react-ts");
  });

  test("--mode, --channel, --against-store, --tier and --platform", () => {
    expect(parse(["--mode", "development"]).mode).toBe("development");
    expect(parse(["--mode", "production"]).mode).toBe("production");
    for (const c of ["listed", "unlisted", "beta"]) expect(parse(["--channel", c]).channel).toBe(c);
    expect(parse(["--against-store", "chrome"]).againstStore).toBe("chrome");
    expect(parse(["--against-store", "firefox"]).againstStore).toBe("firefox");
    for (const t of [1, 2, 3, 4]) expect(parse(["--tier", String(t)]).tier).toBe(t);
    expect(parse([]).devicePlatform).toBe("all");
    for (const p of ["android", "ios", "harmonyos", "all"]) expect(parse(["--platform", p]).devicePlatform).toBe(p);
    expect(parse(["--platform", "IOS"]).devicePlatform).toBe("ios");
  });

  test("--target is a store, and for init or compat any text is kept as the raw target", () => {
    expect(parse(["--target", "firefox"]).target).toBe("firefox");
    expect(parse(["--target", "safari"]).rawTarget).toBe("safari");
    expect(parse([]).target).toBe("chrome");
    expect(parse(["--target", "anything"], "init").rawTarget).toBe("anything");
    expect(parse(["--target", "anything"], "compat").rawTarget).toBe("anything");
    expect(parse(["--target", "anything"], "compatibility").rawTarget).toBe("anything");
  });

  test("build also takes Plasmo-style targets such as chrome-mv3, which are not stores", () => {
    expect(parse(["--target", "chrome-mv3"], "build").rawTarget).toBe("chrome-mv3");
    expect(parse(["--target", "chrome-mv3"], "build").target).toBe("chrome");
    expect(parse(["--target", "firefox-mv2"], "build").rawTarget).toBe("firefox-mv2");
    // any other command still refuses it
    const r = failure(() => parse(["--target", "chrome-mv3"], "publish"));
    expect(r.message).toMatch(/^Invalid publish target "chrome-mv3"/);
  });

  test("--from accepts the canonical names and the usual aliases", () => {
    const canonical = ["wxt", "plasmo", "extension", "crxjs", "vite-web-extension", "bedframe", "webextension-toolbox", "chrome-extension-boilerplate", "parcel", "rollup-chrome-extension"];
    for (const f of canonical) expect(parse(["--from", f], "migrate").from).toBe(f);
    const aliases: Record<string, string> = {
      "extension.js": "extension",
      extensionjs: "extension",
      toolbox: "webextension-toolbox",
      boilerplate: "chrome-extension-boilerplate",
      ceb: "chrome-extension-boilerplate",
      rollup: "rollup-chrome-extension",
      "rollup-plugin-chrome-extension": "rollup-chrome-extension",
    };
    for (const [alias, name] of Object.entries(aliases)) expect(parse(["--from", alias], "migrate").from, alias).toBe(name);
    expect(parse(["--from", "WXT"], "migrate").from).toBe("wxt");
  });

  test("a value outside the set is refused with the list of valid ones", () => {
    const cases: Array<[string[], RegExp]> = [
      [["--browser", "netscape"], /^Invalid browser "netscape"\. Expected: chrome, firefox/],
      [["-b", "chrome,netscape"], /^Invalid browser "netscape"/],
      [["--mv", "4"], /^Invalid manifest version "4"\. Expected: 2 or 3$/],
      [["--mv", "x"], /^Invalid manifest version "x"/],
      [["--port", "0"], /^Invalid port "0"\. Expected a whole number from 1 to 65535\.$/],
      [["--port", "abc"], /^Invalid port "abc"\. Expected a whole number from 1 to 65535\.$/],
      [["--template", "angular"], /^Invalid template "angular"\. Expected: vanilla-ts/],
      [["--target", "netscape"], /^Invalid publish target "netscape"\. Expected: chrome, firefox, edge, safari$/],
      [["--mode", "staging"], /^Invalid --mode "staging"\. Expected: development, production$/],
      [["--against-store", "edge"], /^Invalid --against-store "edge"\. Expected: chrome, firefox$/],
      [["--tier", "5"], /^Invalid --tier "5"\. Expected: 1, 2, 3, or 4$/],
      [["--platform", "windows"], /^Invalid --platform "windows"\. Expected: android, ios, harmonyos, all$/],
      [["--channel", "nightly"], /^Invalid channel "nightly"\. Expected: listed, unlisted, beta$/],
      [["--from", "grunt"], /^Invalid --from "grunt"\. Expected: wxt, plasmo/],
    ];
    for (const [args, message] of cases) {
      const r = failure(() => parse(args));
      expect(r.code, args.join(" ")).toBe(2);
      expect(r.message, args.join(" ")).toMatch(message);
    }
  });
});

describe("flags with an optional value", () => {
  test("--open alone opens the default page; a page name or a URL opens that", () => {
    expect(parse([]).open).toBe(false);
    expect(parse(["--open"]).open).toBe(true);
    expect(parse(["-o"]).open).toBe(true);
    expect(parse(["--open", "popup"]).open).toBe("popup");
    expect(parse(["-o", "options"]).open).toBe("options");
    expect(parse(["--open", "https://example.com/x"]).open).toBe("https://example.com/x");
    expect(parse(["--open", "SIDEPANEL"]).open).toBe("SIDEPANEL");
  });

  test("--open does not swallow a project folder or the next flag", () => {
    const folder = parse(["--open", "./app"]);
    expect(folder.open).toBe(true);
    expect(folder.positionals).toEqual(["./app"]);
    const flag = parse(["--open", "--json"]);
    expect(flag.open).toBe(true);
    expect(flag.json).toBe(true);
  });

  test("--device alone means any device; a name selects one", () => {
    expect(parse([]).device).toBe(false);
    expect(parse(["--device"]).device).toBe(true);
    expect(parse(["--device", "Pixel_8"]).device).toBe("Pixel_8");
    const flag = parse(["--device", "--json"]);
    expect(flag.device).toBe(true);
    expect(flag.json).toBe(true);
  });
});

describe("unknown flags and positionals", () => {
  test("an unknown flag stops the command, unless the caller allows it", () => {
    const r = failure(() => parse(["--frobnicate"]));
    expect(r.code).toBe(2);
    expect(r.message).toBe("Unknown flag: --frobnicate");
    expect(parse(["--frobnicate", "--json"], "build", true).json).toBe(true);
  });

  test("the last positional is the project folder, resolved", () => {
    const f = parse(["one", "two"], "reload");
    expect(f.positionals).toEqual(["one", "two"]);
    expect(f.targetDir).toBe(resolve("two"));
    expect(parse([]).targetDir).toBe(process.cwd());
  });

  test("flags and positionals mix in any order", () => {
    const f = parse(["--json", "app", "--strict", "-b", "firefox"]);
    expect(f.json).toBe(true);
    expect(f.strict).toBe(true);
    expect(f.browser).toBe("firefox");
    expect(f.targetDir).toBe(resolve("app"));
  });
});
