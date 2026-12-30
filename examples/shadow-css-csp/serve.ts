/**
 * Serves the page the Shadow CSS probe runs on, at http://localhost:4173.
 *   /        no CSP
 *   /strict  `style-src 'none'`: the page itself may not use any styles
 * Run: bun examples/shadow-css-csp/serve.ts
 */
const PAGE = (title: string) => `<!doctype html>
<html><head><meta charset="utf-8"><title>${title}</title></head>
<body style="font: 16px system-ui; margin: 24px">
<h1>${title}</h1>
<p>A green box with "STYLED" should appear at the top left, injected by the extension.</p>
<p><a href="/">no CSP</a> | <a href="/strict">strict style-src</a></p>
</body></html>`;

export function handle(req: Request): Response {
  const url = new URL(req.url);
  const headers: Record<string, string> = { "content-type": "text/html; charset=utf-8" };
  if (url.pathname === "/strict") {
    headers["content-security-policy"] = "default-src 'none'; style-src 'none'";
    return new Response(PAGE("Strict CSP page (style-src 'none')"), { headers });
  }
  if (url.pathname === "/") return new Response(PAGE("Page without CSP"), { headers });
  return new Response("Not found", { status: 404 });
}

if (import.meta.main) {
  const server = Bun.serve({ port: 4173, hostname: "127.0.0.1", fetch: handle });
  console.log(`Probe pages: http://localhost:${server.port}/ and http://localhost:${server.port}/strict`);
}
