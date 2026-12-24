import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { publishExtension } from "../src/publish";

const TMP = join(import.meta.dir, ".tmp-publish");
const ARCHIVE = join(TMP, "ext.zip");
const SECRET = "super-secret-value-123";
const realFetch = globalThis.fetch;

type Call = { url: string; init?: RequestInit | undefined };
let calls: Call[] = [];

function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  calls = [];
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.url;
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
}

beforeEach(async () => {
  await rm(TMP, { recursive: true, force: true });
  await mkdir(TMP, { recursive: true });
  await Bun.write(ARCHIVE, "PK-fake-archive");
  calls = [];
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  await rm(TMP, { recursive: true, force: true });
});

const chromeCreds = {
  extensionId: "abcdefghijklmnopabcdefghijklmnop",
  clientId: "cid",
  clientSecret: SECRET,
  refreshToken: "rt",
};

test("publish: missing archive fails before any network call", async () => {
  mockFetch(() => new Response("{}"));
  await expect(
    publishExtension({ target: "chrome", archivePath: join(TMP, "nope.zip"), chrome: chromeCreds } as any),
  ).rejects.toThrow(/Archive not found/);
  expect(calls.length).toBe(0);
});

test("publish: chrome without credentials is rejected", async () => {
  mockFetch(() => new Response("{}"));
  await expect(
    publishExtension({ target: "chrome", archivePath: ARCHIVE } as any),
  ).rejects.toThrow(/Missing Chrome Web Store credentials/);
  expect(calls.length).toBe(0);
});

test("publish: chrome dry-run validates and never touches the network", async () => {
  mockFetch(() => new Response("{}"));
  const res = await publishExtension({
    target: "chrome",
    archivePath: ARCHIVE,
    dryRun: true,
    chrome: chromeCreds,
  } as any);
  expect(res.dryRun).toBe(true);
  expect(res.status).toBe("validated");
  expect(calls.length).toBe(0);
});

test("publish: chrome happy path exchanges token, uploads, publishes", async () => {
  mockFetch((url) => {
    if (url.includes("oauth2.googleapis.com")) return Response.json({ access_token: "at-1" });
    if (url.includes("/upload/chromewebstore")) return Response.json({ uploadState: "SUCCESS" });
    if (url.includes("/publish")) return Response.json({ status: ["OK"] });
    return new Response("unexpected", { status: 500 });
  });
  const res = await publishExtension({ target: "chrome", archivePath: ARCHIVE, chrome: chromeCreds } as any);
  expect(res.status).toBe("published");
  expect(calls.map((c) => new URL(c.url).hostname)).toEqual([
    "oauth2.googleapis.com",
    "www.googleapis.com",
    "www.googleapis.com",
  ]);
  const upload = calls[1]!;
  expect((upload.init?.headers as Record<string, string>).Authorization).toBe("Bearer at-1");
  expect(calls[2]!.url).toContain("publishTarget=default");
});

test("publish: chrome unlisted channel publishes to trustedTesters", async () => {
  mockFetch((url) => {
    if (url.includes("oauth2")) return Response.json({ access_token: "at" });
    if (url.includes("/upload/")) return Response.json({ uploadState: "SUCCESS" });
    return Response.json({ status: ["OK"] });
  });
  await publishExtension({ target: "chrome", archivePath: ARCHIVE, channel: "unlisted", chrome: chromeCreds } as any);
  expect(calls[2]!.url).toContain("publishTarget=trustedTesters");
});

test("publish: chrome pending review maps to in_review", async () => {
  mockFetch((url) => {
    if (url.includes("oauth2")) return Response.json({ access_token: "at" });
    if (url.includes("/upload/")) return Response.json({ uploadState: "SUCCESS" });
    return Response.json({ status: ["ITEM_PENDING_REVIEW"] });
  });
  const res = await publishExtension({ target: "chrome", archivePath: ARCHIVE, chrome: chromeCreds } as any);
  expect(res.status).toBe("in_review");
});

test("publish: chrome upload FAILURE surfaces the store's error detail", async () => {
  mockFetch((url) => {
    if (url.includes("oauth2")) return Response.json({ access_token: "at" });
    return Response.json({ uploadState: "FAILURE", itemError: [{ error_detail: "Bad manifest" }] });
  });
  await expect(
    publishExtension({ target: "chrome", archivePath: ARCHIVE, chrome: chromeCreds } as any),
  ).rejects.toThrow(/Bad manifest/);
});

test("publish: chrome token failure stops before upload and never leaks secrets", async () => {
  mockFetch(() => new Response("denied", { status: 401 }));
  let message = "";
  try {
    await publishExtension({ target: "chrome", archivePath: ARCHIVE, chrome: chromeCreds } as any);
  } catch (err) {
    message = err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : String(err);
  }
  expect(message).toMatch(/token exchange failed \(401\)/);
  expect(message).not.toContain(SECRET);
  expect(message).not.toContain(chromeCreds.refreshToken === "rt" ? "refresh_token=rt" : "");
  expect(calls.length).toBe(1);
});

test("publish: firefox without credentials is rejected without network", async () => {
  mockFetch(() => new Response("{}"));
  await expect(
    publishExtension({ target: "firefox", archivePath: ARCHIVE } as any),
  ).rejects.toThrow(/AMO|Firefox|credentials/i);
  expect(calls.length).toBe(0);
});

test("publish: edge without credentials is rejected without network", async () => {
  mockFetch(() => new Response("{}"));
  await expect(
    publishExtension({ target: "edge", archivePath: ARCHIVE } as any),
  ).rejects.toThrow(/Edge|credentials/i);
  expect(calls.length).toBe(0);
});
