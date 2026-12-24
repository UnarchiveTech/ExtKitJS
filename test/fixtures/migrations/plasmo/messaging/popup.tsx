import { useState } from "react";

function IndexPopup() {
  const [data, setData] = useState("");
  return (
    <div style={{ padding: 16 }}>
      <h2>Welcome to your Plasmo Extension</h2>
      <input onChange={(e) => setData(e.target.value)} value={data} />
      <a href="https://docs.plasmo.com" target="_blank">Documentation</a>
    </div>
  );
}

export default IndexPopup;
