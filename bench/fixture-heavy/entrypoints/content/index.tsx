import { defineContentScript } from "#imports";
import { mountPanel } from "../../panel/mount";
import "../../panel/panel.css";

export default defineContentScript({
  matches: ["https://example.com/*"],
  main() {
    mountPanel();
  },
});
