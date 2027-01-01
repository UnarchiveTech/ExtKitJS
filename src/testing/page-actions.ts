// What a test does on an open page of the extension: find an element by its text, its label or its role, wait for it, click it, fill it
// in. The work is done by one function that runs inside the page, so it is the same in Chrome and in Firefox.

/** Text to match: a string (a part of the text, ignoring case; the whole of it with `exact`), or a RegExp tested against the text. */
export type TextPattern = string | RegExp;

/** An element, by CSS selector, or by what a person sees. `label`, `text` and `role` match what the page shows; `testId` matches `data-testid`. */
export type PageTarget =
  | string
  | {
      /** The text of a form field's `<label>`, its `aria-label` or `aria-labelledby`. */
      label?: TextPattern;
      /** The text the element shows. The innermost element that has it. */
      text?: TextPattern;
      /** An ARIA role (`button`, `link`, `textbox`, `checkbox`, `heading`, ...), explicit or implied by the tag. */
      role?: string;
      /** With `role`: the accessible name (its label or text). */
      name?: TextPattern;
      testId?: string;
      /** A CSS selector. Can be combined with the other fields, which then narrow what it finds. */
      css?: string;
      /** Keep only the elements whose text contains this (a string) or matches it (a RegExp). Unlike `text`, it keeps the outer element, not the innermost. */
      hasText?: TextPattern;
      /** Look only inside the element this other target finds (it must find one: add `nth` to it if it finds several). */
      within?: PageTarget;
      /**
       * Which match to use when the target finds several: a position from 0 (negative counts from the end: -1 is the last), `"first"` or `"last"`. Without it, an action on a
       * target that finds more than one element is an error that lists them, so a test cannot act on the wrong one by accident.
       */
      nth?: number | "first" | "last";
      /**
       * Also look inside closed shadow roots (a content script's `attachShadow({ mode: "closed" })` is out of reach of the page's own JavaScript). The browser's debugging
       * protocol finds the roots. Open shadow roots are always searched. Default: false.
       */
      pierce?: boolean;
      /** Match the whole text instead of a part of it, ignoring case. Default: false. Does not apply to a RegExp. */
      exact?: boolean;
      /** Also match elements that are not visible. Default: false. */
      hidden?: boolean;
    };

import { createExpect, type PageAssertions, type PageExpectOptions } from "./page-expect";
import { sleep } from "./sleep";
import type { TestKeyboard, TestMouse } from "./real-input";

export interface PageActionOptions {
  /** How long to wait for the element, in milliseconds. Default: 4000. */
  timeoutMs?: number;
}

export interface TestPageActions {
  /** True when an element matches now (visible, unless the target says `hidden`). */
  find(target: PageTarget): Promise<boolean>;
  /** How many elements match now. */
  count(target: PageTarget): Promise<number>;
  /** Waits until an element matches (`state: "visible"`, the default), none does (`"hidden"`), or the element has stopped moving (`"stable"`: a slide-in or a scroll that has finished; it is also scrolled into view). */
  waitFor(target: PageTarget, options?: PageActionOptions & { state?: "visible" | "hidden" | "stable" }): Promise<void>;
  /**
   * Waits for the element, then clicks it. By default the click is made by the page (`el.click()`), which fires its handlers whatever is on top of the
   * element. With `real: true` the browser's own pointer is moved to the element's centre and pressed, `:hover` and focus behave as for a person, and an
   * element that something covers is an error that names what covers it (instead of a click that lands on the cover and seems to have worked).
   * A target that finds several elements is an error that lists them: narrow it, or pick one with `nth`.
   * `button: "right"` (the context menu) or `"middle"` is always a real click, whether or not `real` is set.
   */
  click(target: PageTarget, options?: PageActionOptions & { real?: boolean; button?: "left" | "middle" | "right" }): Promise<void>;
  /** Waits for the element, scrolls it into view and moves the real pointer onto it (`:hover`, `mouseover`, tooltips and menus follow). */
  hover(target: PageTarget, options?: PageActionOptions): Promise<void>;
  /** Waits for the element, scrolls it into view, and gives its box in CSS pixels from the top left of the viewport (what `mouse` takes). */
  boundingBox(target: PageTarget, options?: PageActionOptions): Promise<{ x: number; y: number; width: number; height: number }>;
  /** The browser's own mouse, for what `click` cannot do: drag, double click, right click, the wheel. See `TestMouse`. */
  mouse: TestMouse;
  /** The browser's own keyboard: keys and shortcuts that arrive as a person's would. See `TestKeyboard`. */
  keyboard: TestKeyboard;
  /**
   * Waits for the field, then replaces its value with `text` and tells the page (`input` and `change`), as typing would. Those events are made by the page, so
   * they are not trusted (`event.isTrusted` is false). With `real: true` the field is focused, its text selected, and `text` typed with the browser's own keyboard
   * (trusted events, one key at a time), as `keyboard.type` does; `fill` with `""` presses Delete on the selection.
   */
  fill(target: PageTarget, text: string, options?: PageActionOptions & { real?: boolean }): Promise<void>;
  /** Waits for the element and moves the focus to it (so the next `keyboard.press` goes there). It is an error if the element cannot take the focus. */
  focus(target: PageTarget, options?: PageActionOptions): Promise<void>;
  /** Waits for a `<select>`, then chooses the option with this value or text. */
  select(target: PageTarget, option: string, options?: PageActionOptions): Promise<void>;
  /** Sets a checkbox or radio button to `checked` (default: true). */
  check(target: PageTarget, checked?: boolean, options?: PageActionOptions): Promise<void>;
  /** Sends a key (`Enter`, `Escape`, `Tab`, `ArrowDown`, or a character) to the element, or to the focused one. `Enter` in a field submits its form. */
  press(key: string, target?: PageTarget, options?: PageActionOptions): Promise<void>;
  /** The text of an element, with its whitespace tidied. */
  text(target: PageTarget, options?: PageActionOptions): Promise<string>;
  /** The value of a field. */
  value(target: PageTarget, options?: PageActionOptions): Promise<string>;
  /**
   * The actions of an `<iframe>` of this page (same origin: an extension's own iframe, for instance). `selector` finds the frame in the page; call `frame` on the
   * result for a frame inside it. Real clicks and `boundingBox` give coordinates in the page's viewport, as `mouse` takes them.
   */
  frame(selector: string): TestPageActions;
  /**
   * An assertion that looks again until it holds (or the time is up), so a test needs no polling loop: `await page.expect({ role: "button", name: "Delete" }).toHaveCount(2)`,
   * `.toBeVisible()`, `.toHaveText("Saved")`, `.toHaveValue(/ada/i)`, `.toHaveAttribute("aria-expanded", "true")`, `.toBeFocused()`, `.toBeDisabled()`, `.toBeChecked()`.
   * `.not` asks for the opposite. See `PageAssertions`.
   */
  expect(target: PageTarget, options?: PageExpectOptions): PageAssertions;
}

