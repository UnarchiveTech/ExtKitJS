import { createRoot } from "react-dom/client";
import { App } from "./App";

/** Mount the panel into the page. The same code runs in every framework's build of this fixture. */
export function mountPanel(): void {
  const host = document.createElement("div");
  host.id = "xb-root";
  document.body.append(host);
  createRoot(host).render(<App />);
}
