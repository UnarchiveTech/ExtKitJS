import pkg from "../../package.json";

interface HelpCommand {
  /** Usage text after the `extkit` binary name. */
  usage: string;
  summary: string;
}

/**
 * Command inventory for `extkit help`. Keep in sync with the dispatcher in `cli.ts`:
 * every `case` label there should appear here (aliases noted in the summary).
 */
export const HELP_SECTIONS: Array<{ title: string; commands: HelpCommand[] }> = [
  {
    title: "Project setup",
    commands: [
      { usage: "init [dir] [--template <name>] [--ci]", summary: "Scaffold a project from a template" },
      { usage: "prepare [dir]", summary: "Generate #imports types and .extkit/tsconfig.json" },
      { usage: "migrate [dir] [--from <framework>]", summary: "Migrate from wxt, plasmo, extension.js, crxjs, and six more tools" },
      { usage: "check-wxt [dir]", summary: "Check a WXT project's migration readiness" },
    ],
  },
  {
    title: "Development",
    commands: [
      { usage: "dev [dir] [--open [page|url]]", summary: "Start the dev server and control bridge" },
      { usage: "build [dir] [--all|--matrix]", summary: "Build one target, --all, or a matrix" },
      { usage: "preview [dir] [--fake-api [--storage <file>] [--messages <file>] [--background] [--locale <code>]]", summary: "Serve a production build over HTTP; --fake-api adds a stand-in chrome/browser to its pages" },
      { usage: "start [dir]", summary: "Build, then launch in a browser" },
      { usage: "env [dir]", summary: "Print resolved paths and entrypoints (JSON)" },
      { usage: "clean [dir] [--profile]", summary: "Remove build output and dev profiles" },
      { usage: "doctor [dir] [--json]", summary: "Check toolchain and project health" },
    ],
  },
  {
    title: "Dev session control",
    commands: [
      { usage: "reload [dir] [-b <browser>[,<browser>]|--all] [--json]", summary: "Rebuild and reload the running dev session (with several browsers: pick one, a list, or --all)" },
      { usage: "wait [dir] [-b <browser>] [--timeout <seconds>] [--json]", summary: "Wait until `extkit dev` in that folder is ready (its first build done and browser up); prints .extkit/ready.json" },
      { usage: "navigate <url> [dir] [--json]", summary: "Navigate the first browsing context" },
      { usage: "open <url> [dir] [--json]", summary: "Navigate (same behaviour as navigate)" },
      { usage: "eval <expression> [dir] [--json]", summary: "Evaluate an expression in the active tab" },
      { usage: "act [dir] [--json]", summary: "Open the action popup in the running runtime" },
      { usage: "logs [dir] [--level <lvl>]", summary: "Read the dev session's console ring buffer" },
      { usage: "storage [op] [key] [value] [dir]", summary: "Read or write extension storage in the running runtime" },
    ],
  },
  {
    title: "Quality & verification",
    commands: [
      { usage: "test [dir] [bun-test-args...]", summary: "Run tests with the extension harness" },
      { usage: "smoke [dir] [--headed] [--kill-sw] [--url <page>] [--host-map host=addr:port] [--json]", summary: "Load the built extension in a headless browser; --kill-sw torture-tests MV3 service worker sleep/wake" },
      { usage: "audit [dir] [--fix] [--shrink] [--addon-lint] [--json]", summary: "Audit permissions and store-readiness (--addon-lint also runs Mozilla's addons-linter on the Firefox build)" },
      { usage: "inspect <entrypoint> [dir]", summary: "Inspect a resolved entrypoint (JSON)" },
      { usage: "parity <expected> [actual] [--why] [--json]", summary: "Compare two build output directories" },
      { usage: "rehearse <expected> <actual>", summary: "Replay a migration against reference output" },
      { usage: "upgrade-rehearse <prev|prev.zip|prev.xpi> <next> [--strict]", summary: "Simulate an in-place upgrade from a build or archive; --strict fails on new install warnings" },
      { usage: "loop [dir] [--no-smoke] [--no-tests] [--json]", summary: "Build, audit, load in a browser and run tests; one report of what to fix" },
      { usage: "perf [dir] [--baseline <dir>] [--runs n] [--tax] [--json]", summary: "Time background start and popup load in Chrome, or rank per-surface Tab Tax with --tax" },
      { usage: "mcp-test [dir] [--static] [--url <page>] [--call <tool> --input '<json>'] [--json]", summary: "Audit, validate schemas, and test WebMCP tools statically or in a real browser" },
      { usage: "verify-determinism [dir] [--json]", summary: "Rebuild and compare output hashes" },
      { usage: "capabilities [target]", summary: "Print version, adapters, action list (JSON)" },
    ],
  },
  {
    title: "Packaging & release",
    commands: [
      { usage: "pack [dir] [--all] [--from-build <dir>]", summary: "Build and zip a store-ready package" },
      { usage: "bundle [dir] [--zip <path>] [--source-package <name>]", summary: "Create a reproducible submission bundle (--source-package packs a private dependency into the Firefox source archive)" },
      { usage: "publish --target <store> [--poll]", summary: "Upload to Chrome Web Store, AMO, Edge, or App Store Connect (safari)" },
      { usage: "listing [dir] [--write]", summary: "Generate store listing copy" },
      { usage: "safari [dir] [--bundle-id <id>]", summary: "Convert a Safari build into an Xcode project" },
    ],
  },
  {
    title: "Devices & tooling",
    commands: [
      { usage: "install-browser chrome|firefox[@version]", summary: "Download a browser into extkit's cache (used automatically)" },
      { usage: "install-device [dir] [--device [id]]", summary: "Install a build on a connected device" },
      { usage: "devices [--platform <p>]", summary: "List Android, iOS, and HarmonyOS devices" },
      { usage: "compat [target] [--tier <n>]", summary: "Print the adapter compatibility matrix" },
      { usage: "mcp [dir] [--serve]", summary: "List WebMCP tools, or serve MCP over stdio" },
      { usage: "telemetry [status|enable|disable|clear]", summary: "Show or change local telemetry state" },
    ],
  },
  {
    title: "General",
    commands: [
      { usage: "version", summary: "Print the CLI version" },
      { usage: "help", summary: "Print this command list" },
    ],
  },
];

