const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const source = (name) => fs.readFileSync(path.join(root, name), "utf8");
function event() {
  const listeners = new Set();
  return { addListener: (f) => listeners.add(f), removeListener: (f) => listeners.delete(f),
    fire(...args) { for (const f of listeners) f(...args); }, listeners };
}

function fixture(settings = {}, session = {}) {
  const capture = { top: 0, left: 0, width: 100, height: 240, viewportHeight: 120,
    viewportWidth: 200, documentHeight: 240, scrollY: 0 };
  const trace = [];
  const chrome = {
    windows: { onFocusChanged: event(), onRemoved: event(), get: async () => ({ focused: true }) },
    action: { onClicked: event() }, commands: { onCommand: event() },
    storage: {
      local: { get: async (keys) => Object.fromEntries(
        (Array.isArray(keys) ? keys : [keys]).filter((key) => Object.hasOwn(settings, key)).map((key) => [key, settings[key]])
      ) },
      session: {
        get: async () => ({ ...session }),
        set: async (fields) => { Object.assign(session, fields); },
        remove: async (key) => { delete session[key]; }
      }
    },
    tabs: { onActivated: event(), onRemoved: event(), onUpdated: event(), onDetached: event(),
      query: async () => [{ id: 3 }],
      captureVisibleTab: async () => "frame",
      sendMessage: async (id, message) => {
        assert.equal(id, 3);
        trace.push(message);
        if (message.type === "X_SHOT_PREPARE") return { ok: true, capture };
        if (message.type === "X_SHOT_SCROLL") return { ok: true, viewportWidth: 200, viewportHeight: 120, scrollY: message.y };
        return { ok: true };
      } },
    offscreen: { open: false,
      createDocument: async () => { chrome.offscreen.open = true; },
      closeDocument: async () => { chrome.offscreen.open = false; } },
    runtime: { onMessage: event(), getContexts: async () => chrome.offscreen.open ? [{}] : [], getURL: (name) => 'chrome-extension://test/' + name,
      sendMessage: async (message) => { trace.push(message); return { ok: true, dataUrl: "png" }; } }
  };
  const context = vm.createContext({ chrome, AbortController, URL, performance, setTimeout, clearTimeout,
    importScripts: (name) => vm.runInContext(source(name), context) });
  vm.runInContext(source("background.js"), context);
  const send = (type, jobId = "one", fields = {}, sender = { tab: { id: 3, windowId: 8 } }) =>
    new Promise((resolve) => chrome.runtime.onMessage.fire({ type, jobId, ...fields }, sender, resolve));
  return { chrome, trace, context, send, start: (jobId) => send("X_SHOT_SELECTION", jobId, { selection: {} }) };
}

test("capture pacing and quota retry budget survive wall clock changes", async () => {
  for (const wallJump of [-60_000, 0, 60_000]) {
    for (const quotaFailures of [0, 1, 2, 3]) {
      const starts = [];
      let elapsed = 0;
      let wallOffset = 0;
      let failures = 0;
      const context = vm.createContext({
        chrome: { tabs: {
          query: async () => [{ id: 3 }],
          captureVisibleTab: async () => {
            starts.push(elapsed);
            wallOffset += wallJump;
            if (failures++ < quotaFailures) throw new Error("MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND");
            return "frame";
          }
        } },
        Date: { now: () => elapsed + wallOffset },
        performance: { now: () => elapsed },
        setTimeout: (callback, wait) => { elapsed += wait; callback(); }
      });
      vm.runInContext(source("capture-controller.js"), context);
      const grab = () => context.captureVisibleFrame({ tabId: 3, windowId: 8, step: (fn) => fn(),
        controller: new AbortController() });
      if (quotaFailures === 3) {
        await assert.rejects(grab, /MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND/);
        assert.equal(starts.length, 3);
      } else {
        for (let frame = 0; frame < 4; frame += 1) assert.equal(await grab(), "frame");
        assert.equal(starts.length, 4 + quotaFailures);
      }
      for (let index = 1; index < starts.length; index += 1) {
        const gap = starts[index] - starts[index - 1];
        assert.ok(gap >= 550 && gap <= 1100, JSON.stringify({ wallJump, quotaFailures, starts }));
      }
    }
  }
});

