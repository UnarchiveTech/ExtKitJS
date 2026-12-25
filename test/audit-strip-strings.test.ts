// The audit blanks comments and string contents before its pattern scans. It does this for every file on every dev save,
// so it has to be fast, and it has to give exactly what the straightforward pattern gives.
import { expect, test } from "bun:test";
import { withoutCommentsAndStrings } from "../src/quality/index";

const reference = (code: string) =>
  code
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\/\/.*$/gm, " ")
    .replace(/(["'`])(?:\\.|(?!\1)[\s\S])*\1/g, " ");

const samples = [
  `const a = "chrome.tabs.query"; // chrome.storage\nchrome.runtime.sendMessage({});`,
  `const s = 'it\\'s'; const t = "say \\"hi\\""; const u = \`line\nbreak \${x} \\\` tick\`;`,
  `/* chrome.alarms */ browser.alarms.create("x", { when: 1 });`,
  `const quote = "it's"; const other = 'say "no"'; chrome.tabs.create({});`,
  `const unterminated = "abc\nchrome.cookies.get();`,
  `const re = /["']/g; chrome.history.search({});`,
  "",
];

test("blanks comments and strings exactly as the plain pattern does", () => {
  for (const code of samples) expect(withoutCommentsAndStrings(code)).toBe(reference(code));
});

test("a repeated call returns the same text (kept by content)", () => {
  const code = `chrome.tabs.query({ url: "https://a.test/*" }); // note`;
  const first = withoutCommentsAndStrings(code);
  expect(withoutCommentsAndStrings(code)).toBe(first);
  expect(first).not.toContain("a.test");
  expect(first).toContain("chrome.tabs.query");
});
