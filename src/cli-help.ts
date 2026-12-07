import pkg from "../package.json";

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
      { usage: "init [dir] [--template <name>]", summary: "Scaffold a project from a template" },
      { usage: "prepare [dir]", summary: "Generate #imports types and .extkit/tsconfig.json" },
      { usage: "migrate [dir] [--from <framework>]", summary: "Migrate from wxt, plasmo, extension.js, or crxjs" },
      { usage: "check [dir]", summary: "Check a wxt project's migration readiness" },
    ],
  },
  {
    title: "Development",
    commands: [
      { usage: "dev [dir] [--open [page]]", summary: "Start the dev server and control bridge" },
      { usage: "build [dir] [--all|--matrix]", summary: "Build one target, --all, or a matrix" },
      { usage: "preview [dir]", summary: "Serve a production build over HTTP" },
      { usage: "start [dir]", summary: "Build, then launch in a browser" },
      { usage: "env [dir]", summary: "Print resolved paths and entrypoints (JSON)" },
      { usage: "clean [dir] [--profile]", summary: "Remove build output and dev profiles" },
      { usage: "doctor [dir] [--json]", summary: "Check toolchain and project health" },
    ],
  },
  {
    title: "Dev session control",
    commands: [
      { usage: "reload [dir] [--json]", summary: "Rebuild and reload the running dev session" },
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
      { usage: "smoke [dir] [--json]", summary: "Boot the built extension headlessly" },
      { usage: "audit [dir] [--fix] [--json]", summary: "Audit permissions and store-readiness" },
      { usage: "inspect <entrypoint> [dir]", summary: "Inspect a resolved entrypoint (JSON)" },
      { usage: "parity <expected> [actual] [--json]", summary: "Compare two build output directories" },
      { usage: "rehearse <expected> <actual>", summary: "Replay a migration against reference output" },
      { usage: "upgrade-rehearse <prev> <next>", summary: "Compare state across an upgrade" },
      { usage: "verify-determinism [dir] [--json]", summary: "Rebuild and compare output hashes" },
      { usage: "capabilities [target]", summary: "Print version, adapters, action list (JSON)" },
    ],
  },
  {
    title: "Packaging & release",
    commands: [
      { usage: "pack [dir] [--from-build <dir>]", summary: "Build and zip a store-ready package" },
      { usage: "bundle [dir] [--zip <path>]", summary: "Create a reproducible submission bundle" },
      { usage: "publish --target <store> [--poll]", summary: "Upload to Chrome Web Store, AMO, or Edge" },
      { usage: "listing [dir] [--write]", summary: "Generate store listing copy" },
      { usage: "safari [dir] [--bundle-id <id>]", summary: "Convert a Safari build into an Xcode project" },
    ],
  },
  {
    title: "Devices & tooling",
    commands: [
      { usage: "install [dir] [--device [id]]", summary: "Install a build on a connected device" },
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
