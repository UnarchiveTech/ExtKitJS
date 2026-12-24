import { useState } from "react";

import { greeting } from "./shared";

function Popup() {
  const [count, setCount] = useState(0);

  return (
    <div style={{ padding: 16, fontFamily: "system-ui" }}>
      <h1>{greeting("Plasmo")}</h1>
      <p>count: {count}</p>
      <button onClick={() => setCount((value) => value + 1)}>increment</button>
    </div>
  );
}

export default Popup;