test("scroll frame intervals cover each generated region once and preserve region order", async () => {
  const { context } = fixture();
  let tick = 0;
  const clock = { now: () => tick += 600 };
  Object.assign(context, { performance: clock, Date: clock });
  for (const viewportHeight of [64, 127, 300]) {
    for (const height of [1.25, viewportHeight, viewportHeight * 2.75]) {
      for (const offset of [0, 0.25, viewportHeight + 3]) {
        const regions = [{ top: offset, height }, { top: 5 * viewportHeight + 0.5, height: height + 0.5 }];
        const capture = { regions, viewportHeight, viewportWidth: 200,
          documentHeight: regions.at(-1).top + regions.at(-1).height,
          scrollY: offset };
        const frames = [];
        const job = { tabId: 3, windowId: 8, controller: new AbortController(), step: (fn) => fn(),
          page: async (type, { y }) => {
            if (type === "X_SHOT_SCROLL") {
              assert.ok(y >= 0 && y <= capture.documentHeight - viewportHeight);
              return { scrollY: y, viewportHeight, viewportWidth: 200 };
            }
            assert.equal(type, "X_SHOT_VERIFY");
          } };
        await context.captureFrames(job, capture, (_, frame) => frames.push(frame));
        let next = offset;
        let regionIndex = 0;
        for (const frame of frames) {
          const region = regions[regionIndex];
          assert.equal(frame.regionIndex, regionIndex);
          assert.equal(frame.outputTop, regionIndex === 0 ? 0 : height);
          assert.equal(frame.contentTop, next);
          assert.ok(frame.contentBottom > next && frame.contentBottom <= region.top + region.height);
          assert.ok(frame.scrollY <= next + 0.5 && frame.contentBottom <= frame.scrollY + viewportHeight + 0.5);
          next = frame.contentBottom;
          if (next === region.top + region.height) next = regions[++regionIndex]?.top;
        }
        assert.equal(regionIndex, regions.length);
      }
    }
  }
});

test("frame boundaries are contiguous and page is restored after repeated captures", async () => {
  const f = fixture();
  for (const id of ["first", "second"]) {
    assert.equal((await f.start(id)).ok, true);
    const frames = f.trace.filter((m) => m.jobId === id && m.type === "X_SHOT_FRAME");
    assert.deepEqual(frames.map((m) => [m.frame.contentTop, m.frame.contentBottom]), [[0, 120], [120, 222], [222, 240]]);
    assert.equal(f.chrome.offscreen.open, false);
    assert.equal(f.trace.at(-1).type, "X_SHOT_RESTORE");
  }
});

for (const [name, invalidate] of Object.entries({
  "switch away and back": (f) => { for (const tabId of [4, 3]) f.chrome.tabs.onActivated.fire({ tabId, windowId: 8 }); },
  "navigation": (f) => f.chrome.tabs.onUpdated.fire(3, { status: "loading" }),
  "tab removal": (f) => f.chrome.tabs.onRemoved.fire(3),
  "window focus loss": (f) => f.chrome.windows.onFocusChanged.fire(-1),
  "tab moved": (f) => f.chrome.tabs.onDetached.fire(3),
  "window removed": (f) => f.chrome.windows.onRemoved.fire(8),
  "Escape": (f) => f.send("X_SHOT_CANCEL"),
  "query sees another active tab": (f) => { f.chrome.tabs.query = async () => [{ id: 5 }]; }
})) {
  test(name + " during capture discards the pending frame", async () => {
    const phases = name === "query sees another active tab"
      ? ["snapshot"] : ["X_SHOT_PREPARE", "X_SHOT_SCROLL", "snapshot", "X_SHOT_VERIFY"];
    for (const phase of phases) {
      const f = fixture();
      const page = f.chrome.tabs.sendMessage;
      f.chrome.tabs.sendMessage = async (id, message) => {
        if (message.type === phase) invalidate(f);
        return page(id, message);
      };
      f.chrome.tabs.captureVisibleTab = async () => {
        if (phase === "snapshot") invalidate(f);
        return "frame";
      };
      const response = await f.start();
      assert.equal(response.ok, false, `${phase} response ${JSON.stringify(response)}`);
      assert.ok(!f.trace.some((m) => ["X_SHOT_FRAME", "X_SHOT_COPY"].includes(m.type)), phase);
      assert.equal(f.trace.at(-1).type, "X_SHOT_RESTORE", phase);
      assert.equal(f.chrome.offscreen.open, false, phase);
    }
  });
}

