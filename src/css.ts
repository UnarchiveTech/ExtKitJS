export interface SplitShadowCssResult {
  documentCss: string;
  shadowCss: string;
}

/**
 * Splits CSS into rules that must be placed on the host document (`@property`,
 * `@font-face`, `:root`) vs rules that belong inside the ShadowRoot using a
 * balanced-brace scanner (safe for nested `@media`/`@layer`/`@scope` and strings/comments).
 */
export function splitShadowRootCss(css: string): SplitShadowCssResult {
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
  const shadowCss = shadowParts.join("").replace(/:root\b/g, ":host").trim();

  return {
    documentCss: documentParts.join("\n"),
    shadowCss,
  };
}
