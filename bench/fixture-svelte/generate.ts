// Writes src/ (git-ignored): 150 small Svelte 5 components and the index the popup imports. With shiki (15 languages)
// and zod in the popup, the dev build is about 3 MB. Run by the bench; safe to run again.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const OUT = join(import.meta.dir, "src", "components");
const N = 150;
rmSync(join(import.meta.dir, "src"), { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

for (let i = 0; i < N; i++) {
  writeFileSync(
    join(OUT, `C${i}.svelte`),
    `<script lang="ts">
  let { label = "item ${i}" }: { label?: string } = $props();
  let n = $state(${i});
  const double = $derived(n * 2);
</script>

<div class="c${i}"><button onclick={() => n++}>{label}: {n} / {double}</button></div>

<style>
  .c${i} { padding: ${i % 7}px; }
</style>
`,
  );
}
writeFileSync(
  join(OUT, "index.ts"),
  Array.from({ length: N }, (_, i) => `import C${i} from "./C${i}.svelte";`).join("\n") +
    `\nexport const all = [${Array.from({ length: N }, (_, i) => `C${i}`).join(", ")}];\n`,
);
