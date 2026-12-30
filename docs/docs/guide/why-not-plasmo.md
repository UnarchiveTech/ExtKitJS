# Why not Plasmo?

Plasmo made extension development approachable, with file-based entrypoints, content-script UIs and its own messaging and storage packages. Its repository has not had a commit since May 2025, so the question is less "why not" than "what happens to my project".

## Stay on Plasmo if

- **It works and you do not need new browser features.** An unmaintained tool keeps building what it built.
- **You use `@plasmohq/*` packages heavily.** Plasmo's messaging and storage libraries are separate packages and keep working with extkit, but you would be relying on code nobody is updating. extkit has its own typed `storage`, `rpc` and `i18n`.

## Move to extkit if

- **You need a maintained toolchain.** New Manifest V3 and Firefox changes, and new Bun and TypeScript releases, reach extkit; they will not reach Plasmo.
- **Build time matters.** On 21 of Plasmo's own examples (Plasmo 0.90.5), migrated with `extkit migrate`, cold builds were 6.3× to 33.9× faster, with the same permissions and match patterns in 19 (the other two use MAIN-world scripts, which extkit writes statically) and three projects that need a manual change (reported by warnings) ([case studies](/guide/case-studies)). On an untouched Plasmo project, extkit's best cold build was 79 ms against 1,433 ms ([benchmarks](/guide/benchmarks)).
- **You want to move gradually.** extkit builds an untouched Plasmo project directly (no files moved), so you can compare the output with Plasmo's before you migrate. Then `extkit migrate --from plasmo` moves the entrypoints and rewrites scripts.

## What to check after migrating

Plasmo-specific features are the part to review: content-script UI exports (`getStyle`, `getInlineAnchor`, `render`, ...) are wrapped by extkit's Shadow DOM runtime, and the migration prints a warning for each thing it could not convert. Read [Migrating from Plasmo](/guide/migration-from-plasmo) and test the content scripts in a browser. The Plasmo migration is checked against a project written to Plasmo's documented layout and against the untouched benchmark project; there is no case study on a large public Plasmo extension yet.
