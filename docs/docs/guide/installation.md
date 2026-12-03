# Installation

## Prerequisites

- **Bun 1.4.0+** (`bun --version`)

> [!TIP]
> `bunext` uses Bun-native APIs (`Bun.build`, `Bun.Image`, `Bun.JSONC`, `Bun.TOML`), so Node.js is not required.

## Scaffold a New Project

Create a new extension with `bunext init`:

```bash
bunx bunext init my-extension --template vanilla-ts
cd my-extension
bun install
```

### Available Templates

| Template | Stack | Includes |
| :--- | :--- | :--- |
| `vanilla-ts` | TypeScript | `background.ts`, `popup.html`, `bunext.config.ts` |
| `react-ts` | React 19 | `reactCompiler: true`, TSX popup, TypeScript config |
| `webmcp` | TypeScript + WebMCP | Content script registering `defineAgentTool()` |

## Project Structure

A typical `bunext` project looks like this:

```text
my-extension/
├── entrypoints/
│   ├── background.ts
│   ├── content.ts
│   └── popup/
│       ├── index.html
│       └── main.ts
├── assets/
│   └── icon.png
├── locales/
│   └── en.json
├── bunext.config.ts
└── package.json
```

## TypeScript & `#imports` Setup

Run `bunext prepare` to generate `.bunext/types/imports.d.ts` (including typed `I18nMessageKey` keys from your `locales/` files):

```bash
bunx bunext prepare
```

Add `#imports` to your `tsconfig.json` `paths` (generated automatically by `bunext init`) so you can import helpers cleanly across contexts:

```ts
import { defineBackground, storage, i18n } from "#imports";
```

## Recommended `package.json` Scripts

```json
{
  "scripts": {
    "dev": "bunext dev --open",
    "build": "bunext build",
    "build:firefox": "bunext build --browser firefox",
    "pack": "bunext pack",
    "test": "bunext test",
    "audit": "bunext audit",
    "prepare": "bunext prepare"
  }
}
```
