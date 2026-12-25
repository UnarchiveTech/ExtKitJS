import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  isAllowedBridgeHost,
  isAllowedBridgeOrigin,
  safeTokenEqual,
  startControlBridge,
  type ControlBridgeHandle,
} from "../src/dev/control-bridge";

const ROOT = join(import.meta.dir, ".tmp-bridge-security");
let bridge: ControlBridgeHandle;

beforeAll(async () => {
  await rm(ROOT, { recursive: true, force: true });
  await mkdir(ROOT, { recursive: true });
  bridge = await startControlBridge({ rootDir: ROOT });
});
afterAll(async () => {
  await bridge.stop();
  await rm(ROOT, { recursive: true, force: true });
});

const post = (headers: Record<string, string>) =>
  fetch(bridge.session.httpUrl, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ action: "status" }),
  });

test("safeTokenEqual compares in constant-time semantics", () => {
  expect(safeTokenEqual("abc", "abc")).toBe(true);
  expect(safeTokenEqual("abc", "abd")).toBe(false);
  expect(safeTokenEqual("abc", "abcd")).toBe(false);
  expect(safeTokenEqual(null, "abc")).toBe(false);
  expect(safeTokenEqual(undefined, "abc")).toBe(false);
});

test("host and origin allow-lists", () => {
  expect(isAllowedBridgeHost("127.0.0.1:4000", 4000)).toBe(true);
  expect(isAllowedBridgeHost("localhost:4000", 4000)).toBe(true);
  expect(isAllowedBridgeHost("evil.example:4000", 4000)).toBe(false);
  expect(isAllowedBridgeHost("127.0.0.1:4001", 4000)).toBe(false);
  expect(isAllowedBridgeHost(null, 4000)).toBe(false);
  expect(isAllowedBridgeOrigin(null)).toBe(true);
  expect(isAllowedBridgeOrigin("chrome-extension://abc")).toBe(true);
  expect(isAllowedBridgeOrigin("http://localhost:3000")).toBe(true);
  expect(isAllowedBridgeOrigin("https://evil.example")).toBe(false);
  expect(isAllowedBridgeOrigin("http://localhost.evil.example")).toBe(false);
});

test("valid token succeeds", async () => {
  const res = await post({ authorization: `Bearer ${bridge.session.token}` });
  expect(res.status).toBe(200);
});

test("missing or wrong token is rejected", async () => {
  expect((await post({})).status).toBe(401);
  expect((await post({ authorization: "Bearer nope" })).status).toBe(401);
});

test("web origin that is not loopback is rejected even with a valid token", async () => {
  const res = await post({
    authorization: `Bearer ${bridge.session.token}`,
    origin: "https://evil.example",
  });
  expect(res.status).toBe(403);
});

const openSocket = (url: string) =>
  new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.onopen = () => resolve(ws);
    ws.onerror = () => reject(new Error("ws error"));
  });
const closed = (ws: WebSocket) => new Promise<number>((resolve) => (ws.onclose = (e) => resolve(e.code)));

test("session wsUrl no longer embeds the token", () => {
  expect(bridge.session.wsUrl).not.toContain("token");
});

test("websocket with a wrong first-frame token is closed and never counted", async () => {
  const ws = await openSocket(bridge.session.wsUrl);
  const done = closed(ws);
  ws.send(JSON.stringify({ type: "auth", token: "wrong" }));
  expect(await done).toBe(1008);
  expect(bridge.clientCount()).toBe(0);
});

test("websocket sending a non-auth first frame is closed", async () => {
  const ws = await openSocket(bridge.session.wsUrl);
  const done = closed(ws);
  ws.send(JSON.stringify({ type: "log", entry: { level: "log", context: "x", text: "nope" } }));
  expect(await done).toBe(1008);
  expect(bridge.logs.size()).toBe(0);
});

test("websocket with the right token is acknowledged and counted", async () => {
  const ws = await openSocket(bridge.session.wsUrl);
  const ack = new Promise<string>((resolve) => (ws.onmessage = (e) => resolve(String(e.data))));
  ws.send(JSON.stringify({ type: "auth", token: bridge.session.token }));
  expect(JSON.parse(await ack).type).toBe("auth:ok");
  expect(bridge.clientCount()).toBe(1);
  ws.close();
});

test("legacy ?token= query on the URL grants nothing", async () => {
  const ws = await openSocket(`${bridge.session.wsUrl}?token=${bridge.session.token}`);
  const done = closed(ws);
  ws.send(JSON.stringify({ type: "log", entry: { level: "log", context: "x", text: "nope" } }));
  expect(await done).toBe(1008);
});

test("the session file is created readable by its owner only", async () => {
  const { statSync } = await import("node:fs");
  const { getControlSessionPath } = await import("../src/dev/control-bridge");
  if (process.platform === "win32") return;
  const mode = statSync(getControlSessionPath(ROOT)).mode & 0o777;
  expect(mode).toBe(0o600);
});

test("a browser name cannot climb out of .extkit", async () => {
  const { getControlSessionPath } = await import("../src/dev/control-bridge");
  expect(() => getControlSessionPath(ROOT, "x/../../../outside/s")).toThrow("Invalid browser name");
  expect(() => getControlSessionPath(ROOT, "..")).toThrow("Invalid browser name");
  expect(getControlSessionPath(ROOT, "chrome")).toContain("control-session-chrome.json");
  expect(getControlSessionPath(ROOT, "firefox-android")).toContain("control-session-firefox-android.json");
});

test("an authorised request with a null or array body is answered, not a server error", async () => {
  for (const body of ["null", "[]", "42"]) {
    const res = await fetch(bridge.session.httpUrl, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${bridge.session.token}` },
      body,
    });
    expect(res.status).toBe(200);
  }
});

test("the dev server only answers to a loopback Host header", async () => {
  const { isLoopbackHostHeader } = await import("../src/dev/index");
  expect(isLoopbackHostHeader("127.0.0.1:5173")).toBe(true);
  expect(isLoopbackHostHeader("localhost")).toBe(true);
  expect(isLoopbackHostHeader("[::1]:8080")).toBe(true);
  expect(isLoopbackHostHeader("evil.com")).toBe(false);
  expect(isLoopbackHostHeader("localhost.evil.com")).toBe(false);
  expect(isLoopbackHostHeader("127.0.0.1.evil.com:80")).toBe(false);
});
