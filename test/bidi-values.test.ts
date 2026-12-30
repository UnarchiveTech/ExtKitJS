// What `page.evaluate` hands back: Firefox's own value format is turned back into values, so a test gets the same data in both browsers.
import { expect, test } from "bun:test";
import { deserializeBidiValue, deserializeCdpResult, type BidiRemoteValue } from "../src/testing/bidi-values";

const str = (value: string): BidiRemoteValue => ({ type: "string", value });
const num = (value: number | string): BidiRemoteValue => ({ type: "number", value });

test("primitives, including null and undefined, which an answer used to lose", () => {
  expect(deserializeBidiValue(str("x"))).toBe("x");
  expect(deserializeBidiValue({ type: "boolean", value: false })).toBe(false);
  expect(deserializeBidiValue(num(7))).toBe(7);
  expect(deserializeBidiValue({ type: "null" })).toBeNull();
  expect(deserializeBidiValue({ type: "undefined" })).toBeUndefined();
  expect(deserializeBidiValue(undefined)).toBeUndefined();
  expect(deserializeBidiValue({ type: "bigint", value: "12345678901234567890" })).toBe(12345678901234567890n);
});

test("numbers JSON has no form for", () => {
  expect(deserializeBidiValue(num("NaN"))).toBeNaN();
  expect(deserializeBidiValue(num("Infinity"))).toBe(Number.POSITIVE_INFINITY);
  expect(deserializeBidiValue(num("-Infinity"))).toBe(Number.NEGATIVE_INFINITY);
  expect(Object.is(deserializeBidiValue(num("-0")), -0)).toBe(true);
});

test("arrays and objects, nested, as Chrome returns them", () => {
  expect(deserializeBidiValue({ type: "array", value: [str("a"), str("b")] })).toEqual(["a", "b"]);
  expect(deserializeBidiValue({ type: "array", value: [] })).toEqual([]);
  expect(deserializeBidiValue({ type: "object", value: [["a", num(1)]] })).toEqual({ a: 1 });
  const nested: BidiRemoteValue = {
    type: "object",
    value: [
      ["a", num(1)],
      ["b", { type: "object", value: [["c", { type: "array", value: [num(1), num(2), { type: "object", value: [["d", { type: "null" }]] }] }]] }],
    ],
  };
  expect(deserializeBidiValue(nested)).toEqual({ a: 1, b: { c: [1, 2, { d: null }] } });
  // a key may be written as a value
  expect(deserializeBidiValue({ type: "object", value: [[str("k"), num(2)]] })).toEqual({ k: 2 });
  expect(deserializeBidiValue({ type: "object", value: [["u", { type: "undefined" }]] })).toEqual({ u: undefined });
});

test("Date, RegExp, Map and Set are real ones", () => {
  const date = deserializeBidiValue({ type: "date", value: "1970-01-01T00:00:00.000Z" });
  expect(date).toBeInstanceOf(Date);
  expect((date as Date).getTime()).toBe(0);
  const re = deserializeBidiValue({ type: "regexp", value: { pattern: "ab+", flags: "gi" } }) as RegExp;
  expect(re.source).toBe("ab+");
  expect(re.flags).toBe("gi");
  expect(deserializeBidiValue({ type: "set", value: [num(1), num(2)] })).toEqual(new Set([1, 2]));
  expect(deserializeBidiValue({ type: "map", value: [["k", num(1)], [str("j"), { type: "array", value: [str("z")] }]] })).toEqual(new Map<unknown, unknown>([["k", 1], ["j", ["z"]]]));
});

test("a value that contains itself is rebuilt, with the reference pointing back at it", () => {
  const self = deserializeBidiValue({ type: "object", internalId: "1", value: [["name", str("root")], ["me", { type: "object", internalId: "1" }]] }) as { name: string; me: unknown };
  expect(self.name).toBe("root");
  expect(self.me).toBe(self);
  const list = deserializeBidiValue({ type: "array", internalId: "a", value: [{ type: "array", internalId: "a" }] }) as unknown[];
  expect(list[0]).toBe(list);
});

test("what has no copy comes back as a short description, and a DOM node as an object that describes it", () => {
  expect(deserializeBidiValue({ type: "function" })).toBe("[function]");
  expect(deserializeBidiValue({ type: "symbol" })).toBe("[symbol]");
  expect(deserializeBidiValue({ type: "typedarray" })).toBe("[typedarray]");
  expect(deserializeBidiValue({ type: "node", sharedId: "n", value: { nodeType: 1, localName: "body", attributes: {}, childNodeCount: 3, namespaceURI: "x" } })).toEqual({
    nodeType: 1,
    localName: "body",
    attributes: {},
    childNodeCount: 3,
  });
});

test("Chrome's answers: a plain value is passed on, and the ones sent as text become the numbers they are", () => {
  expect(deserializeCdpResult({ value: { a: [1] } })).toEqual({ a: [1] });
  expect(deserializeCdpResult(undefined)).toBeUndefined();
  expect(deserializeCdpResult({ unserializableValue: "NaN" })).toBeNaN();
  expect(deserializeCdpResult({ unserializableValue: "Infinity" })).toBe(Number.POSITIVE_INFINITY);
  expect(deserializeCdpResult({ unserializableValue: "-Infinity" })).toBe(Number.NEGATIVE_INFINITY);
  expect(Object.is(deserializeCdpResult({ unserializableValue: "-0" }), -0)).toBe(true);
  expect(deserializeCdpResult({ unserializableValue: "-10n" })).toBe(-10n);
  expect(deserializeCdpResult({ unserializableValue: "something else" })).toBeUndefined();
});
