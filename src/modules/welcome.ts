// `extkitjs/modules/welcome`: a welcome page for first install, with the extension's own icon as an animated mascot.
import { existsSync } from "node:fs";
import { extname, isAbsolute, join, resolve } from "node:path";
import { addPlugin, emitFile, isDevelopment } from "../modules";
import type { ExtkitModule } from "../types";

export interface WelcomeOptions {
  /** Turn the module off without removing it. Default `true`. */
  enabled?: boolean;
  /** Open the page when the extension is installed. Default `true`. */
  openOnInstall?: boolean;
  /** Also open it (as "<name> was updated") after an update. Default `false`. */
  openOnUpdate?: boolean;
  /** Open it in `extkit dev` builds too. Default `false`, so reloads while you work stay quiet. */
  openInDevelopment?: boolean;
  /** An image (SVG, PNG, ...) to use instead of the extension's icon, relative to the project. */
  mascot?: string;
}

const PAGE_FILE = "welcome.html";
const SCRIPT_FILE = "welcome.js";
const STYLE_FILE = "welcome.css";
const MASCOT_EXT = new Set([".svg", ".png", ".webp", ".gif", ".jpg", ".jpeg"]);

/** The page. No inline script or style: an extension page's security policy forbids both. */
export function welcomePageHtml(mascotFile?: string): string {
  return `<!doctype html>
<html data-extkit-welcome${mascotFile ? ` data-mascot="${mascotFile}"` : ""}>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title></title><link rel="stylesheet" href="${STYLE_FILE}"></head>
<body><script src="${SCRIPT_FILE}"></script></body>
</html>
`;
}

export const WELCOME_CSS = `html{color-scheme:light dark}
body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;background:Canvas;color:CanvasText}
.welcome{display:grid;justify-items:center;gap:16px;text-align:center;padding:24px;max-width:36rem}
.mascot{position:relative;width:128px;height:128px;animation:bob 2.4s ease-in-out infinite}
.mascot:not(:has(.mascot-icon)){background:#6c63ff;border-radius:50%}
.mascot-icon{width:100%;height:100%;object-fit:contain}
.mascot-face{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
.eye circle:last-child{animation:look 4s ease-in-out infinite}
.mascot-hand{position:absolute;right:-28px;top:-6px;font-size:40px;transform-origin:70% 70%;animation:wave 1.6s ease-in-out infinite}
.bubble{position:relative;background:color-mix(in srgb,CanvasText 8%,Canvas);border-radius:18px;padding:8px 28px}
.bubble::before{content:"";position:absolute;left:50%;top:-10px;margin-left:-10px;border:10px solid transparent;border-top:0;border-bottom-color:color-mix(in srgb,CanvasText 8%,Canvas)}
.hello{margin:0;font-size:2rem}
.thanks{margin:0;opacity:.75}
.extras{display:grid;gap:8px;justify-items:center}
.settings{font:inherit;padding:6px 14px;border-radius:8px;border:1px solid color-mix(in srgb,CanvasText 30%,Canvas);background:transparent;color:inherit;cursor:pointer}
.shortcuts{margin:0;padding:0;list-style:none;opacity:.8}
.pin{position:fixed;top:12px;right:16px;display:flex;gap:6px;align-items:center;padding:8px 12px;border-radius:12px;background:color-mix(in srgb,CanvasText 10%,Canvas);font-size:.9rem;pointer-events:none}
.pin-arrow{font-size:1.4rem;animation:nudge 1.2s ease-in-out infinite}
.lang-picker{margin-top:8px}
@keyframes bob{50%{transform:translateY(-8px)}}
@keyframes wave{0%,60%,100%{transform:rotate(0)}10%,30%{transform:rotate(14deg)}20%,40%{transform:rotate(-8deg)}50%{transform:rotate(10deg)}}
@keyframes look{0%,100%{transform:translateX(0)}30%{transform:translateX(2px)}60%{transform:translateX(-2px)}}
@keyframes nudge{50%{transform:translate(3px,-3px)}}
@media (prefers-reduced-motion:reduce){.mascot,.eye circle,.mascot-hand,.pin-arrow{animation:none}}
`;

