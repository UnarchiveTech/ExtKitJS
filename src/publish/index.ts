import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { generateStoreListing } from "./listing";

export type PublishTarget = "chrome" | "firefox" | "edge" | "safari";

export interface PublishOptions {
  target: PublishTarget;
  archivePath: string;
  dryRun?: boolean;
  channel?: "listed" | "unlisted" | "beta" | undefined;
  poll?: boolean;
  pollTimeoutMs?: number;
  /** Sync localized name/summary/description to Firefox AMO v5 API from built locales + store-listing/*.md */
  syncListingMetadata?: boolean;
  /** Project root used when resolving store-listing metadata (defaults to process.cwd()) */
  rootDir?: string;
  /** Chrome Web Store credentials */
  chrome?: {
    extensionId: string;
    clientId: string;
    clientSecret: string;
    refreshToken: string;
  } | undefined;
  /** Firefox AMO credentials */
  firefox?: {
    addonId: string;
    jwtIssuer: string;
    jwtSecret: string;
  } | undefined;
  /** Edge Add-ons credentials */
  edge?: {
    productId: string;
    clientId: string;
    apiKey: string;
  } | undefined;
}

export interface PublishResult {
  target: PublishTarget;
  archivePath: string;
  dryRun: boolean;
  status: "validated" | "uploaded" | "queued" | "in_review" | "published" | "failed";
  message: string;
}

/**
 * Validates credentials & archive and prepares/uploads to Chrome Web Store,
 * Firefox AMO, or Microsoft Edge Add-ons.
 */
