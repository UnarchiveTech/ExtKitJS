import { useState } from "react";
import { i18n } from "#imports";

export function App() {
  const [count, setCount] = useState(0);
  return (
    <main className="popup-card">
      <h1>{i18n.t("popupTitle")}</h1>
      <button className="popup-btn" onClick={() => setCount((c) => c + 1)}>
        Count: {count}
      </button>
    </main>
  );
}
