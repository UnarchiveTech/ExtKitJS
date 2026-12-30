const api = process.env.VENDOR === "firefox" ? browser : chrome;

api.storage.local.get("count").then(({ count }) => {
  document.getElementById("count").textContent = String(count ?? 0);
});