/** What each common command takes, shown by `extkit <command> --help`. Only flags the parser accepts belong here. */
export const COMMAND_DETAILS: Record<string, { options: Array<[flag: string, what: string]>; examples: string[]; notes?: string }> = {
  init: {
    options: [
      ["-t, --template <name>", "vanilla-ts (default), react-ts, vue-ts, svelte-ts, solid-ts, webmcp or workflow"],
      ["-f, --force", "Overwrite an existing project's files"],
      ["--native-host", "Add the nativeMessaging permission and a native host stub"],
      ["--ci", "Also write .github/workflows/store-publish.yml: build, audit, pack and publish to Chrome, Firefox and Edge"],
    ],
    examples: ["extkit init my-ext", "extkit init my-ext --template react-ts", "extkit init my-ext --ci"],
    notes: "With no folder and a terminal, init asks what to create.",
  },
  dev: {
    options: [
      ["-o, --open [page|url]", "Open the browser with the extension loaded (and a page such as popup, or a web address)"],
      ["-p, --port <n>", "Port for the dev server"],
      ["-b, --browser <target>", "chrome (default), firefox, edge, opera, safari or firefox-android; a comma list (chrome,firefox) runs several"],
      ["--all", "Run every browser in the project's targets (chrome and firefox if none are set)"],
      ["--split", "With several browsers: one pane per browser instead of mixed logs (Tab switches, arrows scroll, f full screen, q quits)"],
      ["--chromium-binary <path>", "Use this Chrome, Edge or Opera executable"],
      ["--gecko-binary <path>", "Use this Firefox executable"],
    ],
    examples: ["extkit dev --open", "extkit dev --open popup --browser firefox", "extkit dev --open -b chrome,firefox"],
    notes: "Saving a file reloads only what changed: a content script, a page, a stylesheet, or the whole extension.",
  },
  build: {
    options: [
      ["-b, --browser <target>", "Browser to build for (default: the one in extkit.config)"],
      ["--mv <2|3>", "Manifest version for that browser"],
      ["--all", "Build every browser the project targets"],
      ["--matrix", "Build every browser and manifest version combination"],
      ["--analyze", "Print what is in each bundle and how big it is"],
      ["--drop-console", "Remove console.* calls from the output"],
      ["--app <name>", "In a project with \"apps\" (src/shared + src/apps/<name>): build that app. Works with every command"],
      ["--all-apps", "Build every app, one after the other"],
    ],
    examples: ["extkit build", "extkit build --browser firefox", "extkit build --all --analyze"],
    notes: "The output goes to dist/<browser>-mv<version>. A build stops on an error-level finding (for example a missing permission).",
  },
  pack: {
    options: [
      ["--from-build <dir>", "Zip a folder you already built, without building again"],
      ["--filename <template>", "Name of the zip"],
      ["-b, --browser <target>", "Browser to build and zip for"],
      ["--all", "Zip every browser in the project's targets (chrome and firefox if none are set)"],
    ],
    examples: ["extkit pack", "extkit pack --all", "extkit pack --from-build dist/chrome-mv3"],
  },
  loop: {
    options: [
      ["--smoke / --no-smoke", "Load the build in a real browser. By default only when a browser is installed"],
      ["--headed", "Show the browser window for that step (default: headless)"],
      ["--why", "parity: list the packages that make one build bigger than the other (needs source maps in both)"],
      ["--url <page>", "smoke: open this page with the extension and check that a content script runs there (repeatable; Chrome)"],
      ["--host-map host=addr:port", "smoke: send a host name to another address, so a page served on this computer stands in for a site"],
      ["--tests / --no-tests", "Run the project's test files with bun test (default: on, when there are any)"],
      ["-b, --browser <name>", "Which browser to build and load (default chrome)"],
      ["--json", "Print the report as JSON (the default when the output is not a terminal)"],
    ],
    examples: ["extkit loop", "extkit loop --no-tests --json"],
    notes: "One pass: build, audit, browser load, tests. Every problem is an entry in issues with a code, a message, a file and a one-line fix. Exits 1 if any step failed, so run it again after each change.",
  },
  publish: {
    options: [
      ["--target <store>", "chrome, firefox, edge or safari"],
      ["--targets <list>", "Several stores in one run, for example chrome,firefox,edge. A store that fails does not stop the others"],
      ["--all", "Every store whose credentials are set in the environment"],
      ["--zip <path>", "The package to upload"],
      ["--dry-run", "Check everything and upload nothing"],
      ["--poll", "Wait until the store finishes reviewing the upload"],
      ["--channel <name>", "listed, unlisted or beta (Firefox)"],
    ],
    examples: ["extkit publish --target chrome --zip dist/chrome-mv3.zip --dry-run", "extkit publish --targets chrome,firefox,edge --dry-run", "extkit publish --all"],
    notes: "Store credentials are read from environment variables, never from a file.",
  },
  audit: {
    options: [
      ["--fix", "Add the permissions the code needs to the config"],
      ["--shrink", "List permissions that look unused; with --fix, remove them from the config"],
      ["--strict", "Fail on warnings too"],
      ["--json", "Print JSON (this is the default when the output is piped)"],
      ["--reviewer-notes", "Write notes for the store reviewer"],
    ],
    examples: ["extkit audit", "extkit audit --fix", "extkit audit --shrink"],
  },
  doctor: {
    options: [
      ["--fix", "Repair what is safe to repair"],
      ["--json", "Print JSON (this is the default when the output is piped)"],
    ],
    examples: ["extkit doctor"],
  },
  migrate: {
    options: [
      ["--from <framework>", "wxt, plasmo, extension.js, crxjs, vite-web-extension, bedframe, webextension-toolbox, rollup-chrome-extension, parcel or chrome-extension-boilerplate (found automatically when omitted)"],
      ["--write", "Apply the changes (without it, migrate only shows what it would do)"],
      ["--keep-output-dir", "Keep building into the old tool's folder (.output, build or dist) instead of ExtKit's dist"],
      ["--bun-check", "Switch tsc --noEmit scripts to bun check (Bun's own type checker, much faster); --no-bun-check leaves them. Without either, a terminal asks"],
      ["--wrap-vite-plugins", "WXT only: add the project's own Vite plugins to extkit.config inside fromVitePlugin(), instead of only listing them"],
      ["--mv2-to-mv3", "Also convert a Manifest V2 project to V3"],
    ],
    examples: ["extkit migrate --from wxt", "extkit migrate --from plasmo --write"],
  },
  test: {
    options: [
      ["[bun-test-args...]", "Everything else is passed to bun test"],
      ["--parallel", "Run each test file as its own bun test, several at once as the machine allows (half the CPUs, at most 4, and not while it is busy). Words before -- are files, folders or globs; options for bun test go after --"],
      ["--jobs N", "With --parallel: the most files at once (EXTKIT_TEST_JOBS does the same)"],
      ["--serial PATTERN", "With --parallel: files that match (a glob, or a part of the path) never run at the same time as each other, for tests that share the clipboard. Repeat it for more patterns"],
      ["--browsers chrome,firefox", "With --parallel: run every file once per browser, all under one limit of files at once; each pair keeps its own result"],
      ["--file-timeout SECONDS", "With --parallel: stop a file that runs longer (its browsers go with it) and count it as failed. Default: no limit"],
      ["--load-limit N", "With --parallel: start a file only while the load average per CPU is under N (default 0.85; 0 turns the check off, so the run uses --jobs files at once whatever else the machine does)"],
      ["--retry N", "With --parallel: run the files that failed again, alone, up to N times; only the last result of a file counts"],
      ["--label NAME", "With --parallel: a name that is part of the key of each result, for runs that differ in a way the project cannot show"],
      ["--fingerprint DIR", "With --changed: count this folder (.output, dist) in the fingerprint though it is left out by default. Repeat for more"],
      ["--fingerprint-env NAME", "With --changed: count the value of this environment variable in the fingerprint. Repeat for more"],
      ["--failed", "Run only the files that failed in the last --parallel run (implies --parallel)"],
      ["--changed", "Skip the files that passed in the last --parallel run when nothing in the project has changed since (implies --parallel)"],
    ],
    examples: ["extkit test", "extkit test --watch", "extkit test --parallel --serial clipboard -- --timeout 60000", "extkit test --failed"],
  },
};

