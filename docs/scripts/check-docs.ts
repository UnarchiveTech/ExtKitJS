// Checks the built site in dist/. Run by `bun run build`; run alone with `bun run check`.
// Fails on: container syntax shown as text, a dead internal link or anchor, a page that is not in the sidebar,
// and a sidebar page that /llms.txt does not list.
import { existsSync } from "node:fs";
import { join } from "node:path";
import siteConfig, { docsVersion } from "../bunpress.config";

const rootDir = join(import.meta.dir, "..");
const docsDir = join(rootDir, "docs");
const outDir = join(rootDir, "dist");
const problems: string[] = [];

// Pages that are reachable but deliberately not in the sidebar.
const NOT_IN_SIDEBAR = new Set(["/"]);

function routeOf(rel: string): string {
  const r = rel.replace(/\.md$/i, "");
  if (r === "index") return "/";
  return "/" + r.replace(/\/index$/, "");
}

const pages = new Map<string, string>(); // route -> html
for await (const rel of new Bun.Glob("**/*.md").scan(docsDir)) {
  if (rel.startsWith("public/")) continue;
  const route = routeOf(rel.replace(/\\/g, "/"));
  const isIndex = /(^|\/)index\.md$/i.test(rel);
  const file = route === "/" ? "index.html" : isIndex ? join(route.slice(1), "index.html") : join(route.slice(1), "index.html");
  const path = join(outDir, file);
  if (!existsSync(path)) {
    problems.push(`${route}: no built page at dist/${file}`);
    continue;
  }
  pages.set(route, await Bun.file(path).text());
}

const ids = new Map<string, Set<string>>();
for (const [route, html] of pages) ids.set(route, new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]!)));

for (const [route, page] of pages) {
  const html = page.replace(/<script[\s\S]*?<\/script>/g, ""); // links inside scripts are strings, not links
  // 1. Container syntax that did not render (bunpress wants "::: tip", with a space, and no blank line after code-group).
  if (/<p>\s*:::/.test(html)) problems.push(`${route}: a "::: container" was shown as text (needs "::: name", with a space)`);
  // 2. Internal links and anchors.
  for (const m of html.matchAll(/href="([^"#?]*)(?:#([^"]*))?"/g)) {
    const [, rawPath = "", anchor] = m;
    if (/^[a-z]+:/i.test(rawPath) || rawPath.startsWith("//")) continue;
    if (/\.(svg|css|js|txt|png|xml|json|ico)$/.test(rawPath)) continue;
    if (rawPath.endsWith(".md")) {
      problems.push(`${route}: link to ${rawPath} ends in .md; the site has no .md pages, so write the page path, for example /guide/faq`);
      continue;
    }
    if (rawPath === "/") continue; // the site root redirects to the introduction
    const target = rawPath === "" ? route : rawPath.length > 1 ? rawPath.replace(/\/$/, "") : rawPath;
    if (!pages.has(target)) {
      problems.push(`${route}: link to ${rawPath} goes nowhere`);
      continue;
    }
    if (anchor && !ids.get(target)?.has(anchor)) problems.push(`${route}: link to ${target}#${anchor} has no such heading`);
  }
}

// 3. Sidebar coverage, and 4. llms.txt coverage.
const sidebarLinks = new Set<string>();
const walk = (v: unknown): void => {
  if (Array.isArray(v)) v.forEach(walk);
  else if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o.link === "string" && o.link.startsWith("/") && !/\.[a-z]+$/.test(o.link)) sidebarLinks.add(o.link.length > 1 ? o.link.replace(/\/$/, "") : o.link);
    Object.values(o).forEach(walk);
  }
};
walk((siteConfig as { themeConfig?: { sidebar?: unknown } }).themeConfig?.sidebar);

for (const route of pages.keys()) {
  if (!NOT_IN_SIDEBAR.has(route) && !sidebarLinks.has(route)) problems.push(`${route}: page is not in the sidebar`);
}
for (const link of sidebarLinks) {
  if (!pages.has(link)) problems.push(`sidebar: ${link} is not a page`);
}
const llmsPath = join(docsDir, "public", "llms.txt");
if (existsSync(llmsPath)) {
  const llms = await Bun.file(llmsPath).text();
  for (const link of sidebarLinks) {
    if (!pages.has(link)) continue;
    if (!llms.includes(`: ${link}\n`) && !llms.includes(`: ${link}`)) problems.push(`llms.txt: does not list ${link}`);
  }
}

// The version in the header and the tab title is the version being released, not a stale number.
for (const route of ["/guide/introduction", "/guide/migration-from-wxt"]) {
  const html = pages.get(route);
  if (html === undefined) continue;
  if (!html.includes(`extkit v${docsVersion}`)) problems.push(`${route}: the header does not show extkit v${docsVersion}`);
}

if (problems.length) {
  console.error(`Docs check found ${problems.length} problem${problems.length === 1 ? "" : "s"}:`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`Docs check passed: ${pages.size} pages, ${sidebarLinks.size} sidebar links.`);
