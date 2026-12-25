import { afterAll, expect, test } from "bun:test";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchExtensionBrowser } from "../src/browsers/browser";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

/** A "browser" that only records how it was started, so no real browser is needed. */
async function recorder(): Promise<{ dir: string; exe: string; log: string }> {
  const dir = await mkdtemp(join(tmpdir(), "extkit-headless-"));
  dirs.push(dir);
  const log = join(dir, "started.txt");
  const exe = join(dir, "fake-browser");
  await Bun.write(exe, `#!/bin/sh\necho "args: $@" > "${log}"\necho "moz: $MOZ_HEADLESS" >> "${log}"\necho "sysaccess: $MOZ_REMOTE_ALLOW_SYSTEM_ACCESS" >> "${log}"\nexit 0\n`);
  await chmod(exe, 0o755);
  return { dir, exe, log };
}

const started = async (log: string) => {
  for (let i = 0; i < 50 && !(await Bun.file(log).exists()); i++) await Bun.sleep(20);
  return Bun.file(log).text();
};

test.skipIf(process.platform === "win32")("headless adds --headless=new for Chromium and MOZ_HEADLESS for Firefox, and nothing otherwise", async () => {
  for (const [browser, headless] of [["chrome", true], ["chrome", false], ["firefox", true], ["firefox", false]] as const) {
    const { dir, exe, log } = await recorder();
    await launchExtensionBrowser(dir, dir, browser, undefined, { binary: exe, headless }).catch(() => undefined);
    const text = await started(log);
    if (browser === "chrome") expect(text.includes("--headless=new"), `${browser} headless=${headless}`).toBe(headless);
    else expect(text.includes("moz: 1"), `${browser} headless=${headless}`).toBe(headless);
  }
}, 60000);

test.skipIf(process.platform === "win32")("Firefox is started with system access, which opens extension pages; other browsers are not", async () => {
  for (const browser of ["firefox", "chrome"] as const) {
    const { dir, exe, log } = await recorder();
    await launchExtensionBrowser(dir, dir, browser, undefined, { binary: exe }).catch(() => undefined);
    const text = await started(log);
    expect(text.includes("sysaccess: 1"), browser).toBe(browser === "firefox");
  }
}, 60000);

// A fake DevTools endpoint, so the test needs no real browser: it answers /json/version and Extensions.loadUnpacked.
function fakeDevTools() {
  const received: string[] = [];
  const server: ReturnType<typeof Bun.serve> = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req, srv): Response | undefined {
      if (new URL(req.url).pathname === "/json/version") return Response.json({ webSocketDebuggerUrl: `ws://127.0.0.1:${srv.port}/devtools/browser/x` });
      if (srv.upgrade(req, { data: {} })) return;
      return new Response("no", { status: 404 });
    },
    websocket: {
      data: {} as Record<string, never>,
      message(ws, msg) {
        const m = JSON.parse(String(msg)) as { id: number; method: string };
        received.push(m.method);
        ws.send(JSON.stringify({ id: m.id, result: { id: "ext-id" } }));
      },
    },
  });
  return { server, received };
}

test.skipIf(process.platform === "win32")("Chrome, Edge and Opera are all given the extension over DevTools; Firefox is not", async () => {
  for (const browser of ["chrome", "edge", "opera"] as const) {
    const { server, received } = fakeDevTools();
    try {
      const dir = await mkdtemp(join(tmpdir(), "extkit-cdp-"));
      dirs.push(dir);
      const exe = join(dir, "fake-browser");
      // Writes the port file the way a Chromium browser does, into its --user-data-dir, and stays alive.
      await Bun.write(exe, `#!/bin/sh\nfor a in "$@"; do case "$a" in --user-data-dir=*) d="\${a#--user-data-dir=}";; esac; done\nmkdir -p "$d"\nprintf '%s\\n/devtools/browser/x\\n' ${server.port} > "$d/DevToolsActivePort"\nsleep 5\n`);
      await chmod(exe, 0o755);
      const launched = await launchExtensionBrowser(dir, dir, browser, undefined, { binary: exe });
      launched?.kill();
      expect(launched?.extensionId, browser).toBe("ext-id");
      expect(received, browser).toContain("Extensions.loadUnpacked");
    } finally {
      server.stop(true);
    }
  }
}, 60000);

test.skipIf(process.platform === "win32")("Ladybird is started with its own profile and the extension folder on the command line", async () => {
  const { dir, exe, log } = await recorder();
  const before = process.env.EXTKIT_LADYBIRD_BINARY;
  process.env.EXTKIT_LADYBIRD_BINARY = exe;
  try {
    const out = join(dir, "out");
    const launched = await launchExtensionBrowser(dir, out, "ladybird", undefined, { webExt: { startUrls: ["https://example.com/"] } });
    expect(launched?.debugPort).toBeUndefined();
    const text = await started(log);
    expect(text).toContain(`--profile-path ${join(dir, ".extkit", "profile-ladybird")}`);
    expect(text).toContain(`--load-extension ${out}`);
    expect(text).toContain("--new-window https://example.com/");
    expect(text.includes("--remote-debugging-port")).toBe(false);
  } finally {
    if (before === undefined) delete process.env.EXTKIT_LADYBIRD_BINARY;
    else process.env.EXTKIT_LADYBIRD_BINARY = before;
  }
}, 60000);

test.skipIf(process.platform === "win32")("a browser that quits at once is reported straight away, not after waiting for a DevTools port", async () => {
  for (const browser of ["chrome", "firefox"] as const) {
    const { dir, exe } = await recorder();
    const t0 = Date.now();
    const warnings: string[] = [];
    const realWarn = console.warn;
    console.warn = (...a: unknown[]) => void warnings.push(a.join(" "));
    try {
      await launchExtensionBrowser(dir, dir, browser, undefined, { binary: exe });
    } finally {
      console.warn = realWarn;
    }
    // It used to take 10 s for Chromium, which polled a port the browser never opened.
    expect(Date.now() - t0, browser).toBeLessThan(3000);
    expect(warnings.join("\n"), browser).toContain("quit as soon as it started");
  }
}, 20000);
