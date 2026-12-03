export type StorageAreaName = "local" | "sync" | "session" | "managed";

export interface StorageItemOptions<T> {
  fallback: T;
  version?: number;
  migrations?: Record<number, (oldValue: any) => any | Promise<any>>;
  onMigrationComplete?: (value: T, version: number) => void;
}

export interface SecureStorageItemOptions<T> extends StorageItemOptions<T> {
  /** Passphrase used to derive the AES-GCM encryption key via PBKDF2. */
  password: string;
  /** Optional salt override for PBKDF2 key derivation. */
  salt?: string;
}

export interface StorageItem<T> {
  key: string;
  getValue: () => Promise<T>;
  setValue: (value: T) => Promise<void>;
  removeValue: () => Promise<void>;
  watch: (cb: (newValue: T, oldValue: T) => void) => () => void;
}

const memoryFallback = new Map<string, unknown>();
const watchers = new Map<string, Set<(newVal: any, oldVal: any) => void>>();

function parseKey(fullKey: string): { area: StorageAreaName; key: string } {
  const idx = fullKey.indexOf(":");
  if (idx === -1) return { area: "local", key: fullKey };
  const prefix = fullKey.slice(0, idx) as StorageAreaName;
  if (prefix === "local" || prefix === "sync" || prefix === "session" || prefix === "managed") {
    return { area: prefix, key: fullKey.slice(idx + 1) };
  }
  return { area: "local", key: fullKey };
}

function getBrowserArea(area: StorageAreaName): any {
  const api = (globalThis as any).browser ?? (globalThis as any).chrome;
  return api?.storage?.[area];
}

