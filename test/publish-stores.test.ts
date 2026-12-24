/**
 * Firefox AMO, Edge Add-ons, store-manifest and workflow-generator paths of src/publish/index.ts.
 * Network is mocked; no credential ever appears in a result or error.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import pkg from "../package.json";
import {
  ACTION_PINS,
  GENERATED_WORKFLOW_BUN_VERSION,
  fetchStoreManifest,
  generateStorePublishWorkflow,
  getLastPublishedManifestPath,
  publishExtension,
  saveLastPublishedManifest,
} from "../src/publish";

const TMP = join(import.meta.dir, ".tmp-publish-stores");
const ARCHIVE = join(TMP, "ext.zip");
const realFetch = globalThis.fetch;
const realSleep = Bun.sleep;

const SECRET = "amo-secret-should-never-leak";
const API_KEY = "edge-api-key-should-never-leak";
const firefox = { addonId: "my-addon@example.com", jwtIssuer: "user:123:45", jwtSecret: SECRET };
const edge = { productId: "prod-1", clientId: "edge-client", apiKey: API_KEY };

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

const header = (call: Call, name: string) => new Headers(call.init?.headers).get(name);

function decodeJwt(authorization: string) {
  const [scheme, token] = authorization.split(" ");
  const [h, p, sig] = token!.split(".");
  return {
    scheme,
    header: JSON.parse(Buffer.from(h!, "base64url").toString()),
    payload: JSON.parse(Buffer.from(p!, "base64url").toString()),
    validSignature: createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url") === sig,
  };
}

beforeEach(async () => {
  await rm(TMP, { recursive: true, force: true });
  await mkdir(TMP, { recursive: true });
  await Bun.write(ARCHIVE, "PK-fake-archive");
  // Polling loops sleep 2s between attempts; make that instant.
  (Bun as { sleep: unknown }).sleep = async () => {};
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  (Bun as { sleep: unknown }).sleep = realSleep;
  await rm(TMP, { recursive: true, force: true });
});

// ---------------------------------------------------------------- Firefox AMO

test("amo: upload signs a valid HS256 JWT for the issuer and sends the archive on the right channel", async () => {
  mockFetch(() => Response.json({ uuid: "up-1", valid: true, processed: false }));
  const res = await publishExtension({ target: "firefox", archivePath: ARCHIVE, firefox } as any);
  expect(res.status).toBe("uploaded");
  expect(calls).toHaveLength(1);
  expect(calls[0]!.url).toBe("https://addons.mozilla.org/api/v5/addons/upload/");
  expect(calls[0]!.init?.method).toBe("POST");
  const jwt = decodeJwt(header(calls[0]!, "authorization")!);
  expect(jwt.scheme).toBe("JWT");
  expect(jwt.header).toEqual({ alg: "HS256", typ: "JWT" });
  expect(jwt.payload.iss).toBe(firefox.jwtIssuer);
  expect(jwt.payload.exp - jwt.payload.iat).toBe(300);
  expect(jwt.validSignature).toBe(true);
  const form = calls[0]!.init!.body as FormData;
  expect(form.get("channel")).toBe("listed");
  expect((form.get("upload") as File).size).toBe("PK-fake-archive".length);
  expect(JSON.stringify(res)).not.toContain(SECRET);
});

test("amo: unlisted channel is passed through", async () => {
  mockFetch(() => Response.json({ uuid: "up-1" }));
  await publishExtension({ target: "firefox", archivePath: ARCHIVE, channel: "unlisted", firefox } as any);
  expect(((calls[0]!.init!.body as FormData).get("channel"))).toBe("unlisted");
});

test("amo: each request gets a fresh token id", async () => {
  mockFetch(() => Response.json({ uuid: "up-1" }));
  await publishExtension({ target: "firefox", archivePath: ARCHIVE, firefox } as any);
  await publishExtension({ target: "firefox", archivePath: ARCHIVE, firefox } as any);
  const jtis = calls.map((c) => decodeJwt(header(c, "authorization")!).payload.jti);
  expect(new Set(jtis).size).toBe(2);
});

test("amo: a rejected upload throws with the status and without credentials", async () => {
  mockFetch(() => new Response("denied", { status: 401 }));
  const err = await publishExtension({ target: "firefox", archivePath: ARCHIVE, firefox } as any).catch((e) => e);
  expect(err).toBeInstanceOf(Error);
  expect(err.message).toContain("401");
  expect(err.message).not.toContain(SECRET);
});

test("amo: dry-run validates without network", async () => {
  mockFetch(() => new Response("{}"));
  const res = await publishExtension({ target: "firefox", archivePath: ARCHIVE, dryRun: true, firefox } as any);
  expect(res).toMatchObject({ dryRun: true, status: "validated" });
  expect(calls).toHaveLength(0);
});

test("amo: poll waits for processing, then creates the version and reports in_review", async () => {
  let polls = 0;
  mockFetch((url, init) => {
    if (url.endsWith("/addons/upload/") && init?.method === "POST") return Response.json({ uuid: "up-9" });
    if (url.endsWith("/upload/up-9/")) {
      polls++;
      return Response.json(polls < 2 ? { processed: false } : { processed: true, valid: true });
    }
    if (url.includes("/versions/")) return Response.json({ id: 1 });
    return new Response("unexpected", { status: 500 });
  });
  const res = await publishExtension({ target: "firefox", archivePath: ARCHIVE, poll: true, firefox } as any);
  expect(res.status).toBe("in_review");
  expect(polls).toBe(2);
  const version = calls.find((c) => c.url.includes("/versions/"))!;
  expect(version.url).toBe(`https://addons.mozilla.org/api/v5/addons/addon/${encodeURIComponent(firefox.addonId)}/versions/`);
  expect(JSON.parse(String(version.init!.body))).toEqual({ upload: "up-9" });
});

test("amo: poll reports failed when validation rejects the upload, and creates no version", async () => {
  mockFetch((url, init) => {
    if (init?.method === "POST") return Response.json({ uuid: "up-2" });
    return Response.json({ processed: true, valid: false });
  });
  const res = await publishExtension({ target: "firefox", archivePath: ARCHIVE, poll: true, firefox } as any);
  expect(res.status).toBe("failed");
  expect(res.message).toContain("up-2");
  expect(calls.some((c) => c.url.includes("/versions/"))).toBe(false);
});

test("amo: poll that times out reports queued", async () => {
  mockFetch((url, init) =>
    init?.method === "POST" ? Response.json({ uuid: "up-3" }) : Response.json({ processed: false }),
  );
  const res = await publishExtension({
    target: "firefox",
    archivePath: ARCHIVE,
    poll: true,
    pollTimeoutMs: 1,
    firefox,
  } as any);
  expect(res.status).toBe("queued");
  expect(res.message).toContain("up-3");
});

test("amo: a failed version creation throws", async () => {
  mockFetch((url, init) => {
    if (url.endsWith("/addons/upload/")) return Response.json({ uuid: "up-4" });
    if (url.endsWith("/upload/up-4/")) return Response.json({ processed: true, valid: true });
    return new Response("nope", { status: 400 });
  });
  await expect(
    publishExtension({ target: "firefox", archivePath: ARCHIVE, poll: true, firefox } as any),
  ).rejects.toThrow(/version creation failed \(400\)/);
});

async function listingProject(): Promise<string> {
  const root = join(TMP, "proj");
  await mkdir(join(root, "locales"), { recursive: true });
  await Bun.write(join(root, "package.json"), JSON.stringify({ name: "p", version: "1.0.0" }));
  await Bun.write(
    join(root, "extkit.config.ts"),
    `export default { manifest: { name: "__MSG_appName__", description: "__MSG_appDesc__", default_locale: "en" } };\n`,
  );
  await Bun.write(join(root, "locales", "en.json"), JSON.stringify({ appName: "Probe", appDesc: "Does probing." }));
  await Bun.write(join(root, "locales", "pt_BR.json"), JSON.stringify({ appName: "Sonda", appDesc: "Faz sondagens." }));
  await Bun.write(join(root, "entrypoints", "background.ts"), "console.log('x');\n");
  return root;
}

test("amo: syncListingMetadata dry-run reports how many locales are ready", async () => {
  mockFetch(() => new Response("{}"));
  const res = await publishExtension({
    target: "firefox",
    archivePath: ARCHIVE,
    dryRun: true,
    syncListingMetadata: true,
    rootDir: await listingProject(),
    firefox,
  } as any);
  expect(res.message).toMatch(/\d+ locale\(s\) ready to sync/);
  expect(calls).toHaveLength(0);
});

test("amo: syncListingMetadata PATCHes names and summaries with AMO-style locale codes", async () => {
  mockFetch((url, init) => {
    if (init?.method === "PATCH") return Response.json({});
    return Response.json({ uuid: "up-5" });
  });
  const res = await publishExtension({
    target: "firefox",
    archivePath: ARCHIVE,
    syncListingMetadata: true,
    rootDir: await listingProject(),
    firefox,
  } as any);
  expect(res.status).toBe("uploaded");
  const patch = calls.find((c) => c.init?.method === "PATCH")!;
  expect(patch.url).toBe(`https://addons.mozilla.org/api/v5/addons/addon/${encodeURIComponent(firefox.addonId)}/`);
  const body = JSON.parse(String(patch.init!.body));
  expect(body.name).toMatchObject({ en: "Probe", "pt-BR": "Sonda" });
  expect(body.summary).toMatchObject({ en: "Does probing.", "pt-BR": "Faz sondagens." });
  expect(decodeJwt(header(patch, "authorization")!).validSignature).toBe(true);
});

test("amo: a failed metadata sync throws after the upload", async () => {
  mockFetch((url, init) => (init?.method === "PATCH" ? new Response("bad", { status: 403 }) : Response.json({ uuid: "u" })));
  await expect(
    publishExtension({
      target: "firefox",
      archivePath: ARCHIVE,
      syncListingMetadata: true,
      rootDir: await listingProject(),
      firefox,
    } as any),
  ).rejects.toThrow(/metadata sync failed \(403\)/);
});

// ------------------------------------------------------------------ Edge

const EDGE_BASE = "https://api.addons.microsoftedge.microsoft.com/v1.1/products/prod-1";

test("edge: dry-run validates without network", async () => {
  mockFetch(() => new Response("{}"));
  const res = await publishExtension({ target: "edge", archivePath: ARCHIVE, dryRun: true, edge } as any);
  expect(res).toMatchObject({ target: "edge", dryRun: true, status: "validated" });
  expect(calls).toHaveLength(0);
});

test("edge: upload posts the zip with the API key and client id", async () => {
  mockFetch(() => new Response(null, { status: 202, headers: { Location: "op-1" } }));
  const res = await publishExtension({ target: "edge", archivePath: ARCHIVE, edge } as any);
  expect(res.status).toBe("uploaded");
  expect(calls).toHaveLength(1);
  expect(calls[0]!.url).toBe(`${EDGE_BASE}/submissions/draft/package`);
  expect(header(calls[0]!, "authorization")).toBe(`ApiKey ${API_KEY}`);
  expect(header(calls[0]!, "x-clientid")).toBe("edge-client");
  expect(header(calls[0]!, "content-type")).toBe("application/zip");
  expect(JSON.stringify(res)).not.toContain(API_KEY);
});

test("edge: a rejected upload throws with the status and without the key", async () => {
  mockFetch(() => new Response("no", { status: 401 }));
  const err = await publishExtension({ target: "edge", archivePath: ARCHIVE, edge } as any).catch((e) => e);
  expect(err.message).toContain("401");
  expect(err.message).not.toContain(API_KEY);
});

function edgeFlow(poll: (n: number) => Response, submit: () => Response) {
  let polls = 0;
  mockFetch((url, init) => {
    if (url.endsWith("/submissions/draft/package")) return new Response(null, { status: 202, headers: { Location: "op-7" } });
    if (url.includes("/operations/op-7")) return poll(++polls);
    if (url.endsWith("/submissions") && init?.method === "POST") return submit();
    return new Response("unexpected", { status: 500 });
  });
}

test("edge: poll waits for the package check, then submits it for review", async () => {
  edgeFlow((n) => Response.json({ status: n < 2 ? "InProgress" : "Succeeded" }), () => new Response(null, { status: 202 }));
  const res = await publishExtension({ target: "edge", archivePath: ARCHIVE, poll: true, edge } as any);
  expect(res.status).toBe("in_review");
  expect(res.message).toContain("op-7");
  const submit = calls.find((c) => c.url === `${EDGE_BASE}/submissions`)!;
  expect(JSON.parse(String(submit.init!.body))).toEqual({ notes: "Submitted via extkit" });
});

test("edge: a package that fails validation reports failed and is never submitted", async () => {
  edgeFlow(() => Response.json({ status: "Failed" }), () => new Response(null, { status: 202 }));
  const res = await publishExtension({ target: "edge", archivePath: ARCHIVE, poll: true, edge } as any);
  expect(res.status).toBe("failed");
  expect(calls.some((c) => c.url === `${EDGE_BASE}/submissions`)).toBe(false);
});

test("edge: a rejected submission after a good package reports failed with the status", async () => {
  edgeFlow(() => Response.json({ status: "Succeeded" }), () => new Response("busy", { status: 409 }));
  const res = await publishExtension({ target: "edge", archivePath: ARCHIVE, poll: true, edge } as any);
  expect(res.status).toBe("failed");
  expect(res.message).toContain("409");
});

test("edge: poll that never finishes reports queued", async () => {
  edgeFlow(() => Response.json({ status: "InProgress" }), () => new Response(null, { status: 202 }));
  const res = await publishExtension({ target: "edge", archivePath: ARCHIVE, poll: true, pollTimeoutMs: 1, edge } as any);
  expect(res.status).toBe("queued");
});

// ------------------------------------------------- store manifest + saved state

test("fetchStoreManifest: chrome is refused with guidance", async () => {
  await expect(fetchStoreManifest({ rootDir: TMP, target: "chrome" })).rejects.toThrow(/--prev/);
});

test("fetchStoreManifest: firefox needs credentials", async () => {
  mockFetch(() => new Response("{}"));
  await expect(fetchStoreManifest({ rootDir: TMP, target: "firefox" })).rejects.toThrow(/AMO credentials/);
  expect(calls).toHaveLength(0);
});

test("fetchStoreManifest: writes the published permissions for the audit diff", async () => {
  mockFetch(() =>
    Response.json({ current_version: { file: { permissions: ["storage", "tabs"], host_permissions: ["https://a.example/*"] } } }),
  );
  const path = await fetchStoreManifest({ rootDir: TMP, target: "firefox", firefox });
  expect(path).toBe(join(TMP, ".extkit", "store-manifest.json"));
  expect(await Bun.file(path).json()).toEqual({ permissions: ["storage", "tabs"], host_permissions: ["https://a.example/*"] });
  expect(calls[0]!.url).toBe(`https://addons.mozilla.org/api/v5/addons/addon/${encodeURIComponent(firefox.addonId)}/`);
  expect(decodeJwt(header(calls[0]!, "authorization")!).validSignature).toBe(true);
});

test("fetchStoreManifest: an add-on with no published version yields empty permissions", async () => {
  mockFetch(() => Response.json({}));
  const path = await fetchStoreManifest({ rootDir: TMP, target: "firefox", firefox });
  expect(await Bun.file(path).json()).toEqual({ permissions: [], host_permissions: [] });
});

test("fetchStoreManifest: an API error throws the status", async () => {
  mockFetch(() => new Response("gone", { status: 404 }));
  await expect(fetchStoreManifest({ rootDir: TMP, target: "firefox", firefox })).rejects.toThrow(/\(404\)/);
});

test("getLastPublishedManifestPath sanitises target and channel so they cannot escape .extkit", () => {
  expect(getLastPublishedManifestPath("/r")).toBe(join("/r", ".extkit", "last-published-manifest.json"));
  expect(getLastPublishedManifestPath("/r", "firefox", "beta")).toBe(
    join("/r", ".extkit", "last-published-manifest-firefox-beta.json"),
  );
  const evil = getLastPublishedManifestPath("/r", "../../etc", "../x");
  expect(evil).toBe(join("/r", ".extkit", "last-published-manifest-______etc-___x.json"));
  expect(evil.startsWith(join("/r", ".extkit"))).toBe(true);
});

test("saveLastPublishedManifest stores bytes or copies a file, and ignores a missing source", async () => {
  await saveLastPublishedManifest(TMP, new TextEncoder().encode('{"a":1}'), "chrome");
  expect(await Bun.file(getLastPublishedManifestPath(TMP, "chrome")).json()).toEqual({ a: 1 });

  await Bun.write(join(TMP, "m.json"), '{"b":2}');
  await saveLastPublishedManifest(TMP, join(TMP, "m.json"), "firefox", "beta");
  expect(await Bun.file(getLastPublishedManifestPath(TMP, "firefox", "beta")).json()).toEqual({ b: 2 });

  await saveLastPublishedManifest(TMP, join(TMP, "does-not-exist.json"), "edge");
  expect(await Bun.file(getLastPublishedManifestPath(TMP, "edge")).exists()).toBe(false);
});

// ------------------------------------------------------------ CI workflow generator

test("generateStorePublishWorkflow: includes only the requested stores and never embeds a secret value", async () => {
  const all = await generateStorePublishWorkflow({ rootDir: TMP });
  expect(all.written).toBe(false);
  for (const name of ["Publish Chrome Web Store", "Publish Firefox AMO", "Publish Edge Add-ons"]) {
    expect(all.yaml).toContain(name);
  }
  // Credentials come from repository secrets, never literals.
  const refs = all.yaml.match(/\$\{\{ secrets\.[A-Z_]+ \}\}/g) ?? [];
  expect(refs.length).toBeGreaterThanOrEqual(10);
  expect(all.yaml).not.toMatch(/(SECRET|TOKEN|API_?KEY|JWT)\w*:\s*["']?[A-Za-z0-9]{8,}/);
  // Publishing never runs for pull requests.
  expect(all.yaml.match(/if: github\.event_name != 'pull_request'/g)).toHaveLength(3);

  const firefoxOnly = await generateStorePublishWorkflow({ rootDir: TMP, targets: ["firefox"] });
  expect(firefoxOnly.yaml).toContain("Publish Firefox AMO");
  expect(firefoxOnly.yaml).not.toContain("Publish Chrome Web Store");
  expect(firefoxOnly.yaml).not.toContain("Publish Edge Add-ons");
});

test("generateStorePublishWorkflow: write creates a parseable workflow file", async () => {
  const res = await generateStorePublishWorkflow({ rootDir: TMP, write: true });
  expect(res.written).toBe(true);
  expect(res.path).toBe(`${TMP.replaceAll("\\", "/")}/.github/workflows/store-publish.yml`);
  const parsed = Bun.YAML.parse(await Bun.file(res.path).text()) as any;
  expect(parsed.name).toBe("Browser Store Publish");
  expect(parsed.jobs["build-and-publish"].steps.length).toBeGreaterThan(5);
});

// ---- generated workflow supply-chain hygiene

const REPO_WORKFLOWS = join(import.meta.dir, "..", ".github", "workflows");

async function repoActionPins(): Promise<Map<string, Set<string>>> {
  const pins = new Map<string, Set<string>>();
  for await (const rel of new Bun.Glob("*.yml").scan({ cwd: REPO_WORKFLOWS })) {
    const text = await Bun.file(join(REPO_WORKFLOWS, rel)).text();
    for (const m of text.matchAll(/uses:\s*([\w.-]+\/[\w.-]+)@([0-9a-f]{40})\s*#\s*(v[\d.]+)/g)) {
      const key = m[1]!;
      (pins.get(key) ?? pins.set(key, new Set()).get(key)!).add(`${m[2]} # ${m[3]}`);
    }
  }
  return pins;
}

test("generated workflow pins every action to a full commit SHA with its version in a comment", async () => {
  const { yaml } = await generateStorePublishWorkflow({ rootDir: TMP });
  const uses = [...yaml.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]!);
  expect(uses.length).toBeGreaterThanOrEqual(3);
  for (const u of uses) expect(u, u).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
  expect(yaml).toMatch(/uses: actions\/upload-artifact@[0-9a-f]{40} # v\d+\.\d+\.\d+/);
  expect(yaml).not.toMatch(/@v\d+\s*$/m);
});

test("generated workflow pins match the pins this repository's own workflows use (no drift)", async () => {
  const repo = await repoActionPins();
  const expected: Record<string, string> = {
    "actions/checkout": ACTION_PINS.checkout,
    "oven-sh/setup-bun": ACTION_PINS.setupBun,
    "actions/upload-artifact": ACTION_PINS.uploadArtifact,
  };
  for (const [action, pin] of Object.entries(expected)) {
    expect([...(repo.get(action) ?? [])], action).toContain(pin);
  }
});

test("generated workflow installs a fixed Bun release that satisfies engines.bun, never `latest`", async () => {
  const { yaml } = await generateStorePublishWorkflow({ rootDir: TMP });
  expect(yaml).not.toMatch(/bun-version:\s*["']?latest/);
  expect(yaml).toContain(`bun-version: "${GENERATED_WORKFLOW_BUN_VERSION}"`);
  const min = String(pkg.engines.bun).replace(/^[^\d]*/, "");
  const [a, b, c] = GENERATED_WORKFLOW_BUN_VERSION.split(".").map(Number);
  const [x, y, z] = min.split(".").map(Number);
  expect(a! * 1e6 + b! * 1e3 + c!).toBeGreaterThanOrEqual(x! * 1e6 + y! * 1e3 + z!);
  const custom = await generateStorePublishWorkflow({ rootDir: TMP, bunVersion: "1.6.2" });
  expect(custom.yaml).toContain('bun-version: "1.6.2"');
});

