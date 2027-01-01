const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const optionsSource = fs.readFileSync(path.join(root, "options.js"), "utf8");

function createOptionsEnv({
  currentTab = undefined,
  activeTab = { id: 7, url: "https://x.com/home" },
  shortcut = "Alt+Shift+S",
  grantedPermissions = [],
  requestResult = true,
  search = "",
  initialStorage = {},
  hasSessionStorage = true
} = {}) {
  const elements = new Map();
  const events = [];
  const docClasses = new Set();
  const storageLocal = { ...initialStorage };
  const storageSession = {};
  const storageListeners = [];
  let closed = false;

  const getEl = (id) => {
    if (!elements.has(id)) {
      const listeners = new Map();
      elements.set(id, {
        id,
        hidden: id.endsWith("-settings") || id === "popup-shortcut",
        disabled: true,
        checked: false,
        value: "",
        textContent: "",
        classList: {
          set: new Set(),
          add(c) { this.set.add(c); },
          remove(c) { this.set.delete(c); },
          toggle(c, force) {
            if (force === undefined) {
              if (this.set.has(c)) { this.set.delete(c); return false; }
              this.set.add(c); return true;
            }
            if (force) this.set.add(c); else this.set.delete(c);
            return force;
          },
          contains(c) { return this.set.has(c); }
        },
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, []);
          listeners.get(type).push(fn);
        },
        async fire(type) {
          for (const fn of listeners.get(type) || []) await fn();
        }
      });
    }
    return elements.get(id);
  };

  const granted = new Set(grantedPermissions);
  const chrome = {
    runtime: {
      getManifest: () => ({
        version: "0.9.3",
        permissions: ["activeTab", "clipboardWrite", "offscreen", "scripting", "storage"],
        optional_permissions: ["downloads", "tabCapture"]
      }),
      sendMessage: async (msg) => {
        events.push({ type: "sendMessage", msg });
        return { ok: true, started: true };
      }
    },
    commands: {
      getAll: async () => [{ name: "start-capture", shortcut }]
    },
    tabs: {
      getCurrent: async () => currentTab,
      query: async () => activeTab ? [activeTab] : [],
      create: async (opts) => { events.push({ type: "tabs.create", opts }); }
    },
    permissions: {
      contains: async ({ permissions }) => permissions.every((p) => granted.has(p)),
      request: async ({ permissions }) => {
        events.push({ type: "permissions.request", permissions: [...permissions] });
        if (requestResult instanceof Error) throw requestResult;
        if (requestResult) permissions.forEach((p) => granted.add(p));
        return requestResult;
      }
    },
    storage: {
      onChanged: { addListener: (fn) => storageListeners.push(fn) },
      local: {
        get: async (key) => ({ [key]: storageLocal[key] }),
        set: async (fields) => {
          events.push({ type: "storage.local.set", fields: { ...fields } });
          Object.assign(storageLocal, fields);
          for (const [k, v] of Object.entries(fields)) {
            for (const fn of storageListeners) fn({ [k]: { newValue: v } }, "local");
          }
        },
        remove: async (key) => {
          events.push({ type: "storage.local.remove", key });
          delete storageLocal[key];
        }
      },
      ...(hasSessionStorage ? {
        session: {
          set: async (fields) => {
            events.push({ type: "storage.session.set", fields: { ...fields } });
            Object.assign(storageSession, fields);
          },
          remove: async (key) => {
            events.push({ type: "storage.session.remove", key });
            delete storageSession[key];
          }
        }
      } : {})
    }
  };

  const ctx = vm.createContext({
    chrome,
    location: { search },
    document: {
      documentElement: {
        classList: {
          add(c) { docClasses.add(c); },
          remove(c) { docClasses.delete(c); },
          toggle(c, force) {
            if (force) docClasses.add(c);
            else docClasses.delete(c);
          },
          contains(c) { return docClasses.has(c); }
        }
      },
      getElementById: getEl
    },
    window: {
      addEventListener() {},
      close() {
        closed = true;
        events.push({ type: "window.close" });
      }
    },
    Date
  });
  vm.runInContext(optionsSource, ctx);

  const flush = () => new Promise((resolve) => setTimeout(resolve, 10));
  return {
    getEl,
    events,
    docClasses,
    chrome,
    storageLocal,
    storageSession,
    isClosed: () => closed,
    flush
  };
}

