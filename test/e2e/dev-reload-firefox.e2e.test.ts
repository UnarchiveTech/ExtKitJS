/**
 * Real-Firefox check for `extkit dev`. Opt-in (`bun run test:e2e:firefox`).
 *
 * Lets dev launch Firefox (headless, a copy extkit downloads and verifies) and drives it over WebDriver BiDi. It checks what
 * was broken in Firefox 162:
 * - the extension's background page must connect to the dev server (Firefox's default Manifest V3 policy has
 *   upgrade-insecure-requests, which turned the dev server's ws:// into wss:// and failed the handshake, so nothing
 *   ever reloaded);
 * - a live content script update must reach the open tab, and a refresh must keep it (Firefox keeps its own copy of a
 *   manifest content script until the extension reloads);
 * - saving the config must reload the extension and leave it working;
 * - extkit must leave Firefox's single BiDi session free (it kept it, so nothing else could attach).
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installBrowser } from "../../src/browsers/install";
import { startDevServer, type DevServerHandle } from "../../src/dev";
import { WebDriverBiDiClient } from "../../src/browsers/bidi";

const enabled = process.env.EXTKIT_E2E === "1";
const run = enabled ? test : test.skip;

let root = "";
let exe = "";
let page: ReturnType<typeof Bun.serve> | undefined;
let dev: DevServerHandle | undefined;
let bidi: WebDriverBiDiClient | undefined;

const RUNTIME = join(import.meta.dir, "..", "..", "src", "runtime", "runtime");

const contentSource = (text: string) => `import { defineContentScript } from ${JSON.stringify(RUNTIME)};

export default defineContentScript({
  matches: ["http://localhost/*"],
  runAt: "document_idle",
  main() {
    document.documentElement.setAttribute("data-extkit-probe", ${JSON.stringify(text)});
  },
});
`;

const configSource = (description: string) =>
  JSON.stringify({
    browser: "firefox",
    manifestVersion: 3,
    manifest: { name: "Firefox reload probe", version: "0.1.0", description },
  });

beforeAll(async () => {
  if (!enabled) return;
  exe = (await installBrowser("firefox")).executable;
  process.env.MOZ_HEADLESS = "1"; // no display on a CI runner
  process.env.EXTKIT_DEBUG = "1"; // keeps Firefox's own output in .extkit/browser.log
  // CI runners forbid the unprivileged user namespaces Firefox's sandbox needs, and Firefox then fails to start.
  process.env.MOZ_DISABLE_CONTENT_SANDBOX = "1";
  process.env.MOZ_DISABLE_GMP_SANDBOX = "1";
  process.env.MOZ_DISABLE_RDD_SANDBOX = "1";
  process.env.MOZ_DISABLE_SOCKET_PROCESS_SANDBOX = "1";
  root = await mkdtemp(join(tmpdir(), "extkit-e2e-firefox-"));
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "firefox-e2e", version: "1.0.0", private: true }));
  await Bun.write(join(root, "extkit.config.jsonc"), configSource("first"));
  await Bun.write(join(root, "entrypoints", "background.ts"), `export default { main() { console.log("bg"); } };\n`);
  await Bun.write(join(root, "entrypoints", "probe.content.ts"), contentSource("ONE"));
  page = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("<!doctype html><title>t</title><p>page</p>", { headers: { "content-type": "text/html" } }) });
}, 300_000);

afterAll(async () => {
  bidi?.close();
  dev?.stop();
  page?.stop(true);
  delete process.env.MOZ_HEADLESS;
  delete process.env.EXTKIT_DEBUG;
  if (root) await rm(root, { recursive: true, force: true }).catch(() => {});
});

/** The port Firefox's BiDi server listens on, which it writes into the profile when it starts. */
async function bidiPort(): Promise<number> {
  const file = join(root, ".extkit", "profile-firefox", "WebDriverBiDiServer.json");
  for (let i = 0; i < 150; i++) {
    const info = await Bun.file(file).json().catch(() => undefined) as { ws_port?: number } | undefined;
    if (info?.ws_port) return info.ws_port;
    await Bun.sleep(200);
  }
  // extkit starts Firefox with its output discarded, so say why it may not have come up.
  const probe = Bun.spawnSync([exe, "--headless", "--version"], { stdout: "pipe", stderr: "pipe", env: process.env });
  await mkdir(join(root, "diag-profile"), { recursive: true });
  const trial = Bun.spawn([exe, "-profile", join(root, "diag-profile"), "-no-remote", "-new-instance", "--remote-debugging-port", "9555", "about:blank"], {
    stdout: "pipe",
    stderr: "pipe",
    env: process.env,
  });
  await Bun.sleep(8000);
  const trialState = trial.exitCode === null ? "still running" : `exited ${trial.exitCode}`;
  trial.kill();
  const trialErr = (await new Response(trial.stderr).text()).slice(0, 800);
  // The same launch as extkit's (output discarded, start page about:debugging), to tell which part matters.
  await mkdir(join(root, "diag-profile2"), { recursive: true });
  const trial2 = Bun.spawn([exe, "-profile", join(root, "diag-profile2"), "-no-remote", "-new-instance", "--remote-debugging-port", "9556", "about:debugging#/runtime/this-firefox"], {
    stdout: "ignore",
    stderr: "ignore",
    env: process.env,
  });
  await Bun.sleep(8000);
  const trial2State = trial2.exitCode === null ? "still running" : `exited ${trial2.exitCode}`;
  const trial2Files = (await readdir(join(root, "diag-profile2")).catch(() => ["missing"])).length;
  trial2.kill();
  let devAlive = "n/a";
  try {
    if (dev?.browserPid) { process.kill(dev.browserPid, 0); devAlive = "alive"; }
  } catch {
    devAlive = "gone";
  }
  const ps = process.platform === "win32" ? "" : Bun.spawnSync(["sh", "-c", "ps aux | grep -i [f]irefox | cut -c1-200 | head -5"]).stdout.toString();
  throw new Error(
    `Firefox never wrote its BiDi port. ${exe} --version -> exit ${probe.exitCode}: ${probe.stdout.toString().trim()} ${probe.stderr.toString().trim().slice(0, 600)}\nrunning: ${ps}\ndev browser pid: ${dev?.browserPid ?? "none (extkit did not start a browser)"}; profile: ${(await readdir(join(root, ".extkit", "profile-firefox")).catch(() => ["missing"])).slice(0, 25).join(" ")}\ndev browser process: ${devAlive}; its output: ${(await Bun.file(join(root, ".extkit", "browser.log")).text().catch(() => "(none)")).slice(0, 1200)}\nextkit-style launch (output ignored, about:debugging): ${trial2State}, ${trial2Files} profile files\ndirect launch: ${trialState}: ${trialErr}`,
  );
}