async function signAmoJwt(issuer: string, secret: string): Promise<string> {
  const b64url = (data: Uint8Array | string) => {
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
    return Buffer.from(bytes).toString("base64url");
  };
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64url(
    JSON.stringify({
      iss: issuer,
      jti: crypto.randomUUID(),
      iat: now,
      exp: now + 300,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signingInput));
  return `${signingInput}.${b64url(new Uint8Array(sig))}`;
}

export function getLastPublishedManifestPath(
  rootDir: string,
  target?: string | undefined,
  channel?: string | undefined,
): string {
  if (!target) return join(rootDir, ".extkit", "last-published-manifest.json");
  const safeTarget = target.replace(/[^a-zA-Z0-9_-]/g, "_");
  const safeChannel = channel ? `-${channel.replace(/[^a-zA-Z0-9_-]/g, "_")}` : "";
  return join(rootDir, ".extkit", `last-published-manifest-${safeTarget}${safeChannel}.json`);
}

export async function saveLastPublishedManifest(
  rootDir: string,
  manifestSource: string | Uint8Array,
  target?: string | undefined,
  channel?: string | undefined,
): Promise<void> {
  const bytes =
    typeof manifestSource === "string"
      ? existsSync(manifestSource)
        ? await Bun.file(manifestSource).bytes()
        : null
      : manifestSource;
  if (!bytes) return;
  const dest = getLastPublishedManifestPath(rootDir, target, channel);
  await mkdir(join(rootDir, ".extkit"), { recursive: true });
  await Bun.write(dest, bytes);
}

/**
 * Fetches the currently published manifest permissions from the store API (Firefox AMO v5)
 * and writes a temporary manifest JSON for `auditExtension({ prevManifestPath })`.
 */
export async function fetchStoreManifest(options: {
  rootDir: string;
  target: "chrome" | "firefox";
  firefox?: PublishOptions["firefox"] | undefined;
}): Promise<string> {
  if (options.target === "chrome") {
    throw new Error(
      "Chrome Web Store API v1.1 does not return published manifest.json; pass --prev <manifest.json> or use .extkit/last-published-manifest.json.",
    );
  }
  const f = options.firefox;
  if (!f?.addonId || !f.jwtIssuer || !f.jwtSecret) {
    throw new Error("Missing Firefox AMO credentials (AMO_ADDON_ID, AMO_JWT_ISSUER, AMO_JWT_SECRET) for --against-store firefox.");
  }
  const jwt = await signAmoJwt(f.jwtIssuer, f.jwtSecret);
  const res = await fetch(
    `https://addons.mozilla.org/api/v5/addons/addon/${encodeURIComponent(f.addonId)}/`,
    { headers: { Authorization: `JWT ${jwt}` } },
  );
  if (!res.ok) {
    throw new Error(`Failed to fetch AMO addon metadata (${res.status}).`);
  }
  const data = (await res.json()) as {
    current_version?: { file?: { permissions?: string[]; host_permissions?: string[] } };
  };
  const perms = data.current_version?.file?.permissions ?? [];
  const hosts = data.current_version?.file?.host_permissions ?? [];
  const outPath = join(options.rootDir, ".extkit", "store-manifest.json");
  await mkdir(join(options.rootDir, ".extkit"), { recursive: true });
  await Bun.write(outPath, JSON.stringify({ permissions: perms, host_permissions: hosts }, null, 2));
  return outPath;
}

export async function publishExtension(options: PublishOptions): Promise<PublishResult> {
  if (!existsSync(options.archivePath)) {
    throw new Error(`Archive not found: ${options.archivePath}`);
  }

  if (options.target === "safari") {
    throw new Error("Safari is published with publishSafari() (extkit publish --target safari), not with a zip archive.");
  }

  if (options.target === "chrome") {
    const c = options.chrome;
    if (!c?.extensionId || !c.clientId || !c.clientSecret || !c.refreshToken) {
      throw new Error(
        "Missing Chrome Web Store credentials (extensionId, clientId, clientSecret, refreshToken).",
      );
    }
    if (options.dryRun) {
      return {
        target: "chrome",
        archivePath: options.archivePath,
        dryRun: true,
        status: "validated",
        message: `Dry-run validated Chrome Web Store package for ${c.extensionId}.`,
      };
    }

    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: c.clientId,
        client_secret: c.clientSecret,
        refresh_token: c.refreshToken,
        grant_type: "refresh_token",
      }),
    });
    if (!tokenRes.ok) {
      throw new Error(`Chrome OAuth token exchange failed (${tokenRes.status})`);
    }
    const { access_token } = (await tokenRes.json()) as { access_token: string };
    const bytes = await Bun.file(options.archivePath).bytes();

    const uploadRes = await fetch(
      `https://www.googleapis.com/upload/chromewebstore/v1.1/items/${c.extensionId}`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${access_token}`,
          "x-goog-api-version": "2",
        },
        body: bytes,
      },
    );
    if (!uploadRes.ok) {
      throw new Error(`Chrome Web Store upload failed (${uploadRes.status})`);
    }
    const uploadBody = (await uploadRes.json().catch(() => ({}))) as {
      uploadState?: string;
      itemError?: Array<{ error_detail?: string; error_code?: string }>;
    };
    if (uploadBody.uploadState === "FAILURE") {
      const detail = uploadBody.itemError?.map((e) => e.error_detail ?? e.error_code).join("; ") || "unknown error";
      throw new Error(`Chrome Web Store upload failed: ${detail}`);
    }
    // `beta` is a testers-only release too: only `listed` (or none) goes to everyone.
    const publishTarget = chromePublishTarget(options.channel);
    const pubRes = await fetch(
      `https://www.googleapis.com/chromewebstore/v1.1/items/${c.extensionId}/publish?publishTarget=${publishTarget}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${access_token}`,
          "x-goog-api-version": "2",
        },
      },
    );
    if (!pubRes.ok) {
      throw new Error(`Chrome Web Store publish failed (${pubRes.status})`);
    }
    const pubBody = (await pubRes.json().catch(() => ({}))) as {
      status?: string[];
      statusDetail?: string[];
    };
    const statuses = Array.isArray(pubBody.status) ? pubBody.status : [];
    const detail = Array.isArray(pubBody.statusDetail) ? pubBody.statusDetail.join("; ") : "";
    let chromeStatus: PublishResult["status"] = "published";
    if (statuses.some((s) => s === "PENDING_REVIEW" || s === "ITEM_PENDING_REVIEW")) {
      chromeStatus = "in_review";
    } else if (
      statuses.length > 0 &&
      !statuses.some((s) => s === "OK" || s === "PUBLISHED" || s === "PUBLISHED_WITH_FRICTION")
    ) {
      chromeStatus = "failed";
    }
    return {
      target: "chrome",
      archivePath: options.archivePath,
      dryRun: false,
      status: chromeStatus,
      message:
        chromeStatus === "failed"
          ? `Chrome Web Store publish failed (${statuses.join(", ")})${detail ? `: ${detail}` : ""}`
          : `${chromeStatus === "in_review" ? "Submitted for review" : "Published"} ${options.archivePath} to Chrome Web Store (${c.extensionId}, target=${publishTarget}).`,
    };
  }

  if (options.target === "firefox") {
    const f = options.firefox;
    if (!f?.addonId || !f.jwtIssuer || !f.jwtSecret) {
      throw new Error("Missing Firefox AMO credentials (addonId, jwtIssuer, jwtSecret).");
    }

    let amoPayload:
      | {
          name: Record<string, string>;
          summary: Record<string, string>;
          description?: Record<string, string> | undefined;
          localeCount: number;
        }
      | undefined;
    if (options.syncListingMetadata) {
      const listing = await generateStoreListing(options.rootDir ?? process.cwd(), {
        browser: "firefox",
      });
      if (listing.locales.length > 0) {
        const nameMap: Record<string, string> = {};
        const summaryMap: Record<string, string> = {};
        const descMap: Record<string, string> = {};
        for (const loc of listing.locales) {
          const amoLocale = loc.locale.replace(/_/g, "-");
          if (loc.name) nameMap[amoLocale] = loc.name;
          if (loc.description) summaryMap[amoLocale] = loc.description;
          if (loc.detailedDescription) descMap[amoLocale] = loc.detailedDescription;
        }
        amoPayload = {
          name: nameMap,
          summary: summaryMap,
          ...(Object.keys(descMap).length > 0 ? { description: descMap } : {}),
          localeCount: listing.locales.length,
        };
      }
    }

    if (options.dryRun) {
      const syncNote = amoPayload ? ` (${amoPayload.localeCount} locale(s) ready to sync)` : "";
      return {
        target: "firefox",
        archivePath: options.archivePath,
        dryRun: true,
        status: "validated",
        message: `Dry-run validated Firefox AMO package for ${f.addonId}${syncNote}.`,
      };
    }

    const syncAmoMetadataIfNeeded = async () => {
      if (!amoPayload) return;
      const patchRes = await fetch(
        `https://addons.mozilla.org/api/v5/addons/addon/${encodeURIComponent(f.addonId)}/`,
        {
          method: "PATCH",
          headers: {
            Authorization: `JWT ${await signAmoJwt(f.jwtIssuer, f.jwtSecret)}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            name: amoPayload.name,
            summary: amoPayload.summary,
            ...(amoPayload.description ? { description: amoPayload.description } : {}),
          }),
        },
      );
      if (!patchRes.ok) {
        throw new Error(`Firefox AMO metadata sync failed (${patchRes.status})`);
      }
    };
    const jwt = await signAmoJwt(f.jwtIssuer, f.jwtSecret);
    const form = new FormData();
    form.append("upload", Bun.file(options.archivePath));
    if (options.channel === "beta") {
      throw new Error("Firefox add-ons have a listed and an unlisted channel only. Use --channel unlisted, or publish beta builds to Chrome only.");
    }
    form.append("channel", options.channel ?? "listed");
    const amoRes = await fetch("https://addons.mozilla.org/api/v5/addons/upload/", {
      method: "POST",
      headers: { Authorization: `JWT ${jwt}` },
      body: form,
    });
    if (!amoRes.ok) {
      throw new Error(`Firefox AMO upload failed (${amoRes.status})`);
    }
    const amoData = (await amoRes.json().catch(() => ({}))) as {
      uuid?: string;
      valid?: boolean;
      processed?: boolean;
    };
    if (options.poll && amoData.uuid) {
      const deadline = Date.now() + (options.pollTimeoutMs ?? 60_000);
      while (Date.now() < deadline) {
        const pollRes = await fetch(`https://addons.mozilla.org/api/v5/addons/upload/${amoData.uuid}/`, {
          headers: { Authorization: `JWT ${await signAmoJwt(f.jwtIssuer, f.jwtSecret)}` },
        });
        if (pollRes.ok) {
          const pollJson = (await pollRes.json()) as { processed?: boolean; valid?: boolean };
          if (pollJson.processed) {
            if (!pollJson.valid) {
              return {
                target: "firefox",
                archivePath: options.archivePath,
                dryRun: false,
                status: "failed",
                message: `AMO rejected upload ${amoData.uuid} during validation.`,
              };
            }
            const verRes = await fetch(
              `https://addons.mozilla.org/api/v5/addons/addon/${encodeURIComponent(f.addonId)}/versions/`,
              {
                method: "POST",
                headers: {
                  Authorization: `JWT ${await signAmoJwt(f.jwtIssuer, f.jwtSecret)}`,
                  "Content-Type": "application/json",
                },
                body: JSON.stringify({ upload: amoData.uuid }),
              },
            );
            if (!verRes.ok) {
              throw new Error(`Firefox AMO version creation failed (${verRes.status})`);
            }
            await syncAmoMetadataIfNeeded();
            return {
              target: "firefox",
              archivePath: options.archivePath,
              dryRun: false,
              status: "in_review",
              message: `Submitted AMO version for ${f.addonId} from upload ${amoData.uuid} (in_review).`,
            };
          }
        }
        await Bun.sleep(2000);
      }
      await syncAmoMetadataIfNeeded();
      return {
        target: "firefox",
        archivePath: options.archivePath,
        dryRun: false,
        status: "queued",
        message: `Uploaded ${options.archivePath} to Firefox AMO (${amoData.uuid}; still queued).`,
      };
    }
    await syncAmoMetadataIfNeeded();
    return {
      target: "firefox",
      archivePath: options.archivePath,
      dryRun: false,
      status: "uploaded",
      message: `Uploaded ${options.archivePath} to Firefox AMO (${f.addonId}).`,
    };
  }

  const e = options.edge;
  if (!e?.productId || !e.clientId || !e.apiKey) {
    throw new Error("Missing Edge Add-ons credentials (productId, clientId, apiKey).");
  }
  if (options.dryRun) {
    return {
      target: "edge",
      archivePath: options.archivePath,
      dryRun: true,
      status: "validated",
      message: `Dry-run validated Edge Add-ons package for ${e.productId}.`,
    };
  }
  const bytes = await Bun.file(options.archivePath).bytes();
  const res = await fetch(
    `https://api.addons.microsoftedge.microsoft.com/v1.1/products/${e.productId}/submissions/draft/package`,
    {
      method: "POST",
      headers: {
        Authorization: `ApiKey ${e.apiKey}`,
        "X-ClientID": e.clientId,
        "Content-Type": "application/zip",
      },
      body: bytes,
    },
  );
  if (!res.ok) {
    throw new Error(`Edge Add-ons upload failed (${res.status})`);
  }
  const operationId = res.headers.get("Location");
  if (options.poll && operationId) {
    const deadline = Date.now() + (options.pollTimeoutMs ?? 60_000);
    while (Date.now() < deadline) {
      const pollRes = await fetch(
        `https://api.addons.microsoftedge.microsoft.com/v1.1/products/${e.productId}/submissions/draft/package/operations/${operationId}`,
        { headers: { Authorization: `ApiKey ${e.apiKey}`, "X-ClientID": e.clientId } },
      );
      if (pollRes.ok) {
        const pollJson = (await pollRes.json()) as { status?: string };
        if (pollJson.status === "Succeeded") {
          const submitRes = await fetch(
            `https://api.addons.microsoftedge.microsoft.com/v1.1/products/${e.productId}/submissions`,
            {
              method: "POST",
              headers: {
                Authorization: `ApiKey ${e.apiKey}`,
                "X-ClientID": e.clientId,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ notes: "Submitted via extkit" }),
            },
          );
          if (!submitRes.ok) {
            return {
              target: "edge",
              archivePath: options.archivePath,
              dryRun: false,
              status: "failed",
              message: `Edge Add-ons draft validated (${operationId}) but submission failed (${submitRes.status}).`,
            };
          }
          return {
            target: "edge",
            archivePath: options.archivePath,
            dryRun: false,
            status: "in_review",
            message: `Edge Add-ons package validated and submitted (${operationId}).`,
          };
        }
        if (pollJson.status === "Failed") {
          return {
            target: "edge",
            archivePath: options.archivePath,
            dryRun: false,
            status: "failed",
            message: `Edge Add-ons validation failed (${operationId}).`,
          };
        }
      }
      await Bun.sleep(2000);
    }
    return {
      target: "edge",
      archivePath: options.archivePath,
      dryRun: false,
      status: "queued",
      message: `Uploaded to Edge Add-ons (${operationId}; still queued).`,
    };
  }
  return {
    target: "edge",
    archivePath: options.archivePath,
    dryRun: false,
    status: "uploaded",
    message: `Uploaded ${options.archivePath} to Edge Add-ons (${e.productId}).`,
  };
}

