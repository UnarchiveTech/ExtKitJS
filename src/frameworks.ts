// Build plugins for the frameworks extkit supports (the `extkitjs/frameworks` entry). The code is in `./frameworks/`, one file per framework.
export { vuePlugin } from "./frameworks/vue";
export { sveltePlugin } from "./frameworks/svelte";
export { solidPlugin } from "./frameworks/solid";
export { unocssPlugin } from "./frameworks/unocss";
export { loadBunTailwindPlugin, compileTailwindStylesheet, tailwindPlugin } from "./frameworks/tailwind";
export { loadAutoFrameworkPlugins } from "./frameworks/auto";
export { packedLocalesPlugin } from "./frameworks/packed-locales";