test("popup mode enables capture on X pages, syncs shortcut, sends start message, and closes popup", async () => {
  const env = createOptionsEnv({ currentTab: undefined, activeTab: { id: 42, url: "https://x.com/user/status/1" } });
  await env.flush();

  assert.equal(env.docClasses.has("is-tab"), false);
  assert.equal(env.getEl("ext-version").textContent, "v0.9.3");
  assert.equal(env.getEl("current-shortcut").textContent, "Alt+Shift+S");
  assert.equal(env.getEl("popup-shortcut").textContent, "Alt+Shift+S");
  assert.equal(env.getEl("popup-shortcut").hidden, false);
  assert.equal(env.getEl("start-capture-btn").disabled, false);

  await env.getEl("start-capture-btn").fire("click");
  assert.equal(env.isClosed(), true);
  const sentMsg = env.events.find((e) => e.type === "sendMessage").msg;
  assert.equal(sentMsg.type, "X_SHOT_START_CAPTURE");
  assert.equal(sentMsg.tab.id, 42);
  assert.equal(sentMsg.tab.url, "https://x.com/user/status/1");
});

test("popup mode disables capture button on non-X pages while keeping settings active", async () => {
  const env = createOptionsEnv({ currentTab: undefined, activeTab: { id: 9, url: "https://example.com/" } });
  await env.flush();

  assert.equal(env.getEl("start-capture-btn").disabled, true);
  assert.match(env.getEl("capture-status").textContent, /X \(x\.com\)/);
  assert.equal(env.getEl("capture-status").classList.contains("muted"), true);
  assert.equal(env.getEl("background-png-enabled").disabled, false);
});

test("tab mode adds is-tab class when opened via options_ui", async () => {
  const env = createOptionsEnv({ currentTab: { id: 1, url: "chrome-extension://test/options.html" } });
  await env.flush();

  assert.equal(env.docClasses.has("is-tab"), true);
});

test("outputAction saves preference before requesting downloads permission", async () => {
  const env = createOptionsEnv({ currentTab: undefined, requestResult: false });
  await env.flush();

  const select = env.getEl("output-action");
  select.value = "both";
  // Firefox requires permissions.request to run inside the input handler.
  const saving = select.fire("change");
  const requestedDuringGesture = env.events.some(e => e.type === "permissions.request");
  await saving;
  assert.equal(requestedDuringGesture, true);

  const setIdx = env.events.findIndex((e) => e.type === "storage.local.set" && e.fields.outputAction === "both");
  const reqIdx = env.events.findIndex((e) => e.type === "permissions.request");
  assert.ok(setIdx >= 0 && reqIdx > setIdx);
  assert.equal(env.storageLocal.outputAction, "both");
  assert.match(env.getEl("output-action-status").textContent, /页面方式/);
});