const DOCS_URL = "https://docs.extkitjs.dev/";

/** What `extkit`, `extkit help` and `extkit --help` print: how to start, not every command. */
export function formatShortHelp(): string {
  const total = HELP_SECTIONS.reduce((n, section) => n + section.commands.length, 0);
  return [
    `extkit v${pkg.version} - build browser extensions for Chrome, Firefox, Edge, Safari and more`,
    "",
    "Get started",
    "  extkit init my-ext      Create a project (then: cd my-ext && bun install)",
    "  extkit dev --open       Run it in a browser; saving a file updates it",
    "  extkit build            Build it into dist/",
    "  extkit pack             Zip it for a store",
    "",
    "Also useful",
    "  extkit audit            Check permissions and store readiness",
    "  extkit doctor           Check your setup",
    "  extkit migrate          Move over a WXT, Plasmo, Extension.js or CRXJS project",
    "  extkit publish          Upload to Chrome Web Store, AMO, Edge or App Store Connect",
    "",
    "More",
    "  extkit <command> --help   Options and examples for one command",
    `  extkit help --all         All ${total} commands`,
    `  ${DOCS_URL}`,
  ].join("\n");
}

/** Help for one command, or undefined when there is no such command. */
export function formatCommandHelp(command: string): string | undefined {
  const entries = HELP_SECTIONS.flatMap((section) => section.commands).filter((cmd) => cmd.usage.split(" ")[0] === command);
  if (entries.length === 0) return undefined;
  const details = COMMAND_DETAILS[command];
  const lines: string[] = [];
  for (const entry of entries) lines.push(`extkit ${entry.usage}`, `  ${entry.summary}`, "");
  if (details) {
    const width = Math.max(...details.options.map(([flag]) => flag.length));
    lines.push("Options");
    for (const [flag, what] of details.options) lines.push(`  ${flag.padEnd(width)}  ${what}`);
    lines.push("");
    if (details.notes) lines.push(details.notes, "");
    lines.push("Examples");
    for (const example of details.examples) lines.push(`  ${example}`);
    lines.push("");
  } else {
    lines.push("Options shared by every command: --browser <target>, --mv <2|3>, --json. See `extkit help --all`.", "");
  }
  lines.push(`More: ${DOCS_URL}`);
  return lines.join("\n");
}

