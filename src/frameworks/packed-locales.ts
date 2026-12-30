import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type BunPlugin } from "bun";

/** Words that cannot be the name of an export. */
const RESERVED_WORDS = new Set([
  "default", "await", "break", "case", "catch", "class", "const", "continue", "debugger", "delete", "do", "else", "enum",
  "export", "extends", "false", "finally", "for", "function", "if", "implements", "import", "in", "instanceof", "interface",
  "let", "new", "null", "package", "private", "protected", "public", "return", "static", "super", "switch", "this", "throw",
  "true", "try", "typeof", "var", "void", "while", "with", "yield", "arguments", "eval", "__locale",
]);

/**
 * Source of the module that unpacks a packed locale. It inflates synchronously (a small deflate decoder), so a packed
 * locale is an ordinary module with no top-level await: it can sit in a classic background script, and named JSON
 * imports work. Exported so a test can run it.
 */
const PACKED_LOCALE_DECODER = `const LBASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
const LEXT = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
const DBASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
const DEXT = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
const CLORD = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];
function table(lens) {
  const count = new Uint16Array(16), offs = new Uint16Array(16), symbols = new Uint16Array(lens.length);
  for (let i = 0; i < lens.length; i++) count[lens[i]]++;
  count[0] = 0;
  for (let i = 1; i < 16; i++) offs[i] = offs[i - 1] + count[i - 1];
  for (let s = 0; s < lens.length; s++) if (lens[s]) symbols[offs[lens[s]]++] = s;
  return { count, symbols };
}
function inflate(src) {
  let pos = 0;
  const out = [];
  const bits = (n) => { let v = 0; for (let i = 0; i < n; i++) { v |= ((src[pos >> 3] >> (pos & 7)) & 1) << i; pos++; } return v; };
  const sym = (t) => {
    let code = 0, first = 0, index = 0;
    for (let len = 1; len < 16; len++) {
      code |= bits(1);
      const c = t.count[len];
      if (code - c < first) return t.symbols[index + (code - first)];
      index += c; first += c; first <<= 1; code <<= 1;
    }
    throw new Error("bad packed locale");
  };
  let last;
  do {
    last = bits(1);
    const type = bits(2);
    if (type === 0) {
      pos = (pos + 7) & ~7;
      const p = pos >> 3, len = src[p] | (src[p + 1] << 8);
      for (let i = 0; i < len; i++) out.push(src[p + 4 + i]);
      pos = (p + 4 + len) * 8;
      continue;
    }
    let lt, dt;
    if (type === 1) {
      const l = new Uint8Array(288);
      l.fill(8, 0, 144); l.fill(9, 144, 256); l.fill(7, 256, 280); l.fill(8, 280, 288);
      lt = table(l); dt = table(new Uint8Array(30).fill(5));
    } else if (type === 2) {
      const hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
      const cl = new Uint8Array(19);
      for (let i = 0; i < hclen; i++) cl[CLORD[i]] = bits(3);
      const clt = table(cl), lens = new Uint8Array(hlit + hdist);
      let i = 0;
      while (i < lens.length) {
        const s = sym(clt);
        if (s < 16) lens[i++] = s;
        else {
          let rep, val = 0;
          if (s === 16) { val = lens[i - 1]; rep = 3 + bits(2); } else if (s === 17) rep = 3 + bits(3); else rep = 11 + bits(7);
          while (rep--) lens[i++] = val;
        }
      }
      lt = table(lens.subarray(0, hlit)); dt = table(lens.subarray(hlit));
    } else throw new Error("bad packed locale");
    for (;;) {
      let s = sym(lt);
      if (s < 256) out.push(s);
      else if (s === 256) break;
      else {
        s -= 257;
        const len = LBASE[s] + bits(LEXT[s]), d = sym(dt), dist = DBASE[d] + bits(DEXT[d]);
        for (let k = 0; k < len; k++) out.push(out[out.length - dist]);
      }
    }
  } while (!last);
  return Uint8Array.from(out);
}
export function decodePackedLocale(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return JSON.parse(new TextDecoder().decode(inflate(bytes)));
}
`;

/**
 * Compresses lazy-imported locale JSON files (`locales/*.json`) using `Bun.deflateSync()`
 * and decodes them at runtime via `DecompressionStream("deflate-raw")`, avoiding multi-megabyte
 * uncompressed UTF-8 JS object literals in extension bundles.
 */
export function packedLocalesPlugin(
  options: { filter?: RegExp; exclude?: string[]; minBytes?: number; rootDir?: string } = {},
): BunPlugin {
  const filter = options.filter ?? /[\\/]locales[\\/].+\.json$/;
  const exclude = new Set((options.exclude ?? ["en.json"]).map((s) => s.toLowerCase()));
  const minBytes = options.minBytes ?? 1024;
  const cacheDir = join(options.rootDir ?? process.cwd(), ".extkit", "cache", "locales");
  const decodeId = "extkit:packed-locale-decode";
  return {
    name: "extkit-packed-locales",
    setup(builder) {
      builder.onResolve({ filter: /^extkit:packed-locale-decode$/ }, () => ({
        path: decodeId,
        namespace: "extkit-packed-locale-decode",
      }));

      builder.onLoad({ filter: /.*/, namespace: "extkit-packed-locale-decode" }, () => ({
        contents: PACKED_LOCALE_DECODER,
        loader: "js",
      }));

      builder.onLoad({ filter }, async (args) => {
        const fileName = (args.path.replaceAll("\\", "/").split("/").pop() ?? "").toLowerCase();
        if (exclude.has(fileName)) return undefined;
        const raw = await Bun.file(args.path).text();
        const cacheFile = join(cacheDir, `${Bun.hash(raw).toString(36)}-${minBytes}.b64`);
        let b64: string | undefined;
        if (existsSync(cacheFile)) {
          try {
            const cached = readFileSync(cacheFile, "utf8");
            if (cached) b64 = cached;
          } catch { /* ignore */ }
        }
        if (!b64) {
          let minified: string;
          try {
            minified = JSON.stringify(JSON.parse(raw));
          } catch {
            return undefined;
          }
          const rawBytes = new TextEncoder().encode(minified);
          if (rawBytes.length < minBytes) return undefined;
          const deflated = Bun.deflateSync(rawBytes, { level: 6 });
          if (deflated.length >= rawBytes.length) return undefined;
          b64 = Buffer.from(deflated).toString("base64");
          try {
            mkdirSync(cacheDir, { recursive: true });
            writeFileSync(cacheFile, b64, "utf8");
          } catch { /* ignore */ }
        }
        // Named exports for the top-level keys that can be names (`import { greeting } from "./de.json"`), as JSON imports allow.
        let names: string[] = [];
        try {
          const parsed: unknown = JSON.parse(raw);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            names = Object.keys(parsed).filter((k) => /^[A-Za-z_$][\w$]*$/.test(k) && !RESERVED_WORDS.has(k));
          }
        } catch { /* the plugin only reaches here for valid JSON */ }
        const named = names.map((k) => `export const ${k} = __locale.${k};`).join("\n");
        return {
          contents: `import { decodePackedLocale } from ${JSON.stringify(decodeId)};\nconst __locale = decodePackedLocale(${JSON.stringify(b64)});\nexport default __locale;\n${named}\n`,
          loader: "js",
        };
      });
    },
  };
}
