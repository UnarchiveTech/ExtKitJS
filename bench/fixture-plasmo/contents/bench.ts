import type { PlasmoCSConfig } from "plasmo";

import { greeting } from "../shared";
import "./bench.css";

export const config: PlasmoCSConfig = {
  matches: ["https://example.com/*"],
  run_at: "document_idle",
};

const badge = document.createElement("div");
badge.id = "extkit-bench-badge";
badge.textContent = greeting("content");
document.documentElement.append(badge);
