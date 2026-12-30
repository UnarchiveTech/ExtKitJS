// Source of the code injected into dev builds (reload client and control-bridge client). Split out of build.ts.
export function createDevReloadSnippet(port: number): string {
  return `
// --- extkit dev reloader ---
(() => {
  if (typeof chrome === "undefined" || !chrome.runtime?.reload) return;
  let timer;
  // Runs the saved content scripts in the tabs that are open now (after removing what the previous run set up).
  function injectInto(scripts, emitEv) {
    if (!chrome.scripting?.executeScript || !chrome.tabs?.query) return;
      for (const s of scripts) {
        chrome.tabs.query({ url: s.matches || ["<all_urls>"] }, (tabs) => {
          // Nothing to inject: say so, so extkit does not wait for an injection that will never come.
          if (chrome.runtime.lastError || !tabs || tabs.length === 0) {
            emitEv({ kind: "content-injection-skipped", target: s.file });
            return;
          }
          for (const tab of tabs) {
            if (tab.id == null) continue;
            const target = { tabId: tab.id, allFrames: Boolean(s.allFrames) };
            chrome.scripting.executeScript(
              {
                target,
                func: () => {
                  window.dispatchEvent(new CustomEvent("__extkit_cs_cleanup"));
                },
              },
              () => {
                void chrome.runtime.lastError;
                chrome.scripting.executeScript(
                  {
                    target,
                    files: [s.file],
                    world: s.world === "MAIN" ? "MAIN" : "ISOLATED",
                  },
                  () => {
                    const err = chrome.runtime.lastError;
                    emitEv({
                      kind: err ? "content-injection-failed" : "content-injection",
                      target: s.file,
                      url: tab.url,
                      frame: s.allFrames ? "all" : "top",
                      world: s.world === "MAIN" ? "MAIN" : "ISOLATED",
                      ...(err ? { error: err.message } : {}),
                    });
                  },
                );
              },
            );
          }
        });
      }
  }
  // Chromium dev builds keep their content scripts out of the manifest and register them here, so saving one needs no
  // extension reload (a reload closes every open extension page). A build without the list has nothing to register.
  async function registerDev(list) {
    const first = !list;
    const scripting = chrome.scripting;
    if (!scripting?.registerContentScripts) return;
    try {
      if (!list) {
        const res = await fetch(chrome.runtime.getURL("extkit-content-scripts.json"));
        if (!res.ok) return;
        list = await res.json();
      }
      const old = (await scripting.getRegisteredContentScripts()).filter((s) => s.id.startsWith("extkit-dev-")).map((s) => s.id);
      if (old.length) await scripting.unregisterContentScripts({ ids: old });
      if (list.length) await scripting.registerContentScripts(list.map((s) => ({ ...s, persistAcrossSessions: false })));
      // The first registration of a session: a page opened before the worker got here has not been given the scripts.
      if (first && old.length === 0) injectInto(list.map((s) => ({ file: s.js[0], matches: s.matches, allFrames: s.allFrames, world: s.world })), () => {});
    } catch { /* ignore */ }
  }
  registerDev();
  function connect() {
    try {
      const ws = new WebSocket("ws://127.0.0.1:${port}/__extkit_reload");
      const emitEv = (event) => {
        try { if (ws.readyState === 1) ws.send(JSON.stringify({ type: "event", event })); } catch { /* ignore */ }
      };
      ws.onopen = () => emitEv({ kind: "sw-startup" });
      ws.onmessage = (ev) => {
        if (ev.data === "reload") {
          chrome.runtime.reload();
          return;
        }
        try {
          const msg = JSON.parse(String(ev.data));
          // extkit is reloading this extension from outside (over DevTools); doing it here as well would switch it off.
          if (msg?.type === "reload" && msg.external) return;
          if (msg?.type === "content-hmr" && Array.isArray(msg.registrations)) {
            registerDev(msg.registrations).then(() => ws.onmessage({ data: JSON.stringify({ ...msg, registrations: undefined }) }));
            return;
          }
          if (msg?.type === "content-hmr" && Array.isArray(msg.scripts)) {
            if (chrome.scripting?.executeScript && chrome.tabs?.query) {
              injectInto(msg.scripts, emitEv);
              // The open tabs have the new code. The browser also keeps its own copy of the manifest's content scripts,
              // which the next page load would use, so when extkit cannot reload the extension from outside it asks the
              // extension to do it, after the injections above have finished.
              if (msg.reloadAfter) setTimeout(() => chrome.runtime.reload(), 1500);
              return;
            }
            chrome.runtime.reload();
            return;
          }
          if (msg?.type === "reload" && (!msg.target || msg.target === "background" || msg.target === "manifest" || msg.target === "content")) {
            chrome.runtime.reload();
          }
        } catch { /* ignore */ }
      };
      ws.onclose = () => {
        clearTimeout(timer);
        timer = setTimeout(connect, 1000);
      };
    } catch {
      clearTimeout(timer);
      timer = setTimeout(connect, 1000);
    }
  }
  connect();
})();
`;
}

