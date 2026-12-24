const badge = document.createElement("div");
badge.className = "tab-counter-badge";
badge.textContent = `tabs: ${process.env.VENDOR}`;
document.body.append(badge);
