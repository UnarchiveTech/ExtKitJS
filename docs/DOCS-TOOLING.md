# Docs tooling

How the documentation site is built, what it depends on, and what to do if that dependency has to be replaced. This file is not part of the site (the site is built from `docs/docs/`).

## What builds the site

- **Tool:** [`@stacksjs/bunpress`](https://github.com/stacksjs/bunpress), version `^0.2.43` (0.2.43 was the latest release in December 2026).
- **Command:** `bun run build` in `docs/` runs `scripts/build.ts`, which runs `bunpress build --dir docs --outdir .bunpress-out`, moves the result from `.bunpress-out/.bunpress/` to `dist/`, adds the root redirect (`dist/index.html`, `dist/_redirects`), and then runs `scripts/check-docs.ts`.
- **Deploy:** `.github/workflows/deploy-docs.yml` runs that command from `docs/` and publishes `docs/dist`. It checks out full history (`fetch-depth: 0`) because "Last updated" on each page comes from git.
- **Config:** `docs/bunpress.config.ts`, including the sidebar.

## What we use from Bunpress

| Feature | Where | Note |
| :--- | :--- | :--- |
| Markdown to HTML, page layout, theme | `bunpress build` | `theme: "vitepress"` |
| Page scripts (theme toggle, code copy, code-group tabs, Copy page, mobile menu) | `bunpress build` | Only the command writes them. `markdownToHtml` and `wrapInLayout` do not. Our first build script called those two and the buttons did nothing |
| Search index, sitemap, `robots.txt`, `404.html` | `bunpress build` | `search`, `sitemap` and `robots` in the config |
| Per-page `og:title`, `og:url`, `og:description` | `bunpress build` | Do not set these in `head`: they repeat on every page |
| Per-page description | `description:` in a page's frontmatter | Quote the value. An unquoted colon breaks the frontmatter |
| Edit link, last-updated date | `themeConfig.editLink`, `themeConfig.lastUpdated` | The date comes from git |
| Containers and code groups | `::: warning`, `::: tip`, `::: code-group` | See the gotchas below |
| `llms.txt`, `CNAME`, assets | `docs/docs/public/` | Copied as they are |

## What we wrote ourselves

- `scripts/build.ts`: the wrapper described above.
- `scripts/check-docs.ts`: fails the build on a container shown as text, a dead internal link or anchor, a link ending in `.md`, a page missing from the sidebar, or a sidebar page missing from `llms.txt`. Bunpress checks none of the last four itself, apart from missing `.md` link targets.
- The sidebar and `llms.txt` are lists we keep by hand. Every new page needs a line in both.

## Gotchas

- `:::warning` (no space) is left as plain text and the build does not warn. Write `::: warning`. Reported as [stacksjs/bunpress#96](https://github.com/stacksjs/bunpress/issues/96).
- `::: code-group` makes tabs only when the first code fence follows on the next line.
- Link to other pages with a site path (`/guide/faq`), not a file path (`./faq.md`). `bunpress build` does resolve `.md` links, but `check-docs.ts` rejects them so that the rule is the same everywhere.
- There are no previous and next page links. Bunpress defines the labels but does not render them.
- `socialLinks` defaults to a link to the Bunpress repository. We set it to `[]`.

## Project health

When we chose this tool in December 2026: 16 stars, two active maintainers who write nearly all PRs and issues, one outside PR ever (open since October 2025 with no review), and no outside issue before #96. Plan on fixing problems here rather than waiting for upstream.

## If it has to be replaced

Everything the site needs from a replacement:

1. Markdown to HTML with code highlighting, tables, anchors on headings, and the container and code-group syntax used in the pages (only `docs/docs/guide/essentials/entrypoints.md` uses containers today).
2. The sidebar from `bunpress.config.ts`, and an "On this page" list.
3. Client-side search over the pages. The index is `search-index.json`.
4. `sitemap.xml`, `robots.txt`, `404.html`, per-page Open Graph tags, an edit link and a last-updated date.
5. Dark mode, code copy buttons, and a "Copy page as markdown" button.
6. The files in `docs/docs/public/` copied to the root, including `CNAME` and `llms.txt`, plus the root redirect to `/guide/introduction`.

`scripts/check-docs.ts` only reads the built `dist/` folder and the sidebar in the config. It will keep working with another tool if the output keeps the same layout (`dist/<route>/index.html`).
