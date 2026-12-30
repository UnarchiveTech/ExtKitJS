---
description: "Install ExtKitJS with Bun, create a project with extkit init, and run your first build for Chrome or Firefox."
---

# Quickstart: Your First Extension in 2 Minutes

This guide walks you from an empty folder to a live extension running in Chrome or Firefox. Everything works by hand: the AI features (MCP, agent tools) are optional extras, and you can ignore them. When the extension runs, [Your First Extension](/guide/first-extension) is the next page.

## 1. Install Bun

ExtKitJS runs on **Bun 1.5.0+**. Check if you already have it:

```bash
bun --version
```

If not, install Bun from [bun.sh](https://bun.sh):

```bash
# macOS / Linux
curl -fsSL https://bun.sh/install | bash

# Windows (PowerShell)
powershell -c "irm bun.sh/install.ps1 | iex"
```

### Using npm, `npx` or a Node-based CI image

The build tool needs Bun, but you do not have to switch your whole project. `npx extkitjs ...` and npm scripts run a small Node launcher that finds Bun and hands over; if Bun is missing it prints how to install it (exit code `127`). In CI, add a Bun setup step:

```yaml
- uses: oven-sh/setup-bun@v2
- run: bunx extkitjs build
```

**Deno** can start the same launcher (`deno run -A npm:extkitjs build`, or `deno task`). It works the same way, Bun still does the build, and the launcher prints a warning that Deno is not an officially supported runtime (silence it with `EXTKIT_NO_RUNTIME_WARNING=1`). It has only been checked through the launcher's detection logic, not on a Deno release.

See the repository's `docs/NODE_SUPPORT.md` for the reasoning and what is not supported.

## 2. Create a New Project

Run `extkit init` and pick a template:

```bash
bunx extkitjs@canary init my-extension --template vanilla-ts
cd my-extension
bun install
```

`@canary` is there because ExtKitJS is still in its 1.0 pre-release: that tag is the newest build, and plain `bunx extkitjs` can pick an older one. After `bun install` the project has its own copy and its scripts (`bun run dev`, `bun run build`) need no tag. This note goes away at 1.0.

If npm is slow or unavailable, every canary is also a prerelease on [GitHub Releases](https://github.com/UnarchiveTech/ExtKitJS/releases), with a SHA-256 file next to the tarball. The newest one always has the same link:

```bash
bun add https://github.com/UnarchiveTech/ExtKitJS/releases/download/canary/extkitjs-canary.tgz
```

A GitHub install has no npm provenance and `bun update` does not pick up a newer canary from it; run the command again to update. The ten newest numbered releases (`canary-N`) are kept.

Once the `create-extkitjs` package is published, `bun create extkitjs my-extension` does the same in one command and accepts the same options.

### Pick Your Template

| Template | Best for |
| :--- | :--- |
| `vanilla-ts` | Simple TypeScript extension (great for beginners) |
| `react-ts` | React 19 with React Compiler enabled |
| `svelte-ts` | Svelte 5 extension |
| `vue-ts` | Vue 3 extension |
| `solid-ts` | SolidJS extension |
| `webmcp` | Exposing AI-agent tools through W3C WebMCP |
| `workflow` | Multi-context typed RPC starter |

## 3. Start Coding with Live Reload

Run the dev server and automatically open a browser with your extension loaded:

```bash
bun run dev
```

*(Under the hood, this runs `extkit dev --open`.)*

### Loading Manually in Chrome (if needed)

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select the `dist/chrome-mv3` folder inside your project.

Any edit you make in `entrypoints/` will rebuild automatically in milliseconds.

## 4. Understand Your Project Folder

```text
my-extension/
├── entrypoints/
│   ├── background.ts      # Background service worker
│   └── popup/
│       ├── index.html     # Toolbar popup UI
│       └── main.ts
├── locales/               # Optional translations (en.json, etc.)
├── extkit.config.ts       # Extension settings & manifest overrides
└── package.json
```

Add more as you need them: `entrypoints/<name>.content.ts` for a script that runs on web pages, `public/` for icons and other files copied as they are. [Your First Extension](/guide/first-extension) adds a content script.

## 5. Build & Package for Stores

When you're ready to test a production build or upload to the Chrome Web Store / Firefox Add-ons:

```bash
# Build for Chrome (default)
bunx extkit build

# Build for multiple browsers at once
bunx extkit build --targets chrome-mv3,firefox-mv2,safari-mv3

# Check for common store-review blockers
bunx extkit audit

# Create a ready-to-upload .zip / .xpi archive
bunx extkit pack
```

## Next Steps

- [Have an existing extension? Migrate in 3 steps](/guide/migration-from-wxt)
- [Learn how entrypoints work](/guide/essentials/entrypoints)
- [Configure your manifest & browsers](/guide/essentials/configuration)

## See also

- [Introduction](/guide/introduction)
- [Project Structure](/guide/essentials/project-structure)
- [extkit init](/cli/init)
- [Upgrading](/guide/upgrading)
