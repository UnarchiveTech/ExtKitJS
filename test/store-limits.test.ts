// The text limits of each store (STORE_LIMITS in src/publish/listing.ts) and how the audit applies them. Each number is sourced in that file.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditExtension, buildExtension, initProject } from "../src";
import { STORE_LIMITS, utf8Bytes } from "../src/publish/listing";

setDefaultTimeout(60_000);

const roots: string[] = [];
afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

async function project(manifest: Record<string, unknown>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "extkit-limits-"));
  roots.push(root);
  const dir = join(root, "app");
  await initProject(dir, "vanilla-ts");
  await Bun.write(join(dir, "extkit.config.ts"), `export default { manifest: ${JSON.stringify({ version: "1.0.0", ...manifest })} };\n`);
  return dir;
}

/** The audit checks the built manifest, so the project is built for the browser first. */
const codes = async (dir: string, browser: "chrome" | "edge" | "opera" | "firefox" | "safari") => {
  await buildExtension(dir, { browser });
  return (await auditExtension(dir, { browser })).findings.map((f) => f.code);
};

test("the limits are the ones the stores publish", () => {
  expect(STORE_LIMITS.chrome).toMatchObject({ nameMax: 75, descriptionMax: 132 });
  expect(STORE_LIMITS.opera).toMatchObject({ nameMax: 75, descriptionMax: 132 }); // Opera states none: Chrome's
  expect(STORE_LIMITS.edge).toMatchObject({ nameMax: 45, descriptionMax: 132 });
  expect(STORE_LIMITS.firefox).toMatchObject({ nameMax: 45, descriptionMax: 250 });
  expect(STORE_LIMITS["firefox-android"]).toEqual(STORE_LIMITS.firefox);
  expect(STORE_LIMITS.safari).toMatchObject({ nameMax: 30, descriptionMax: 4000, subtitleMax: 30, keywordsMax: 100, promoTextMax: 170 });
});

test("Safari keywords are counted in bytes: accented and non-Latin letters take more than one", () => {
  expect(utf8Bytes("abc")).toBe(3);
  expect(utf8Bytes("é")).toBe(2);
  expect(utf8Bytes("日本")).toBe(6);
  // 60 characters, 120 bytes: under the limit as characters, over it as bytes
  expect(utf8Bytes("é".repeat(60))).toBeGreaterThan(STORE_LIMITS.safari.keywordsMax!);
});

test("a 60-character name passes Chrome and Opera, and is too long for Edge and Firefox", async () => {
  const dir = await project({ name: "N".repeat(60), description: "A short description." });
  expect(await codes(dir, "chrome")).not.toContain("CWS_NAME_TOO_LONG");
  expect(await codes(dir, "opera")).not.toContain("CWS_NAME_TOO_LONG");
  expect(await codes(dir, "edge")).toContain("CWS_NAME_TOO_LONG");
  expect(await codes(dir, "firefox")).toContain("CWS_NAME_TOO_LONG");
});

test("a name of 76 characters is too long for Chrome; a 45-character one passes everywhere but Safari", async () => {
  const long = await project({ name: "N".repeat(76), description: "A short description." });
  expect(await codes(long, "chrome")).toContain("CWS_NAME_TOO_LONG");
  const fitting = await project({ name: "N".repeat(45), description: "A short description." });
  for (const browser of ["chrome", "edge", "opera", "firefox"] as const) expect(await codes(fitting, browser)).not.toContain("CWS_NAME_TOO_LONG");
  expect(await codes(fitting, "safari")).toContain("CWS_NAME_TOO_LONG");
});

test("a 200-character description is too long for Chrome, Edge and Opera, fits Firefox, and fits Safari (App Store allows 4000)", async () => {
  const dir = await project({ name: "Probe", description: "d".repeat(200) });
  for (const browser of ["chrome", "edge", "opera"] as const) expect(await codes(dir, browser)).toContain("CWS_DESCRIPTION_TOO_LONG");
  expect(await codes(dir, "firefox")).not.toContain("CWS_DESCRIPTION_TOO_LONG");
  expect(await codes(dir, "safari")).not.toContain("CWS_DESCRIPTION_TOO_LONG");
  const firefoxLong = await project({ name: "Probe", description: "d".repeat(251) });
  expect(await codes(firefoxLong, "firefox")).toContain("CWS_DESCRIPTION_TOO_LONG");
});
