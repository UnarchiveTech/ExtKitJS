// Runs inside the welcome page (`welcome.html`). Plain DOM calls and text nodes only: no innerHTML, no eval, no network.
import { WELCOME_LANGUAGES, WELCOME_STRINGS, pickWelcomeLanguage, type WelcomeKey } from "./welcome-strings";

/** What the page needs from the browser, so a test can hand in a fake. */
export interface WelcomeEnv {
  /** `browser` or `chrome`. */
  api: {
    runtime: { getManifest(): Record<string, unknown>; getURL(p: string): string; openOptionsPage?(): Promise<void> | void };
    i18n?: { getUILanguage?(): string; getMessage?(key: string, subs?: string | string[]): string };
    action?: { getUserSettings?(): Promise<{ isOnToolbar?: boolean }> };
    commands?: { getAll?(): Promise<Array<{ name?: string; shortcut?: string; description?: string }>> | void };
  };
  document: Document;
  /** `?lang=xx`, `?update=1`, `?preview=1` */
  query: URLSearchParams;
  /** Browser language when the API gives none. */
  navigatorLanguage?: string;
}

/** The text for a key: a `welcome_<key>` message from `_locales` wins, then the built-in language, then English. */
export function welcomeText(env: WelcomeEnv, lang: string, key: WelcomeKey, name: string): string {
  const custom = env.api.i18n?.getMessage?.(`welcome_${key}`, name);
  const raw = custom || (WELCOME_STRINGS[lang] ?? WELCOME_STRINGS["en"]!)[key];
  return raw.replaceAll("{name}", name);
}

/** The extension's name, with a `__MSG_x__` name looked up in `_locales`. */
export function welcomeName(env: WelcomeEnv): string {
  const raw = String(env.api.runtime.getManifest()["name"] ?? "");
  const m = /^__MSG_(.+)__$/.exec(raw);
  return (m && env.api.i18n?.getMessage?.(m[1]!)) || raw;
}

function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

const SVG = "http://www.w3.org/2000/svg";
/** Two eyes and a waving hand, drawn over the extension's own icon. */
function mascot(doc: Document, iconUrl: string | undefined): HTMLElement {
  const box = el(doc, "div", "mascot");
  if (iconUrl) {
    const img = el(doc, "img", "mascot-icon");
    img.src = iconUrl;
    img.alt = "";
    box.append(img);
  }
  const svg = doc.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 100 100");
  svg.setAttribute("class", "mascot-face");
  svg.setAttribute("aria-hidden", "true");
  for (const x of [38, 62]) {
    const eye = doc.createElementNS(SVG, "g");
    eye.setAttribute("class", "eye");
    const white = doc.createElementNS(SVG, "circle");
    for (const [k, v] of Object.entries({ cx: String(x), cy: "42", r: "7", fill: "#fff", stroke: "#222", "stroke-width": "2" })) white.setAttribute(k, v);
    const pupil = doc.createElementNS(SVG, "circle");
    for (const [k, v] of Object.entries({ cx: String(x), cy: "43", r: "3", fill: "#222" })) pupil.setAttribute(k, v);
    eye.append(white, pupil);
    svg.append(eye);
  }
  box.append(svg);
  const hand = el(doc, "span", "mascot-hand", "👋");
  hand.setAttribute("aria-hidden", "true");
  box.append(hand);
  return box;
}

/** The largest icon the manifest names, as an extension URL. */
export function largestIcon(env: WelcomeEnv): string | undefined {
  const manifest = env.api.runtime.getManifest();
  const icons = (manifest["icons"] ?? {}) as Record<string, string>;
  const custom = env.document.documentElement.getAttribute("data-mascot");
  if (custom) return env.api.runtime.getURL(custom);
  const best = Object.keys(icons).map(Number).filter(Number.isFinite).sort((a, b) => b - a)[0];
  return best === undefined ? undefined : env.api.runtime.getURL(icons[String(best)]!);
}

/** Builds the page into `env.document.body`. Resolves when the optional parts (pin hint, shortcuts) have been added. */
export async function renderWelcome(env: WelcomeEnv): Promise<void> {
  const doc = env.document;
  const name = welcomeName(env);
  const asked = env.query.get("lang");
  const lang = asked && WELCOME_STRINGS[asked] ? asked : pickWelcomeLanguage(env.api.i18n?.getUILanguage?.() || env.navigatorLanguage);
  const t = (key: WelcomeKey) => welcomeText(env, lang, key, name);
  const updated = env.query.get("update") === "1";
  doc.title = name;
  doc.documentElement.lang = lang;
  doc.documentElement.dir = lang === "ar" || lang === "he" ? "rtl" : "ltr";

  const main = el(doc, "main", "welcome");
  main.append(mascot(doc, largestIcon(env)));
  const bubble = el(doc, "div", "bubble");
  bubble.append(el(doc, "h1", "hello", t("hello")));
  main.append(bubble);

  const footer = el(doc, "p", "thanks", updated ? t("updated") : t("thanks"));
  const extras = el(doc, "div", "extras");

  const manifest = env.api.runtime.getManifest();
  if (manifest["options_ui"] || manifest["options_page"]) {
    const open = el(doc, "button", "settings", t("settings"));
    open.type = "button";
    open.addEventListener("click", () => void env.api.runtime.openOptionsPage?.());
    extras.append(open);
  }
  try {
    const commands = await env.api.commands?.getAll?.();
    const shortcuts = (commands ?? []).filter((c) => c.shortcut);
    if (shortcuts.length > 0) {
      const list = el(doc, "ul", "shortcuts");
      for (const c of shortcuts) list.append(el(doc, "li", undefined, `${c.shortcut} ${c.description ?? ""}`.trim()));
      extras.append(list);
    }
  } catch { /* commands are optional */ }

  // The pin hint is informational: shown only when the browser says the button is not on the toolbar, or in the preview.
  let showPin = env.query.get("preview") === "1";
  try {
    const settings = await env.api.action?.getUserSettings?.();
    if (settings && settings.isOnToolbar === false) showPin = true;
  } catch { /* Firefox and older Chrome have no getUserSettings */ }
  if (showPin) {
    const pin = el(doc, "div", "pin");
    pin.append(el(doc, "span", "pin-arrow", "↗"), el(doc, "span", undefined, t("pin")));
    doc.body.append(pin);
  }

  main.append(extras, footer);
  if (env.query.get("preview") === "1") {
    const picker = el(doc, "select", "lang-picker");
    for (const l of WELCOME_LANGUAGES) {
      const o = el(doc, "option", undefined, l);
      o.value = l;
      o.selected = l === lang;
      picker.append(o);
    }
    picker.addEventListener("change", () => {
      const q = new URLSearchParams(env.query);
      q.set("lang", picker.value);
      doc.defaultView?.location.assign(`?${q}`);
    });
    main.append(picker);
  }
  doc.body.replaceChildren(main, ...Array.from(doc.body.querySelectorAll(".pin")));
}

declare const chrome: WelcomeEnv["api"] | undefined;
declare const browser: WelcomeEnv["api"] | undefined;

if (typeof document !== "undefined" && document.documentElement.hasAttribute("data-extkit-welcome")) {
  const api = typeof browser !== "undefined" ? browser : chrome;
  if (api) {
    void renderWelcome({ api, document, query: new URLSearchParams(location.search), navigatorLanguage: navigator.language });
  }
}
