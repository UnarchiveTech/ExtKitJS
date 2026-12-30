// `ext.permissions` for `launchTestExtension`: read, grant and revoke the extension's optional permissions from a test. The
// calls run in a blank extension page of the real browser. `request` only works from a user action, so the page is asked to
// run it as one (a user gesture over DevTools in Chrome, user activation over WebDriver BiDi in Firefox).

export interface PermissionSet {
  permissions?: string[];
  origins?: string[];
}

export interface TestExtensionPermissions {
  /** What the extension has now, required and granted. */
  getAll(): Promise<Required<PermissionSet>>;
  contains(set: PermissionSet): Promise<boolean>;
  /**
   * Grants optional permissions (listed in `optional_permissions` / `optional_host_permissions`). Chrome may ask the user about a
   * permission that has a warning, such as `tabs` or a website, and a test cannot answer: what you get then depends on the Chrome
   * (an error that says so after `timeoutMs`, default 4000; `false`; or the grant). Permissions without a warning (`alarms`,
   * `notifications`) are granted at once, and so is everything in Firefox, which is started with its optional-permission prompt off.
   */
  grant(set: PermissionSet, options?: { timeoutMs?: number }): Promise<boolean>;
  /** Takes optional permissions back (also the ones a user would be asked about). Required ones cannot be removed. */
  revoke(set: PermissionSet): Promise<boolean>;
}

type Evaluate = <T>(fn: (...args: never[]) => T, ...args: unknown[]) => Promise<T>;

/** Runs inside the extension page, so it uses nothing from this file (see `runStorageOp`). */
export const runPermissionsOp = async (op: string, argJson: string): Promise<string> => {
  const g = globalThis as unknown as { browser?: { permissions?: Record<string, (...a: unknown[]) => Promise<unknown>> }; chrome?: { permissions?: Record<string, (...a: unknown[]) => Promise<unknown>> } };
  const api = g.browser?.permissions ?? g.chrome?.permissions;
  if (!api) throw new Error("permissions is not available in the extension page.");
  const arg = JSON.parse(argJson);
  const names: Record<string, string> = { getAll: "getAll", contains: "contains", grant: "request", revoke: "remove" };
  const method = names[op];
  if (!method) throw new Error(`Unknown permissions operation "${op}".`);
  const out = op === "getAll" ? await api.getAll!() : await api[method]!(arg);
  return JSON.stringify(out ?? null);
};

export function createPermissionsHelpers(evaluate: Evaluate, evaluateWithGesture: Evaluate): TestExtensionPermissions {
  const withTimeout = async <T>(work: Promise<T>, ms: number, explain: string): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(explain)), ms);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  const call = async (op: string, set: unknown, gesture: boolean, timeoutMs = 4000): Promise<unknown> => {
    const run = (gesture ? evaluateWithGesture : evaluate)(runPermissionsOp as never, op, JSON.stringify(set ?? null));
    const text = await withTimeout(
      run,
      timeoutMs,
      `The browser did not answer permissions.${op === "grant" ? "request" : op} within ${timeoutMs} ms. For a permission that has a warning (such as "tabs" or a website), it is waiting for the user to approve, which a test cannot do. ` +
        `Permissions without a warning can be granted this way; for the others, list them in the manifest's permissions or host_permissions for the test build, and use revoke() to test what happens without them.`,
    );
    return JSON.parse(String(text));
  };
  return {
    getAll: async () => {
      const all = (await call("getAll", null, false)) as PermissionSet;
      return { permissions: all.permissions ?? [], origins: all.origins ?? [] };
    },
    contains: async (set) => (await call("contains", set, false)) as boolean,
    grant: async (set, options) => (await call("grant", set, true, options?.timeoutMs)) as boolean,
    revoke: async (set) => (await call("revoke", set, false)) as boolean,
  };
}