type Evaluate = <T>(fn: (...args: never[]) => T, ...args: unknown[]) => Promise<T>;

/** A target as JSON text for the page: a RegExp has no JSON form, so it is sent as `{ $re: [source, flags] }`. */
export function encodeTarget(target: PageTarget | undefined): string {
  return JSON.stringify(target ?? "", (_key, value) => (value instanceof RegExp ? { $re: [value.source, value.flags] } : value));
}

/**
 * Runs inside the page, so it uses nothing from this file (see `runStorageOp`). It answers with JSON text.
 * `roots` are the shadow roots the debugging protocol found (closed ones: see `pierce`); `frameJson` is the chain of iframe selectors.
 */
export const runPageAction = async (op: string, targetJson: string, argJson: string, timeoutMs: number, roots: ShadowRoot[] = [], frameJson = "[]"): Promise<string> => {
  type Pattern = string | { $re: [string, string] };
  interface Target {
    label?: Pattern;
    text?: Pattern;
    role?: string;
    name?: Pattern;
    testId?: string;
    css?: string;
    hasText?: Pattern;
    within?: Target | string;
    nth?: number | "first" | "last";
    pierce?: boolean;
    exact?: boolean;
    hidden?: boolean;
  }
  const target = JSON.parse(targetJson) as string | Target;
  const arg = JSON.parse(argJson) as { any?: boolean; text?: string; option?: string; checked?: boolean; key?: string; state?: string; none?: boolean; attr?: string; select?: boolean; free?: boolean };
  const frames = JSON.parse(frameJson) as string[];
  const norm = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
  /** The text a person sees in an element: the text of the open shadow root a host renders (with what is slotted into it), not only its own light children. */
  const textOf = (node: Node, forName = false): string => {
    if (node.nodeType === 3) return node.nodeValue ?? "";
    if (node.nodeType !== 1 && node.nodeType !== 11) return "";
    const el = node as Element;
    // An accessible name leaves out what is hidden from assistive technology.
    if (forName && node.nodeType === 1 && el.getAttribute("aria-hidden") === "true") return "";
    if (node.nodeType === 1 && ["STYLE", "SCRIPT", "NOSCRIPT", "TEMPLATE"].includes(el.tagName)) return "";
    if (node.nodeType === 1 && el.tagName === "SLOT") {
      const assigned = (el as HTMLSlotElement).assignedNodes({ flatten: true });
      if (assigned.length > 0) return assigned.map((n) => textOf(n, forName)).join("");
    }
    const source: Node = node.nodeType === 1 && el.shadowRoot ? el.shadowRoot : node;
    return Array.from(source.childNodes).map((n) => textOf(n, forName)).join("");
  };
  /** The elements inside an element, as the page composes them: those of its open shadow root when it has one. */
  const childrenOf = (el: Element): Element[] => Array.from((el.shadowRoot ?? el).children);
  const isPattern = (p: Pattern): p is { $re: [string, string] } => typeof p === "object" && p !== null;
  const matchesWith = (shown: string, wanted: Pattern, whole: boolean) => {
    if (isPattern(wanted)) return new RegExp(wanted.$re[0], wanted.$re[1].replace(/[gy]/g, "")).test(norm(shown));
    return whole ? norm(shown).toLowerCase() === norm(wanted).toLowerCase() : norm(shown).toLowerCase().includes(norm(wanted).toLowerCase());
  };
  const showTarget = (t: unknown) => JSON.stringify(t, (_k, v) => (v && typeof v === "object" && "$re" in v ? `/${v.$re[0]}/${v.$re[1]}` : v));
  const describe = () => (typeof target === "string" ? target : showTarget(target));

  /** The document the action works in: the page's, or the one of the iframe the chain of selectors leads to. Null while a frame is missing. */
  let frameProblem = "";
  const frameChain: HTMLIFrameElement[] = [];
  const currentDoc = (): Document | null => {
    let d: Document = document;
    frameChain.length = 0;
    for (const selector of frames) {
      const f = d.querySelector(selector) as HTMLIFrameElement | null;
      if (!f) {
        frameProblem = `No frame matched ${selector}.`;
        return null;
      }
      let inner: Document | null;
      try {
        inner = f.contentDocument;
      } catch {
        inner = null;
      }
      if (!inner) {
        frameProblem = `The frame ${selector} is not reachable (it is from another origin, or has not loaded).`;
        return null;
      }
      frameChain.push(f);
      d = inner;
    }
    frameProblem = "";
    return d;
  };
  const docNow = () => currentDoc() ?? document;
  // The page of a frame has its own element classes: `instanceof` has to ask them, not this page's.
  const win = () => docNow().defaultView as unknown as typeof globalThis;

  const isVisible = (el: Element): boolean => {
    const style = (el.ownerDocument.defaultView as Window).getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0;
  };
  const labelOf = (el: Element): string => {
    const aria = el.getAttribute("aria-label");
    if (aria) return aria;
    const by = el.getAttribute("aria-labelledby");
    if (by) {
      const scope = el.getRootNode() as Document | ShadowRoot;
      const text = by.split(/\s+/).map((id) => scope.getElementById?.(id)?.textContent ?? "").join(" ");
      if (norm(text)) return text;
    }
    const labels = (el as HTMLInputElement).labels;
    if (labels && labels.length) return Array.from(labels).map((l) => l.textContent ?? "").join(" ");
    const wrapping = el.closest("label");
    return wrapping?.textContent ?? "";
  };
  const roleOf = (el: Element): string => {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit.trim().split(/\s+/)[0] ?? "";
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute("type") ?? "text").toLowerCase();
    // A landmark that has no name is not one (a <section> without a label is a plain container).
    const named = () => norm(labelOf(el)) !== "";
    const insideSectioning = () => !!el.closest("article, aside, main, nav, section");
    switch (tag) {
      case "a":
        return el.hasAttribute("href") ? "link" : "";
      case "button":
        return "button";
      case "input":
        if (["button", "submit", "reset", "image"].includes(type)) return "button";
        if (type === "checkbox") return "checkbox";
        if (type === "radio") return "radio";
        if (type === "range") return "slider";
        if (type === "number") return "spinbutton";
        if (type === "hidden") return "";
        if (type === "search") return el.hasAttribute("list") ? "combobox" : "searchbox";
        return el.hasAttribute("list") ? "combobox" : "textbox";
      case "textarea":
        return "textbox";
      case "select":
        return el.hasAttribute("multiple") || Number(el.getAttribute("size") ?? "1") > 1 ? "listbox" : "combobox";
      case "option":
        return "option";
      case "optgroup":
      case "fieldset":
      case "details":
        return "group";
      case "img":
        return "img";
      case "ul":
      case "ol":
      case "menu":
        return "list";
      case "li":
        return "listitem";
      case "nav":
        return "navigation";
      case "dialog":
        return "dialog";
      case "main":
        return "main";
      case "aside":
        return "complementary";
      case "article":
        return "article";
      case "section":
        return named() ? "region" : "";
      case "form":
        return named() ? "form" : "";
      case "header":
        return insideSectioning() ? "" : "banner";
      case "footer":
        return insideSectioning() ? "" : "contentinfo";
      case "hr":
        return "separator";
      case "table":
        return "table";
      case "thead":
      case "tbody":
      case "tfoot":
        return "rowgroup";
      case "tr":
        return "row";
      case "td":
        return "cell";
      case "th":
        return el.getAttribute("scope") === "row" ? "rowheader" : "columnheader";
      case "output":
        return "status";
      case "progress":
        return "progressbar";
      case "meter":
        return "meter";
      case "figure":
        return "figure";
      case "p":
        return "paragraph";
      default:
        return /^h[1-6]$/.test(tag) ? "heading" : "";
    }
  };
  const nameOf = (el: Element): string => {
    const label = labelOf(el);
    if (norm(label)) return label;
    const tag = el.tagName.toLowerCase();
    const title = el.getAttribute("title") ?? "";
    // A group is named by its <legend>, a table by its <caption>.
    if (tag === "fieldset" || tag === "table") {
      const heading = el.querySelector(tag === "fieldset" ? ":scope > legend" : ":scope > caption");
      if (heading && norm(textOf(heading))) return textOf(heading);
      return title;
    }
    if (tag === "input" && ["button", "submit", "reset"].includes((el.getAttribute("type") ?? "").toLowerCase())) return (el as HTMLInputElement).value || title;
    // The order of the accessible name: an image's alt, then what the element shows, and the title only as the last resort.
    const alt = el.getAttribute("alt");
    if (alt !== null && (tag === "img" || tag === "area" || tag === "input")) return alt || title;
    if (tag === "input" || tag === "textarea" || tag === "select") return title;
    const shown = textOf(el, true);
    return norm(shown) ? shown : title;
  };
  /** Disabled for a person: the control itself, or a fieldset around it (which the `disabled` property of the control does not say). */
  const isDisabled = (el: Element): boolean => {
    // aria-disabled on the element or on an ancestor (a menu item, a tab) counts as disabled, as it does for a person using assistive technology.
    if (el.closest('[aria-disabled="true"]')) return true;
    try {
      return el.matches(":disabled");
    } catch {
      return (el as HTMLButtonElement).disabled === true;
    }
  };
  /** Whether a checkbox, a radio button or a switch is on; null for what is not one. A custom control says it with aria-checked. */
  const checkedOf = (el: Element): boolean | null => {
    if (el instanceof win().HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) return el.checked;
    const role = roleOf(el);
    if (["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"].includes(role) && el.hasAttribute("aria-checked")) return el.getAttribute("aria-checked") === "true";
    return null;
  };
  const describeEl = (el: Element): string => {
    const name = el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\s+/).join(".") : "");
    const shown = norm(textOf(el)).slice(0, 40);
    return "<" + name + ">" + (shown ? ' "' + shown + '"' : "");
  };

  /** Every open shadow root under a node (closed ones are not reachable from here; the protocol hands those in as `roots`). */
  const openRoots = (scope: ParentNode, out: ShadowRoot[] = []): ShadowRoot[] => {
    for (const el of Array.from(scope.querySelectorAll("*"))) {
      const shadow = el.shadowRoot;
      if (shadow) {
        out.push(shadow);
        openRoots(shadow, out);
      }
    }
    return out;
  };
  const composedContains = (outer: Node, inner: Node | null): boolean => {
    for (let n: Node | null = inner; n; n = n.parentNode ?? (n as ShadowRoot).host ?? null) if (n === outer) return true;
    return false;
  };
  /** A CSS selector cut at its top-level descendant (space) and child (>) combinators; null when it has + or ~, which cannot cross a shadow root. */
  const splitSelector = (selector: string): Array<{ combinator: " " | ">"; compound: string }> | null => {
    const steps: Array<{ combinator: " " | ">"; compound: string }> = [];
    let depth = 0;
    let quote = "";
    let compound = "";
    let combinator: " " | ">" = " ";
    const push = () => {
      if (compound.trim()) steps.push({ combinator, compound: compound.trim() });
      compound = "";
    };
    for (const ch of selector.trim()) {
      if (quote) {
        compound += ch;
        if (ch === quote) quote = "";
        continue;
      }
      if (ch === '"' || ch === "'") quote = ch;
      if (ch === "[" || ch === "(") depth++;
      if (ch === "]" || ch === ")") depth--;
      if (depth === 0 && (ch === "+" || ch === "~" || ch === ",")) return null;
      if (depth === 0 && ch === ">") {
        push();
        combinator = ">";
        continue;
      }
      if (depth === 0 && /\s/.test(ch)) {
        if (compound.trim()) {
          push();
          combinator = " ";
        }
        continue;
      }
      compound += ch;
    }
    push();
    return steps;
  };
  const scopesFor = (base: ParentNode, wantClosed: boolean): ParentNode[] => {
    const found = new Set<ParentNode>([base, ...openRoots(base)]);
    // The element a search starts from may itself be a host: its own shadow root (and the roots inside it) belongs to it.
    const own = (base as Element).shadowRoot;
    if (own) for (const root of [own, ...openRoots(own)]) found.add(root);
    if (wantClosed && frames.length === 0) {
      for (const root of roots) if (base === document || composedContains(base as Node, root.host)) found.add(root);
    }
    return [...found];
  };

  /** The elements a target finds under `base`: visible ones unless it asks for hidden ones, then `nth`. */
  const find = (t: string | Target, base: ParentNode, top: boolean): Element[] => {
    const spec: Target = typeof t === "string" ? { css: t } : t;
    const closedToo = typeof target === "object" && target.pierce === true;
    let scopes: ParentNode[];
    if (spec.within !== undefined) {
      const hosts = find(spec.within, base, false);
      const within = typeof spec.within === "string" ? undefined : spec.within;
      if (hosts.length > 1 && within?.nth === undefined) {
        throw new Error(`The scope ${showTarget(spec.within)} found ${hosts.length} elements (${hosts.slice(0, 5).map(describeEl).join(", ")}). Add nth to it to choose one.`);
      }
      scopes = hosts.flatMap((host) => scopesFor(host, closedToo));
    } else scopes = scopesFor(base, closedToo);
    const query = (selector: string): Element[] => {
      const seen = new Set<Element>();
      const steps = splitSelector(selector);
      if (!steps || steps.length < 2) {
        for (const scope of scopes) for (const el of Array.from(scope.querySelectorAll(selector))) seen.add(el);
        return [...seen];
      }
      // A selector with descendant or child combinators is followed part by part, and a part may sit inside an open shadow root of the one before (as in Playwright).
      // What the browser itself finds comes first: its selector may name the element the search starts from (`within`) in its first part.
      for (const scope of scopes) for (const el of Array.from(scope.querySelectorAll(selector))) seen.add(el);
      let current: Element[] = [];
      for (const scope of scopes) for (const el of Array.from(scope.querySelectorAll(steps[0]!.compound))) current.push(el);
      for (const step of steps.slice(1)) {
        const next = new Set<Element>();
        for (const el of current) {
          if (step.combinator === ">") {
            for (const child of childrenOf(el).concat(el.shadowRoot ? Array.from(el.children) : [])) if (child.matches(step.compound)) next.add(child);
          } else {
            for (const scope of scopesFor(el, false)) for (const found of Array.from(scope.querySelectorAll(step.compound))) next.add(found);
          }
        }
        current = [...next];
      }
      for (const el of current) seen.add(el);
      return [...seen];
    };
    let found = query(spec.css ?? "*");
    if (spec.testId !== undefined) found = found.filter((el) => el.getAttribute("data-testid") === spec.testId);
    if (spec.label !== undefined) {
      const w = win();
      found = found.filter(
        (el) =>
          (el instanceof w.HTMLInputElement || el instanceof w.HTMLTextAreaElement || el instanceof w.HTMLSelectElement || el instanceof w.HTMLButtonElement || el.getAttribute("contenteditable") === "true") &&
          matchesWith(labelOf(el), spec.label!, spec.exact === true),
      );
    }
    if (spec.role !== undefined) {
      found = found.filter((el) => roleOf(el) === spec.role);
      if (spec.name !== undefined) found = found.filter((el) => matchesWith(nameOf(el), spec.name!, spec.exact === true));
    }
    if (spec.text !== undefined) {
      const withText = found.filter((el) => matchesWith(textOf(el), spec.text!, spec.exact === true));
      // The innermost: an element is dropped when one of its children has the text too.
      found = withText.filter((el) => !childrenOf(el).some((child) => matchesWith(textOf(child), spec.text!, spec.exact === true)));
    }
    if (spec.hasText !== undefined) found = found.filter((el) => matchesWith(textOf(el), spec.hasText!, false));
    const wantHidden = arg.any === true || spec.hidden === true || (top && typeof target === "object" && target.hidden === true);
    // A role query leaves out what a person cannot see and what is hidden from assistive technology (aria-hidden), as Playwright's does.
    if (!wantHidden) found = found.filter((el) => isVisible(el) && !(spec.role !== undefined && el.closest('[aria-hidden="true"]')));
    if (spec.nth !== undefined) {
      const index = spec.nth === "first" ? 0 : spec.nth === "last" ? found.length - 1 : spec.nth < 0 ? found.length + spec.nth : spec.nth;
      found = found[index] ? [found[index]!] : [];
    }
    return found;
  };

  const candidates = (): Element[] => {
    const d = currentDoc();
    if (!d) return [];
    return find(target, d, true);
  };

  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const explicitNth = typeof target === "object" && target.nth !== undefined;
  /** The only match, once there is one; after the timeout, an error that says what was looked for. Several matches are an error at once, not a guess. */
  const waitForElement = async (needEnabled = false): Promise<Element> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const list = candidates();
      const usable = needEnabled ? list.filter((el) => !isDisabled(el)) : list;
      if (usable.length > 1 && !explicitNth) {
        throw new Error(
          `${describe()} found ${usable.length} elements: ${usable.slice(0, 5).map(describeEl).join(", ")}${usable.length > 5 ? ", ..." : ""}. Narrow the target (more fields, \`within\`, \`hasText\`) or choose one with \`nth\` (0 is the first, -1 the last).`,
        );
      }
      if (usable[0]) return usable[0];
      if (Date.now() >= deadline) {
        throw new Error(
          frameProblem
            ? `${frameProblem} (while looking for ${describe()}, ${timeoutMs} ms)`
            : list.length
              ? `Found ${list.length} element(s) for ${describe()}, but ${needEnabled ? "they are disabled" : "none can be used"} after ${timeoutMs} ms.`
              : `No ${typeof target === "object" && target.hidden ? "" : "visible "}element matched ${describe()} within ${timeoutMs} ms.`,
        );
      }
      await sleep(50);
    }
  };
  const fire = (el: Element, type: string, init: object = {}) => el.dispatchEvent(new (win().Event)(type, { bubbles: true, cancelable: true, ...init }));
  const setValue = (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) => {
    const w = win();
    const proto = el instanceof w.HTMLTextAreaElement ? w.HTMLTextAreaElement.prototype : el instanceof w.HTMLSelectElement ? w.HTMLSelectElement.prototype : w.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
  };
  /** The offset of the iframes the action works in, to give a box in the coordinates of the page's own viewport. */
  const frameOffset = () => {
    let x = 0;
    let y = 0;
    for (const f of frameChain) {
      const r = f.getBoundingClientRect();
      x += r.x + f.clientLeft;
      y += r.y + f.clientTop;
    }
    return { x, y };
  };

  let out: unknown = null;
  if (op === "count") out = candidates().length;
  else if (op === "find") out = candidates().length > 0;
  else if (op === "inspect") {
    // What a retrying assertion looks at, for every match: gathered in one go so that it is a consistent picture.
    const list = candidates();
    const active = (list[0]?.getRootNode() as Document | ShadowRoot | undefined)?.activeElement ?? null;
    out = {
      count: list.length,
      items: list.map((el) => ({
        text: norm(textOf(el)),
        value: (el as HTMLInputElement).value ?? null,
        attr: arg.attr ? el.getAttribute(arg.attr) : null,
        focused: el === active,
        enabled: !isDisabled(el),
        checked: checkedOf(el),
        visible: isVisible(el),
      })),
    };
  } else if (op === "waitFor") {
    const deadline = Date.now() + timeoutMs;
    const wantHidden = arg.state === "hidden";
    while ((candidates().length > 0) === wantHidden) {
      if (Date.now() >= deadline) throw new Error(`${describe()} was still ${wantHidden ? "visible" : "not visible"} after ${timeoutMs} ms.`);
      await sleep(50);
    }
  } else if (op === "click") {
    const el = (await waitForElement(true)) as HTMLElement;
    el.scrollIntoView({ block: "center", inline: "center" });
    el.focus?.();
    el.click();
  } else if (op === "fill") {
    const el = (await waitForElement(true)) as HTMLInputElement | HTMLTextAreaElement | HTMLElement;
    const w = win();
    el.focus?.();
    if (el.getAttribute("contenteditable") === "true") {
      el.textContent = arg.text ?? "";
      fire(el, "input");
    } else if (el instanceof w.HTMLInputElement || el instanceof w.HTMLTextAreaElement) {
      setValue(el, arg.text ?? "");
      fire(el, "input");
      fire(el, "change");
    } else throw new Error(`${describe()} is a <${el.tagName.toLowerCase()}>, not a field that can be filled in.`);
  } else if (op === "focus") {
    const el = (await waitForElement(true)) as HTMLElement;
    el.focus?.();
    if ((el.getRootNode() as Document | ShadowRoot).activeElement !== el) throw new Error(`${describe()} did not take the focus (is it a <${el.tagName.toLowerCase()}> without tabindex?).`);
    if (arg.select === true) {
      const w = win();
      if (el instanceof w.HTMLInputElement || el instanceof w.HTMLTextAreaElement) el.select();
      else if (el.isContentEditable) docNow().getSelection()?.selectAllChildren(el);
    }
  } else if (op === "select") {
    const el = await waitForElement(true);
    if (!(el instanceof win().HTMLSelectElement)) throw new Error(`${describe()} is a <${el.tagName.toLowerCase()}>, not a <select>.`);
    const select = el as HTMLSelectElement;
    const option = Array.from(select.options).find((o) => o.value === arg.option || norm(o.textContent) === norm(arg.option));
    if (!option) throw new Error(`The <select> for ${describe()} has no option "${arg.option}" (it has: ${Array.from(select.options).map((o) => o.value || norm(o.textContent)).join(", ")}).`);
    setValue(select, option.value);
    fire(select, "input");
    fire(select, "change");
  } else if (op === "check") {
    const el = await waitForElement(true);
    const state = checkedOf(el);
    if (state === null) throw new Error(`${describe()} is not a checkbox, a radio button or a switch.`);
    const want = arg.checked !== false;
    if (state !== want) (el as HTMLElement).click();
    if (checkedOf(el) !== want) throw new Error(`${describe()} could not be ${want ? "checked" : "unchecked"} (a radio button cannot be unchecked by clicking it).`);
  } else if (op === "press") {
    const d = docNow();
    const el = (target === "" || (typeof target === "object" && Object.keys(target).length === 0) ? (d.activeElement ?? d.body) : await waitForElement()) as HTMLElement;
    const w = win();
    el.focus?.();
    const key = arg.key ?? "";
    const init = { key, bubbles: true, cancelable: true };
    const down = new w.KeyboardEvent("keydown", init);
    el.dispatchEvent(down);
    if (!down.defaultPrevented) {
      if (key.length === 1) el.dispatchEvent(new w.KeyboardEvent("keypress", init));
      if (key === "Enter" && (el instanceof w.HTMLInputElement || el instanceof w.HTMLTextAreaElement)) {
        const form = el.form;
        if (form && el instanceof w.HTMLInputElement) form.requestSubmit();
      }
    }
    el.dispatchEvent(new w.KeyboardEvent("keyup", init));
  } else if (op === "mark") {
    // For a call that needs the element itself (a file input): it is marked, and the caller finds it by the mark.
    const el = await waitForElement();
    if (!(el instanceof win().HTMLInputElement) || (el as HTMLInputElement).type !== "file") throw new Error(`${describe()} is not a file input.`);
    docNow().querySelectorAll("[data-extkit-target]").forEach((other) => other.removeAttribute("data-extkit-target"));
    el.setAttribute("data-extkit-target", "1");
  } else if (op === "box") {
    // Like a person, wait for the element to hold still and be uncovered: a smooth scroll that has not finished, a button that is still sliding in, or an overlay that goes
    // away a moment later all settle by themselves. The wait is the action's own timeout; what is still wrong after it is reported by the caller.
    const deadline = Date.now() + timeoutMs;
    let el = await waitForElement();
    let last = "";
    let still = 0;
    let box: { x: number; y: number; width: number; height: number; blocker: string };
    for (;;) {
      // "instant" overrides a page's `scroll-behavior: smooth`, which would leave the element on its way when the box is read.
      el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" as ScrollBehavior });
      const r = el.getBoundingClientRect();
      const key = [r.x, r.y, r.width, r.height].map((n) => Math.round(n * 10)).join(",");
      still = key === last ? still + 1 : 0;
      last = key;
      // What is at the centre of the box: the element itself (or something inside it), or whatever covers it.
      const cx = r.x + r.width / 2;
      const cy = r.y + r.height / 2;
      // Asked of the root the element is in: the document would answer with the host of a shadow root, which is not what covers it.
      const top = (el.getRootNode() as Document | ShadowRoot).elementFromPoint(cx, cy);
      let blocker = "";
      if (!top) blocker = "nothing: its centre is outside the visible part of the page";
      else if (!(el === top || el.contains(top))) blocker = describeEl(top);
      const offset = frameOffset();
      let at = { x: r.x, y: r.y, width: r.width, height: r.height };
      if (blocker && r.width > 0 && r.height > 0) {
        // The centre is covered, but a button that is partly under the next row, a sticky header or a footer is still there to click where nothing covers it: the nearest
        // such point to the centre on a grid over the box becomes the point of the click.
        const root = el.getRootNode() as Document | ShadowRoot;
        let best: { x: number; y: number } | undefined;
        let bestDistance = Infinity;
        for (let i = 0; i <= 8; i++) {
          for (let j = 0; j <= 8; j++) {
            const px = r.x + 1 + ((r.width - 2) * i) / 8;
            const py = r.y + 1 + ((r.height - 2) * j) / 8;
            const hit = root.elementFromPoint(px, py);
            if (!hit || !(el === hit || el.contains(hit))) continue;
            const distance = (px - cx) ** 2 + (py - cy) ** 2;
            if (distance < bestDistance) {
              bestDistance = distance;
              best = { x: px, y: py };
            }
          }
        }
        if (best) {
          at = { x: best.x - 1, y: best.y - 1, width: 2, height: 2 };
          blocker = "";
        }
      }
      box = { x: at.x + offset.x, y: at.y + offset.y, width: at.width, height: at.height, blocker };
      if ((still >= 2 && (!blocker || arg.free !== true)) || Date.now() >= deadline) break;
      await sleep(50);
      if (!el.isConnected) el = await waitForElement();
    }
    out = box;
  } else if (op === "text") out = norm(textOf(await waitForElement()));
  else if (op === "value") out = (await waitForElement() as HTMLInputElement).value ?? "";
  else throw new Error(`Unknown page action "${op}".`);
  return JSON.stringify(out);
};

