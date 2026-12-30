import { defineContentScript, createShadowRootUi } from "../../../src/runtime/runtime";

/**
 * Mounts a Shadow DOM UI whose only styling comes from `css`, then reports how the styles were applied and whether
 * the browser actually painted them. The test page (see ../serve.ts) serves the same body with and without a strict
 * `style-src` CSP, so the two pages show whether the CSP blocks the extension's styles.
 */
export default defineContentScript({
  matches: ["http://localhost/*"],
  runAt: "document_idle",
  main() {
    const ui = createShadowRootUi({
      name: "shadow-css-probe",
      position: "overlay",
      css: `.probe { background: rgb(22, 163, 74); color: white; padding: 12px 16px; font: 600 16px/1.4 system-ui, sans-serif; }`,
      onMount(container, shadow) {
        const box = document.createElement("div");
        box.className = "probe";
        container.appendChild(box);

        const adopted = (shadow as ShadowRoot & { adoptedStyleSheets?: unknown[] }).adoptedStyleSheets?.length ?? 0;
        const styleElements = shadow.querySelectorAll("style").length;
        const painted = getComputedStyle(box).backgroundColor === "rgb(22, 163, 74)";
        const mode = adopted > 0 ? "adoptedStyleSheets" : styleElements > 0 ? "<style> element" : "none";

        box.textContent = `${painted ? "STYLED" : "NOT STYLED"} | mode: ${mode}`;
        console.log(`[shadow-css-probe] ${box.textContent} (adopted=${adopted}, style elements=${styleElements})`);
      },
    });
    ui.mount();
  },
});