test("Escape after first frame cancels a multi-frame capture; stale cancel cannot affect retry", async () => {
  const f = fixture();
  const send = f.chrome.runtime.sendMessage;
  f.chrome.runtime.sendMessage = async (m) => {
    const result = await send(m);
    if (m.type === "X_SHOT_FRAME" && m.jobId === "one") f.send("X_SHOT_CANCEL");
    if (m.jobId === "two") void f.send("X_SHOT_CANCEL", "one");
    return result;
  };
  assert.equal((await f.start()).ok, false);
  assert.equal(f.trace.filter((m) => m.type === "X_SHOT_FRAME").length, 1);
  assert.equal((await f.start("two")).ok, true);
});

test("stitch failure releases offscreen owner and does not copy", async () => {
  const f = fixture();
  const send = f.chrome.runtime.sendMessage;
  f.chrome.runtime.sendMessage = (m) => m.type === "X_SHOT_FRAME" ? { ok: false, error: "decode" } : send(m);
  assert.equal((await f.start()).error, "decode");
  assert.equal(f.chrome.offscreen.open, false);
  assert.ok(!f.trace.some((m) => m.type === "X_SHOT_COPY"));
  f.chrome.runtime.sendMessage = send;
  assert.equal((await f.start("retry")).ok, true);
});

test("Chrome copies a video post as PNG by default and when MP4 is turned off", async () => {
  for (const settings of [{}, { mp4Enabled: false }]) {
    const f = fixture(settings);
    const send = f.chrome.tabs.sendMessage;
    f.chrome.tabs.sendMessage = async (id, message) => {
      const result = await send(id, message);
      if (message.type === "X_SHOT_PREPARE") {
        result.hasVideo = true;
        result.capture.height = 90;
      }
      return result;
    };
    const result = await f.start();
    assert.equal(result.ok, true, result.error);
    assert.equal(f.trace.find((message) => message.type === "X_SHOT_PREPARE").stillOnly, true);
    assert.equal(f.trace.find((message) => message.type === "X_SHOT_FINISH").forVideo, false);
    assert.equal(f.trace.find((message) => message.type === "X_SHOT_COPY").dataUrl, "png");
    assert.ok(!f.trace.some((message) => message.type === "X_SHOT_RECORD_BEGIN"));
  }
});

test("Chrome still selects background PNG when its worker has no clipboard", async () => {
  for (const settings of [{}, { backgroundPng: false, mp4Enabled: true }]) {
    const f = fixture(settings);
    await f.context.enterSelectionMode({ id: 3, url: "https://x.com/home" }, f.context.chromeSelectionOptions);
    const selection = f.trace.find(({ type }) => type === "X_SHOT_ENTER");
    assert.equal(selection.backgroundPng, settings.backgroundPng !== false);
    assert.equal(selection.recordMp4, settings.mp4Enabled === true);
  }
});

for (const support of ["absent", "rejects"]) {
  test(`background PNG sends PNG parts to an already started copy when worker clipboard ${support}`, async () => {
    const f = fixture();
    const send = f.chrome.runtime.sendMessage;
    const bytes = new Uint8Array(600_007).fill(207);
    const image = new Blob([bytes], { type: "image/png" });
    Object.assign(f.context, { fetch: async () => ({ blob: async () => image }), btoa, ClipboardItem: class {} });
    if (support === "rejects") {
      f.context.navigator = { clipboard: { write: async () => { throw new Error("NotAllowedError"); } } };
    }
    f.chrome.runtime.sendMessage = async (message) => {
      const result = await send(message);
      if (message.type === "X_SHOT_RENDER_POSTS") {
        f.chrome.tabs.onActivated.fire({ tabId: 4, windowId: 8 });
        f.chrome.tabs.query = async () => [{ id: 4 }];
        result.blobUrl = "data:image/png;base64,AA==";
      }
      return result;
    };
    const result = await f.send("X_SHOT_SELECTION", "compatibility", {
      selection: { ids: ["1"] },
      snapshot: { posts: [{ id: "1", text: "selected" }] },
      copyInPage: true
    });
    assert.equal(result.ok, true, result.error);
    const chunks = f.trace.filter(({ type }) => type === "X_SHOT_BACKGROUND_PNG_PART");
    assert.ok(chunks.length > 1);
    assert.deepEqual(chunks.map(({ last }) => last), chunks.map((_, index) => index === chunks.length - 1));
    assert.deepEqual(Buffer.concat(chunks.map(({ data }) => Buffer.from(data, "base64"))), Buffer.from(bytes));
    assert.ok(!f.trace.some(({ type }) => ["X_SHOT_PREPARE", "X_SHOT_SCROLL", "X_SHOT_RESTORE"].includes(type)));
    assert.equal(f.chrome.offscreen.open, false);
  });
}

