import { defineContentScript } from "#imports";
import { greet } from "../../src/shared";
import "./style.css";

export default defineContentScript({
  matches: ["https://example.com/*"],
  main() {
    console.log(greet("content"));
    // A marker the page can see, so a benchmark can tell the script ran (a console.log is not visible to the page).
    document.documentElement.dataset.xbRan = "1";
  },
});
