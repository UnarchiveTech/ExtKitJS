// Real mouse and keyboard input for the pages a test opens. The page-action `click` and `press` run in the page (`el.click()`), which fires the
// page's handlers but is not what a person does: it ignores an element that something covers, `:hover`, and focus rules. These send the browser's
// own input events, the same way in Chrome (DevTools `Input.*`) and in Firefox (WebDriver BiDi `input.performActions`).

export type MouseButton = "left" | "middle" | "right";

/** What a test can do with the mouse. Coordinates are in CSS pixels from the top left of the page's viewport. */
export interface TestMouse {
  /** Moves the pointer there (`:hover` and `mouseover` follow). `steps` moves in that many equal steps, for a drag or a hover menu. */
  move(x: number, y: number, options?: { steps?: number }): Promise<void>;
  down(options?: { button?: MouseButton }): Promise<void>;
  up(options?: { button?: MouseButton }): Promise<void>;
  /** Moves, presses and releases. `clickCount: 2` is a double click. */
  click(x: number, y: number, options?: { button?: MouseButton; clickCount?: number }): Promise<void>;
  /** Turns the wheel by this many pixels (positive `deltaY` scrolls down) at the pointer. */
  wheel(deltaX: number, deltaY: number): Promise<void>;
}

/** What a test can do with the keyboard. A key is a name (`Enter`, `Escape`, `Tab`, `ArrowDown`, `Backspace`, ...) or one character. */
export interface TestKeyboard {
  /** Presses and releases a key, or a combination such as `Control+A` or `Shift+Tab` (the modifiers are held while the last key goes down). `ControlOrMeta+A` is select all on every system. */
  press(combo: string): Promise<void>;
  /** Types the text one character at a time, as keys that were pressed (so `keydown`, `input` and `keyup` all fire). A new line is Enter and a tab is the Tab key. */
  type(text: string): Promise<void>;
  down(key: string): Promise<void>;
  up(key: string): Promise<void>;
}

export interface KeyInfo {
  /** `KeyboardEvent.key`. */
  key: string;
  code: string;
  keyCode: number;
  /** The text the key types, if any. */
  text?: string;
  /** The character BiDi's key action takes: a single character, or a private-use code point for a named key. */
  bidi: string;
}

export interface MouseEventInfo {
  type: "move" | "down" | "up" | "wheel";
  x: number;
  y: number;
  button: MouseButton;
  /** Buttons held now, as a bit mask (left 1, right 2, middle 4). */
  buttons: number;
  clickCount: number;
  deltaX?: number;
  deltaY?: number;
  modifiers: number;
}

export interface KeyEventInfo {
  type: "down" | "up";
  key: KeyInfo;
  /** Modifiers held, as a bit mask (Alt 1, Control 2, Meta 4, Shift 8). */
  modifiers: number;
  /** Editing commands to run with this key (`selectAll`, `copy`, `paste`, ...): a browser started without a screen does not turn Ctrl+A into them. */
  commands?: string[];
}

/** What a browser backend has to do. Everything else (state, key names, combinations) is shared. */
export interface InputBackend {
  mouse(event: MouseEventInfo): Promise<void>;
  /** A whole click (move, then `clickCount` presses and releases) in one step, for a browser that counts a double click by the time between its events. */
  click?(event: { x: number; y: number; button: MouseButton; clickCount: number }): Promise<void>;
  key(event: KeyEventInfo): Promise<void>;
}

const NAMED: Record<string, { code: string; keyCode: number; bidi: string; text?: string }> = {
  Enter: { code: "Enter", keyCode: 13, bidi: "\uE007", text: "\r" },
  Tab: { code: "Tab", keyCode: 9, bidi: "\uE004" },
  Escape: { code: "Escape", keyCode: 27, bidi: "\uE00C" },
  Backspace: { code: "Backspace", keyCode: 8, bidi: "\uE003" },
  Delete: { code: "Delete", keyCode: 46, bidi: "\uE017" },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37, bidi: "\uE012" },
  ArrowUp: { code: "ArrowUp", keyCode: 38, bidi: "\uE013" },
  ArrowRight: { code: "ArrowRight", keyCode: 39, bidi: "\uE014" },
  ArrowDown: { code: "ArrowDown", keyCode: 40, bidi: "\uE015" },
  Home: { code: "Home", keyCode: 36, bidi: "\uE011" },
  End: { code: "End", keyCode: 35, bidi: "\uE010" },
  PageUp: { code: "PageUp", keyCode: 33, bidi: "\uE00E" },
  PageDown: { code: "PageDown", keyCode: 34, bidi: "\uE00F" },
  Shift: { code: "ShiftLeft", keyCode: 16, bidi: "\uE008" },
  Control: { code: "ControlLeft", keyCode: 17, bidi: "\uE009" },
  Alt: { code: "AltLeft", keyCode: 18, bidi: "\uE00A" },
  Meta: { code: "MetaLeft", keyCode: 91, bidi: "\uE03D" },
  " ": { code: "Space", keyCode: 32, bidi: " ", text: " " },
  Insert: { code: "Insert", keyCode: 45, bidi: "\uE016" },
  // The key that opens the context menu. WebDriver has no code for it, so Firefox cannot press it (an empty code is refused there, with a message).
  ContextMenu: { code: "ContextMenu", keyCode: 93, bidi: "" },
};
for (let n = 1; n <= 12; n++) NAMED[`F${n}`] = { code: `F${n}`, keyCode: 111 + n, bidi: String.fromCharCode(0xe030 + n) };
/** `ControlOrMeta` is the shortcut key of the system: Command on a Mac (where Firefox ignores Control+A), Control elsewhere. */
const ALIASES: Record<string, string> = { ControlOrMeta: process.platform === "darwin" ? "Meta" : "Control", Esc: "Escape", Return: "Enter", Space: " ", Ctrl: "Control", Cmd: "Meta", Command: "Meta", Option: "Alt", Del: "Delete", Up: "ArrowUp", Down: "ArrowDown", Left: "ArrowLeft", Right: "ArrowRight" };
const MODIFIER_BITS: Record<string, number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
const BUTTON_BITS: Record<MouseButton, number> = { left: 1, right: 2, middle: 4 };