test("generated workflow runs with read-only token permissions and does not persist checkout credentials", async () => {
  const { yaml } = await generateStorePublishWorkflow({ rootDir: TMP });
  const parsed = Bun.YAML.parse(yaml) as any;
  expect(parsed.permissions).toEqual({ contents: "read" });
  const checkout = parsed.jobs["build-and-publish"].steps.find((st: any) => String(st.uses).startsWith("actions/checkout@"));
  expect(checkout.with).toEqual({ "persist-credentials": false });
});

test("generated workflow passes exactly the variables `extkit publish` reads", async () => {
  const cli = await Bun.file(join(import.meta.dir, "..", "src", "cli", "commands", "publish.ts")).text();
  const read = new Set([...cli.matchAll(/process\.env\.((?:CWS|AMO|EDGE)_\w+)/g)].map((m) => m[1]!));
  expect(read.size).toBeGreaterThanOrEqual(10);

  const parsed = Bun.YAML.parse((await generateStorePublishWorkflow({ rootDir: TMP })).yaml) as any;
  const steps = parsed.jobs["build-and-publish"].steps.filter((st: any) => String(st.name).startsWith("Publish "));
  expect(steps).toHaveLength(3);
  const provided = new Set(steps.flatMap((st: any) => Object.keys(st.env)));
  expect([...provided].sort()).toEqual([...read].sort());
});

test("generated workflow guards can actually be true: the guard variable is set at job level", async () => {
  const parsed = Bun.YAML.parse((await generateStorePublishWorkflow({ rootDir: TMP })).yaml) as any;
  const job = parsed.jobs["build-and-publish"];
  for (const st of job.steps.filter((x: any) => String(x.name).startsWith("Publish "))) {
    const guard = /env\.(\w+) != ''/.exec(st.if)![1]!;
    // A step's `if` cannot read that step's own `env`, so the guard must come from the job.
    expect(job.env[guard], guard).toBe(`\${{ secrets.${guard} }}`);
  }
});

test("generated workflow keeps credentials out of the job-level environment", async () => {
  const parsed = Bun.YAML.parse((await generateStorePublishWorkflow({ rootDir: TMP })).yaml) as any;
  // Only public store ids at job level; tokens and secrets never reach `bun install` or the build.
  expect(Object.keys(parsed.jobs["build-and-publish"].env).sort()).toEqual([
    "AMO_ADDON_ID",
    "CWS_EXTENSION_ID",
    "EDGE_PRODUCT_ID",
  ]);
});
