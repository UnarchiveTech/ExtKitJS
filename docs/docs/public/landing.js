// Accessible tabs (focusgroup + arrow-key fallback + hidden="until-found") and copy-button (Invoker Commands + fallback)

const copyTimers = new WeakMap();
let lastAnnouncement = "";

function reportCopy(button, ok) {
  const tip = button.nextElementSibling;
  if (!tip) return;
  clearTimeout(copyTimers.get(button));
  button.removeAttribute("data-copied");
  button.removeAttribute("data-failed");
  let message = ok ? "Copied" : "Copy failed";
  if (message === lastAnnouncement) message += "\u00A0";
  lastAnnouncement = message;
  tip.textContent = "";
  void button.offsetWidth;
  button.setAttribute(ok ? "data-copied" : "data-failed", "");
  requestAnimationFrame(() => {
    tip.textContent = message;
  });
  copyTimers.set(
    button,
    setTimeout(() => {
      button.removeAttribute("data-copied");
      button.removeAttribute("data-failed");
      tip.textContent = "";
    }, 2000),
  );
}

async function handleCopy(button, target) {
  if (!target) return;
  const text = target.matches("input, textarea") ? target.value : target.innerText.trim();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    reportCopy(button, true);
  } catch {
    reportCopy(button, false);
  }
}

document.addEventListener(
  "command",
  (event) => {
    if (typeof event.command === "string" && event.command.startsWith("--copy")) {
      void handleCopy(event.source, event.target);
    }
  },
  true,
);

if (!("CommandEvent" in window)) {
  document.addEventListener("click", (event) => {
    if (event.defaultPrevented) return;
    const btn = event.target?.closest?.('button[command^="--copy"]');
    if (!btn) return;
    const target = document.getElementById(btn.getAttribute("commandfor") || "");
    if (target) void handleCopy(btn, target);
  });
}

function initTabs() {
  for (const shell of document.querySelectorAll(".ek-tabs-shell")) {
    const tablist = shell.querySelector('[role="tablist"], [focusgroup*="tablist"]');
    if (!tablist) continue;
    const tabs = [...tablist.querySelectorAll("button")];
    const panels = [...shell.querySelectorAll('[role="tabpanel"]')];

    const selectTab = (nextTab, focusTab = false) => {
      for (const tab of tabs) {
        const active = tab === nextTab;
        tab.setAttribute("aria-selected", String(active));
        tab.toggleAttribute("focusgroupstart", active);
        if (!("focusGroup" in HTMLElement.prototype)) {
          tab.tabIndex = active ? 0 : -1;
        }
      }
      for (const panel of panels) {
        const active = panel.getAttribute("aria-labelledby") === nextTab.id;
        if (active) {
          panel.removeAttribute("hidden");
          panel.tabIndex = 0;
        } else {
          panel.setAttribute("hidden", "until-found");
          panel.removeAttribute("tabindex");
        }
      }
      nextTab.scrollIntoView({ block: "nearest", inline: "nearest" });
      if (focusTab) nextTab.focus();
    };

    for (const tab of tabs) {
      tab.setAttribute("role", "tab");
      tab.addEventListener("click", () => selectTab(tab));
      tab.addEventListener("keydown", (e) => {
        const idx = tabs.indexOf(tab);
        let nextIdx = -1;
        if (e.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
        else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + tabs.length) % tabs.length;
        else if (e.key === "Home") nextIdx = 0;
        else if (e.key === "End") nextIdx = tabs.length - 1;
        if (nextIdx >= 0) {
          e.preventDefault();
          selectTab(tabs[nextIdx], true);
        }
      });
    }

    for (const panel of panels) {
      panel.addEventListener("beforematch", () => {
        const owner = tabs.find((t) => t.id === panel.getAttribute("aria-labelledby"));
        if (owner) selectTab(owner);
      });
    }
  }
}

function applyTheme(theme) {
  const html = document.documentElement;
  html.setAttribute("data-bp-theme", theme);
  html.classList.toggle("dark", theme === "dark");
  html.classList.toggle("light", theme === "light");
}

window.toggleTheme = function toggleTheme() {
  const html = document.documentElement;
  const saved = html.getAttribute("data-bp-theme");
  const isDark =
    saved === "dark" ||
    (saved !== "light" &&
      (html.classList.contains("dark") ||
        window.matchMedia("(prefers-color-scheme: dark)").matches));
  const next = isDark ? "light" : "dark";
  applyTheme(next);
  try {
    localStorage.setItem("bunpress-theme", next);
  } catch {}
};

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initTabs);
} else {
  initTabs();
}
document.addEventListener("bp:navigated", initTabs);
