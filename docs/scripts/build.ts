// Builds the docs site into docs/dist with Bunpress's own `build` command, which also writes the page scripts
// (theme toggle, code copy, code-group tabs, mobile menu). Calling markdownToHtml/wrapInLayout ourselves does not,
// and the buttons on the site did nothing.
import { cp, mkdir, rm } from "node:fs/promises";
import { join, relative } from "node:path";

const rootDir = join(import.meta.dir, "..");
const outDir = join(rootDir, "dist");
const stageDir = join(rootDir, ".bunpress-out");
const cli = join(rootDir, "node_modules", "@stacksjs", "bunpress", "dist", "bin", "cli.js");

await rm(stageDir, { recursive: true, force: true });
const proc = Bun.spawn(["bun", cli, "build", "--dir", "docs", "--outdir", stageDir], {
  cwd: rootDir,
  stdout: "inherit",
  stderr: "inherit",
});
if ((await proc.exited) !== 0) {
  console.error("bunpress build failed");
  process.exit(1);
}

// Bunpress writes the site into <outdir>/.bunpress. Move it to dist/.
await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });
await cp(join(stageDir, ".bunpress"), outDir, { recursive: true });
await rm(stageDir, { recursive: true, force: true });

// The site root has no page of its own: send it to the introduction.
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

const pages = [...new Bun.Glob("**/*.html").scanSync(outDir)].length;
console.log(`Built ${pages} HTML pages -> ${relative(process.cwd(), outDir) || outDir}`);

// Fail the build on a dead link, a container shown as text, or a page missing from the sidebar or llms.txt.
await import("./check-docs");
