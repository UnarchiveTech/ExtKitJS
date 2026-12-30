// `extkit init --ci` writes the store publish workflow; `i18n.setLocale` switches the language of a running extension.
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { flattenChromeMessages, i18n } from "../src/runtime/i18n";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});
const cli = join(import.meta.dir, "..", "src", "cli.ts");

test("init --ci writes the publish workflow into the new project; without it there is none", async () => {
  const base = await mkdtemp(join(tmpdir(), "extkit-initci-"));
  dirs.push(base);
  const withCi = Bun.spawnSync([process.execPath, cli, "init", join(base, "a"), "--ci", "--json"]);
  expect(withCi.exitCode).toBe(0);
  const out = JSON.parse(withCi.stdout.toString());
  expect(String(out.workflow).replaceAll("\\", "/")).toEndWith("a/.github/workflows/store-publish.yml");
  const yaml = await Bun.file(join(base, "a", ".github", "workflows", "store-publish.yml")).text();
  expect(yaml).toContain("extkit");
  expect(yaml).toMatch(/uses: actions\/checkout@[0-9a-f]{40}/);
  const without = Bun.spawnSync([process.execPath, cli, "init", join(base, "b"), "--json"]);
  expect(without.exitCode).toBe(0);
  expect(existsSync(join(base, "b", ".github", "workflows", "store-publish.yml"))).toBe(false);
});

const g = globalThis as any;
let saved: { browser: unknown; chrome: unknown; fetch: unknown };
beforeEach(() => {
  saved = { browser: g.browser, chrome: g.chrome, fetch: g.fetch };
});
afterEach(async () => {
  g.browser = saved.browser;
  g.chrome = saved.chrome;
  g.fetch = saved.fetch;
  await i18n.setLocale(undefined);
});

test("a _locales file becomes plain strings, with its placeholders filled in", () => {
  expect(
    flattenChromeMessages({
      hello: { message: "Hallo $NAME$!", placeholders: { name: { content: "$1" } } },
      plain: { message: "Ja" },
      broken: {},
    }),
  ).toEqual({ hello: "Hallo $1!", plain: "Ja" });
});

test("setLocale switches to a registered language, tells listeners, and undefined goes back to the browser's", async () => {
  g.chrome = { i18n: { getMessage: (k: string) => (k === "hi" ? "Hello (browser)" : ""), getUILanguage: () => "en" } };
  i18n.registerMessages("de", { hi: "Hallo" });
  const seen: Array<string | undefined> = [];
  const stop = i18n.onLocaleChange((l) => seen.push(l));
  expect(i18n.t("hi")).toBe("Hello (browser)");
  expect(await i18n.setLocale("de")).toBe("de");
  expect(i18n.t("hi")).toBe("Hallo");
  expect(i18n.getUILanguage()).toBe("de");
  expect(await i18n.setLocale(undefined)).toBe("en");
  expect(i18n.t("hi")).toBe("Hello (browser)");
  stop();
  await i18n.setLocale("de");
  expect(seen).toEqual(["de", undefined]);
});

test("a language that is not registered is read from the extension's own _locales folder, region first, then the language", async () => {
  const asked: string[] = [];
  g.chrome = { runtime: { getURL: (p: string) => `chrome-extension://x/${p}` }, i18n: { getMessage: () => "", getUILanguage: () => "en" } };
  g.fetch = async (url: string) => {
    asked.push(url);
    if (url.endsWith("/_locales/qq/messages.json")) return new Response(JSON.stringify({ bye: { message: "Tchau" } }));
    return new Response("nope", { status: 404 });
  };
  // A locale no other test file registers: the i18n registry is shared by every test file in the run, and one that already had "pt-BR" is not fetched.
  await i18n.setLocale("qq-ZZ");
  expect(asked).toEqual(["chrome-extension://x/_locales/qq_ZZ/messages.json", "chrome-extension://x/_locales/qq/messages.json"]);
  expect(i18n.t("bye")).toBe("Tchau");
});

test("a key the chosen language lacks still comes from the browser's messages", async () => {
  g.chrome = { i18n: { getMessage: (k: string) => (k === "only_browser" ? "From the browser" : ""), getUILanguage: () => "en" } };
  i18n.registerMessages("fr", { other: "Autre" });
  await i18n.setLocale("fr");
  expect(i18n.t("other")).toBe("Autre");
  expect(i18n.t("only_browser")).toBe("From the browser");
});
