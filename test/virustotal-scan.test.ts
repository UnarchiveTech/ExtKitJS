import { expect, test } from "bun:test";
import { formatVerdict, scanWithVirusTotal, sha256Of } from "../scripts/virustotal-scan";

const bytes = new TextEncoder().encode("a release file");
const sha = sha256Of(bytes);
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

test("a file VirusTotal already knows is looked up by hash and not uploaded", async () => {
  const calls: string[] = [];
  const v = await scanWithVirusTotal("a.tgz", bytes, {
    apiKey: "k",
    fetch: async (url, init) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      expect((init?.headers as Record<string, string>)["x-apikey"]).toBe("k");
      return json(200, { data: { attributes: { last_analysis_stats: { malicious: 0, harmless: 3, undetected: 60 } } } });
    },
  });
  expect(calls).toEqual([`GET https://www.virustotal.com/api/v3/files/${sha}`]);
  expect(v).toMatchObject({ uploaded: false, stats: { malicious: 0, harmless: 3, undetected: 60 }, link: `https://www.virustotal.com/gui/file/${sha}` });
});

test("an unknown file is uploaded and its analysis waited for", async () => {
  const calls: string[] = [];
  let polls = 0;
  const v = await scanWithVirusTotal("a.tgz", bytes, {
    apiKey: "k",
    sleep: async () => {},
    fetch: async (url, init) => {
      calls.push(`${init?.method ?? "GET"} ${url.replace("https://www.virustotal.com/api/v3", "")}`);
      if (url.endsWith(`/files/${sha}`)) return json(404, {});
      if (url.endsWith("/files")) {
        expect(init?.body).toBeInstanceOf(FormData);
        return json(200, { data: { id: "an-1" } });
      }
      polls++;
      return json(200, { data: { attributes: polls < 2 ? { status: "queued" } : { status: "completed", stats: { malicious: 2 } } } });
    },
  });
  expect(calls).toEqual([`GET /files/${sha}`, "POST /files", "GET /analyses/an-1", "GET /analyses/an-1"]);
  expect(v).toMatchObject({ uploaded: true, stats: { malicious: 2 } });
  expect(formatVerdict("a.tgz", v)).toContain("malicious   2");
});

test("a failing lookup, upload or analysis is an error, and a slow analysis times out", async () => {
  const run = (f: (url: string, init?: RequestInit) => Promise<Response>, extra = {}) =>
    scanWithVirusTotal("a.tgz", bytes, { apiKey: "k", sleep: async () => {}, fetch: f, ...extra });
  await expect(run(async () => json(401, {}))).rejects.toThrow(/lookup failed: HTTP 401/);
  await expect(run(async (u) => (u.endsWith(sha) ? json(404, {}) : json(500, {})))).rejects.toThrow(/upload failed: HTTP 500/);
  await expect(run(async (u) => (u.endsWith(sha) ? json(404, {}) : u.endsWith("/files") ? json(200, { data: {} }) : json(200, {})))).rejects.toThrow(/no analysis id/);
  await expect(run(async (u) => (u.endsWith(sha) ? json(404, {}) : u.endsWith("/files") ? json(200, { data: { id: "x" } }) : json(503, {})))).rejects.toThrow(/analysis check failed: HTTP 503/);
  await expect(
    run(async (u) => (u.endsWith(sha) ? json(404, {}) : u.endsWith("/files") ? json(200, { data: { id: "x" } }) : json(200, { data: { attributes: { status: "queued" } } })), { timeoutMs: 0 }),
  ).rejects.toThrow(/in time/);
});

test("the script says it did not scan when there is no key", async () => {
  const p = Bun.spawn(["bun", "scripts/virustotal-scan.ts", "package.json"], { env: { ...process.env, VT_API_KEY: "" }, stdout: "pipe", stderr: "pipe" });
  expect(await new Response(p.stdout).text()).toContain("was not scanned");
  expect(await p.exited).toBe(0);
});
