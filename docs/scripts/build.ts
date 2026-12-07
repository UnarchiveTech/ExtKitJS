import { cp, mkdir, rm } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import {
  buildSearchIndex,
  buildSitemap,
  generateRobotsTxt,
  markdownToHtml,
  wrapInLayout,
} from "@stacksjs/bunpress";
import siteConfig from "../bunpress.config";

const rootDir = join(import.meta.dir, "..");
const docsDir = join(rootDir, "docs");
const outDir = join(rootDir, "dist");
const publicDir = join(docsDir, "public");

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

const glob = new Bun.Glob("**/*.md");
const markdownFiles: string[] = [];

for await (const rel of glob.scan(docsDir)) {
  const normalized = rel.replace(/\\/g, "/");
  if (normalized.startsWith("public/")) continue;
  markdownFiles.push(normalized);
}

for (const rel of markdownFiles) {
  const srcPath = join(docsDir, rel);
  const raw = await Bun.file(srcPath).text();
  const routeRel = rel.replace(/\.md$/i, "");
  const isIndex = routeRel === "index" || routeRel.endsWith("/index");
  const currentPath =
    routeRel === "index"
      ? "/"
      : isIndex
        ? `/${routeRel.slice(0, -"/index".length)}/`
        : `/${routeRel}`;

  const { html, frontmatter } = await markdownToHtml(raw, docsDir);
  const layout = frontmatter?.layout || "doc";
  const pageHtml = await wrapInLayout(html, siteConfig as any, currentPath, layout, frontmatter, {
    sourceFile: srcPath,
    docsDir,
  });

  const outRel = isIndex ? `${routeRel}.html` : join(routeRel, "index.html");
  const outPath = join(outDir, outRel);
  await mkdir(dirname(outPath), { recursive: true });
  await Bun.write(outPath, pageHtml);
}

if (siteConfig.sitemap?.enabled) {
  const sitemapXml = await buildSitemap(docsDir, siteConfig as any);
  await Bun.write(join(outDir, "sitemap.xml"), sitemapXml);
}
if (siteConfig.robots?.enabled) {
  await generateRobotsTxt(outDir, siteConfig as any);
}
if (siteConfig.search?.enabled) {
  const records = await buildSearchIndex(docsDir, siteConfig as any);
  await Bun.write(join(outDir, "search-index.json"), JSON.stringify(records));
}

await cp(publicDir, outDir, { recursive: true });

const rootRedirectHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="refresh" content="0; url=/guide/introduction">
  <link rel="canonical" href="https://docs.extkitjs.dev/guide/introduction">
  <title>ExtKitJS Documentation</title>
  <script>location.replace("/guide/introduction" + location.search + location.hash);</script>
</head>
<body>
  <p>Redirecting to <a href="/guide/introduction">ExtKitJS Documentation</a>...</p>
</body>
</html>
`;
await Bun.write(join(outDir, "index.html"), rootRedirectHtml);
await Bun.write(join(outDir, "_redirects"), "/ /guide/introduction 302\n");

console.log(`Built ${markdownFiles.length} documentation pages -> ${relative(process.cwd(), outDir) || outDir}`);
