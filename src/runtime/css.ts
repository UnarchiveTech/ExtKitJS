export interface SplitShadowCssResult {
  documentCss: string;
  shadowCss: string;
}

export interface SplitShadowCssOptions {
  /** Convert `rem` units inside Shadow DOM CSS to fixed `px` (e.g. `16`) so host-page root font-size cannot warp extension UI. */
  remBasePx?: number | false;
}

export function remToPx(css: string, basePx = 16): string {
  if (!Number.isFinite(basePx) || basePx <= 0) return css;
  return css.replace(/(^|[^a-zA-Z0-9_-])(-?\d*\.?\d+)rem\b/g, (_m, prefix: string, num: string) => {
    const px = Number(num) * basePx;
    const formatted = Number.isInteger(px) ? String(px) : String(Number(px.toFixed(4)));
    return `${prefix}${formatted}px`;
  });
}

/**
 * Splits CSS into rules that must be placed on the host document (`@property`,
 * `@font-face`, `:root`) vs rules that belong inside the ShadowRoot using a
 * balanced-brace scanner (safe for nested `@media`/`@layer`/`@scope` and strings/comments).
 */
export function splitShadowRootCss(css: string, options: SplitShadowCssOptions = {}): SplitShadowCssResult {
  const documentParts: string[] = [];
  const shadowParts: string[] = [];

  let i = 0;
  let lastFlush = 0;
  let depth = 0;

  const skipString = (quote: string) => {
    i++;
    while (i < css.length) {
      if (css[i] === "\\") {
        i += 2;
        continue;
      }
      if (css[i] === quote) {
        i++;
        return;
      }
      i++;
    }
  };

  const skipComment = () => {
    i += 2;
    while (i < css.length) {
      if (css[i] === "*" && css[i + 1] === "/") {
        i += 2;
        return;
      }
      i++;
    }
  };

  while (i < css.length) {
    const ch = css[i]!;
    if (ch === "'" || ch === '"') {
      skipString(ch);
      continue;
    }
    if (ch === "/" && css[i + 1] === "*") {
      skipComment();
      continue;
    }
    if (ch === "{") {
      depth++;
      i++;
      continue;
    }
    if (ch === "}") {
      depth = Math.max(0, depth - 1);
      i++;
      continue;
    }

    if (depth === 0 && ch === "@") {
      const slice = css.slice(i);
      const match = slice.match(/^@(?:property|font-face)\b/);
      if (match) {
        shadowParts.push(css.slice(lastFlush, i));
        const start = i;
        i += match[0].length;
        let blockDepth = 0;
        let entered = false;
        while (i < css.length) {
          const c = css[i]!;
          if (c === "'" || c === '"') {
            skipString(c);
            continue;
          }
          if (c === "/" && css[i + 1] === "*") {
            skipComment();
            continue;
          }
          if (c === "{") {
            blockDepth++;
            entered = true;
          } else if (c === "}") {
            blockDepth--;
            if (entered && blockDepth === 0) {
              i++;
              break;
            }
          }
          i++;
        }
        documentParts.push(css.slice(start, i).trim());
        lastFlush = i;
        continue;
      }
    }
    i++;
  }

  shadowParts.push(css.slice(lastFlush));
  let shadowCss = shadowParts.join("").replace(/:root\b/g, ":host").trim();
  if (typeof options.remBasePx === "number" && options.remBasePx > 0) {
    shadowCss = remToPx(shadowCss, options.remBasePx);
  }

  return {
    documentCss: documentParts.join("\n"),
    shadowCss,
  };
}

/**
 * Puts `css` into a shadow root. Uses a constructed stylesheet (`adoptedStyleSheets`) when the browser allows a content
 * script to use it (Firefox 153+, Chromium, Safari), which is not an element and so is not subject to a page's
 * `style-src`; otherwise, or if anything throws, appends a `<style>` element. Returns the element when it had to fall
 * back, so callers can remove it.
 */
export function applyShadowCss(shadow: ShadowRoot, css: string): HTMLStyleElement | undefined {
  try {
    const Sheet = (globalThis as { CSSStyleSheet?: typeof CSSStyleSheet }).CSSStyleSheet;
    if (Sheet && typeof Sheet.prototype.replaceSync === "function" && Array.isArray(shadow.adoptedStyleSheets)) {
      const sheet = new Sheet();
      sheet.replaceSync(css);
      shadow.adoptedStyleSheets = [...shadow.adoptedStyleSheets, sheet];
      return undefined;
    }
  } catch {
    // Older Firefox hides adoptedStyleSheets from content scripts (Xray wrappers); fall through to <style>.
  }
  const style = document.createElement("style");
  style.textContent = css;
  shadow.appendChild(style);
  return style;
}
