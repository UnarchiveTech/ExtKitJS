// @ts-ignore - optional peer dependency resolved in user projects
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { storage, type StorageItem } from "./storage";

/**
 * React hook for a `StorageItem<T>` (including `storage.defineSecureItem()`)
 * or a string storage key (e.g. `"theme"` or `"sync:theme"`, Plasmo-compatible).
 * Hydrates immediately and stays live-synced across extension contexts.
 */
export function useStorage<T>(
  itemOrKey: StorageItem<T> | string,
  initialValue?: T,
): [
  T | undefined,
  (value: T | ((prev: T | undefined) => T)) => Promise<void>,
  () => Promise<void>,
] {
  const item = useMemo(
    () =>
      typeof itemOrKey === "string"
        ? storage.defineItem<T>(
            itemOrKey.includes(":") ? (itemOrKey as `${"local" | "sync" | "session" | "managed"}:${string}`) : `local:${itemOrKey}`,
            { fallback: initialValue as T },
          )
        : itemOrKey,
    [itemOrKey],
  );
  const [value, setValue] = useState<T | undefined>(initialValue);
  const writeChainRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    return storage.subscribe(item, (next) => {
      setValue(next);
    });
  }, [item]);

  const setStoredValue = useCallback(
    (next: T | ((prev: T | undefined) => T)) => {
      const run = writeChainRef.current.then(async () => {
        const resolved =
          typeof next === "function"
            ? (next as (prev: T | undefined) => T)(await item.getValue())
            : next;
        await item.setValue(resolved);
      });
      writeChainRef.current = run.catch(() => {});
      return run;
    },
    [item],
  );

  const removeStoredValue = useCallback(async () => {
    await item.removeValue();
  }, [item]);

  return [value, setStoredValue, removeStoredValue];
}
