import * as wm from "../../../src/runtime/webmcp";

(window as unknown as { wm: typeof wm }).wm = wm;
