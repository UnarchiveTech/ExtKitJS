// A stand-in for `safaridriver`, for the tests of `extkitjs/safari`: the few WebDriver calls the helper makes, and a log of them.
// FAKE_READY_AFTER: the page "is ready" (the extension works on it) from this many script calls on. FAKE_LOG: a file the calls are appended to.
import { appendFileSync } from "node:fs";

const port = Number(process.argv[process.argv.indexOf("-p") + 1]);
const readyAfter = Number(process.env.FAKE_READY_AFTER ?? 0);
const log = (line: string) => process.env.FAKE_LOG && appendFileSync(process.env.FAKE_LOG, line + "\n");
let scriptCalls = 0;
const windows = ["W1"];
let closed = 0;
/** The "Safari" of the session: a process that outlives the driver, as the real one does, whose id goes in the capabilities. */
const safari = process.env.FAKE_SAFARI_PID_FILE ? Bun.spawn(["sleep", "60"], { stdio: ["ignore", "ignore", "ignore"] }) : undefined;
if (safari && process.env.FAKE_SAFARI_PID_FILE) appendFileSync(process.env.FAKE_SAFARI_PID_FILE, String(safari.pid));

Bun.serve({
  hostname: "127.0.0.1",
  port,
  async fetch(req) {
    const url = new URL(req.url);
    const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    const reply = (value: unknown) => Response.json({ value });
    log(`${req.method} ${url.pathname} ${JSON.stringify(body)}`);
    if (url.pathname === "/status") return reply({ ready: true });
    if (req.method === "POST" && url.pathname === "/session") return reply({ sessionId: "S1", capabilities: safari ? { "safari:processID": safari.pid } : {} });
    if (url.pathname === "/session/S1/webextension") return reply({ extension: "com.apple.Safari.UnpackedExtensions.FAKE%20(UNSIGNED)" });
    if (url.pathname === "/session/S1/url" && req.method === "POST") return reply(null);
    if (url.pathname === "/session/S1/url") return reply("http://127.0.0.1/current");
    if (url.pathname === "/session/S1/title") return reply("A title");
    if (url.pathname === "/session/S1/screenshot") return reply("cG5n");
    if (url.pathname === "/session/S1/execute/sync") return reply(++scriptCalls > readyAfter);
    if (url.pathname === "/session/S1/execute/async") {
      // Runs the script as the browser would, with the arguments and then the callback: enough for expressions, not for a page (there is none).
      const { script, args } = body as { script: string; args: unknown[] };
      const value = await new Promise((resolve) => new Function(script)(...args, resolve));
      return reply(value);
    }
    if (url.pathname === "/session/S1/actions") return reply(null);
    // Windows: the first is W1, every new tab is the next one, and closing one removes it.
    if (url.pathname === "/session/S1/window/handles") return reply(windows);
    if (url.pathname === "/session/S1/window/new") { const handle = "W" + (windows.length + 1 + closed); windows.push(handle); return reply({ handle, type: "tab" }); }
    if (url.pathname === "/session/S1/window" && req.method === "POST") return reply(null);
    if (url.pathname === "/session/S1/window" && req.method === "DELETE") { windows.pop(); closed++; return reply(windows); }
    if (url.pathname === "/session/S1/window") return reply("W1");
    if (req.method === "DELETE") return reply(null);
    return new Response(JSON.stringify({ value: { error: "unknown command", message: url.pathname } }), { status: 404 });
  },
});
