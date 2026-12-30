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

function getPageMarkdownText() {
  const article = document.querySelector("article.bp-doc");
  if (!article) return "";
  const clone = article.cloneNode(true);
  clone.querySelectorAll(".copy-code-button, .copy-page-dropdown").forEach((el) => el.remove());

  function walkNode(node) {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent || "";
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const tag = node.tagName.toLowerCase();
    const children = () => Array.from(node.childNodes).map(walkNode).join("");
    switch (tag) {
      case "h1": return `# ${node.textContent.trim()}\n\n`;
      case "h2": return `## ${node.textContent.trim()}\n\n`;
      case "h3": return `### ${node.textContent.trim()}\n\n`;
      case "h4": return `#### ${node.textContent.trim()}\n\n`;
      case "p": return `${children().trim()}\n\n`;
      case "pre": {
        const code = node.querySelector("code");
        const lang = code?.className?.match(/language-(\w+)/)?.[1] || "";
        return `\`\`\`${lang}\n${(code?.textContent || node.textContent || "").trim()}\n\`\`\`\n\n`;
      }
      case "code":
        return node.parentElement?.tagName.toLowerCase() === "pre" ? "" : `\`${node.textContent}\``;
      case "strong":
      case "b": return `**${children()}**`;
      case "em":
      case "i": return `*${children()}*`;
      case "a": return `[${children()}](${node.getAttribute("href") || ""})`;
      case "ul":
      case "ol": return `${children()}\n`;
      case "li": return `- ${children().trim()}\n`;
      case "blockquote": return `> ${children().trim()}\n\n`;
      default: return children();
    }
  }

  return `# ${document.querySelector("h1")?.textContent?.trim() || document.title}\nSource: ${window.location.href}\n\n${walkNode(clone)}`.trim();
}

window.toggleCopyPageDropdown = function toggleCopyPageDropdown(event) {
  event?.preventDefault();
  event?.stopPropagation();
  const dropdown = document.getElementById("copy-page-dropdown") || document.querySelector(".copy-page-dropdown");
  if (dropdown) dropdown.classList.toggle("open");
};

window.copyPageDirect = async function copyPageDirect(event) {
  event?.preventDefault();
  event?.stopPropagation();
  const btn = event?.currentTarget || document.querySelector(".copy-page-main");
  const textEl = btn?.querySelector(".button-text");
  try {
    await navigator.clipboard.writeText(getPageMarkdownText());
    if (btn && textEl) {
      btn.classList.add("copied");
      textEl.textContent = "Copied!";
      setTimeout(() => {
        btn.classList.remove("copied");
        textEl.textContent = "Copy page";
      }, 2000);
    }
  } catch {}
};

window.copyPageAsMarkdown = async function copyPageAsMarkdown(event) {
  event?.preventDefault();
  event?.stopPropagation();
  try {
    await navigator.clipboard.writeText(getPageMarkdownText());
  } catch {}
  const dropdown = document.getElementById("copy-page-dropdown") || document.querySelector(".copy-page-dropdown");
  if (dropdown) dropdown.classList.remove("open");
};

window.viewAsMarkdown = function viewAsMarkdown(event) {
  event?.preventDefault();
  event?.stopPropagation();
  const md = getPageMarkdownText();
  const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
  window.open(URL.createObjectURL(blob), "_blank", "noopener");
  const dropdown = document.getElementById("copy-page-dropdown") || document.querySelector(".copy-page-dropdown");
  if (dropdown) dropdown.classList.remove("open");
};

document.addEventListener("click", (event) => {
  const dropdown = document.getElementById("copy-page-dropdown") || document.querySelector(".copy-page-dropdown");
  if (dropdown && !dropdown.contains(event.target)) {
    dropdown.classList.remove("open");
  }
});

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initTabs);
} else {
  initTabs();
}
document.addEventListener("bp:navigated", initTabs);