test("mp4Enabled skips permission prompt when already granted, and writes/clears pending intent when requesting", async () => {
  const already = createOptionsEnv({
    currentTab: undefined,
    grantedPermissions: ["tabCapture", "downloads"]
  });
  await already.flush();
  const alreadyToggle = already.getEl("mp4-enabled");
  alreadyToggle.checked = true;
  await alreadyToggle.fire("change");
  assert.equal(already.events.some((e) => e.type === "permissions.request"), false);
  assert.equal(already.storageLocal.mp4Enabled, true);

  const denied = createOptionsEnv({
    currentTab: undefined,
    grantedPermissions: [],
    requestResult: false
  });
  await denied.flush();
  const deniedToggle = denied.getEl("mp4-enabled");
  deniedToggle.checked = true;
  await deniedToggle.fire("change");

  const pendingIdx = denied.events.findIndex((e) => e.type === "storage.session.set");
  const reqIdx = denied.events.findIndex((e) => e.type === "permissions.request");
  const removeIdx = denied.events.findIndex((e) => e.type === "storage.session.remove");
  assert.ok(pendingIdx >= 0 && reqIdx > pendingIdx && removeIdx > reqIdx);
  assert.equal(denied.events[pendingIdx].fields.xShotPendingPermissionSetting.key, "mp4Enabled");
  assert.equal(denied.storageLocal.mp4Enabled, undefined);
  assert.equal(denied.storageSession.xShotPendingPermissionSetting, undefined);
  assert.equal(deniedToggle.checked, false);
  assert.match(denied.getEl("mp4-status").textContent, /无法开启 MP4/);
});

test("stale recording opt-in shows a disabled setting until both grants are available", async () => {
  const env = createOptionsEnv({ initialStorage: { mp4Enabled: true }, grantedPermissions: ["tabCapture"] });
  await env.flush();
  assert.equal(env.getEl("mp4-enabled").checked, false);
  assert.match(env.getEl("mp4-status").textContent, /权限/);
  assert.ok(!env.events.some(e => e.type === "permissions.request"));
  const toggle = env.getEl("mp4-enabled");
  toggle.checked = true;
  await toggle.fire("change");
  assert.ok(env.events.some(e => e.type === "permissions.request"));
  assert.equal(toggle.checked, true);
});

test("a blocked downloads prompt reports page fallback without losing the saved output choice", async () => {
  const env = createOptionsEnv({ requestResult: new Error("blocked") });
  await env.flush();
  const select = env.getEl("output-action");
  select.value = "download";
  await select.fire("change");
  assert.equal(env.storageLocal.outputAction, "download");
  assert.equal(select.value, "download");
  assert.match(env.getEl("output-action-status").textContent, /页面方式/);
});

test("a stale successful permission response cannot switch recording back on", async () => {
  const env = createOptionsEnv();
  await env.flush();
  // Simulate revocation after the native dialog accepted, before the popup resumes.
  env.chrome.permissions.request = async () => true;
  const toggle = env.getEl("mp4-enabled");
  toggle.checked = true;
  await toggle.fire("change");
  assert.equal(toggle.checked, false);
  assert.notEqual(env.storageLocal.mp4Enabled, true);
  assert.match(env.getEl("mp4-status").textContent, /权限/);
});

test("live storage updates must not claim recording is enabled without both grants", async () => {
  const env = createOptionsEnv({ grantedPermissions: ["downloads"] });
  await env.flush();
  await env.chrome.storage.local.set({mp4Enabled: true});
  await env.flush();
  assert.equal(env.getEl("mp4-enabled").checked, false);
  assert.match(env.getEl("mp4-status").textContent, /权限/);
});

test("a slow grant check in an open settings page cannot override a newer disabled preference", async () => {
  const env = createOptionsEnv();
  await env.flush();
  let finish;
  env.chrome.permissions.contains = () => new Promise(resolve => { finish = resolve; });
  await env.chrome.storage.local.set({mp4Enabled: true});
  assert.equal(typeof finish, "function");
  await env.chrome.storage.local.set({mp4Enabled: false});
  finish(true);
  await env.flush();
  assert.equal(env.getEl("mp4-enabled").checked, false);
});

test("a successful save without an onChanged event remains the rollback value", async () => {
  const env = createOptionsEnv();
  await env.flush();
  const select = env.getEl("download-format");
  env.chrome.storage.local.set = async fields => Object.assign(env.storageLocal, fields);
  select.value = "webp";
  await select.fire("change");
  env.chrome.storage.local.set = async () => { throw new Error("write failed"); };
  select.value = "jpeg";
  await select.fire("change");
  assert.equal(select.value, "webp");
  assert.equal(env.storageLocal.downloadFormat, "webp");
});