function captureBackground(f, posts, { multi = false } = {}) {
  const copies = [];
  Object.assign(f.context, {
    navigator: { clipboard: { write: async (items) => { copies.push(...items); } } },
    ClipboardItem: class { constructor(data) { this.data = data; } },
    fetch
  });
  const response = f.send("X_SHOT_SELECTION", "snapshot", {
    selection: { ids: posts.map((post) => post.id), multi },
    snapshot: { theme: "dark", posts }
  }, { tab: { id: 3, windowId: 8, url: "https://x.com/home" } });
  return { response, copies };
}

test("background PNG keeps running when the original tab switches and navigates", async () => {
  const f = fixture();
  const send = f.chrome.runtime.sendMessage;
  f.chrome.runtime.sendMessage = async (message) => {
    const result = await send(message);
    if (message.type === "X_SHOT_RENDER_POSTS") {
      f.chrome.tabs.onActivated.fire({ tabId: 4, windowId: 8 });
      f.chrome.tabs.onUpdated.fire(3, { url: "https://x.com/other" });
      f.chrome.windows.onFocusChanged.fire(-1);
      f.chrome.tabs.query = async () => [{ id: 4 }];
      result.blobUrl = "data:image/png;base64,AA==";
    }
    return result;
  };
  const { response, copies } = captureBackground(f, [{ id: "1", text: "selected", needsLoad: false }]);
  const result = await response;
  assert.equal(result.ok, true, result.error);
  assert.equal(copies.length, 1);
  assert.equal(copies[0].data["image/png"].type, "image/png");
  assert.ok(!f.trace.some(({ type }) => ["X_SHOT_PREPARE", "X_SHOT_SCROLL", "X_SHOT_RESTORE"].includes(type)));
});

test("background PNG opens an inactive work tab only for missing content and closes it", async () => {
  const session = {};
  const f = fixture({}, session);
  const opened = [];
  const closed = [];
  f.chrome.tabs.create = async (fields) => { opened.push(fields); return { id: 9 }; };
  f.chrome.tabs.remove = async (id) => closed.push(id);
  const page = f.chrome.tabs.sendMessage;
  f.chrome.tabs.sendMessage = async (id, message) => {
    if (id !== 9) return page(id, message);
    assert.equal(message.type, "X_SHOT_READ_WORK_POST");
    assert.equal(message.postId, "12");
    assert.equal(message.includeParents, true);
    return { ok: true, posts: [
      { id: "11", text: "parent", needsLoad: false },
      { id: "12", text: "full", needsLoad: false, images: [] }
    ] };
  };
  const send = f.chrome.runtime.sendMessage;
  f.chrome.runtime.sendMessage = async (message) => {
    const result = await send(message);
    if (message.type === "X_SHOT_RENDER_POSTS") result.blobUrl = "data:image/png;base64,AA==";
    return result;
  };
  const { response, copies } = captureBackground(f, [
    { id: "12", text: "truncated", translation: "visible translation", needsLoad: true, reply: true },
    { id: "13", text: "selected" }
  ]);
  const result = await response;
  assert.equal(result.ok, true, result.error);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].active, false);
  assert.equal(opened[0].url, "https://x.com/i/web/status/12");
  assert.deepEqual(closed, [9]);
  assert.deepEqual(session, {});
  const rendered = f.trace.find(({ type }) => type === "X_SHOT_RENDER_POSTS").snapshot.posts;
  assert.deepEqual(Array.from(rendered, (post) => post.text), ["parent", "full", "selected"]);
  assert.equal(rendered[1].translation, "visible translation");
  assert.equal(copies.length, 1);
});

