import type { PlasmoCSConfig } from "plasmo";

import { mountPanel } from "../panel/mount";
import "../panel/panel.css";

export const config: PlasmoCSConfig = {
  matches: ["https://example.com/*"],
  run_at: "document_idle",
};

mountPanel();
