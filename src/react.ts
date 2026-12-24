// @ts-expect-error - optional peer dependency resolved in user projects
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  hasHostPermissions,
  listenMessage,
  listenPort,
  relay,
  relayMessage,
  requestHostPermissions,
  startElementSelector,
  type PlasmoMessageHandler,
  type PlasmoMessageRequest,
  type PlasmoPort,
} from "./runtime/plasmo-runtime";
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

/**
 * Plasmo-compatible React hook for listening to extension messages (`@plasmohq/messaging/hook`).
 */
export function useMessage<TReq = unknown, TRes = unknown>(
  handler: PlasmoMessageHandler<TReq, TRes>,
): { data: TReq | undefined } {
  const [data, setData] = useState<TReq | undefined>(undefined);

  useEffect(() => {
    return listenMessage<TReq, TRes>(async (req, res) => {
      setData(req.body);
      await handler(req, res);
    });
  }, [handler]);

  return { data };
}

/**
 * Plasmo-compatible React hook for long-lived background ports (`@plasmohq/messaging/hook`).
 */
export function usePort<TReq = unknown, TRes = unknown>(name: string): {
  data: TRes | undefined;
  send: (body: TReq) => void;
  listen: (handler: (msg: TRes) => Promise<void> | void) => { port: PlasmoPort; disconnect: () => void };
} {
  const portRef = useRef<PlasmoPort | undefined>(undefined);
  const [reconnectTick, setReconnectTick] = useState(0);
  const [data, setData] = useState<TRes | undefined>(undefined);

  useEffect(() => {
    if (!name) return undefined;
    const { port, disconnect } = listenPort<TRes>(
      name,
      (msg) => setData(msg),
      () => setReconnectTick((n: number) => n + 1),
    );
    portRef.current = port;
    return disconnect;
  }, [name, reconnectTick]);

  return {
    data,
    send: (body: TReq) => {
      portRef.current?.postMessage({ name, body });
    },
    listen: (handler) => listenPort<TRes>(name, handler),
  };
}

/**
 * Plasmo-compatible React hook to register a content-script `relayMessage` bridge.
 */
export function useMessageRelay<TReq = unknown>(
  req: Pick<PlasmoMessageRequest<TReq>, "name" | "relayId" | "targetOrigin">,
): void {
  const { name, relayId, targetOrigin } = req;
  useEffect(() => relayMessage({ name, relayId, targetOrigin }), [name, relayId, targetOrigin]);
}

/**
 * Plasmo-compatible React hook to register a raw `window.postMessage` relay.
 */
export function useRelay<TReq = unknown, TRes = unknown>(
  req: Pick<PlasmoMessageRequest<TReq>, "name" | "relayId" | "targetOrigin">,
  onMessage?: (payload: { name: string; relayId?: string | undefined; body?: TReq | undefined }) => Promise<TRes> | TRes,
): () => void {
  const unsubRef = useRef<(() => void) | undefined>(undefined);
  const { name, relayId, targetOrigin } = req;
  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;
  useEffect(() => {
    unsubRef.current = relay({ name, relayId, targetOrigin }, (p) => onMessageRef.current?.(p));
    return () => unsubRef.current?.();
  }, [name, relayId, targetOrigin]);
  return () => unsubRef.current?.();
}

/**
 * Plasmo-compatible React hook syncing state with `window.location.hash` (`@plasmohq/use-hashed-state`).
 */
export function useHashedState<T>(
  key: string,
  initialValue: T,
): [T, (next: T | ((prev: T) => T)) => void] {
  const readHash = (): T => {
    const loc = globalThis.location as Location | undefined;
    if (!loc?.hash) return initialValue;
    const params = new URLSearchParams(loc.hash.replace(/^#/, ""));
    const raw = params.get(key);
    if (raw === null) return initialValue;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return raw as unknown as T;
    }
  };

  const [state, setState] = useState<T>(readHash);

  const setHashed = useCallback(
    (next: T | ((prev: T) => T)) => {
      setState((prev: T) => {
        const resolved = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
        const loc = globalThis.location as Location | undefined;
        if (loc) {
          const params = new URLSearchParams(loc.hash.replace(/^#/, ""));
          if (resolved === undefined) params.delete(key);
          else params.set(key, typeof resolved === "string" ? resolved : JSON.stringify(resolved));
          const serialized = params.toString();
          loc.hash = serialized ? `#${serialized}` : "";
        }
        return resolved;
      });
    },
    [key],
  );

  return [state, setHashed];
}

export default useHashedState;

/**
 * Plasmo-compatible React hook for interactive DOM element selection (`@plasmohq/selector`).
 */
export function useSelector(): {
  element: Element | null;
  isSelecting: boolean;
  start: () => void;
  stop: () => void;
} {
  const [element, setElement] = useState<Element | null>(null);
  const [isSelecting, setIsSelecting] = useState(false);
  const stopRef = useRef<(() => void) | undefined>(undefined);

  const stop = useCallback(() => {
    stopRef.current?.();
    stopRef.current = undefined;
    setIsSelecting(false);
  }, []);

  const start = useCallback(() => {
    stop();
    setIsSelecting(true);
    stopRef.current = startElementSelector((el) => {
      setElement(el);
      setIsSelecting(false);
    });
  }, [stop]);

  useEffect(() => stop, [stop]);
  return { element, isSelecting, start, stop };
}

/**
 * Plasmo-compatible React hook for persistent storage (`@plasmohq/persistent`).
 */
export function usePersistent<T>(key: string, initialValue?: T) {
  return useStorage<T>(key, initialValue);
}

/**
 * Plasmo-compatible React hook for host permission onboarding (`@plasmohq/permission-ui`).
 */
export function usePermissionRequest(origins: string[]): {
  granted: boolean;
  request: () => Promise<boolean>;
} {
  const [granted, setGranted] = useState(false);
  const originsKey = origins.join(",");
  useEffect(() => {
    void hasHostPermissions(originsKey ? originsKey.split(",") : []).then(setGranted);
  }, [originsKey]);
  const request = useCallback(async () => {
    const ok = await requestHostPermissions(originsKey ? originsKey.split(",") : []);
    setGranted(ok);
    return ok;
  }, [originsKey]);
  return { granted, request };
}
