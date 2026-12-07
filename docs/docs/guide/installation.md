# Quickstart: Your First Extension in 2 Minutes

This guide walks you from an empty folder to a live extension running in Chrome or Firefox.

## 1. Install Bun

ExtKitJS runs on **Bun 1.4.0+**. Check if you already have it:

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

## 2. Create a New Project

Run `extkit init` and pick a template:

```bash
bunx extkitjs init my-extension --template vanilla-ts
cd my-extension
bun install
```

### Pick Your Template

| Template | Best for |
| :--- | :--- |
| `vanilla-ts` | Simple TypeScript extension (great for beginners) |
| `react-ts` | React 19 with React Compiler enabled |
| `svelte-ts` | Svelte 5 extension |
| `vue-ts` | Vue 3 extension |
| `solid-ts` | SolidJS extension |
| `webmcp` | Exposing AI-agent tools on `navigator.modelContext` |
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
│   ├── content.ts         # Script injected into web pages
│   └── popup/
│       ├── index.html     # Toolbar popup UI
│       └── main.ts
├── public/                # Static files & icons (copied as-is)
├── locales/               # Optional translations (en.json, etc.)
├── extkit.config.ts       # Extension settings & manifest overrides
└── package.json
```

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
