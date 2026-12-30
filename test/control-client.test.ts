import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectControlBridge, sendControlCommand, startControlBridge } from "../src";
import { createDevControlSnippetForTest } from "../src/build";

function installFakeBrowser() {
  const g = globalThis as any;
  const previous = g.browser;
  const areas: Record<string, Record<string, unknown>> = {
    local: {},
    sync: {},
    session: {},
    managed: {},
  };
  const makeArea = (name: string) => ({
    get: async (key: string) => (key in areas[name]! ? { [key]: areas[name]![key] } : {}),
    set: async (items: Record<string, unknown>) => {
      Object.assign(areas[name]!, items);
    },
    remove: async (key: string) => {
      delete areas[name]![key];
    },
  });
  let popups = 0;
  g.browser = {
    storage: {
      local: makeArea("local"),
      sync: makeArea("sync"),
      session: makeArea("session"),
      managed: makeArea("managed"),
    },
    action: {
      openPopup: async () => {
        popups += 1;
      },
    },
  };
  return {
    areas,
    popupCount: () => popups,
    restore: () => {
      if (previous === undefined) delete g.browser;
      else g.browser = previous;
    },
  };
}

async function waitForClient(rootDir: string): Promise<number> {
  let connected = 0;
  for (let i = 0; i < 100; i++) {
    const status = await sendControlCommand<{ connectedClients: number }>(rootDir, "status");
    connected = status.result?.connectedClients ?? 0;
    if (connected > 0) break;
    await Bun.sleep(10);
  }
  return connected;
}

test("runtime client answers act and storage commands over the control bridge", async () => {
  const fake = installFakeBrowser();
  const root = await mkdtemp(join(tmpdir(), "extkit-control-client-"));
  const bridge = await startControlBridge({
    rootDir: root,
    // Mirrors `extkit dev`: unresolved commands fall through to the runtime client.
    onCommand: (action) =>
      action === "act" || action === "storage" ? undefined : { handled: action },
  });
  const client = connectControlBridge({
    url: bridge.session.wsUrl,
    token: bridge.session.token,
    reconnectDelayMs: 50,
  });

  try {
    await client.ready;
    expect(await waitForClient(root)).toBe(1);

    const set = await sendControlCommand<Record<string, unknown>>(root, "storage", {
      op: "set",
      key: "sync:theme",
      value: "dark",
    });
    expect(set.ok).toBe(true);
    expect(set.result).toEqual({ op: "set", area: "sync", key: "theme", value: "dark" });
    expect(fake.areas.sync!["theme"]).toBe("dark");

    const got = await sendControlCommand<Record<string, unknown>>(root, "storage", {
      op: "get",
      key: "sync:theme",
    });
    expect(got.result).toEqual({ op: "get", area: "sync", key: "theme", value: "dark" });

    const removed = await sendControlCommand<Record<string, unknown>>(root, "storage", {
      op: "remove",
      key: "sync:theme",
    });
    expect(removed.result).toEqual({ op: "remove", area: "sync", key: "theme", removed: true });
    expect(fake.areas.sync!["theme"]).toBeUndefined();

    const act = await sendControlCommand<Record<string, unknown>>(root, "act");
    expect(act.result).toEqual({ acted: true, target: "action-popup" });
    expect(fake.popupCount()).toBe(1);
  } finally {
    client.close();
    await bridge.stop();
    fake.restore();
    await rm(root, { recursive: true, force: true });
  }
});

test("act and storage report dispatched:false when no runtime is connected", async () => {
  const root = await mkdtemp(join(tmpdir(), "extkit-control-no-client-"));
  const bridge = await startControlBridge({
    rootDir: root,
    onCommand: () => undefined,
  });
  try {
    const res = await sendControlCommand<Record<string, unknown>>(root, "storage", {
      op: "get",
      key: "theme",
    });
    expect(res.ok).toBe(true);
    expect(res.result).toEqual({
      dispatched: false,
      reason: "No active browser client connected",
    });
  } finally {
    await bridge.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("dev control snippet embeds the bridge URL and parses", () => {
  const code = createDevControlSnippetForTest("ws://127.0.0.1:4321/ws", "abc");
  expect(code).toContain('"ws://127.0.0.1:4321/ws"');
  expect(code).toContain('type: "auth"');
  expect(code).not.toContain("?token=");
  expect(code).toContain("rpc:result");
  expect(() => new Function(code)).not.toThrow();
});
