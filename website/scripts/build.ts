import { cp, mkdir, rm } from "node:fs/promises";
import { join, relative } from "node:path";

const rootDir = join(import.meta.dir, "..");
const outDir = join(rootDir, "dist");
const sharedPublicDir = join(rootDir, "..", "docs", "docs", "public");

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

await cp(join(rootDir, "index.html"), join(outDir, "index.html"));
for (const asset of ["theme.css", "landing.js", "hero-logo.svg", "social-preview.svg"]) {
  await cp(join(sharedPublicDir, asset), join(outDir, asset));
}

await Bun.write(join(outDir, "CNAME"), "extkitjs.dev\n");
await Bun.write(
  join(outDir, "robots.txt"),
  "User-agent: *\nAllow: /\nSitemap: https://extkitjs.dev/sitemap.xml\n",
);
await Bun.write(
  join(outDir, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://extkitjs.dev/</loc>
  </url>
</urlset>
`,
);

console.log(`Built extkitjs.dev website -> ${relative(process.cwd(), outDir) || outDir}`);
