# extkit bundle

```bash
extkit bundle [dir] [--zip <path>] [--prev <manifest>]
```

Makes a folder you can hand to a store reviewer. Some stores, Firefox's AMO for example, ask for the source and the steps to reproduce your build. `bundle` builds and zips the extension (unless you pass `--zip`), then writes everything a reviewer needs next to it.

```text
$ extkit bundle
{ "bundleDir": ".extension/submission-bundle",
  "archivePath": ".extension/submission-bundle/chrome-mv3.zip",
  "archiveSha256": "2a32ce10...",
  "manifestSummaryPath": ".extension/submission-bundle/submission-manifest.json",
  "instructionsPath": ".extension/submission-bundle/BUILD_INSTRUCTIONS.md",
  "escalatedPermissions": [], "escalatedHostPermissions": [] }
```

`.extension/submission-bundle/` holds:

| File | What it is |
| :--- | :--- |
| the archive | The `.zip` or `.xpi` that you upload |
| `BUILD_INSTRUCTIONS.md` | The Bun version, the target, the archive's SHA-256, whether a lockfile exists, and the build commands (`bun install --frozen-lockfile`, `build`, `pack --from-build`) |
| `submission-manifest.json` | The name, version, declared permissions, the permissions that are new compared with the previous release, and whether the audit passed |

The escalation lists compare with the last published manifest, or with the file in `--prev`. That is the same comparison [`extkit pack`](/cli/pack) uses for its gate, but `bundle` only reports it and does not stop.

A reviewer who rebuilds from your source with these steps should get the same archive hash. For that, commit a lockfile (the instructions say when there is none) and see [Publishing](/guide/essentials/publishing) for reproducible archives.

| Flag | Meaning |
| :--- | :--- |
| `--zip <path>` | Bundle an archive you already made, instead of building |
| `--prev <manifest>` | The manifest to compare permissions with |
| `--browser, -b`, `--mv` | Target browser and manifest version |
| `--vendor-version`, `--copy-ignore`, `--compile-ignore` | Same as [`extkit build`](/cli/build) |
