// `extkit init`: split out of cli.ts.
import { createInterface } from "node:readline/promises";
import { formatInitSuccess, printReport, runInitWizard } from "../ui";
import { initProject } from "../../project/init";
import { generateStorePublishWorkflow } from "../../publish";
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
  // The workflow is written after the project exists, in the project's own folder.
  const workflow = ctx.initCi ? await generateStorePublishWorkflow({ rootDir: res.rootDir, write: true }) : undefined;
  const cdDir = relative(process.cwd(), res.rootDir);
  printReport(workflow ? { ...res, workflow: workflow.path } : res, json, (data, ansi) => formatInitSuccess({ ...data, cdDir: cdDir && !cdDir.startsWith("..") ? cdDir : undefined }, ansi));
  if (workflow && !json) console.log(`Wrote the store publish workflow -> ${workflow.path}. Add your store credentials as repository secrets, then push.`);
  return;
}
