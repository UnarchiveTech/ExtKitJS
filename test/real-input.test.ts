// The shared part of the real mouse and keyboard: key names, combinations, held state, and what each browser backend sends.
import { expect, test } from "bun:test";
import { bidiInputBackend, chromeInputBackend, createRealInput, keyInfo, parseCombo, type InputBackend, type KeyEventInfo, type MouseEventInfo } from "../src/testing/real-input";

function recorder() {
  const mouse: MouseEventInfo[] = [];
  const key: KeyEventInfo[] = [];
  const backend: InputBackend = { mouse: async (e) => void mouse.push(e), key: async (e) => void key.push(e) };
  return { mouse, key, backend };
}

test("keys are named or one character, with aliases, and an unknown name says what is allowed", () => {
  expect(keyInfo("Enter")).toMatchObject({ key: "Enter", keyCode: 13, text: "\r" });
  expect(keyInfo("Esc").key).toBe("Escape");
  expect(keyInfo("a")).toMatchObject({ key: "a", code: "KeyA", keyCode: 65, text: "a" });
  expect(keyInfo("7")).toMatchObject({ code: "Digit7", keyCode: 55 });
  expect(keyInfo("é").key).toBe("é");
  expect(() => keyInfo("Banana")).toThrow('Unknown key "Banana"');
});

test("a combination is its modifiers and its key", () => {
  expect(parseCombo("Control+Shift+A")).toEqual({ modifiers: ["Control", "Shift"], key: "A" });
  expect(parseCombo("Ctrl+a")).toEqual({ modifiers: ["Control"], key: "a" });
  expect(parseCombo("Enter")).toEqual({ modifiers: [], key: "Enter" });
  expect(parseCombo("+")).toEqual({ modifiers: [], key: "+" });
  expect(parseCombo("Control++")).toEqual({ modifiers: ["Control"], key: "+" });
  expect(() => parseCombo("Control+")).toThrow("is not a key");
});

test("a combination holds its modifiers while the key goes down, then lets them go in reverse order", async () => {
  const r = recorder();
  const { keyboard } = createRealInput(r.backend);
  await keyboard.press("Control+Shift+a");
  expect(r.key.map((e) => `${e.type}:${e.key.key}:${e.modifiers}`)).toEqual(["down:Control:2", "down:Shift:10", "down:a:10", "up:a:10", "up:Shift:10", "up:Control:2"]);
  // Control+A is a command for the browser, not an "a" typed.
  r.key.length = 0;
  await keyboard.press("Control+a");
  expect(r.key.find((e) => e.key.key === "a" && e.type === "down")?.commands).toEqual(["selectAll"]);
  await keyboard.type("a\n");
  expect(r.key.slice(-4).map((e) => `${e.type}:${e.key.key}`)).toEqual(["down:a", "up:a", "down:Enter", "up:Enter"]);
});

test("the mouse keeps its position and the buttons held, and a click is a move, a press and a release", async () => {
  const r = recorder();
  const { mouse } = createRealInput(r.backend);
  await mouse.move(100, 50, { steps: 2 });
  expect(r.mouse.map((e) => `${e.type}@${e.x},${e.y}`)).toEqual(["move@50,25", "move@100,50"]);
  r.mouse.length = 0;
  await mouse.click(10, 20, { button: "right", clickCount: 2 });
  expect(r.mouse.map((e) => `${e.type}:${e.button}:${e.clickCount}:${e.buttons}`)).toEqual(["move:left:0:0", "down:right:1:2", "up:right:1:0", "down:right:2:2", "up:right:2:0"]);
  await mouse.down();
  expect(r.mouse.at(-1)).toMatchObject({ type: "down", button: "left", buttons: 1, x: 10, y: 20 });
  await mouse.up();
  await mouse.wheel(0, 120);
  expect(r.mouse.at(-1)).toMatchObject({ type: "wheel", deltaY: 120 });
});

test("Chrome gets DevTools events: text only without a shortcut modifier, commands for shortcuts, buttons as names", async () => {
  const sent: Array<{ method: string; params: Record<string, unknown> }> = [];
  const { mouse, keyboard } = createRealInput(chromeInputBackend(async (method, params) => void sent.push({ method, params })));
  await mouse.click(5, 6);
  expect(sent.map((s) => `${s.params.type}:${s.params.button}`)).toEqual(["mouseMoved:none", "mousePressed:left", "mouseReleased:left"]);
  await mouse.wheel(1, 2);
  expect(sent.at(-1)!.params).toMatchObject({ type: "mouseWheel", deltaX: 1, deltaY: 2 });
  sent.length = 0;
  await keyboard.type("b");
  expect(sent.map((s) => `${s.params.type}:${s.params.text ?? ""}`)).toEqual(["keyDown:b", "keyUp:"]);
  sent.length = 0;
  await keyboard.press("Control+a");
  const a = sent.find((s) => s.params.key === "a" && s.params.type === "rawKeyDown");
  expect(a?.params.commands).toEqual(["selectAll"]);
  expect(a?.params.text).toBeUndefined();
});

test("Firefox gets BiDi actions: one pointer, one keyboard and one wheel, and a click in one step", async () => {
  const calls: unknown[][] = [];
  const { mouse, keyboard } = createRealInput(bidiInputBackend(async (actions) => void calls.push(actions)));
  await mouse.click(3.4, 4.6, { clickCount: 2 });
  expect(calls[0]).toEqual([{ type: "pointer", id: "extkit-mouse", parameters: { pointerType: "mouse" }, actions: [
    { type: "pointerMove", x: 3, y: 5 }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }] }]);
  await mouse.move(1, 2);
  await mouse.down({ button: "middle" });
  await mouse.up({ button: "middle" });
  await mouse.wheel(0, 50);
  expect(calls.at(-1)).toEqual([{ type: "wheel", id: "extkit-wheel", actions: [{ type: "scroll", x: 1, y: 2, deltaX: 0, deltaY: 50 }] }]);
  await keyboard.press("Tab");
  expect(calls.at(-2)).toEqual([{ type: "key", id: "extkit-keys", actions: [{ type: "keyDown", value: "\uE004" }] }]);
});

test("a tab character is the Tab key, not text", async () => {
  const r = recorder();
  const { keyboard } = createRealInput(r.backend);
  await keyboard.type("a\tb");
  expect(r.key.filter((e) => e.type === "down").map((e) => e.key.key)).toEqual(["a", "Tab", "b"]);
});

test("function keys, Insert and ContextMenu are named keys; Firefox says it cannot press ContextMenu", async () => {
  expect(keyInfo("F2")).toMatchObject({ key: "F2", code: "F2", keyCode: 113, bidi: "\uE032" });
  expect(keyInfo("F10")).toMatchObject({ keyCode: 121, bidi: "\uE03A" });
  expect(keyInfo("F12")).toMatchObject({ keyCode: 123, bidi: "\uE03C" });
  expect(keyInfo("Insert")).toMatchObject({ keyCode: 45 });
  expect(parseCombo("Shift+F10")).toEqual({ modifiers: ["Shift"], key: "F10" });
  const { keyboard } = createRealInput(bidiInputBackend(async () => {}));
  await keyboard.press("F2");
  await expect(keyboard.press("ContextMenu")).rejects.toThrow("Firefox cannot press ContextMenu");
  const { key, backend } = recorder();
  await createRealInput(backend).keyboard.press("ContextMenu");
  expect(key[0]).toMatchObject({ type: "down", key: { key: "ContextMenu", code: "ContextMenu", keyCode: 93 } });
});
