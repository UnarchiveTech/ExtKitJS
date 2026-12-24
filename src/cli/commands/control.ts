// `extkit reload|navigate|eval|open|act|logs|storage`: split out of cli.ts.
import { sendControlCommand, sendControlCommandToAll, type ControlAction } from "../../dev/control-bridge";
import type { CliContext } from "./context";

export async function runControl(ctx: CliContext): Promise<void> {
  const { targetDir, positionals, json, logLevelFilter, logFormatFlag, logLimit, command, browsersList, all } = ctx;
  const action = command as ControlAction;
  const payload: Record<string, unknown> = {};
  if (action === "navigate" || action === "open") payload.url = positionals[0] ?? "";
  else if (action === "eval") payload.expression = positionals.join(" ");
  else if (action === "logs") {
    if (logLevelFilter) payload.level = logLevelFilter;
    if (logLimit) payload.limit = logLimit;
  } else if (action === "storage") {
    payload.op = positionals[0] ?? "get";
    payload.key = positionals[1];
    payload.value = positionals[2];
  }
  // No -b: the browser that started last (what a one-browser `extkit dev` is). -b a,b: each of them. --all: every running one.
  let res: { ok: boolean; action: ControlAction; result?: unknown; error?: string };
  if (all) {
    res = await sendControlCommandToAll(targetDir, action, payload);
  } else if (browsersList.length > 1) {
    const each = await Promise.all(
      browsersList.map(async (b) => [b, await sendControlCommand(targetDir, action, payload, { browser: b }).catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) }))] as const),
    );
    const failed = each.filter(([, r]) => !r.ok).map(([b]) => b);
    res = {
      ok: failed.length === 0,
      action,
      result: { browsers: Object.fromEntries(each) },
      ...(failed.length > 0 ? { error: `Failed for: ${failed.join(", ")}` } : {}),
    };
  } else {
    res = await sendControlCommand(targetDir, action, payload, { browser: browsersList[0] });
  }
  if (action === "logs" && (logFormatFlag === "ndjson")) {
    for (const entry of ((res.result as { entries?: unknown[] } | undefined)?.entries ?? [])) {
      console.log(JSON.stringify(entry));
    }
  } else if (json || logFormatFlag === "json") {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(JSON.stringify(res));
  }
  if (!res.ok) process.exit(1);
  return;
}