export function formatHelp(): string {
  const commands = HELP_SECTIONS.flatMap((section) => section.commands);
  const usageWidth = Math.max(...commands.map((cmd) => cmd.usage.length));
  const lines: string[] = [
    `extkit v${pkg.version} (Bun ${Bun.version}) - Bun-native cross-browser extension development framework`,
    "",
    "Usage:",
    "  extkit <command> [dir] [options]",
    "",
  ];
  for (const section of HELP_SECTIONS) {
    lines.push(section.title);
    for (const cmd of section.commands) {
      lines.push(`  extkit ${cmd.usage.padEnd(usageWidth)}  ${cmd.summary}`);
    }
    lines.push("");
  }
  lines.push(
    "Options:",
    "  --browser <target>  chrome, firefox, firefox-android, safari, edge, or opera",
    "  --mv <2|3>          Manifest version for the selected target",
    "  --chromium-binary <path>  Chrome/Edge/Opera executable for dev, start and test",
    "  --gecko-binary <path>     Firefox executable for dev, start and test",
    "  --json              Machine-readable output where supported",
    "  -h, --help          Print this command list",
    "  -v, --version       Print the CLI version",
    "",
    "Examples:",
    "  extkit init my-ext --template react-ts",
    "  extkit dev --open popup",
    "  extkit build --analyze",
    "  extkit logs --level error --limit 50",
    "  extkit pack --from-build dist/chrome-mv3",
    "  extkit publish --target chrome --zip dist/chrome-mv3.zip --dry-run",
    "",
    `${commands.length} commands.`,
  );
  return lines.join("\n");
}

