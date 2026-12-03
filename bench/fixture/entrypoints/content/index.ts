import { greet } from "../../src/shared";
import "./style.css";

export default {
  matches: ["https://example.com/*"],
  main() {
    console.log(greet("content"));
  },
};
