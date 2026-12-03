import { browser } from "./browser-api";
import { storage } from "./storage";

/**
 * Browser-safe compatibility implementation of `@plasmohq/storage`'s `Storage` class.
 */
export class PlasmoStorage {
  area: "local" | "sync" | "session" | "managed";

  constructor(opts?: { area?: "local" | "sync" | "session" | "managed" }) {
    this.area = opts?.area ?? "local";
  }

  async get<T = unknown>(key: string): Promise<T | undefined> {
    return storage.defineItem<T | undefined>(`${this.area}:${key}`, { fallback: undefined }).getValue();
  }

  async set<T = unknown>(key: string, value: T): Promise<void> {
    await storage.defineItem<T>(`${this.area}:${key}`, { fallback: value }).setValue(value);
  }

  async remove(key: string): Promise<void> {
    await storage.defineItem<unknown>(`${this.area}:${key}`, { fallback: undefined }).removeValue();
  }

  watch(callbacks: Record<string, (change: { newValue: unknown; oldValue: unknown }) => void>): () => void {
    const unsubs = Object.entries(callbacks).map(([key, cb]) =>
      storage
        .defineItem<unknown>(`${this.area}:${key}`, { fallback: undefined })
        .watch((newValue, oldValue) => cb({ newValue, oldValue })),
    );
    return () => unsubs.forEach((u) => u());
  }
}

/**
 * Browser-safe compatibility implementation of `@plasmohq/storage`'s `SecureStorage` class.
 * Requires `setPassword(password)` before `get` or `set`.
 */
export class PlasmoSecureStorage extends PlasmoStorage {
  private pw?: string;

  async setPassword(password: string): Promise<void> {
    this.pw = password;
  }

  private requirePassword(): string {
    if (!this.pw) {
      throw new Error("[bunext/plasmo] SecureStorage requires setPassword(password) before get/set.");
    }
    return this.pw;
  }

  override async get<T = unknown>(key: string): Promise<T | undefined> {
    return storage
      .defineSecureItem<T | undefined>(`${this.area}:${key}`, {
        fallback: undefined,
        password: this.requirePassword(),
      })
      .getValue();
  }

  override async set<T = unknown>(key: string, value: T): Promise<void> {
    await storage
      .defineSecureItem<T>(`${this.area}:${key}`, {
        fallback: value,
        password: this.requirePassword(),
      })
      .setValue(value);
  }
}

export async function sendToBackground<TReq = unknown, TRes = unknown>(req: {
  name: string;
  body?: TReq;
}): Promise<TRes> {
  return browser.runtime.sendMessage({ __plasmoMsg: req.name, body: req.body });
}

export async function sendToContentScript<TReq = unknown, TRes = unknown>(req: {
  name: string;
  body?: TReq;
}): Promise<TRes | undefined> {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return undefined;
  return browser.tabs.sendMessage(tab.id, { __plasmoMsg: req.name, body: req.body });
}