export interface StorePublishWorkflowOptions {
  rootDir?: string;
  targets?: Array<"chrome" | "firefox" | "edge">;
  write?: boolean;
  /** Bun version the generated workflow installs. Defaults to {@link GENERATED_WORKFLOW_BUN_VERSION}. */
  bunVersion?: string;
}

/** Bun release the generated workflow pins; keep at or above `engines.bun`. Never a moving tag like `latest`. */
export const GENERATED_WORKFLOW_BUN_VERSION = "1.5.0";

/**
 * Actions used by the generated workflow, pinned to full commit SHAs (a tag can be moved; a SHA cannot).
 * `test/publish-stores.test.ts` checks these match the pins in this repository's own workflows.
 */
export const ACTION_PINS = {
  checkout: "3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
  setupBun: "0c5077e51419868618aeaa5fe8019c62421857d6 # v2.2.0",
  uploadArtifact: "cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2",
} as const;

/**
 * Generates a BPP-style GitHub Actions workflow (`.github/workflows/store-publish.yml`)
 * that builds, audits, uploads PR preview bundles, and submits to Chrome Web Store,
 * Firefox AMO, and Edge Add-ons.
 */
export async function generateStorePublishWorkflow(
  options: StorePublishWorkflowOptions = {},
): Promise<{ path: string; yaml: string; written: boolean }> {
  const rootDir = options.rootDir ?? process.cwd();
  const targets = options.targets?.length ? options.targets : ["chrome", "firefox", "edge"];
  const outPath = `${rootDir.replaceAll("\\", "/")}/.github/workflows/store-publish.yml`;
  const bunVersion = options.bunVersion ?? GENERATED_WORKFLOW_BUN_VERSION;

  // A step's `if` cannot see that step's own `env`, so only the public store id (the guard) is mapped at job
  // level. Real credentials stay in the publish step's `env`, so `bun install` and the build never see them.
  // Variable names must match what `extkit publish` reads (see src/cli.ts).
  const jobEnv: string[] = [];
  const publishSteps: string[] = [];
  const addStore = (name: string, guard: string, vars: string[], cmd: string) => {
    jobEnv.push(`      ${guard}: \${{ secrets.${guard} }}`);
    publishSteps.push(`      - name: Publish ${name}
        if: github.event_name != 'pull_request' && env.${guard} != ''
        env:
${vars.map((v) => `          ${v}: \${{ secrets.${v} }}`).join("\n")}
        run: ${cmd}`);
  };
  if (targets.includes("chrome")) {
    addStore(
      "Chrome Web Store",
      "CWS_EXTENSION_ID",
      ["CWS_EXTENSION_ID", "CWS_CLIENT_ID", "CWS_CLIENT_SECRET", "CWS_REFRESH_TOKEN"],
      "bunx extkit publish --target chrome --poll",
    );
  }
  if (targets.includes("firefox")) {
    addStore(
      "Firefox AMO",
      "AMO_ADDON_ID",
      ["AMO_ADDON_ID", "AMO_JWT_ISSUER", "AMO_JWT_SECRET"],
      "bunx extkit publish --target firefox",
    );
  }
  if (targets.includes("edge")) {
    addStore(
      "Edge Add-ons",
      "EDGE_PRODUCT_ID",
      ["EDGE_PRODUCT_ID", "EDGE_CLIENT_ID", "EDGE_API_KEY"],
      "bunx extkit publish --target edge --poll",
    );
  }

  const yaml = `name: Browser Store Publish

on:
  push:
    tags:
      - "v*"
  pull_request:
    branches:
      - main
  workflow_dispatch:

permissions:
  contents: read

jobs:
  build-and-publish:
    runs-on: ubuntu-latest
    env:
${jobEnv.join("\n")}
    steps:
      - uses: actions/checkout@${ACTION_PINS.checkout}
        with:
          persist-credentials: false

      - uses: oven-sh/setup-bun@${ACTION_PINS.setupBun}
        with:
          bun-version: "${bunVersion}"

      - name: Install dependencies
        run: bun install --frozen-lockfile

      - name: Build, pack & audit
        run: |
          bunx extkit pack --all
          bunx extkit audit

      - name: Upload preview bundles
        uses: actions/upload-artifact@${ACTION_PINS.uploadArtifact}
        with:
          name: extension-bundles
          path: |
            dist/*.zip
            dist/*.xpi

${publishSteps.join("\n\n")}
`;

  if (options.write) {
    const { mkdir } = await import("node:fs/promises");
    const { dirname } = await import("node:path");
    await mkdir(dirname(outPath), { recursive: true });
    await Bun.write(outPath, yaml);
  }

  return { path: outPath, yaml, written: Boolean(options.write) };
}

/** Chrome Web Store publish target: testers only for `unlisted` and `beta`, everyone otherwise. */
export function chromePublishTarget(channel: string | undefined): "trustedTesters" | "default" {
  return channel === "unlisted" || channel === "beta" ? "trustedTesters" : "default";
}