/** The key a name or a character stands for. */
export function keyInfo(name: string): KeyInfo {
  const key = ALIASES[name] ?? name;
  const named = NAMED[key];
  if (named) return { key, code: named.code, keyCode: named.keyCode, bidi: named.bidi, ...(named.text !== undefined ? { text: named.text } : {}) };
  if (Array.from(key).length !== 1) {
    throw new Error(`[extkit test] Unknown key "${name}". Use a key name (${Object.keys(NAMED).filter((k) => k !== " ").join(", ")}) or one character.`);
  }
  const upper = key.toUpperCase();
  const isLetter = /^[a-z]$/i.test(key);
  const isDigit = /^[0-9]$/.test(key);
  return {
    key,
    code: isLetter ? `Key${upper}` : isDigit ? `Digit${key}` : "",
    keyCode: isLetter || isDigit ? upper.charCodeAt(0) : key.charCodeAt(0),
    text: key,
    bidi: key,
  };
}

/** `Control+Shift+A` as the modifiers `["Control", "Shift"]` and the key `A`. A lone `+` is the plus key. */
export function parseCombo(combo: string): { modifiers: string[]; key: string } {
  if (combo === "+") return { modifiers: [], key: "+" };
  const parts = combo.endsWith("++") ? [...combo.slice(0, -2).split("+"), "+"] : combo.split("+");
  const key = parts.pop() ?? "";
  if (key === "") throw new Error(`[extkit test] "${combo}" is not a key or a combination of keys.`);
  return { modifiers: parts.map((p) => ALIASES[p] ?? p), key };
}

const COMMANDS: Record<string, string> = { a: "selectAll", c: "copy", v: "paste", x: "cut", z: "undo" };

/** The shared part: what is held down now, and the sequences a click, a press and a typed text are made of. */
export function createRealInput(backend: InputBackend): { mouse: TestMouse; keyboard: TestKeyboard } {
  let x = 0;
  let y = 0;
  let buttons = 0;
  let modifiers = 0;
  const heldKeys = new Set<string>();

  const sendMouse = (type: MouseEventInfo["type"], button: MouseButton, extra: Partial<MouseEventInfo> = {}) =>
    backend.mouse({ type, x, y, button, buttons, clickCount: 0, modifiers, ...extra });

  const mouse: TestMouse = {
    async move(toX, toY, options) {
      const steps = Math.max(1, Math.floor(options?.steps ?? 1));
      const fromX = x;
      const fromY = y;
      for (let i = 1; i <= steps; i++) {
        x = fromX + ((toX - fromX) * i) / steps;
        y = fromY + ((toY - fromY) * i) / steps;
        await sendMouse("move", "left");
      }
    },
    async down(options) {
      const button = options?.button ?? "left";
      buttons |= BUTTON_BITS[button];
      await sendMouse("down", button, { clickCount: 1 });
    },
    async up(options) {
      const button = options?.button ?? "left";
      buttons &= ~BUTTON_BITS[button];
      await sendMouse("up", button, { clickCount: 1 });
    },
    async click(toX, toY, options) {
      const button = options?.button ?? "left";
      const count = Math.max(1, Math.floor(options?.clickCount ?? 1));
      if (backend.click) {
        x = toX;
        y = toY;
        return backend.click({ x, y, button, clickCount: count });
      }
      await mouse.move(toX, toY);
      for (let n = 1; n <= count; n++) {
        buttons |= BUTTON_BITS[button];
        await sendMouse("down", button, { clickCount: n });
        buttons &= ~BUTTON_BITS[button];
        await sendMouse("up", button, { clickCount: n });
      }
    },
    async wheel(deltaX, deltaY) {
      await sendMouse("wheel", "left", { deltaX, deltaY });
    },
  };

  const keyDown = async (name: string) => {
    const key = keyInfo(name);
    const bit = MODIFIER_BITS[key.key];
    if (bit !== undefined) modifiers |= bit;
    const command = (modifiers & (2 | 4)) !== 0 ? COMMANDS[key.key.toLowerCase()] : undefined;
    heldKeys.add(key.key);
    await backend.key({ type: "down", key, modifiers, ...(command ? { commands: [command] } : {}) });
  };
  const keyUp = async (name: string) => {
    const key = keyInfo(name);
    await backend.key({ type: "up", key, modifiers });
    const bit = MODIFIER_BITS[key.key];
    if (bit !== undefined) modifiers &= ~bit;
    heldKeys.delete(key.key);
  };

  const keyboard: TestKeyboard = {
    down: keyDown,
    up: keyUp,
    async press(combo) {
      const { modifiers: mods, key } = parseCombo(combo);
      for (const m of mods) await keyDown(m);
      try {
        await keyDown(key);
        await keyUp(key);
      } finally {
        for (const m of mods.reverse()) await keyUp(m);
      }
    },
    async type(text) {
      for (const ch of Array.from(text)) {
        // A new line is the Enter key and a tab is the Tab key (it moves focus, as a person's Tab does); every other character is itself.
        const name = ch === "\n" ? "Enter" : ch === "\t" ? "Tab" : ch;
        await keyDown(name);
        await keyUp(name);
      }
    },
  };
  return { mouse, keyboard };
}

