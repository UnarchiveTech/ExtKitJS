// `ext.clipboard`: read and write the system clipboard from a test. Firefox refuses `navigator.clipboard.readText()` outside a user's paste, so the extension page of the
// test pastes the way a person does (`execCommand("paste")` into a field, which an extension with `clipboardRead` may do), and falls back to the async API.

type Evaluate = <T>(fn: string | ((...args: never[]) => T), ...args: unknown[]) => Promise<T>;

export interface TestExtensionClipboard {
  /** The text on the clipboard. The extension needs the \`clipboardRead\` permission (Chrome may also allow it without). */
  read(): Promise<string>;
  /** Puts text on the clipboard. The extension needs the \`clipboardWrite\` permission (a test's own gesture is used where the browser allows). */
  write(text: string): Promise<void>;
}

const READ = `(async () => {
  const field = document.createElement("textarea");
  document.body.append(field);
  field.focus();
  let pasted = false;
  try { pasted = document.execCommand("paste"); } catch (e) { pasted = false; }
  const value = field.value;
  field.remove();
  if (pasted) return { ok: true, text: value };
  try { return { ok: true, text: await navigator.clipboard.readText() }; } catch (e) { return { ok: false, error: String((e && e.name) || e) + ": " + String((e && e.message) || "") }; }
})()`;

const writeExpression = (text: string) => `(async () => {
  const field = document.createElement("textarea");
  field.value = ${JSON.stringify(text)};
  document.body.append(field);
  field.select();
  let copied = false;
  try { copied = document.execCommand("copy"); } catch (e) { copied = false; }
  field.remove();
  if (copied) return { ok: true };
  try { await navigator.clipboard.writeText(${JSON.stringify(text)}); return { ok: true }; } catch (e) { return { ok: false, error: String((e && e.name) || e) + ": " + String((e && e.message) || "") }; }
})()`;

export function createClipboardHelpers(evaluate: Evaluate, evaluateWithUserGesture: Evaluate): TestExtensionClipboard {
  const hint = (what: string, permission: string, error: string) =>
    `[extkit test] Could not ${what} the clipboard (${error}). The extension needs the "${permission}" permission in its manifest for its page to ${what} it.`;
  return {
    read: async () => {
      const res = await evaluateWithUserGesture<{ ok: boolean; text?: string; error?: string }>(READ);
      if (!res.ok) throw new Error(hint("read", "clipboardRead", res.error ?? "refused"));
      return res.text ?? "";
    },
    write: async (text) => {
      const res = await evaluateWithUserGesture<{ ok: boolean; error?: string }>(writeExpression(text));
      if (!res.ok) throw new Error(hint("write", "clipboardWrite", res.error ?? "refused"));
    },
  };
}