interface BuildMessageLike {
  message?: string;
  position?: { file?: string; line?: number; column?: number; lineText?: string } | null;
}

/**
 * What to print for a failure. A bundler error (Bun's AggregateError, `errors` holding one entry per problem) carries
 * the real reason (file, line, column, the code) and the top-level message is only "Bundle failed", so list each.
 */
export function describeError(err: unknown, cwd = process.cwd()): string {
  if (!(err instanceof Error)) return String(err);
  const children = (err as { errors?: unknown }).errors;
  if (!Array.isArray(children) || children.length === 0) return err.message;
  const lines = [err.message];
  for (const child of (children as BuildMessageLike[]).slice(0, 10)) {
    const pos = child?.position;
    if (pos?.file && pos.line !== undefined) {
      const file = pos.file.startsWith(cwd) ? pos.file.slice(cwd.length).replace(/^[\\/]/, "") : pos.file;
      lines.push(`  ${file}:${pos.line}:${pos.column ?? 0}  ${child.message ?? ""}`);
      if (pos.lineText) lines.push(`    ${pos.lineText.trim()}`);
    } else {
      lines.push(`  ${child?.message ?? String(child)}`);
    }
  }
  if (children.length > 10) lines.push(`  ... and ${children.length - 10} more`);
  return lines.join("\n");
}

