// `click` with a button, and `waitFor` with the state "stable": what they ask the page and the mouse for (the page function itself runs in a browser).
import { expect, test } from "bun:test";
import { createPageActions } from "../src/testing/page-actions";

function setup() {
  const ops: string[] = [];
  const clicks: Array<{ x: number; y: number; button?: string }> = [];
  const evaluate = (async (_fn: unknown, op: string) => {
    ops.push(op);
    return JSON.stringify({ x: 10, y: 20, width: 40, height: 20, blocker: "" });
  }) as never;
  const mouse = { move: async () => {}, down: async () => {}, up: async () => {}, wheel: async () => {}, click: async (x: number, y: number, o?: { button?: string }) => void clicks.push({ x, y, ...(o?.button ? { button: o.button } : {}) }) };
  const keyboard = { press: async () => {}, type: async () => {}, down: async () => {}, up: async () => {} };
  return { ops, clicks, actions: createPageActions(evaluate, { mouse, keyboard } as never) };
}

test("a right click is a real click with the right button, at the centre of the element", async () => {
  const { ops, clicks, actions } = setup();
  await actions.click("#row", { button: "right" });
  expect(ops).toEqual(["box"]);
  expect(clicks).toEqual([{ x: 30, y: 30, button: "right" }]);
});

test("a click with no options is still made by the page, and a real left click has the left button", async () => {
  const { ops, clicks, actions } = setup();
  await actions.click("#row");
  expect(ops).toEqual(["click"]);
  expect(clicks).toEqual([]);
  await actions.click("#row", { real: true });
  expect(clicks).toEqual([{ x: 30, y: 30, button: "left" }]);
});

test("waitFor with the state stable waits for the element to hold still", async () => {
  const { ops, actions } = setup();
  await actions.waitFor("#panel", { state: "stable" });
  await actions.waitFor("#panel");
  expect(ops).toEqual(["box", "waitFor"]);
});
