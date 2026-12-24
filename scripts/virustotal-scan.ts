/**
 * Scans one release file (the npm tarball) with VirusTotal and prints the verdict.
 *
 *   VT_API_KEY=... bun scripts/virustotal-scan.ts extkitjs-1.0.0.tgz
 *
 * It looks the file up by its SHA-256 first, which uploads nothing. Only a file VirusTotal has never seen is uploaded,
 * and that file is the public npm tarball, so nothing private leaves the build. Exit codes: 0 clean or not scanned,
 * 1 at least one engine says malicious, 2 the scan itself failed.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";

const API = "https://www.virustotal.com/api/v3";

export interface VtStats {
  malicious: number;
  suspicious: number;
  harmless: number;
  undetected: number;
}

export interface VtVerdict {
  sha256: string;
  stats: VtStats;
  link: string;
  uploaded: boolean;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface ScanOptions {
  apiKey: string;
  fetch?: Fetch;
  sleep?: (ms: number) => Promise<void>;
  /** How long to wait for a new file's analysis to finish. */
  timeoutMs?: number;
  pollMs?: number;
}

const toStats = (raw: Partial<VtStats> | undefined): VtStats => ({
  malicious: raw?.malicious ?? 0,
  suspicious: raw?.suspicious ?? 0,
  harmless: raw?.harmless ?? 0,
  undetected: raw?.undetected ?? 0,
});

export function sha256Of(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function scanWithVirusTotal(name: string, bytes: Uint8Array, opts: ScanOptions): Promise<VtVerdict> {
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const headers = { "x-apikey": opts.apiKey, accept: "application/json" };
  const sha256 = sha256Of(bytes);
  const link = `https://www.virustotal.com/gui/file/${sha256}`;

  const known = await doFetch(`${API}/files/${sha256}`, { headers });
  if (known.status === 200) {
    const body = (await known.json()) as { data?: { attributes?: { last_analysis_stats?: Partial<VtStats> } } };
    return { sha256, stats: toStats(body.data?.attributes?.last_analysis_stats), link, uploaded: false };
  }
  if (known.status !== 404) throw new Error(`VirusTotal lookup failed: HTTP ${known.status}`);

  const form = new FormData();
  form.append("file", new Blob([bytes as BlobPart]), name);
  const up = await doFetch(`${API}/files`, { method: "POST", headers, body: form });
  if (!up.ok) throw new Error(`VirusTotal upload failed: HTTP ${up.status}`);
  const id = ((await up.json()) as { data?: { id?: string } }).data?.id;
  if (!id) throw new Error("VirusTotal gave no analysis id for the upload");

  const deadline = Date.now() + (opts.timeoutMs ?? 10 * 60_000);
  while (Date.now() < deadline) {
    await sleep(opts.pollMs ?? 15_000);
    const res = await doFetch(`${API}/analyses/${id}`, { headers });
    if (!res.ok) throw new Error(`VirusTotal analysis check failed: HTTP ${res.status}`);
    const body = (await res.json()) as { data?: { attributes?: { status?: string; stats?: Partial<VtStats> } } };
    if (body.data?.attributes?.status === "completed") {
      return { sha256, stats: toStats(body.data.attributes.stats), link, uploaded: true };
    }
  }
  throw new Error("VirusTotal did not finish the analysis in time");
}

export function formatVerdict(name: string, v: VtVerdict): string {
  const { malicious, suspicious, harmless, undetected } = v.stats;
  return [
    `VirusTotal: ${name}`,
    `  sha256      ${v.sha256}`,
    `  malicious   ${malicious}`,
    `  suspicious  ${suspicious}`,
    `  harmless    ${harmless}, undetected ${undetected}`,
    `  ${v.uploaded ? "uploaded now" : "already known to VirusTotal"}`,
    `  report      ${v.link}`,
  ].join("\n");
}

async function main(): Promise<number> {
  const file = process.argv[2];
  if (!file) {
    console.error("usage: bun scripts/virustotal-scan.ts <file>");
    return 2;
  }
  const apiKey = process.env.VT_API_KEY;
  if (!apiKey) {
    console.log("VT_API_KEY is not set, so the release was not scanned with VirusTotal.");
    return 0;
  }
  try {
    const verdict = await scanWithVirusTotal(basename(file), await readFile(file), { apiKey });
    console.log(formatVerdict(basename(file), verdict));
    return verdict.stats.malicious > 0 ? 1 : 0;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 2;
  }
}

if (import.meta.main) process.exit(await main());