export function createDevControlSnippet(wsUrl: string, token?: string): string {
  const endpoint = JSON.stringify(wsUrl);
  const tokenLiteral = JSON.stringify(token ?? "");
  return `
// --- extkit control client ---
(() => {
  const api = globalThis.browser ?? globalThis.chrome;
  if (!api || typeof WebSocket === "undefined") return;
  const AREAS = ["local", "sync", "session", "managed"];
  let socket;
  let retry = 1000;
  let stopped = false;
  const send = (frame) => {
    try {
      if (socket && socket.readyState === 1) socket.send(JSON.stringify(frame));
    } catch { /* ignore */ }
  };
  const parseKey = (raw) => {
    const idx = raw.indexOf(":");
    if (idx > 0) {
      const area = raw.slice(0, idx);
      if (AREAS.includes(area)) return { area, key: raw.slice(idx + 1) };
    }
    return { area: "local", key: raw };
  };
  const storageOp = async (payload) => {
    const op = String(payload.op || "get");
    const target = parseKey(String(payload.key || ""));
    if (!target.key) throw new Error("storage: key is required");
    const area = api.storage && api.storage[target.area];
    if (!area) throw new Error("storage." + target.area + " is unavailable in this context");
    if (op === "get") {
      const res = await area.get(target.key);
      return { op, area: target.area, key: target.key, value: res ? (res[target.key] ?? null) : null };
    }
    if (op === "set") {
      const value = payload.value;
      await area.set({ [target.key]: value });
      return { op, area: target.area, key: target.key, value };
    }
    if (op === "remove") {
      await area.remove(target.key);
      return { op, area: target.area, key: target.key, removed: true };
    }
    throw new Error('unknown storage op "' + op + '" (expected get, set or remove)');
  };
  const actOp = async (payload) => {
    const actionApi = api.action || api.browserAction;
    const openPopup = actionApi && actionApi.openPopup;
    if (typeof openPopup === "function") {
      try {
        await openPopup.call(actionApi);
        return { acted: true, target: "action-popup" };
      } catch { /* ignore */ }
    }
    try {
      if (typeof CustomEvent === "function") {
        globalThis.dispatchEvent(new CustomEvent("extkit:act", { detail: payload }));
      }
    } catch { /* ignore */ }
    return { acted: false, dispatched: true, event: "extkit:act" };
  };
  const dispatch = (action, payload) => {
    if (action === "storage") return storageOp(payload || {});
    if (action === "act") return actOp(payload || {});
    return Promise.reject(new Error('No runtime handler for "' + action + '"'));
  };
  const connect = () => {
    if (stopped) return;
    try {
      socket = new WebSocket(${endpoint});
    } catch {
      setTimeout(connect, retry);
      return;
    }
    socket.onopen = () => {
      retry = 1000;
      if (${tokenLiteral}) {
        try { socket.send(JSON.stringify({ type: "auth", token: ${tokenLiteral} })); } catch { /* ignore */ }
      }
    };
    socket.onmessage = async (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (!msg || msg.type !== "command" || typeof msg.action !== "string") return;
      let reply;
      try {
        reply = { type: "rpc:result", id: msg.id, ok: true, result: await dispatch(msg.action, msg.payload) };
      } catch (err) {
        reply = { type: "rpc:result", id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) };
      }
      if (msg.id) send(reply);
    };
    socket.onclose = () => {
      if (stopped) return;
      setTimeout(connect, retry);
      retry = Math.min(retry * 2, 10000);
    };
  };
  connect();
})();
`;
}

