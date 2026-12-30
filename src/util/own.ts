/**
 * Reads `table[key]` only when `key` is the table's own property. A plain object also answers for names it inherits
 * (`constructor`, `toString`, `__proto__`), so looking up a name that came from a manifest, a package or a plugin
 * would find a function instead of nothing.
 */
export function own<T>(table: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}
