# Frontend Frameworks

`bunext` works with vanilla TypeScript out of the box and provides first-class integrations for React, Vue, Svelte, Solid, Tailwind CSS, and UnoCSS.

## React 19 + React Compiler

Enable Bun's native React Compiler in `bunext.config.ts`:

```ts
import { defineConfig } from "bunext";

export default defineConfig({
  reactCompiler: true,
});
```

Or scaffold a React project directly:

```bash
bunx bunext init my-react-ext --template react-ts
```

## Built-in `bunext/frameworks` Plugins

Import framework adapters from `bunext/frameworks`:

```ts
import { defineConfig } from "bunext";
import {
  vuePlugin,
  sveltePlugin,
  tailwindPlugin,
  solidPlugin,
  unocssPlugin,
} from "bunext/frameworks";

export default defineConfig({
  plugins: [
    sveltePlugin(),
    tailwindPlugin(),
  ],
});
```

### Available Adapters

| Plugin | Peer Package Required | Notes |
| :--- | :--- | :--- |
| `vuePlugin(rootDir?)` | `@vue/compiler-sfc` | Compiles `.vue` SFC `<script>`, `<script setup>`, `<template>`, and `<style>` |
| `sveltePlugin(rootDir?)` | `svelte` | Compiles `.svelte` components and `.svelte.ts` / `.svelte.js` rune modules |
| `tailwindPlugin(rootDir?)` | `tailwindcss` / `bun-plugin-tailwind` | Processes Tailwind CSS v4 styles |
| `solidPlugin(rootDir?)` | `babel-preset-solid` / `@babel/core` | Compiles SolidJS JSX |
| `unocssPlugin(rootDir?)` | `@unocss/core` | Generates atomic UnoCSS utilities |
