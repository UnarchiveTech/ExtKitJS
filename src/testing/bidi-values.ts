// What a page hands back from `evaluate`. Chrome answers in JSON (`returnByValue`). Firefox's WebDriver BiDi answers in its own
// format (`{ type: "array", value: [{ type: "string", value: "a" }] }`), which is turned back into the values here, so a test gets
// `["a"]` in both browsers.

/** A value as WebDriver BiDi describes it. */
export interface BidiRemoteValue {
  type: string;
  value?: unknown;
  /** Set on an object that is referred to again later in the same answer, so a value that contains itself can be rebuilt. */
  internalId?: string;
  sharedId?: string;
  handle?: string;
}

/**
 * The JavaScript value for a BiDi value: numbers (including `NaN`, `Infinity` and `-0`), `bigint`, `null` and `undefined`, arrays,
 * objects, `Map` and `Set`, `Date` and `RegExp`, and values that contain themselves. A function, a symbol, a DOM node or any other
 * value that has no copy comes back as a short description such as `"[function]"`, or, for a node, an object that describes it.
 */
export function deserializeBidiValue(input: BidiRemoteValue | undefined): unknown {
  const seen = new Map<string, unknown>();
  const back = (v: BidiRemoteValue | string | undefined): unknown => {
    if (v === undefined || v === null) return undefined;
    if (typeof v === "string") return v; // an object key written as a plain string
    const reference = (made: unknown) => {
      if (v.internalId) seen.set(v.internalId, made);
      return made;
    };
    switch (v.type) {
      case "undefined":
        return undefined;
      case "null":
        return null;
      case "string":
      case "boolean":
        return v.value;
      case "number": {
        if (typeof v.value === "number") return v.value;
        return v.value === "NaN" ? Number.NaN : v.value === "Infinity" ? Number.POSITIVE_INFINITY : v.value === "-Infinity" ? Number.NEGATIVE_INFINITY : v.value === "-0" ? -0 : Number(v.value);
      }
      case "bigint":
        return BigInt(String(v.value));
      case "date":
        return new Date(String(v.value));
      case "regexp": {
        const { pattern, flags } = (v.value ?? {}) as { pattern?: string; flags?: string };
        return new RegExp(pattern ?? "", flags);
      }
      case "array": {
        if (v.value === undefined) return v.internalId && seen.has(v.internalId) ? seen.get(v.internalId) : [];
        const out: unknown[] = [];
        reference(out);
        for (const item of v.value as BidiRemoteValue[]) out.push(back(item));
        return out;
      }
      case "set": {
        if (v.value === undefined) return v.internalId && seen.has(v.internalId) ? seen.get(v.internalId) : new Set();
        const out = new Set<unknown>();
        reference(out);
        for (const item of v.value as BidiRemoteValue[]) out.add(back(item));
        return out;
      }
      case "map": {
        if (v.value === undefined) return v.internalId && seen.has(v.internalId) ? seen.get(v.internalId) : new Map();
        const out = new Map<unknown, unknown>();
        reference(out);
        for (const [key, item] of v.value as Array<[BidiRemoteValue | string, BidiRemoteValue]>) out.set(back(key), back(item));
        return out;
      }
      case "object": {
        if (v.value === undefined) return v.internalId && seen.has(v.internalId) ? seen.get(v.internalId) : {};
        const out: Record<string, unknown> = {};
        reference(out);
        for (const [key, item] of v.value as Array<[BidiRemoteValue | string, BidiRemoteValue]>) out[String(back(key))] = back(item);
        return out;
      }
      case "node": {
        // A DOM node has no copy. What describes it is returned, as a plain object.
        const node = (v.value ?? {}) as Record<string, unknown>;
        return { nodeType: node.nodeType, localName: node.localName, attributes: node.attributes, childNodeCount: node.childNodeCount };
      }
      default:
        return `[${v.type}]`;
    }
  };
  return back(input);
}

/**
 * The value of a Chrome answer. Chrome sends a value as JSON, and the ones JSON has no form for (`NaN`, `Infinity`, `-0`, a
 * `bigint`) as a separate `unserializableValue` text, which is turned back into the value here.
 */
export function deserializeCdpResult(result: { value?: unknown; unserializableValue?: string } | undefined): unknown {
  const text = result?.unserializableValue;
  if (text === undefined) return result?.value;
  if (text === "NaN") return Number.NaN;
  if (text === "Infinity") return Number.POSITIVE_INFINITY;
  if (text === "-Infinity") return Number.NEGATIVE_INFINITY;
  if (text === "-0") return -0;
  if (/^-?\d+n$/.test(text)) return BigInt(text.slice(0, -1));
  return undefined;
}
