// `extkit init`: split out of cli.ts.
import { createInterface } from "node:readline/promises";
import { formatInitSuccess, printReport, runInitWizard } from "../ui";
import { initProject } from "../../project/init";
import { relative, resolve } from "node:path";
import type { CliContext } from "./context";

export async function runInit(ctx: CliContext): Promise<void> {
  const { targetDir, positionals, template, templateExplicit, json, rawTarget, force, nativeHost } = ctx;
  let initDir = targetDir;
  let initTemplate = template;
  let initNativeHost = nativeHost;
  if (
    process.stdin.isTTY &&
    process.stdout.isTTY &&
    positionals.length === 0 &&
    !templateExplicit &&
    !nativeHost &&
    !json
  ) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const wizard = await runInitWizard({
        defaultDir: ".",
        defaultTemplate: template,
        defaultNativeHost: nativeHost,
        ask: (prompt) => rl.question(prompt),
      });
      initDir = resolve(wizard.dir);
      initTemplate = wizard.template;
      initNativeHost = wizard.nativeHost;
    } finally {
      rl.close();
    }
  }
  const res = await initProject(initDir, initTemplate, {
    force,
    nativeHost: initNativeHost,
    target: rawTarget,
  });
  const cdDir = relative(process.cwd(), res.rootDir);
  printReport(res, json, (data, ansi) => formatInitSuccess({ ...data, cdDir: cdDir && !cdDir.startsWith("..") ? cdDir : undefined }, ansi));
  return;
}