test("worker restart removes recorded work tabs still on the expected X post", async () => {
  const session = { "backgroundWorkTab:9": "12", "backgroundWorkTab:10": "13", elsewhere: true };
  const f = fixture({}, session);
  const closed = [];
  f.chrome.tabs.get = async (id) => ({
    url: id === 9 ? "https://x.com/owner/status/12" : "https://example.org/"
  });
  f.chrome.tabs.remove = async (id) => closed.push(id);
  await vm.runInContext("staleWorkTabCleanup", f.context);
  assert.deepEqual(closed, [9]);
  assert.deepEqual(session, { elsewhere: true });
});

test("enabled MP4 encoder failure interrupts pending playback and restores the tab", async () => {
  const f = fixture({ mp4Enabled: true });
  const send = f.chrome.tabs.sendMessage;
  f.chrome.tabCapture = { getMediaStreamId: async () => "stream" };
  f.chrome.tabs.sendMessage = async (id, m) => {
    const result = await send(id, m);
    if (m.type === "X_SHOT_PREPARE") { result.hasVideo = true; result.capture.height = 90; }
    if (m.type === "X_SHOT_VIDEO_WAIT") {
      f.chrome.runtime.onMessage.fire({ type: "X_SHOT_RECORD_ERROR", jobId: m.jobId, error: "encoder failed" },
        { url: f.chrome.runtime.getURL("offscreen.html") }, () => {});
      return new Promise(() => {});
    }
    return result;
  };
  assert.equal((await f.start()).error, "encoder failed");
  assert.equal(f.trace.find((message) => message.type === "X_SHOT_PREPARE").stillOnly, false);
  assert.equal(f.trace.find((message) => message.type === "X_SHOT_FINISH").forVideo, true);
  assert.equal(f.trace.at(-1).type, "X_SHOT_RESTORE");
  assert.equal(f.chrome.offscreen.open, false);
});

test("download completion and interruption both remove listeners", async () => {
  const f = fixture();
  const changed = event();
  f.chrome.downloads = { onChanged: changed, search: async () => [{ state: "in_progress" }] };
  for (const state of ["complete", "interrupted"]) {
    const waiting = vm.runInContext("waitForDownload(42)", f.context);
    changed.fire({ id: 42, state: { current: state } });
    if (state === "complete") await waiting;
    else await assert.rejects(waiting, /中断/);
    assert.equal(changed.listeners.size, 0);
  }
});

for (const mode of ["native", "unavailable", "rejected"]) {
  test("Firefox static video PNG clipboard path: " + mode, async () => {
    const messages = [];
    const files = [];
    const success = [];
    const ctx = vm.createContext({
      browser: mode === "unavailable" ? {} : { clipboard: {
        async setImageData(buffer, format) {
          assert.equal(format, "png");
          assert.equal(buffer.byteLength, 1);
          if (mode === "rejected") throw Error("unavailable");
          files.push(format);
        }
      } },
      fetch, XShotPngStitcher: class {
        begin() {} finish() { return { dataUrl: "data:image/png;base64,AA==" }; } abort() {}
      },
      captureFrames: async () => {}, ensureSelectedTab: async () => {},
      notify: (id, kind, text) => success.push(text),
      installCaptureController: (f) => { ctx.run = f; }
    });
    vm.runInContext(source("firefox-background.js"), ctx);
    await ctx.run({ tabId: 3, step: (f) => f(), page: (type, fields) => {
      messages.push(type);
      if (type === "X_SHOT_PREPARE") {
        assert.equal(fields.stillOnly, true);
        return { ok: true, hasVideo: true, capture: {} };
      }
      return { ok: true };
    } }, {});
    assert.equal(files.length, mode === "native" ? 1 : 0);
    assert.equal(messages.includes("X_SHOT_COPY"), mode !== "native");
    assert.match(success[0], /静态/);
  });
}