async function waitFor(read: () => Promise<string>, want: string, ms: number): Promise<string> {
  const end = Date.now() + ms;
  let last = "";
  while (Date.now() < end) {
    last = await read().catch(() => "");
    if (last === want) return last;
    await Bun.sleep(250);
  }
  return last;
}

async function waitForEvents(kind: string, count: number, ms: number): Promise<number> {
  const end = Date.now() + ms;
  let n = 0;
  while (Date.now() < end) {
    n = dev!.getTimeline().filter((e) => e.kind === kind).length;
    if (n >= count) return n;
    await Bun.sleep(250);
  }
  return n;
}

run(
  "firefox launched by dev: the background connects, live updates survive a refresh, and a config save leaves the extension working",
  async () => {
    dev = await startDevServer(root, { browser: "firefox", open: true, geckoBinary: exe });
    const port = await bidiPort();

    // Firefox allows one BiDi session. extkit's own install must have ended its session, or this fails.
    bidi = await WebDriverBiDiClient.connect(`ws://127.0.0.1:${port}/session`, 10_000);
    await bidi.newSession();
    const { context } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
    await bidi.browsingContextNavigate(context, `http://localhost:${page!.port}/`, "complete");
    const probe = async (): Promise<string> => {
      const res = (await bidi!.scriptEvaluate({ context }, `document.documentElement.getAttribute("data-extkit-probe") ?? ""`, false)) as {
        result?: { value?: string };
      };
      return res.result?.value ?? "";
    };
    const reload = async () => {
      await bidi!.send("browsingContext.reload", { context, wait: "complete" });
      await Bun.sleep(1000);
    };

    try {
      expect(await waitFor(probe, "ONE", 20_000)).toBe("ONE");
      // This is the one Firefox broke: the background page's socket to the dev server.
      expect(await waitForEvents("sw-startup", 1, 20_000), "the background page never connected to the dev server").toBeGreaterThanOrEqual(1);

      await Bun.write(join(root, "entrypoints", "probe.content.ts"), contentSource("TWO"));
      expect(await waitFor(probe, "TWO", 20_000)).toBe("TWO");
      await Bun.sleep(4000); // the extension reloads shortly after the injection, so the next page load is current too
      await reload();
      expect(await waitFor(probe, "TWO", 20_000)).toBe("TWO");

      const started = dev.getTimeline().filter((e) => e.kind === "sw-startup").length;
      await Bun.write(join(root, "extkit.config.jsonc"), configSource("second"));
      expect(await waitForEvents("sw-startup", started + 1, 30_000), "the extension did not come back after a config save").toBeGreaterThan(started);
      await reload();
      expect(await waitFor(probe, "TWO", 20_000)).toBe("TWO");

      await Bun.write(join(root, "entrypoints", "probe.content.ts"), contentSource("THREE"));
      expect(await waitFor(probe, "THREE", 20_000)).toBe("THREE");
    } catch (err) {
      console.error("dev timeline at failure:", dev.getTimeline().map((e) => e.kind + (e.error ? `(${e.error})` : "")).join(","));
      throw err;
    } finally {
      await bidi.send("browsingContext.close", { context }).catch(() => {});
    }
  },
  240_000,
);