/** Marks the file input that `target` finds with `data-extkit-target` (hidden ones count: a styled upload button hides its input). */
export async function markFileInput(evaluate: Evaluate, target: PageTarget, timeoutMs = 4000): Promise<void> {
  await evaluate(runPageAction as never, "mark", encodeTarget(target), JSON.stringify({ any: true }), timeoutMs);
}

export const FILE_INPUT_MARK = "[data-extkit-target]";

/** Runs `runPageAction` once with the shadow roots of the page handed to it as arguments (the browser's protocol finds them: see `pierce`). */
export type PierceRunner = (op: string, targetJson: string, argJson: string) => Promise<string>;

/** What a retrying assertion reads for the elements a target finds. */
export interface InspectedTarget {
  count: number;
  items: Array<{ text: string; value: string | null; attr: string | null; focused: boolean; enabled: boolean; checked: boolean | null; visible: boolean }>;
}

export type PageActionsInternals = TestPageActions & {
  /** For the assertions: runs the page's `inspect` op once (no waiting). */
  inspect(target: PageTarget, attr?: string): Promise<InspectedTarget>;
};

const describeTarget = (target: PageTarget) => (typeof target === "string" ? target : JSON.stringify(target, (_k, v) => (v instanceof RegExp ? String(v) : v)));

