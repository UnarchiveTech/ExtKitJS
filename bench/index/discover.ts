import { join } from "node:path";
import { detectTool, extractGithubRepo, selectCandidates, type Candidate, type Tool } from "./index-lib";

/**
 * Finds extensions for the weekly index by a fixed rule and prints them. Sources: Firefox Add-ons (top add-ons by daily users that
 * link a GitHub repository) and GitHub topic search. Needs `gh` signed in (read-only API calls). Nothing is cloned or written
 * unless `--write <file>` is given.
 *
 *   bun bench/index/discover.ts [--amo-pages 6] [--topic-pages 3] [--write bench/index/extensions.generated.json]
 */
const args = Bun.argv.slice(2);
const opt = (n: string, d: number) => Number(args[args.indexOf(n) + 1] || d) || d;
const writeTo = args.includes("--write") ? args[args.indexOf("--write") + 1] : undefined;
const AMO_PAGES = opt("--amo-pages", 6);
const TOPIC_PAGES = opt("--topic-pages", 3);
const QUOTAS: Partial<Record<Tool, number>> = { wxt: 80, plasmo: 60, crxjs: 50, webpack: 30, toolbox: 10, parcel: 10, rollup: 10, bedframe: 5, extensionjs: 10 };
const TOPICS = ["wxt", "plasmo", "crxjs", "chrome-extension", "browser-extension", "webextension", "web-extension", "webextension-toolbox", "rollup-plugin-chrome-extension", "bedframe", "extension-js", "parcel-plugin-web-extension"];

async function gh(path: string): Promise<unknown | undefined> {
  const p = Bun.spawn(["gh", "api", path], { stdout: "pipe", stderr: "pipe" });
  const out = await new Response(p.stdout).text();
  return (await p.exited) === 0 ? JSON.parse(out) : undefined;
}

const repos = new Map<string, { users?: number }>();
const note = (repo: string | undefined, users?: number) => {
  if (!repo) return;
  const k = repo.toLowerCase();
  const prev = repos.get(k);
  repos.set(k, { users: Math.max(prev?.users ?? 0, users ?? 0) || undefined });
};

// 1. Firefox Add-ons: public API, no sign-in.
for (let page = 1; page <= AMO_PAGES; page++) {
  const res = await fetch(`https://addons.mozilla.org/api/v5/addons/search/?type=extension&sort=users&page_size=50&page=${page}&app=firefox`);
  if (!res.ok) break;
  const data = (await res.json()) as { results: Array<Record<string, unknown> & { average_daily_users: number }> };
  for (const a of data.results) {
    const text = JSON.stringify([a["homepage"], a["support_url"], a["description"]]);
    note(extractGithubRepo(text), a.average_daily_users);
  }
}
console.error(`Firefox Add-ons: ${repos.size} repositories linked`);

// 2. GitHub topics, most starred first.
for (const topic of TOPICS) {
  for (let page = 1; page <= TOPIC_PAGES; page++) {
    const data = (await gh(`search/repositories?q=topic:${topic}+pushed:>${new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10)}&sort=stars&per_page=50&page=${page}`)) as
      | { items?: Array<{ full_name: string }> }
      | undefined;
    if (!data?.items) break;
    for (const r of data.items) note(r.full_name);
  }
}
console.error(`After GitHub topics: ${repos.size} repositories`);

// 3. Per repository: activity, stars and the build tool from package.json (root only; monorepos need a `subdir` by hand).
const candidates: Candidate[] = [];
for (const [key, meta] of repos) {
  const info = (await gh(`repos/${key}`)) as { full_name: string; stargazers_count: number; pushed_at: string; archived: boolean } | undefined;
  if (!info) continue;
  const file = (await gh(`repos/${key}/contents/package.json`)) as { content?: string } | undefined;
  if (!file?.content) continue;
  let pkg: Parameters<typeof detectTool>[0] & { workspaces?: unknown };
  try { pkg = JSON.parse(Buffer.from(file.content, "base64").toString("utf8")); } catch { continue; }
  let tool = detectTool(pkg);
  let subdir: string | undefined;
  // A monorepo keeps the extension in a workspace: look at package.json files up to three folders deep (one tree call).
  if (tool === "other" && pkg.workspaces) {
    const tree = (await gh(`repos/${key}/git/trees/HEAD?recursive=1`)) as { tree?: Array<{ path: string; type: string }> } | undefined;
    const subs = (tree?.tree ?? []).filter((n) => n.type === "blob" && /(^|\/)package\.json$/.test(n.path) && n.path !== "package.json" && !n.path.includes("node_modules") && n.path.split("/").length <= 4).slice(0, 8);
    for (const s of subs) {
      const f = (await gh(`repos/${key}/contents/${s.path}`)) as { content?: string } | undefined;
      if (!f?.content) continue;
      try {
        const found = detectTool(JSON.parse(Buffer.from(f.content, "base64").toString("utf8")));
        if (found !== "other") { tool = found; subdir = s.path.replace(/\/?package\.json$/, ""); break; }
      } catch { /* not JSON */ }
    }
  }
  candidates.push({ repo: info.full_name, tool, stars: info.stargazers_count, pushed: info.pushed_at, archived: info.archived, ...(subdir ? { subdir } : {}), ...(meta.users ? { users: meta.users } : {}) });
}

const picked = selectCandidates(candidates, QUOTAS, new Date());
const byTool: Record<string, number> = {};
for (const c of picked) byTool[c.tool] = (byTool[c.tool] ?? 0) + 1;
console.log(`Checked ${candidates.length} repositories with a root package.json; ${picked.length} pass the rule.`);
console.log(Object.entries(byTool).map(([t, n]) => `${t}: ${n}`).join(", "));
console.log("\n| # | Repo | Tool | Stars | Firefox users | Last push |\n| --- | --- | --- | ---: | ---: | --- |");
picked.forEach((c, i) => console.log(`| ${i + 1} | ${c.repo} | ${c.tool} | ${c.stars} | ${c.users ?? ""} | ${c.pushed.slice(0, 10)} |`));
if (writeTo) {
  // Pin each pick to the commit it had when found.
  const shas = new Map<string, string>();
  for (const c of picked) {
    const head = (await gh(`repos/${c.repo}/commits/HEAD`)) as { sha?: string } | undefined;
    if (head?.sha) shas.set(c.repo, head.sha);
  }
  await Bun.write(
    writeTo,
    JSON.stringify({ note: `Generated ${new Date().toISOString().slice(0, 10)} by discover.ts. Rule: not archived, pushed in the last 365 days, known build tool; ranked by Firefox users then stars; quotas ${JSON.stringify(QUOTAS)}. Pin sha before a published run.`, entries: picked.map((c) => ({ repo: c.repo, tool: c.tool, ...(shas.get(c.repo) ? { sha: shas.get(c.repo) } : {}), ...(c.subdir ? { subdir: c.subdir } : {}) })) }, null, 2) + "\n",
  );
  console.error(`Wrote ${join(process.cwd(), writeTo)}`);
}
