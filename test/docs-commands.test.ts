import { expect, test } from "bun:test";
import { join } from "node:path";
import { commandHandlers } from "../src/cli/commands";

// Every `extkit <command>` the docs show must be a command the CLI has. A page once told people to run
// `extkitjs install chrome` when the command is `install-browser`.
const ROOT = join(import.meta.dir, "..");
const KNOWN = new Set([...Object.keys(commandHandlers), "help", "version"]);
const SHELL_FENCES = new Set(["bash", "sh", "shell", "console", "zsh"]);

/** The command word after `extkit` / `extkitjs` when a shell segment starts with it (after bunx, npx, env vars, `$`). */
function commandOf(segment: string): string | undefined {
  const m = /^\s*(?:\$\s*)?(?:[A-Z_]+=\S+\s+)*(?:(?:bunx|npx|bun x|pnpm dlx|yarn dlx)\s+(?:-y\s+)?)?(?:\.\/node_modules\/\.bin\/)?extkit(?:js)?\s+([a-z][a-z-]*)/.exec(segment);
  return m?.[1];
}

function segmentsOf(code: string): string[] {
  return code.split(/&&|\|\||[|;\n]/);
}

test("commandOf reads the command from the usual ways of running extkit", () => {
  expect(commandOf("extkit build -b chrome")).toBe("build");
  expect(commandOf("$ bunx extkitjs test")).toBe("test");
  expect(commandOf("EXTKIT_MCP_ALLOW_CONTROL=1 extkit mcp --serve")).toBe("mcp");
  expect(commandOf("npx -y extkitjs init my-ext")).toBe("init");
  expect(commandOf("cd x")).toBeUndefined();
  expect(commandOf("extkit --help")).toBeUndefined();
});

test("every extkit command in the docs, README and skill exists", async () => {
  const files: string[] = [];
  for (const pattern of ["docs/docs/**/*.md", "README.md", "skills/**/*.md", "ARCHITECTURE.md", "CONTRIBUTING.md"]) {
    for await (const f of new Bun.Glob(pattern).scan({ cwd: ROOT, onlyFiles: true })) files.push(f);
  }
  expect(files.length).toBeGreaterThan(20);
  const bad: string[] = [];
  for (const file of files.sort()) {
    const text = await Bun.file(join(ROOT, file)).text();
    const check = (code: string) => {
      for (const seg of segmentsOf(code)) {
        const cmd = commandOf(seg);
        if (cmd && !KNOWN.has(cmd)) bad.push(`${file}: extkit ${cmd}  (${seg.trim().slice(0, 60)})`);
      }
    };
    for (const m of text.matchAll(/^```([\w-]*)[^\n]*\n([\s\S]*?)^```/gm)) {
      if (SHELL_FENCES.has(m[1]!.toLowerCase())) check(m[2]!);
    }
    const prose = text.replace(/^```[\s\S]*?^```/gm, "");
    for (const m of prose.matchAll(/`([^`\n]+)`/g)) check(m[1]!);
  }
  expect(bad).toEqual([]);
});
