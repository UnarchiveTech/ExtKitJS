import { greet } from "../../src/shared";
const el = document.getElementById("app");
if (el) el.textContent = greet("popup");
