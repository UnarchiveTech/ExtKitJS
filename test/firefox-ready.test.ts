// A Firefox that has just installed the extension is not ready yet; these are the waits that make the first call of a test work.
import { expect, test } from "bun:test";
import { declaresBackgroundPage, startBidiSession, waitForBackground, waitForExtensionUuid } from "../src/testing/firefox-ready";

const noWait = async () => undefined;

test("the session is started again while Firefox still has the previous one, and must answer before it counts", async () => {
  const sent: string[] = [];
  let refused = 3;
  await startBidiSession(
    {
      send: async (method: string) => {
        sent.push(method);
        if (method === "session.new" && refused-- > 0) throw new Error("session not created: Maximum number of active sessions");
        return {} as never;
      },
    },
    noWait,
  );
  expect(sent.filter((m) => m === "session.new")).toHaveLength(4);
  expect(sent.at(-1)).toBe("browsingContext.getTree");
});

test("a session.new that answers late is waited for 30 s, and the session is ended before the next try", async () => {
  const sent: Array<[string, number | undefined]> = [];
  let late = true;
  await startBidiSession(
    {
      send: async (method: string, _params?: Record<string, unknown>, timeoutMs?: number) => {
        sent.push([method, timeoutMs]);
        if (method === "session.new" && late) {
          late = false;
          throw new Error('WebDriver BiDi request "session.new" timed out after 30000ms');
        }
        return {} as never;
      },
    },
    noWait,
  );
  expect(sent[0]).toEqual(["session.new", 30_000]);
  expect(sent.map(([m]) => m)).toEqual(["session.new", "session.end", "session.new", "browsingContext.getTree"]);
});

test("a session that never starts ends in the last error", async () => {
  await expect(
    startBidiSession({ send: async () => { throw new Error("invalid session id"); } }, noWait),
  ).rejects.toThrow("invalid session id");
});

test("the extension's address is asked for again until Firefox has one", async () => {
  let calls = 0;
  const uuid = await waitForExtensionUuid(
    {
      send: async () => {
        calls++;
        return (calls < 3 ? { extensions: [{ id: "a@b", policy: null }] } : { extensions: [{ id: "a@b", policy: { uuid: "u-1" } }] }) as never;
      },
    },
    "a@b",
    noWait,
  );
  expect(uuid).toBe("u-1");
  expect(calls).toBe(3);
});

test("no address is an undefined result, not a throw", async () => {
  expect(await waitForExtensionUuid({ send: async () => { throw new Error("x"); } }, "a@b", noWait, 3)).toBeUndefined();
});

test("only background.scripts and background.page count as a background page", () => {
  expect(declaresBackgroundPage({ background: { scripts: ["a.js"] } })).toBe(true);
  expect(declaresBackgroundPage({ background: { page: "bg.html" } })).toBe(true);
  expect(declaresBackgroundPage({ background: { service_worker: "sw.js" } })).toBe(false);
  expect(declaresBackgroundPage({ background: { scripts: [] } })).toBe(false);
  expect(declaresBackgroundPage({})).toBe(false);
  expect(declaresBackgroundPage(undefined)).toBe(false);
});

test("the background wait stops as soon as it is up, and gives up quietly at the deadline", async () => {
  let calls = 0;
  expect(await waitForBackground(async () => ++calls >= 3, 1000, noWait)).toBe(true);
  expect(calls).toBe(3);
  let clock = 0;
  expect(await waitForBackground(async () => { throw new Error("no"); }, 500, async () => void (clock += 100), () => clock)).toBe(false);
});
