// The npm package has no .map files, so the built JavaScript must not point at them.
import { expect, test } from "bun:test";
import { stripSourceMapRefs } from "../scripts/strip-sourcemap-refs";

test("removes the source map and debug id comments and nothing else", () => {
  const code = `export const a = 1;\n// a normal comment\nconst url = "//# sourceMappingURL=not-a-comment";\n\n//# debugId=ABC123\n//# sourceMappingURL=cli.js.map\n`;
  expect(stripSourceMapRefs(code)).toBe(`export const a = 1;\n// a normal comment\nconst url = "//# sourceMappingURL=not-a-comment";\n\n`);
});

test("leaves a file without those comments as it is, and handles CRLF and a last line without a newline", () => {
  expect(stripSourceMapRefs("let x;\n")).toBe("let x;\n");
  expect(stripSourceMapRefs("let x;\r\n//# sourceMappingURL=a.js.map\r\n")).toBe("let x;\r\n");
  expect(stripSourceMapRefs("let x;\n//# sourceMappingURL=a.js.map")).toBe("let x;\n");
});