/** The command a mistyped one is nearest to (one or two letters off), or undefined when nothing is close. */
export function closestCommand(typed: string, commands: string[]): string | undefined {
  // A command typed short (`install` for `install-browser`): offer every command that starts with it.
  const lower = typed.toLowerCase();
  if (lower.length >= 3) {
    const starts = commands.filter((name) => name.length > lower.length && name.startsWith(lower));
    if (starts.length > 0 && starts.length <= 3) return starts.join('" or "');
  }
  const distance = (a: string, b: string): number => {
    const row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      let prev = row[0]!;
      row[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const tmp = row[j]!;
        row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = tmp;
      }
    }
    return row[b.length]!;
  };
  let best: { name: string; d: number } | undefined;
  for (const name of commands) {
    const d = distance(typed.toLowerCase(), name);
    if (!best || d < best.d) best = { name, d };
  }
  return best && best.d <= (typed.length <= 4 ? 1 : 2) ? best.name : undefined;
}

/**
 * `extkit --ai-help`: the same command list as `extkit help --all`, as JSON, with the files and exit codes a script or an agent relies on.
 * Nothing in it needs a project, so it can be read before one exists.
 */
export function aiHelp(): Record<string, unknown> {
  return {
    name: "extkit",
    version: pkg.version,
    docs: DOCS_URL,
    commands: HELP_SECTIONS.flatMap((section) =>
      section.commands.map((cmd) => {
        const name = cmd.usage.split(" ")[0]!;
        const details = COMMAND_DETAILS[name];
        return {
          name,
          section: section.title,
          usage: `extkit ${cmd.usage}`,
          summary: cmd.summary,
          ...(details ? { options: details.options.map(([flag, what]) => ({ flag, what })), examples: details.examples } : {}),
        };
      }),
    ),
    contracts: {
      json: "Most commands take --json (it is the default when the output is piped): one JSON document on stdout, errors on stderr.",
      exitCodes: { "0": "done", "1": "the command ran and found a problem (an audit error, a failed check, a timeout)", "2": "wrong usage (unknown command or flag, missing value)" },
      readyFile: {
        path: ".extkit/ready.json (and .extkit/ready-<browser>.json)",
        writtenBy: "extkit dev, after its first build and its browser are up; removed when it stops",
        wait: "extkit wait [dir] [-b <browser>] [--timeout <seconds>] [--json]: exits 0 with the file's content, 1 on timeout or when the session that wrote it is gone",
        fields: ["ready", "pid", "pidStartedAt", "readyAt", "browser", "port", "origin", "outDir", "browserPid", "extensionId", "debugPort", "openedUrl", "controlSession"],
      },
      eventLog: {
        path: ".extkit/events.ndjson (and events-<browser>.ndjson)",
        writtenBy: "extkit dev: one JSON object per line, newest last, emptied at each start",
        kinds: ["build (durationMs)", "build-failed (error)", "reload (target)", "sw-startup", "popup-error", "content-injection", "content-injection-failed", "content-injection-skipped"],
        use: "tail it, or read the last lines after a save, to know a build finished or failed without parsing the terminal",
      },
      controlSession: {
        path: ".extkit/control-session.json (and control-session-<browser>.json)",
        use: "extkit reload|navigate|eval|open|act|logs|storage talk to the running session through it; an MCP server and extkit loop use the same bridge",
      },
    },
  };
}
