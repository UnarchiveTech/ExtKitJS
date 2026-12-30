import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { startDevServer } from "../src";
import { planDevReload, type DevReloadInput } from "../src/dev/plan";

const plan = (over: Partial<DevReloadInput>) =>
  planDevReload({ changed: ["src/x.ts"], ranPasses: [], affectedPasses: [], manifestChanged: false, ...over });

describe("planDevReload", () => {
  test("a changed manifest reloads the extension whatever else happened", () => {
    expect(plan({ manifestChanged: true, ranPasses: ["html"], affectedPasses: ["html"] })).toMatchObject({ kind: "extension-reload", target: "manifest" });
  });

  test("a rebuilt background reloads the extension", () => {
    expect(plan({ ranPasses: ["background", "html"], affectedPasses: ["background", "html"] })).toMatchObject({ kind: "extension-reload", target: "background" });
  });

  test("only pages rebuilt: reload pages, leave the extension running", () => {
    const p = plan({ ranPasses: ["html"], affectedPasses: ["html"] });
    expect(p).toMatchObject({ kind: "html-reload", target: "pages" });
    expect(p.reason).toContain("untouched");
  });

  test("only content scripts rebuilt: refresh exactly those", () => {
    expect(plan({ ranPasses: ["content:a", "content:b"], affectedPasses: ["content:a", "content:b"] })).toMatchObject({
      kind: "content-script-reload",
      contentNames: ["a", "b"],
    });
  });

  test("a stylesheet of one page is swapped, not reloaded", () => {
    expect(plan({ changed: ["entrypoints/popup/style.css"], ranPasses: ["html"], affectedPasses: ["html"] })).toMatchObject({ kind: "css-swap", target: "popup" });
  });

  test("a pass that ran with no known reason means there was nothing to compare with: reload more, not less", () => {
    expect(plan({ ranPasses: ["html"], affectedPasses: [] })).toMatchObject({ kind: "extension-reload" });
  });

  test("pages and content scripts together, an unknown pass, or nothing rebuilt use the file-name rule", () => {
    const both = plan({ changed: ["src/x.ts"], ranPasses: ["html", "content:a"], affectedPasses: ["html", "content:a"] });
    expect(both.kind).toBe("extension-reload");
    expect(plan({ ranPasses: ["weird"], affectedPasses: ["weird"] }).kind).toBe("extension-reload");
    expect(plan({ changed: ["entrypoints/overlay.content.ts"] })).toMatchObject({ kind: "content-script-reload" });
  });

  test("the first build, and several changed files nothing rebuilt for, reload everything", () => {
    expect(plan({ changed: [] }).kind).toBe("extension-reload");
    expect(plan({ changed: ["a.ts", "b.ts"] })).toMatchObject({ kind: "extension-reload", target: "all" });
  });
});

describe("a running dev server", () => {
  const TMP = join(import.meta.dir, ".tmp-dev-plan");
  beforeAll(async () => {
    await rm(TMP, { recursive: true, force: true });
    await mkdir(join(TMP, "entrypoints", "popup"), { recursive: true });
    await mkdir(join(TMP, "src"), { recursive: true });
    await Bun.write(join(TMP, "package.json"), JSON.stringify({ name: "dp", version: "1.0.0" }));
    await Bun.write(join(TMP, "entrypoints", "background.ts"), `console.log("bg");\n`);
    await Bun.write(join(TMP, "entrypoints", "popup", "index.html"), `<!doctype html><html><body><script type="module" src="./main.ts"></script></body></html>`);
    await Bun.write(join(TMP, "entrypoints", "popup", "main.ts"), `import { label } from "../../src/popup-only";\ndocument.body.textContent = label;\n`);
    await Bun.write(join(TMP, "src", "popup-only.ts"), `export const label = "v1";\n`);
    await Bun.write(join(TMP, "src", "content-only.ts"), `export const tag = "v1";\n`);
    await Bun.write(join(TMP, "entrypoints", "page.content.ts"), `import { tag } from "../src/content-only";\nexport default { matches: ["https://example.com/*"], main() { console.log(tag); } };\n`);
  });
  afterAll(() => rm(TMP, { recursive: true, force: true }));

  /** Rebuilds with each change in turn, once a client is connected; resolves with the message each one sent. */
  async function messagesFor(changes: Array<{ file: string; text: string }>): Promise<string[]> {
    const dev = await startDevServer(TMP);
    try {
      return await new Promise<string[]>((resolve, reject) => {
        const got: string[] = [];
        const ws = new WebSocket(`ws://127.0.0.1:${dev.port}/__extkit_reload`);
        const timer = setTimeout(() => reject(new Error(`timed out; got ${JSON.stringify(got)}`)), 20_000);
        let i = 0;
        const next = async () => {
          const c = changes[i++]!;
          await Bun.write(join(TMP, c.file), c.text);
          void dev.rebuild(c.file);
        };
        ws.onopen = () => void next();
        ws.onmessage = (ev) => {
          got.push(String(ev.data));
          if (got.length === changes.length) { clearTimeout(timer); ws.close(); resolve(got); } else void next();
        };
        ws.onerror = (err) => { clearTimeout(timer); reject(err); };
      });
    } finally {
      dev.stop();
    }
  }

  test("after one warm-up save, a module only a page imports reloads the pages and not the extension", async () => {
    const [, second] = await messagesFor([
      { file: "src/popup-only.ts", text: `export const label = "v2";\n` },
      { file: "src/popup-only.ts", text: `export const label = "v3";\n` },
    ]);
    expect(JSON.parse(second!)).toEqual({ type: "reload", target: "pages" });
  });

  test("after one warm-up save, a module only a content script imports refreshes that script, not the extension", async () => {
    const [, second] = await messagesFor([
      { file: "src/content-only.ts", text: `export const tag = "v2";\n` },
      { file: "src/content-only.ts", text: `export const tag = "v3";\n` },
    ]);
    const msg = JSON.parse(second!);
    expect(msg.type).toBe("content-hmr");
    expect(msg.scripts.map((s: { file: string }) => s.file)).toEqual(["content-scripts/page.js"]);
  });
});
