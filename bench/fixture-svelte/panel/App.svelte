<script lang="ts">
  import { all } from "../src/components";
  let count = $state(0);
  const total = $derived(all.length + count);
</script>

<main>
  <h1>Svelte popup bench</h1>
  <button onclick={() => count++}>{total}</button>
</main>

<style>
  main { padding: 8px; font: 14px system-ui; }
</style>