export const storage = {
  defineItem<T>(fullKey: string, options: StorageItemOptions<T>): StorageItem<T> {
    const { area, key } = parseKey(fullKey);

    const notify = (newVal: T, oldVal: T) => {
      const set = watchers.get(fullKey);
      if (!set) return;
      for (const cb of set) cb(newVal, oldVal);
    };

    const metaKey = `${key}$`;
    const metaFullKey = `${fullKey}$`;
    let migrationPromise: Promise<void> | null = null;

    const readRaw = async (k: string, fk: string): Promise<unknown> => {
      const storageArea = getBrowserArea(area);
      if (storageArea?.get) {
        const res = await storageArea.get(k);
        return res?.[k];
      }
      return memoryFallback.get(fk);
    };

    const writeRaw = async (k: string, fk: string, val: unknown) => {
      const storageArea = getBrowserArea(area);
      if (storageArea?.set) {
        await storageArea.set({ [k]: val });
      } else {
        memoryFallback.set(fk, val);
      }
    };

    const ensureMigrated = (): Promise<void> => {
      if (!options.version || options.version <= 1) return Promise.resolve();
      if (!migrationPromise) {
        migrationPromise = (async () => {
          const rawVal = await readRaw(key, fullKey);
          if (rawVal === undefined) {
            await writeRaw(metaKey, metaFullKey, { v: options.version });
            return;
          }
          const meta = (await readRaw(metaKey, metaFullKey)) as { v?: number } | undefined;
          let currentVer = meta?.v ?? 1;
          if (currentVer >= options.version!) return;
          let currentVal = rawVal;
          while (currentVer < options.version!) {
            currentVer++;
            const fn = options.migrations?.[currentVer];
            if (fn) currentVal = await fn(currentVal);
          }
          await writeRaw(key, fullKey, currentVal);
          await writeRaw(metaKey, metaFullKey, { v: options.version });
          options.onMigrationComplete?.(currentVal as T, options.version!);
        })().catch((err) => {
          migrationPromise = null;
          throw err;
        });
      }
      return migrationPromise;
    };

    const cloneFallback = (): T => {
      const fb = options.fallback;
      if (fb !== null && typeof fb === "object") {
        try {
          return structuredClone(fb);
        } catch {
          return fb;
        }
      }
      return fb;
    };

    const getValue = async (): Promise<T> => {
      await ensureMigrated();
      const storageArea = getBrowserArea(area);
      if (storageArea?.get) {
        const res = await storageArea.get(key);
        return (res?.[key] as T | undefined) ?? cloneFallback();
      }
      return (memoryFallback.has(fullKey) ? memoryFallback.get(fullKey) : cloneFallback()) as T;
    };

    return {
      key: fullKey,
      getValue,
      async setValue(value: T) {
        const oldVal = await getValue();
        const storageArea = getBrowserArea(area);
        const api = (globalThis as any).browser ?? (globalThis as any).chrome;
        if (storageArea?.set) {
          await storageArea.set({ [key]: value });
          if (options.version) await writeRaw(metaKey, metaFullKey, { v: options.version });
          if (!api?.storage?.onChanged?.addListener) notify(value, oldVal);
        } else {
          memoryFallback.set(fullKey, value);
          if (options.version) memoryFallback.set(metaFullKey, { v: options.version });
          notify(value, oldVal);
        }
      },
      async removeValue() {
        const oldVal = await getValue();
        const storageArea = getBrowserArea(area);
        const api = (globalThis as any).browser ?? (globalThis as any).chrome;
        if (storageArea?.remove) {
          await storageArea.remove(key);
          if (!api?.storage?.onChanged?.addListener) notify(options.fallback, oldVal);
        } else {
          memoryFallback.delete(fullKey);
          notify(options.fallback, oldVal);
        }
      },
      watch(cb) {
        let set = watchers.get(fullKey);
        if (!set) {
          set = new Set();
          watchers.set(fullKey, set);
        }
        set.add(cb);

        const api = (globalThis as any).browser ?? (globalThis as any).chrome;
        const onChanged = api?.storage?.onChanged;
        const listener =
          onChanged?.addListener
            ? (changes: Record<string, { newValue?: T; oldValue?: T }>, areaName: string) => {
                if (areaName !== area || !(key in changes)) return;
                const change = changes[key]!;
                cb(
                  (change.newValue ?? options.fallback) as T,
                  (change.oldValue ?? options.fallback) as T,
                );
              }
            : undefined;
        if (listener) {
          onChanged.addListener(listener);
        }

        return () => {
          set?.delete(cb);
          if (listener && onChanged?.removeListener) {
            onChanged.removeListener(listener);
          }
        };
      },
    };
  },

  /**
   * Subscribes to a `StorageItem<T>`, immediately hydrating with `getValue()` and
   * firing `onValue` on every subsequent change. Framework-agnostic building block
   * for React `useSyncExternalStore`, Vue refs, or Svelte stores.
   */
  subscribe<T>(item: StorageItem<T>, onValue: (value: T) => void): () => void {
    let active = true;
    void item.getValue().then((val) => {
      if (active) onValue(val);
    });
    const unwatch = item.watch((next) => {
      if (active) onValue(next);
    });
    return () => {
      active = false;
      unwatch();
    };
  },

  /**
   * Defines an AES-GCM encrypted storage item backed by WebCrypto (`crypto.subtle`).
   * Values are JSON-serialized and encrypted before writing to `chrome.storage` / fallback.
   */
  defineSecureItem<T>(fullKey: string, options: SecureStorageItemOptions<T>): StorageItem<T> {
    const rawItem = storage.defineItem<string | null>(fullKey, { fallback: null });
    const metaItem = storage.defineItem<{ v?: number } | null>(`${fullKey}$`, { fallback: null });
    const enc = new TextEncoder();
    const dec = new TextDecoder();
    let keyPromise: Promise<CryptoKey> | undefined;
    let migrationPromise: Promise<void> | null = null;

    const getCryptoKey = () => {
      if (keyPromise) return keyPromise;
      const subtle = globalThis.crypto?.subtle;
      if (!subtle) {
        throw new Error("[bunext/storage] WebCrypto subtle API is required for defineSecureItem()");
      }
      keyPromise = subtle
        .importKey("raw", enc.encode(options.password), "PBKDF2", false, ["deriveKey"])
        .then((baseKey) =>
          subtle.deriveKey(
            {
              name: "PBKDF2",
              salt: enc.encode(options.salt ?? `bunext-secure:${fullKey}`),
              iterations: 100_000,
              hash: "SHA-256",
            },
            baseKey,
            { name: "AES-GCM", length: 256 },
            false,
            ["encrypt", "decrypt"],
          ),
        );
      return keyPromise;
    };

    const encryptValue = async (value: T): Promise<string> => {
      const key = await getCryptoKey();
      const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
      const cipher = await globalThis.crypto.subtle.encrypt(
        { name: "AES-GCM", iv },
        key,
        enc.encode(JSON.stringify(value)),
      );
      const packed = new Uint8Array(iv.length + cipher.byteLength);
      packed.set(iv, 0);
      packed.set(new Uint8Array(cipher), iv.length);
      let bin = "";
      for (let i = 0; i < packed.length; i++) bin += String.fromCharCode(packed[i]!);
      return btoa(bin);
    };

    const decryptValue = async (payload: string | null, throwOnError = false): Promise<T> => {
      if (!payload) return options.fallback;
      try {
        const key = await getCryptoKey();
        const bin = atob(payload);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const iv = bytes.subarray(0, 12);
        const data = bytes.subarray(12);
        const plain = await globalThis.crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, data);
        return JSON.parse(dec.decode(plain)) as T;
      } catch (err) {
        if (throwOnError) {
          throw new Error(
            `[bunext/storage] Failed to decrypt "${fullKey}" during migration: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        return options.fallback;
      }
    };

    const ensureMigrated = (): Promise<void> => {
      if (!options.version || options.version <= 1) return Promise.resolve();
      if (!migrationPromise) {
        migrationPromise = (async () => {
          const rawVal = await rawItem.getValue();
          if (!rawVal) {
            await metaItem.setValue({ v: options.version });
            return;
          }
          const meta = await metaItem.getValue();
          let currentVer = meta?.v ?? 1;
          if (currentVer >= options.version!) return;
          let currentVal: unknown = await decryptValue(rawVal, true);
          while (currentVer < options.version!) {
            currentVer++;
            const fn = options.migrations?.[currentVer];
            if (fn) currentVal = await fn(currentVal);
          }
          await rawItem.setValue(await encryptValue(currentVal as T));
          await metaItem.setValue({ v: options.version });
          options.onMigrationComplete?.(currentVal as T, options.version!);
        })().catch((err) => {
          migrationPromise = null;
          throw err;
        });
      }
      return migrationPromise;
    };

    return {
      key: fullKey,
      async getValue() {
        await ensureMigrated();
        return decryptValue(await rawItem.getValue());
      },
      async setValue(value: T) {
        await ensureMigrated();
        await rawItem.setValue(await encryptValue(value));
      },
      async removeValue() {
        await rawItem.removeValue();
      },
      watch(cb) {
        return rawItem.watch((nextRaw, prevRaw) => {
          void Promise.all([decryptValue(nextRaw), decryptValue(prevRaw)]).then(([n, o]) =>
            cb(n, o),
          );
        });
      },
    };
  },
};
