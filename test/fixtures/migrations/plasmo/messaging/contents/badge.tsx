import type { PlasmoCSConfig } from "plasmo";

export const config: PlasmoCSConfig = {
  matches: ["https://www.example.com/*"],
};

const Badge = () => <span style={{ position: "fixed", top: 8, right: 8 }}>Hello from Plasmo</span>;

export default Badge;
