import { createShadowRootUi, defineAgentTool, defineContentScript } from "#imports";

export default defineContentScript({
  matches: ["https://example.com/*"],
  cssInjectionMode: "ui",
  main() {
    const ui = createShadowRootUi({
      name: "bunext-react-badge",
      css: `.badge { padding: 6px 10px; background: #111; color: #fff; }`,
      onMount(container) {
        const el = document.createElement("div");
        el.className = "badge";
        el.textContent = "Bunext React Content UI";
        container.appendChild(el);
      },
    });
    ui.mount();

    void defineAgentTool({
      name: "get_page_title",
      description: "Returns the current page title",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true, idempotentHint: true },
      execute: () => document.title,
    });
  },
});