export function createDevControlSnippetForTest(wsUrl: string, token?: string): string {
  return createDevControlSnippet(wsUrl, token);
}

/** Script injected into every dev UI page: live reload and state-preserving HMR over the dev server socket. */
export function createDevReloadClientScript(port: number): string {
  return `try {
  const HMR_KEY = "__extkit_hmr_state:" + location.pathname;
  const hmrAcceptors = [];
  const hmrDisposers = [];
  const hmrData = {};
  window.__extkitHmr = {
    data: hmrData,
    accept(cb) { if (typeof cb === "function") hmrAcceptors.push(cb); },
    dispose(cb) { if (typeof cb === "function") hmrDisposers.push(cb); },
  };
  const saveUiState = () => {
    try {
      for (const fn of hmrDisposers) fn(hmrData);
      const fields = [];
      document.querySelectorAll("input, textarea, select").forEach((el, idx) => {
        const key = el.id || el.name || ("idx:" + idx);
        if (el.type === "checkbox" || el.type === "radio") fields.push([key, "checked", el.checked]);
        else fields.push([key, "value", el.value]);
      });
      sessionStorage.setItem(HMR_KEY, JSON.stringify({ x: window.scrollX, y: window.scrollY, fields, data: hmrData }));
    } catch { /* ignore */ }
  };
  const restoreUiState = () => {
    try {
      const raw = sessionStorage.getItem(HMR_KEY);
      if (!raw) return;
      sessionStorage.removeItem(HMR_KEY);
      const snap = JSON.parse(raw);
      if (snap?.data) Object.assign(hmrData, snap.data);
      const all = Array.from(document.querySelectorAll("input, textarea, select"));
      for (const [key, prop, val] of snap?.fields || []) {
        const el = key.startsWith("idx:") ? all[Number(key.slice(4))] : (document.getElementById(key) || document.getElementsByName(key)[0]);
        if (el && prop in el) el[prop] = val;
      }
      if (typeof snap?.x === "number" || typeof snap?.y === "number") {
        window.scrollTo(snap.x || 0, snap.y || 0);
      }
    } catch { /* ignore */ }
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", restoreUiState);
  else restoreUiState();

  const ws = new WebSocket("ws://127.0.0.1:${port}/__extkit_reload");
  ws.onmessage = async (e) => {
    if (e.data === "reload") { saveUiState(); location.reload(); return; }
    try {
      const msg = JSON.parse(String(e.data));
      if (msg?.type === "css-swap") {
        for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
          const href = link.getAttribute("href");
          if (href) link.setAttribute("href", href.split("?")[0] + "?t=" + Date.now());
        }
        return;
      }
      if (msg?.type === "page-hmr" || msg?.type === "reload") {
        if (hmrAcceptors.length > 0) {
          for (const fn of hmrDisposers) fn(hmrData);
          const scripts = Array.from(document.querySelectorAll('script[type="module"][src]')).filter((s) => !s.src.includes("extkit-reload.js"));
          for (const s of scripts) {
            const base = s.getAttribute("src").split("?")[0];
            await import(base + "?t=" + Date.now());
          }
          for (const fn of hmrAcceptors) await fn(hmrData);
          return;
        }
        saveUiState();
        location.reload();
      }
    } catch { /* ignore */ }
  };
} catch { /* ignore */ }\n`;
}