export function createPageActions(
  evaluate: Evaluate,
  input: { mouse: TestMouse; keyboard: TestKeyboard },
  pierceRun?: PierceRunner,
  frames: string[] = [],
): PageActionsInternals {
  const frameJson = JSON.stringify(frames);
  const run = async (op: string, target: PageTarget | undefined, arg: object, timeoutMs = 4000): Promise<unknown> => {
    if (typeof target === "object" && target.pierce === true) {
      if (!pierceRun) throw new Error("[extkit test] `pierce` is not available for this page.");
      if (frames.length > 0) throw new Error("[extkit test] `pierce` does not reach into a frame yet: open shadow roots in a frame are searched without it, closed ones are not.");
      // The roots are looked for again at every try: a content script may mount its UI a moment after the page loads.
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        try {
          return JSON.parse(await pierceRun(op, encodeTarget(target), JSON.stringify(arg)));
        } catch (error) {
          // A choice between several elements, or a wrong kind of element, will not change by waiting.
          const final = error instanceof Error && /found \d+ elements|not a |is a </.test(error.message);
          if (final || Date.now() >= deadline) throw error instanceof Error ? new Error(error.message.replace(/ within 0 ms\.| after 0 ms\./, ` within ${timeoutMs} ms.`)) : error;
          await sleep(100);
        }
      }
    }
    const text = await evaluate(runPageAction as never, op, encodeTarget(target), JSON.stringify(arg), timeoutMs, [], frameJson);
    return JSON.parse(String(text));
  };
  const actions: PageActionsInternals = {
    find: async (target) => (await run("find", target, {})) as boolean,
    count: async (target) => (await run("count", target, {})) as number,
    waitFor: async (target, options) => {
      // A stable element is one the same check as a real click's finds: it holds still and is in view.
      if (options?.state === "stable") return void (await run("box", target, {}, options?.timeoutMs));
      await run("waitFor", target, { state: options?.state ?? "visible" }, options?.timeoutMs);
    },
    click: async (target, options) => {
      if (!options?.real && (options?.button ?? "left") === "left") return void (await run("click", target, {}, options?.timeoutMs));
      const box = (await run("box", target, { free: true }, options?.timeoutMs)) as { x: number; y: number; width: number; height: number; blocker: string };
      // A person cannot click what is covered, and the click would land on the cover and look as if it had worked. Say what is in the way instead.
      if (box.blocker) {
        throw new Error(`[extkit test] A real click on ${typeof target === "string" ? target : encodeTarget(target)} would not reach it: at its centre there is ${box.blocker}. Remove what covers it, scroll it clear, or use click(target) without \`real\` to click it from the page.`);
      }
      await input.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: options?.button ?? "left" });
    },
    hover: async (target, options) => {
      const box = (await run("box", target, {}, options?.timeoutMs)) as { x: number; y: number; width: number; height: number; blocker: string };
      await input.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    },
    boundingBox: async (target, options) => {
      const { x, y, width, height } = (await run("box", target, {}, options?.timeoutMs)) as { x: number; y: number; width: number; height: number };
      return { x, y, width, height };
    },
    mouse: input.mouse,
    keyboard: input.keyboard,
    fill: async (target, text, options) => {
      if (!options?.real) return void (await run("fill", target, { text }, options?.timeoutMs));
      await run("focus", target, { select: true }, options.timeoutMs);
      if (text === "") await input.keyboard.press("Delete");
      else await input.keyboard.type(text);
    },
    focus: async (target, options) => void (await run("focus", target, {}, options?.timeoutMs)),
    select: async (target, option, options) => void (await run("select", target, { option }, options?.timeoutMs)),
    check: async (target, checked = true, options) => void (await run("check", target, { checked }, options?.timeoutMs)),
    press: async (key, target, options) => void (await run("press", target, { key }, options?.timeoutMs)),
    text: async (target, options) => (await run("text", target, {}, options?.timeoutMs)) as string,
    value: async (target, options) => (await run("value", target, {}, options?.timeoutMs)) as string,
    frame: (selector) => createPageActions(evaluate, input, pierceRun, [...frames, selector]),
    expect: (target, options) => createExpect((t, attr) => actions.inspect(t, attr), describeTarget)(target, options),
    inspect: async (target, attr) =>
      (await run("inspect", typeof target === "string" ? { css: target, hidden: true } : { ...target, hidden: target.hidden ?? target.role === undefined }, { attr }, 0)) as InspectedTarget,
  };
  return actions;
}