/** Chrome: DevTools `Input.dispatchMouseEvent` and `Input.dispatchKeyEvent` on the page's connection. */
export function chromeInputBackend(send: (method: string, params: Record<string, unknown>) => Promise<unknown>): InputBackend {
  return {
    mouse: async (e) => {
      const type = e.type === "move" ? "mouseMoved" : e.type === "down" ? "mousePressed" : e.type === "up" ? "mouseReleased" : "mouseWheel";
      await send("Input.dispatchMouseEvent", {
        type,
        x: e.x,
        y: e.y,
        button: e.type === "move" || e.type === "wheel" ? "none" : e.button,
        buttons: e.buttons,
        clickCount: e.clickCount,
        modifiers: e.modifiers,
        ...(e.type === "wheel" ? { deltaX: e.deltaX ?? 0, deltaY: e.deltaY ?? 0 } : {}),
      });
    },
    key: async (e) => {
      // Text is only typed when no shortcut modifier is held (Control+A is a command, not an "a").
      const typesText = e.type === "down" && e.key.text !== undefined && (e.modifiers & (2 | 4)) === 0;
      await send("Input.dispatchKeyEvent", {
        type: e.type === "up" ? "keyUp" : typesText ? "keyDown" : "rawKeyDown",
        key: e.key.key,
        code: e.key.code,
        windowsVirtualKeyCode: e.key.keyCode,
        nativeVirtualKeyCode: e.key.keyCode,
        modifiers: e.modifiers,
        ...(typesText ? { text: e.key.text, unmodifiedText: e.key.text } : {}),
        ...(e.commands ? { commands: e.commands } : {}),
      });
    },
  };
}

const BIDI_BUTTON: Record<MouseButton, number> = { left: 0, middle: 1, right: 2 };

/** Firefox: WebDriver BiDi `input.performActions`, one pointer, one keyboard and one wheel for the page. */
export function bidiInputBackend(perform: (actions: unknown[]) => Promise<unknown>): InputBackend {
  const pointer = (actions: unknown[]) => perform([{ type: "pointer", id: "extkit-mouse", parameters: { pointerType: "mouse" }, actions }]);
  return {
    mouse: async (e) => {
      if (e.type === "move") await pointer([{ type: "pointerMove", x: Math.round(e.x), y: Math.round(e.y) }]);
      else if (e.type === "down") await pointer([{ type: "pointerMove", x: Math.round(e.x), y: Math.round(e.y) }, { type: "pointerDown", button: BIDI_BUTTON[e.button] }]);
      else if (e.type === "up") await pointer([{ type: "pointerUp", button: BIDI_BUTTON[e.button] }]);
      else await perform([{ type: "wheel", id: "extkit-wheel", actions: [{ type: "scroll", x: Math.round(e.x), y: Math.round(e.y), deltaX: Math.round(e.deltaX ?? 0), deltaY: Math.round(e.deltaY ?? 0) }] }]);
    },
    click: async (e) => {
      const press = [] as unknown[];
      for (let n = 0; n < e.clickCount; n++) press.push({ type: "pointerDown", button: BIDI_BUTTON[e.button] }, { type: "pointerUp", button: BIDI_BUTTON[e.button] });
      await pointer([{ type: "pointerMove", x: Math.round(e.x), y: Math.round(e.y) }, ...press]);
    },
    key: async (e) => {
      if (e.key.bidi === "") throw new Error(`[extkit test] Firefox cannot press ${e.key.key}: WebDriver has no code for it. Press it in Chrome, or use Shift+F10 where the page treats it the same.`);
      await perform([{ type: "key", id: "extkit-keys", actions: [{ type: e.type === "down" ? "keyDown" : "keyUp", value: e.key.bidi }] }]);
    },
  };
}