/** The code added to the background script. It uses only `runtime.onInstalled` and `tabs.create`, which need no permission. */
export function welcomeTriggerCode(opts: { install: boolean; update: boolean }): string {
  return `
;(function(){var b=globalThis.browser||globalThis.chrome;if(!b||!b.runtime||!b.runtime.onInstalled)return;
b.runtime.onInstalled.addListener(function(d){
var install=d&&d.reason==="install",update=d&&d.reason==="update";
if(!(install&&${opts.install})&&!(update&&${opts.update}))return;
var go=function(){b.tabs.create({url:b.runtime.getURL("${PAGE_FILE}"+(update?"?update=1":""))})};
var m=b.management;
if(m&&m.getSelf){try{Promise.resolve(m.getSelf()).then(function(i){if(!i||i.installType!=="admin")go()},go)}catch(e){go()}}else go()
})})();
`;
}

const BACKGROUND_FILE = /[\\/]entrypoints[\\/]background(?:\.|[\\/]index\.)(?:ts|js|mts|mjs)$/;

function pageScriptEntry(): string {
  for (const name of ["welcome-page.ts", "welcome-page.js"]) {
    const p = join(import.meta.dir, name);
    if (existsSync(p)) return p;
  }
  throw new Error("The welcome page script (welcome-page) was not found next to the module.");
}

/**
 * Adds a welcome page (`welcome.html`) that opens on first install: a waving mascot made from the extension's icon, "hello" in the
 * browser's language, "thanks for installing <name>", and a hint to pin the toolbar button. Texts come from a built-in table of
 * languages; a `welcome_hello`, `welcome_thanks`, `welcome_pin`, `welcome_settings` or `welcome_updated` message in `_locales` replaces one.
 * Open `welcome.html?preview=1` from `extkit dev` to see it with a language picker.
 */
export function welcome(options: WelcomeOptions = {}): ExtkitModule {
  return {
    name: "extkitjs/modules/welcome",
    setup(config) {
      if (options.enabled === false) return;
      let mascotFile: string | undefined;
      if (options.mascot) {
        const src = isAbsolute(options.mascot) ? options.mascot : resolve(config.rootDir, options.mascot);
        const ext = extname(src).toLowerCase();
        if (!existsSync(src)) throw new Error(`Welcome mascot not found: ${src}.`);
        if (!MASCOT_EXT.has(ext)) throw new Error(`Welcome mascot ${options.mascot} is ${ext || "an unknown type"}; use SVG, PNG, WebP, GIF or JPG.`);
        mascotFile = `welcome-mascot${ext}`;
        emitFile(config, mascotFile, async () => await Bun.file(src).bytes());
      }
      emitFile(config, PAGE_FILE, welcomePageHtml(mascotFile));
      emitFile(config, STYLE_FILE, WELCOME_CSS);
      emitFile(config, SCRIPT_FILE, async () => {
        const out = await Bun.build({ entrypoints: [pageScriptEntry()], target: "browser", format: "iife", minify: true });
        if (!out.success || !out.outputs[0]) throw new Error(`The welcome page script did not build: ${out.logs.map((l) => l.message).join("; ")}`);
        return await out.outputs[0].text();
      });

      const install = options.openOnInstall ?? true;
      const update = options.openOnUpdate ?? false;
      if ((!install && !update) || (isDevelopment(config) && !options.openInDevelopment)) return;
      const code = welcomeTriggerCode({ install, update });
      addPlugin(config, {
        name: "extkit-welcome-trigger",
        setup(build) {
          build.onLoad({ filter: BACKGROUND_FILE }, async (args) => {
            if (args.path.includes("node_modules") || !args.path.startsWith(config.rootDir)) return undefined;
            const text = await Bun.file(args.path).text();
            const loader = /\.(?:ts|mts)$/.test(args.path) ? "ts" : "js";
            return { contents: text + code, loader };
          });
        },
      });
    },
  };
}

export default welcome;
