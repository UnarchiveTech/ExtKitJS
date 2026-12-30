# Storage

`extkit` provides a typed `storage` helper wrapping `browser.storage` / `chrome.storage` with an automatic in-memory fallback for `bun test` environments, plus schema versioning/migrations and optional AES-GCM obfuscation.

## Differences from WXT Storage

`extkit`'s `storage` mirrors WXT's `defineItem` ergonomics for common cases, with a few differences:
- **No `init`, `debug`, or `getMeta()` API:** Options are `{ fallback, version?, migrations?, onMigrationComplete? }`.
- **`fallback` is required (not `null` by default):** Always pass an explicit `fallback` value.
- **`defineSecureItem` is obfuscation, not secrecy:** The encryption `password` lives inside your compiled client bundle, so any user/attacker inspecting the extension bundle can extract it. Never rely on `defineSecureItem` for true secret storage.

## Defining Storage Items & Migrations

```ts
import { storage } from "#imports";

const themeItem = storage.defineItem<"light" | "dark">("local:theme", {
  fallback: "light",
});

const prefsItem = storage.defineItem<{ theme: string; density: string }>("sync:prefs", {
  fallback: { theme: "light", density: "comfortable" },
  version: 2,
  migrations: {
    2: (v1) => ({ ...v1, density: "compact" }),
  },
  onMigrationComplete(value, version) {
    console.log(`Migrated prefs to v${version}`, value);
  },
});
```

### Supported Storage Areas

Prefix keys with `<area>:<key>`:
- `local:` (default if no prefix is given)
- `sync:`
- `session:`
- `managed:`

## Reading, Writing & Watching

```ts
const theme = await themeItem.getValue();
await themeItem.setValue("dark");

const unwatch = themeItem.watch((newValue, oldValue) => {
  console.log(`Theme changed: ${oldValue} -> ${newValue}`);
});

await themeItem.removeValue();
unwatch();
```

`watch` also fires for changes made in other tabs, the background and popups. It listens to `chrome.storage.onChanged` for the item's area, so you do not need your own listener for cross-tab sync. Calling `unwatch()` stops it.

## React Hook (`extkitjs/react`)

```ts
import { useStorage } from "extkitjs/react";

const [theme, setTheme, removeTheme] = useStorage(themeItem, "light");
// Also accepts Plasmo-style string keys: useStorage("local:theme", "light")
```

## See also

- [Content Scripts](/guide/essentials/content-scripts)
