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
    permissions: { onRemoved: event() },
    windows: { onFocusChanged: event(), onRemoved: event(), get: async () => ({ focused: true }) },
    action: { onClicked: event() }, commands: { onCommand: event() },
    storage: {
      local: {
        set: async fields => Object.assign(settings, fields),
        remove: async key => { delete settings[key]; },
        get: async (keys) => Object.fromEntries(
          (Array.isArray(keys) ? keys : [keys]).filter((key) => Object.hasOwn(settings, key)).map((key) => [key, settings[key]])
        )
      },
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
        if (quotaFailures === 0) {
          assert.equal(starts[1] - starts[0], 0);
          assert.equal(starts[3], 1100);
        }
      }
      for (let index = 1; index < starts.length; index += 1) {
        const gap = starts[index] - starts[index - 1];
        assert.ok(gap >= 0 && gap <= 1100, JSON.stringify({ wallJump, quotaFailures, starts }));
      }
      for (let index = 2; index < starts.length; index += 1) {
        const windowGap = starts[index] - starts[index - 2];
        assert.ok(windowGap >= 1100, JSON.stringify({ wallJump, quotaFailures, starts }));
      }
    }
  }

  const firefoxStarts = [];
  let firefoxElapsed = 0;
  const firefoxContext = vm.createContext({
    browser: { tabs: {
      query: async () => [{ id: 3 }],
      captureVisibleTab: async () => {
        firefoxStarts.push(firefoxElapsed);
        return "frame";
      }
    } },
    performance: { now: () => firefoxElapsed },
    setTimeout: (callback, wait) => { firefoxElapsed += wait; callback(); }
  });
  vm.runInContext(source("capture-controller.js"), firefoxContext);
  for (let frame = 0; frame < 4; frame += 1) {
    assert.equal(await firefoxContext.captureVisibleFrame({ tabId: 3, windowId: 8, step: (fn) => fn(),
      controller: new AbortController() }), "frame");
  }
  assert.deepEqual(firefoxStarts, [0, 0, 0, 0]);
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
  let offscreenCreates = 0;
  const origCreate = f.chrome.offscreen.createDocument;
  f.chrome.offscreen.createDocument = async (...args) => { offscreenCreates += 1; return origCreate(...args); };
  for (const id of ["first", "second"]) {
    assert.equal((await f.start(id)).ok, true);
    const frames = f.trace.filter((m) => m.jobId === id && m.type === "X_SHOT_FRAME");
    assert.deepEqual(frames.map((m) => [m.frame.contentTop, m.frame.contentBottom]), [[0, 120], [120, 222], [222, 240]]);
    assert.equal(f.chrome.offscreen.open, true);
    assert.ok(f.trace.some((m) => m.jobId === id && m.type === "X_SHOT_RESTORE"));
  }
  // Consecutive pure-PNG captures reuse the warm Offscreen document instead of recreating it.
  assert.equal(offscreenCreates, 1);
  assert.deepEqual(f.trace.filter(m => m.type === "X_SHOT_RELEASE").map(m => m.jobId), ["first", "second"]);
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

for (const revokedPermission of ["tabCapture", "downloads"]) {
  test(`Chrome copies a video post as PNG after ${revokedPermission} is revoked`, async () => {
    const f = fixture({ backgroundPng: false, mp4Enabled: true });
    const granted = new Set(["tabCapture", "downloads"]);
    f.chrome.permissions = { contains: async ({ permissions }) => permissions.every((p) => granted.has(p)) };
    const send = f.chrome.tabs.sendMessage;
    f.chrome.tabs.sendMessage = async (id, message) => {
      const result = await send(id, message);
      if (message.type === "X_SHOT_PREPARE") {
        result.hasVideo = true;
        result.capture.height = 90;
      }
      return result;
    };

    assert.equal((await f.context.chromeSelectionOptions()).recordMp4, true);
    granted.delete(revokedPermission);

    const result = await f.start();
    assert.equal(result.ok, true, result.error);
    assert.equal(f.trace.find(({ type }) => type === "X_SHOT_PREPARE").stillOnly, true);
    assert.equal(f.trace.find(({ type }) => type === "X_SHOT_FINISH").forVideo, false);
    assert.equal(f.trace.find(({ type }) => type === "X_SHOT_COPY").dataUrl, "png");
    assert.ok(!f.trace.some(({ type }) => type === "X_SHOT_RECORD_BEGIN"));
    assert.equal((await f.context.chromeSelectionOptions()).recordMp4, false);
  });
}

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
    assert.equal(f.chrome.offscreen.open, true);
    assert.ok(f.trace.some(({ type }) => type === "X_SHOT_RELEASE"));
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
  f.chrome.tabs.get = async () => ({ url: opened[0].url });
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
  assert.equal(result.timings.needsWorkTab, true);
  assert.equal(result.timings.workTabCount, 1);
  assert.equal(opened[0].active, false);
  assert.equal(opened[0].url, "https://x.com/i/web/status/12");
  assert.deepEqual(closed, [9]);
  assert.deepEqual(session, {});
  const rendered = f.trace.find(({ type }) => type === "X_SHOT_RENDER_POSTS").snapshot.posts;
  assert.deepEqual(Array.from(rendered, (post) => post.text), ["parent", "full", "selected"]);
  assert.equal(rendered[1].translation, "visible translation");
  assert.equal(copies.length, 1);

  // A complete reply still opens a tab for its ancestors. A nested quote
  // can independently need a tab even when the selected post is complete.
  const reply = await captureBackground(f, [{ id: "12", reply: true, needsLoad: false }]).response;
  assert.equal(reply.ok, true, reply.error);
  assert.equal(reply.timings.needsWorkTab, true);
  assert.equal(reply.timings.workTabCount, 1);
  f.chrome.tabs.sendMessage = async (id, message) => {
    if (id !== 9) return page(id, message);
    assert.equal(message.includeParents, false);
    return { ok: true, posts: [{ id: "12", text: "full quote", needsLoad: false }] };
  };
  const quote = await captureBackground(f, [{
    id: "13", needsLoad: false, quote: { id: "12", needsLoad: true }
  }]).response;
  assert.equal(quote.ok, true, quote.error);
  assert.equal(quote.timings.needsWorkTab, true);
  assert.equal(quote.timings.workTabCount, 1);
});

test("missing photos reuse only same-job indexed CDN hints without activating a tab", async () => {
  const session = {};
  const f = fixture({}, session);
  const cdn = "https://pbs.twimg.com/media/";
  const seen = [];
  f.chrome.tabs.get = async () => ({ url: "https://x.com/owner/status/42" });
  f.chrome.tabs.create = async options => { assert.equal(options.active, false); return { id: 17 }; };
  const closed = [];
  f.chrome.tabs.remove = async id => closed.push(id);
  f.chrome.tabs.sendMessage = async (id, message) => {
    if (id !== 17) return { ok: true };
    seen.push({ ...message.photoSources });
    return { ok: true, posts: [{ id: "42", needsLoad: seen.length === 1,
      images: Object.entries(message.photoSources).map(([slot, src]) => ({ slot, src })) }] };
  };
  const job = {
    tabId: 3, windowId: 8, step: fn => fn(),
    async page(type, args) {
      assert.equal(type, "X_SHOT_READ_PHOTO_SOURCES");
      assert.equal(args.postId, "42");
      return { images: [{ slot: "photo/2", src: cdn + "b" }, { slot: "photo/3", src: "https://other.test/3" }] };
    }
  };
  const source = { id: "42", needsLoad: true, images: [
    { slot: "photo/1", src: cdn + "a" }, { slot: "video/2", src: cdn + "poster" }
  ] };
  const result = await f.context.completePostSnapshot(job, {}, { posts: [source] });
  assert.deepEqual(seen, [{ "photo/1": cdn + "a" }, { "photo/1": cdn + "a", "photo/2": cdn + "b" }]);
  assert.deepEqual(Array.from(result.posts[0].images, item => item.src), [cdn + "a", cdn + "b", cdn + "poster"]);
  assert.deepEqual(closed, [17]);
  assert.deepEqual(session, {});
});

test("work tab counts duplicate URLs by slot and remembers missing slots across retries", async () => {
  const f = fixture();
  const image = { src: "https://pbs.twimg.com/media/repeat", slot: "photo/1" };
  const images = [image, { ...image, slot: "photo/2" }];
  const job = { tabId: 3, windowId: 8, step: fn => fn() };
  const source = { id: "42", needsLoad: true, images: [image] };
  let reads = 0;
  f.chrome.tabs.get = async () => ({ url: "https://x.com/owner/status/42" });
  f.chrome.tabs.create = async () => ({ id: 17 });
  f.chrome.tabs.remove = async () => {};
  f.chrome.tabs.sendMessage = async id => {
    if (id !== 17) return { ok: true };
    reads++;
    const post = reads === 1 ? { needsLoad: true, expectedPhotos: 2, images: [] } :
      { needsLoad: false, images: reads === 2 ? [image] : images };
    return { ok: true, posts: [{ id: "42", ...post }] };
  };
  const { posts } = await f.context.completePostSnapshot(job, {}, { posts: [source] });
  assert.equal(reads, 3);
  assert.deepEqual(Array.from(posts[0].images, item => item.slot), ["photo/1", "photo/2"]);
});

test("work tab takeover stops reads and injection, preserves the tab and releases listeners", async () => {
  for (const mode of ["active", "pending", "switch-back", "navigate-back", "moved", "during-cleanup"]) {
    const session = {};
    const f = fixture({}, session);
    const tabs = f.chrome.tabs;
    const events = [tabs.onActivated, tabs.onUpdated, tabs.onDetached];
    const counts = events.map(event => event.listeners.size);
    const tab = { id: 78, active: mode === "active", url: "https://x.com/owner/status/77" };
    if (mode === "pending") tab.pendingUrl = "https://x.com/other/status/777";
    tabs.create = async () => tab;
    tabs.get = async () => tab;
    const actions = [];
    tabs.remove = async () => actions.push("close");
    f.chrome.scripting = { executeScript: async () => actions.push("inject") };
    tabs.sendMessage = async id => {
      if (id !== tab.id) return { ok: true };
      actions.push("read");
      if (mode === "switch-back") {
        tabs.onActivated.fire({ tabId: tab.id, windowId: 8 });
        tabs.onActivated.fire({ tabId: 3, windowId: 8 });
      }
      if (mode === "navigate-back") {
        tabs.onUpdated.fire(tab.id, { url: "https://x.com/home" });
        tabs.onUpdated.fire(tab.id, { url: tab.url });
      }
      if (mode === "moved") tabs.onDetached.fire(tab.id);
      if (mode === "during-cleanup") tab.active = true;
      return { ok: true, posts: [{ id: "77", text: "ready" }] };
    };
    const job = { tabId: 3, windowId: 8, step: fn => fn(), controller: new AbortController() };
    const result = f.context.readPostInWorkTab(job, "77");
    if (mode === "during-cleanup") await result;
    else await assert.rejects(result, /标签页/, mode);
    assert.deepEqual(actions, ["active", "pending"].includes(mode) ? [] : ["read"], mode);
    assert.deepEqual(session, {});
    assert.deepEqual(events.map(event => event.listeners.size), counts);
  }
});

test("worker restart removes recorded work tabs still on the expected X post", async () => {
  const session = { "backgroundWorkTab:9": "12", "backgroundWorkTab:10": "13",
    "backgroundWorkTab:11": "12", "backgroundWorkTab:12": "12", elsewhere: true };
  const f = fixture({}, session);
  const closed = [];
  f.chrome.tabs.get = async (id) => ({
    active: id === 11,
    pendingUrl: id === 12 ? "https://x.com/other/status/123" : undefined,
    url: id === 10 ? "https://example.org/" : "https://x.com/owner/status/12"
  });
  f.chrome.tabs.remove = async (id) => closed.push(id);
  await vm.runInContext("staleWorkTabCleanup", f.context);
  assert.deepEqual(closed, [9]);
  assert.deepEqual(session, { elsewhere: true });
});

for (const interruption of ["encoder failure", "permission revocation"]) {
  test(`MP4 ${interruption} interrupts pending playback and restores the tab`, async () => {
    const f = fixture({ mp4Enabled: true });
    const send = f.chrome.tabs.sendMessage;
    f.chrome.tabCapture = { getMediaStreamId: async () => "stream" };
    f.chrome.tabs.sendMessage = async (id, m) => {
      const result = await send(id, m);
      if (m.type === "X_SHOT_PREPARE") { result.hasVideo = true; result.capture.height = 90; }
      if (m.type === "X_SHOT_VIDEO_WAIT") {
        if (interruption === "permission revocation") {
          f.chrome.permissions.onRemoved.fire({ permissions: ["tabCapture"] });
        } else {
          f.chrome.runtime.onMessage.fire({ type: "X_SHOT_RECORD_ERROR", jobId: m.jobId, error: "encoder failed" },
            { url: f.chrome.runtime.getURL("offscreen.html") }, () => {});
        }
        return new Promise(() => {});
      }
      return result;
    };
    assert.match((await f.start()).error, interruption === "permission revocation" ? /权限已撤销/ : /encoder failed/);
    assert.equal(f.trace.find((message) => message.type === "X_SHOT_PREPARE").stillOnly, false);
    assert.equal(f.trace.find((message) => message.type === "X_SHOT_FINISH").forVideo, true);
    assert.equal(f.trace.at(-1).type, "X_SHOT_RESTORE");
    assert.equal(f.chrome.offscreen.open, false);
  });
}

test("download completion and interruption both remove listeners and use parameterized format label", async () => {
  const f = fixture();
  const changed = event();
  f.chrome.downloads = { onChanged: changed, search: async () => [{ state: "in_progress" }] };
  for (const [state, label, expected] of [
    ["complete", "PNG", null],
    ["interrupted", "PNG", /PNG 下载中断/],
    ["interrupted", "WebP", /WebP 下载中断/],
    ["interrupted", "MP4", /MP4 下载中断/]
  ]) {
    const waiting = vm.runInContext(`waitForDownload(42, ${JSON.stringify(label)})`, f.context);
    changed.fire({ id: 42, state: { current: state } });
    if (state === "complete") await waiting;
    else await assert.rejects(waiting, expected);
    assert.equal(changed.listeners.size, 0);
  }
});

for (const mode of ["native", "unavailable", "rejected", "sync-error"]) {
  test("Firefox static video PNG clipboard path: " + mode, async () => {
    const messages = [];
    const files = [];
    const success = [];
    const ctx = vm.createContext({
      browser: mode === "unavailable" ? {} : { clipboard: {
        setImageData(buffer, format) {
          assert.equal(format, "png");
          assert.equal(buffer.byteLength, 1);
          if (mode === "sync-error") throw Error("policy blocked");
          if (mode === "rejected") return Promise.reject(Error("unavailable"));
          files.push(format);
          return Promise.resolve();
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

test("in-viewport post captures during offscreen startup without scrolling", async () => {
  const f = fixture();
  let visibleCaptures = 0;
  const offscreenReady = Promise.withResolvers();
  f.chrome.offscreen.createDocument = async () => {
    await offscreenReady.promise;
    f.chrome.offscreen.open = true;
  };
  f.chrome.tabs.captureVisibleTab = async () => { visibleCaptures += 1; return "frame"; };
  const page = f.chrome.tabs.sendMessage;
  f.chrome.tabs.sendMessage = async (id, message) => {
    if (message.type === "X_SHOT_PREPARE") {
      return {
        ok: true,
        capture: { top: 100, left: 10, width: 100, height: 300, topInset: 0, scrollY: 0,
          viewportWidth: 200, viewportHeight: 600, documentHeight: 1200 }
      };
    }
    return page(id, message);
  };
  const result = f.start();
  await new Promise(setImmediate);
  const capturedBeforeOffscreenReady = visibleCaptures;
  const earlyStitch = f.trace.some((m) => m.type === "X_SHOT_BEGIN" || m.type === "X_SHOT_FRAME");
  offscreenReady.resolve();
  assert.equal((await result).ok, true);
  assert.equal(capturedBeforeOffscreenReady, 1);
  assert.equal(earlyStitch, false);
  assert.equal(f.trace.filter((m) => m.type === "X_SHOT_SCROLL").length, 0);
  assert.equal(visibleCaptures, 1);
  assert.equal(f.trace.filter((m) => m.type === "X_SHOT_NOTICE" && m.kind === "progress").length, 0);
  assert.deepEqual(f.trace.filter((m) => m.type === "X_SHOT_FRAME").map((m) => [m.frame.contentTop, m.frame.contentBottom]), [[100, 400]]);
});

test("multi-selected posts inside the same viewport reuse a single verified capture", async () => {
  const f = fixture();
  let visibleCaptures = 0;
  f.chrome.tabs.captureVisibleTab = async () => { visibleCaptures += 1; return "frame"; };
  const page = f.chrome.tabs.sendMessage;
  f.chrome.tabs.sendMessage = async (id, message) => {
    if (message.type === "X_SHOT_PREPARE") {
      return {
        ok: true,
        capture: {
          top: 0, left: 0, width: 100, height: 300, topInset: 0, scrollY: 0,
          viewportWidth: 200, viewportHeight: 800, documentHeight: 1600,
          regions: [{ top: 40, left: 0, width: 100, height: 120 }, { top: 300, left: 0, width: 100, height: 180 }]
        }
      };
    }
    return page(id, message);
  };
  assert.equal((await f.start()).ok, true);
  assert.equal(f.trace.filter((m) => m.type === "X_SHOT_SCROLL").length, 0);
  assert.equal(visibleCaptures, 1);
  assert.equal(f.trace.filter((m) => m.type === "X_SHOT_VERIFY").length, 1);
  assert.deepEqual(f.trace.filter((m) => m.type === "X_SHOT_FRAME").map((m) => m.dataUrl), ["frame", null]);
  assert.deepEqual(
    f.trace.filter((m) => m.type === "X_SHOT_FRAME").map((m) => [m.frame.regionIndex, m.frame.contentTop, m.frame.contentBottom]),
    [[0, 40, 160], [1, 300, 480]]
  );
});

test("frame 1 stays put unless aligning saves a frame", async () => {
  const runCase = async (capture) => {
    const f = fixture();
    const page = f.chrome.tabs.sendMessage;
    f.chrome.tabs.sendMessage = async (id, message) => {
      const response = await page(id, message);
      if (message.type === "X_SHOT_PREPARE") return { ok: true, capture };
      if (message.type === "X_SHOT_SCROLL") return { ...response, viewportWidth: capture.viewportWidth, viewportHeight: capture.viewportHeight };
      return response;
    };
    assert.equal((await f.start()).ok, true);
    return f;
  };

  const tall = await runCase({ top: 200, left: 0, width: 100, height: 1200, topInset: 0, scrollY: 150,
    viewportWidth: 200, viewportHeight: 900, documentHeight: 3000 });
  assert.deepEqual(tall.trace.filter((m) => m.type === "X_SHOT_SCROLL").map((m) => m.y), [1046]);
  assert.deepEqual(
    tall.trace.filter((m) => m.type === "X_SHOT_FRAME").map((m) => [m.frame.contentTop, m.frame.contentBottom]),
    [[200, 1050], [1050, 1400]]
  );

  const short = await runCase({ top: 800, left: 0, width: 100, height: 600, topInset: 0, scrollY: 0,
    viewportWidth: 200, viewportHeight: 900, documentHeight: 3000 });
  assert.deepEqual(short.trace.filter((m) => m.type === "X_SHOT_SCROLL").map((m) => m.y), [796]);
  assert.deepEqual(
    short.trace.filter((m) => m.type === "X_SHOT_FRAME").map((m) => [m.frame.contentTop, m.frame.contentBottom]),
    [[800, 1400]]
  );
});

test("pipelined stitching overlaps frame 2 scroll cleanly and aborts on frame 1 failure", async () => {
  const f = fixture();
  const events = [];
  let resolveFrame1;
  const page = f.chrome.tabs.sendMessage;
  f.chrome.tabs.sendMessage = async (id, message) => {
    if (message.type === "X_SHOT_PREPARE") {
      return {
        ok: true,
        capture: { top: 0, left: 0, width: 100, height: 220, topInset: 0, scrollY: 0,
          viewportWidth: 200, viewportHeight: 120, documentHeight: 300 }
      };
    }
    if (message.type === "X_SHOT_SCROLL") {
      events.push(`scroll:${message.y}`);
      if (resolveFrame1) resolveFrame1({ ok: true });
    }
    return page(id, message);
  };
  const send = f.chrome.runtime.sendMessage;
  let frameIndex = 0;
  f.chrome.runtime.sendMessage = async (message) => {
    if (message.type === "X_SHOT_FRAME") {
      const idx = ++frameIndex;
      events.push(`frame-start:${idx}`);
      f.trace.push(message);
      if (idx === 1) return new Promise((resolve) => { resolveFrame1 = resolve; });
      return { ok: true };
    }
    return send(message);
  };
  assert.equal((await f.start()).ok, true);
  assert.equal(events.indexOf("frame-start:1") < events.indexOf("scroll:116"), true, JSON.stringify(events));
  assert.equal(events.indexOf("scroll:116") < events.indexOf("frame-start:2"), true, JSON.stringify(events));

  const errFixture = fixture();
  const errPage = errFixture.chrome.tabs.sendMessage;
  errFixture.chrome.tabs.sendMessage = async (id, message) => {
    if (message.type === "X_SHOT_PREPARE") {
      return {
        ok: true,
        capture: { top: 0, left: 0, width: 100, height: 220, topInset: 0, scrollY: 0,
          viewportWidth: 200, viewportHeight: 120, documentHeight: 300 }
      };
    }
    return errPage(id, message);
  };
  const errSend = errFixture.chrome.runtime.sendMessage;
  let rejectFrame1;
  errFixture.chrome.runtime.sendMessage = (message) => {
    if (message.type === "X_SHOT_FRAME") {
      errFixture.trace.push(message);
      return new Promise((resolve) => { rejectFrame1 = resolve; });
    }
    return errSend(message);
  };
  const errTabPage = errFixture.chrome.tabs.sendMessage;
  errFixture.chrome.tabs.sendMessage = async (id, message) => {
    if (message.type === "X_SHOT_SCROLL") {
      const result = errTabPage(id, message);
      rejectFrame1({ ok: false, error: "frame-1-bad" });
      return result;
    }
    return errTabPage(id, message);
  };
  const failure = await errFixture.start();
  assert.equal(failure.ok, false);
  assert.equal(failure.error, "frame-1-bad");
  assert.equal(errFixture.trace.filter((m) => m.type === "X_SHOT_FRAME").length, 1);
  assert.equal(errFixture.chrome.offscreen.open, false);
});

test("offscreen document starts alongside X_SHOT_PREPARE and closes when prepare fails", async () => {
  const f = fixture();
  let offscreenCreatedBeforePrepareDone = false;
  let resolvePrepare;
  f.chrome.offscreen.createDocument = async () => { f.chrome.offscreen.open = true; };
  const page = f.chrome.tabs.sendMessage;
  f.chrome.tabs.sendMessage = async (id, message) => {
    if (message.type === "X_SHOT_PREPARE") {
      return new Promise((resolve) => {
        resolvePrepare = resolve;
        queueMicrotask(() => {
          offscreenCreatedBeforePrepareDone = f.chrome.offscreen.open;
          resolve({ ok: true, capture: { top: 0, left: 0, width: 100, height: 90, topInset: 0, scrollY: 0,
            viewportWidth: 200, viewportHeight: 120, documentHeight: 240 } });
        });
      });
    }
    return page(id, message);
  };
  assert.equal((await f.start()).ok, true);
  assert.equal(resolvePrepare !== undefined, true);
  assert.equal(offscreenCreatedBeforePrepareDone, true);
  assert.equal(f.chrome.offscreen.open, true);

  const failed = fixture();
  const failPage = failed.chrome.tabs.sendMessage;
  failed.chrome.tabs.sendMessage = async (id, message) => {
    if (message.type === "X_SHOT_PREPARE") {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { ok: false, error: "prepare-failed" };
    }
    return failPage(id, message);
  };
  const result = await failed.start("fail-prepare");
  assert.equal(result.ok, false);
  assert.equal(result.error, "prepare-failed");
  assert.equal(failed.chrome.offscreen.open, false);
});

test("mid-document subpixel overhang splits rather than stretching source rows", async () => {
  const f = fixture();
  const page = f.chrome.tabs.sendMessage;
  f.chrome.tabs.sendMessage = async (id, message) => {
    const response = await page(id, message);
    if (message.type === "X_SHOT_PREPARE") {
      return {
        ok: true,
        capture: { top: 0, left: 0, width: 100, height: 100.25, topInset: 0, scrollY: 0,
          viewportWidth: 200, viewportHeight: 100, documentHeight: 500 }
      };
    }
    if (message.type === "X_SHOT_SCROLL") return { ...response, viewportWidth: 200, viewportHeight: 100 };
    return response;
  };
  assert.equal((await f.start()).ok, true);
  assert.deepEqual(
    f.trace.filter((m) => m.type === "X_SHOT_FRAME").map((m) => [m.frame.contentTop, m.frame.contentBottom]),
    [[0, 100], [100, 100.25]]
  );
});

test("xShotNormalizeMediaKey ignores query parameter order when removing name", () => {
  const docEl = { classList: { add() {}, remove() {}, contains: () => false }, append() {} };
  const ctx = vm.createContext({
    URL,
    document: { documentElement: docEl, addEventListener() {}, removeEventListener() {}, getElementById: () => null },
    window: { addEventListener() {}, removeEventListener() {} },
    chrome: { runtime: { onMessage: { addListener() {} }, sendMessage: async () => ({ ok: true }) } },
    setTimeout, clearTimeout, setInterval, clearInterval,
    crypto: { randomUUID: () => "k" },
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 }
  });
  vm.runInContext(source("dom-shared.js"), ctx);
  vm.runInContext(source("content.js"), ctx);
  assert.equal(
    ctx.xShotNormalizeMediaKey("https://pbs.twimg.com/media/abc.jpg?name=small&format=jpg"),
    ctx.xShotNormalizeMediaKey("https://pbs.twimg.com/media/abc.jpg?format=jpg&name=large")
  );
});

test("non-background capture streams finish blobUrl through worker clipboard when supported", async () => {
  const f = fixture();
  const copied = [];
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  Object.assign(f.context, {
    fetch: async (url) => ({ blob: async () => new Blob([url === "blob://stitched" ? bytes : []], { type: "image/png" }) }),
    ClipboardItem: class { constructor(data) { this.data = data; } },
    navigator: { clipboard: { write: async (items) => { copied.push(...items); } } }
  });
  const send = f.chrome.runtime.sendMessage;
  f.chrome.runtime.sendMessage = async (message) => {
    const res = await send(message);
    if (message.type === "X_SHOT_FINISH") return { ok: true, blobUrl: "blob://stitched", width: 100, height: 240 };
    return res;
  };
  assert.equal((await f.start()).ok, true);
  assert.equal(f.trace.find((m) => m.type === "X_SHOT_FINISH").asBlob, true);
  assert.equal(copied.length, 1);
  assert.equal(copied[0].data["image/png"].size, 4);
  assert.ok(!f.trace.some((m) => m.type === "X_SHOT_COPY"));
});

test("background PNG Esc cancel aborts render and closes offscreen", async () => {
  const f = fixture();
  const send = f.chrome.runtime.sendMessage;
  f.chrome.runtime.sendMessage = (message) => {
    f.trace.push(message);
    if (message.type === "X_SHOT_RENDER_POSTS") return new Promise(() => {});
    return send(message);
  };
  const pending = f.send("X_SHOT_SELECTION", "bg-cancel", {
    selection: { ids: ["1"] },
    snapshot: { posts: [{ id: "1", text: "hi", needsLoad: false }] }
  }, { tab: { id: 3, windowId: 8, url: "https://x.com/home" } });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const cancelRes = await f.send("X_SHOT_CANCEL", "bg-cancel");
  assert.equal(cancelRes.ok, true);
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(f.chrome.offscreen.open, false);
});

test("PNG outputAction supports download-only, both, and page fallback without chrome.downloads", async () => {
  const f = fixture();
  const downloaded = [];
  const changed = event();
  f.chrome.downloads = {
    onChanged: changed,
    search: async () => [{ state: "complete" }],
    download: async (opts) => { downloaded.push(opts); return 77; }
  };
  const send = f.chrome.runtime.sendMessage;
  f.chrome.runtime.sendMessage = async (m) => {
    const res = await send(m);
    if (m.type === "X_SHOT_RENDER_POSTS") return { ok: true, blobUrl: "blob://bg-png", width: 100, height: 100 };
    return res;
  };
  Object.assign(f.context, { fetch: async () => ({ blob: async () => new Blob([new Uint8Array([1, 2])], { type: "image/png" }) }) });

  const dlRes = await f.send("X_SHOT_SELECTION", "dl-only", {
    selection: { ids: ["42"], outputAction: "download", filenameHint: { handle: "@alice", id: "42" } },
    snapshot: { posts: [{ id: "42", handle: "@alice", text: "hi", needsLoad: false }] }
  }, { tab: { id: 3, windowId: 8, url: "https://x.com/alice/status/42" } });
  assert.equal(dlRes.ok, true);
  assert.equal(downloaded.length, 1);
  assert.equal(downloaded[0].filename, "X-Post-Screenshot/x-alice-42.png");
  assert.ok(!f.trace.some((m) => m.type === "X_SHOT_COPY"));

  const copied = [];
  Object.assign(f.context, {
    ClipboardItem: class { constructor(data) { this.data = data; } },
    navigator: { clipboard: { write: async (items) => { copied.push(...items); } } }
  });
  const bothRes = await f.send("X_SHOT_SELECTION", "dl-both", {
    selection: { ids: ["42"], outputAction: "both", filenameHint: { handle: "@alice", id: "42" } },
    snapshot: { posts: [{ id: "42", handle: "@alice", text: "hi", needsLoad: false }] }
  }, { tab: { id: 3, windowId: 8, url: "https://x.com/alice/status/42" } });
  assert.equal(bothRes.ok, true);
  assert.equal(downloaded.length, 2);
  assert.equal(copied.length, 1);

  // When chrome.downloads is unavailable, fall back to X_SHOT_DOWNLOAD in page
  const fallback = fixture();
  delete fallback.chrome.downloads;
  const fSend = fallback.chrome.runtime.sendMessage;
  fallback.chrome.runtime.sendMessage = async (m) => {
    const res = await fSend(m);
    if (m.type === "X_SHOT_RENDER_POSTS") return { ok: true, blobUrl: "blob://bg", width: 100, height: 100 };
    return res;
  };
  Object.assign(fallback.context, {
    btoa,
    fetch: async () => ({ blob: async () => new Blob([new Uint8Array([9, 8])], { type: "image/png" }) })
  });
  const pageDlRes = await fallback.send("X_SHOT_SELECTION", "page-dl", {
    selection: { ids: ["99"], outputAction: "download" },
    snapshot: { posts: [{ id: "99", handle: "@bob", text: "yo", needsLoad: false }] }
  }, { tab: { id: 3, windowId: 8, url: "https://x.com/bob/status/99" } });
  assert.equal(pageDlRes.ok, true);
  const pageDlMsg = fallback.trace.find((m) => m.type === "X_SHOT_DOWNLOAD");
  assert.ok(pageDlMsg);
  assert.equal(pageDlMsg.filename, "X-Post-Screenshot/x-bob-99.png");
});

test("chromeSelectionOptions returns all capture, layout, format, and filename options", async () => {
  const f = fixture({
    backgroundPng: false,
    mp4Enabled: true,
    outputAction: "both",
    hideMetrics: true,
    cardPadding: true,
    galleryLayout: "original",
    exportScale: "1",
    downloadFormat: "webp",
    filenameTimestamp: true
  });
  const opts = await f.context.chromeSelectionOptions();
  assert.deepEqual({ ...opts }, {
    backgroundPng: false,
    recordMp4: true,
    outputAction: "both",
    hideMetrics: true,
    cardPadding: true,
    galleryLayout: "original",
    exportScale: "1",
    downloadFormat: "webp",
    filenameTimestamp: true
  });
});

test("Firefox background PNG path completes snapshot, copies via browser.clipboard, and downloads accurately", async () => {
  const notices = [];
  const pageMessages = [];
  const clipboardWrites = [];
  const ctx = vm.createContext({
    browser: {
      storage: { local: { get: async () => ({ hideMetrics: true, outputAction: "both", downloadFormat: "webp", filenameTimestamp: true }) } },
      clipboard: { async setImageData(buf, fmt) { clipboardWrites.push({ len: buf.byteLength, fmt }); } }
    },
    fetch, btoa, Blob,
    completePostSnapshot: async (_job, _sel, snap) => snap,
    xShotRenderPostSnapshot: async () => ({ ok: true, blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: "image/png" }), width: 100, height: 100 }),
    blobToDataUrl: async () => "data:image/png;base64,AQIDBA==",
    buildPngFilename: () => "X-Post-Screenshot/x-ff-12.png",
    notifyPngReady: (_id, _res, meta) => notices.push(meta),
    installCaptureController: (run, _cleanup, optsFn) => { ctx.run = run; ctx.optsFn = optsFn; }
  });
  vm.runInContext(source("firefox-background.js"), ctx);
  const opts = await ctx.optsFn();
  assert.equal(opts.backgroundPng, true);
  assert.equal(opts.recordMp4, false);
  assert.equal(opts.hideMetrics, true);
  assert.equal(opts.outputAction, "both");
  assert.equal(opts.downloadFormat, "webp");
  assert.equal(opts.filenameTimestamp, true);

  await ctx.run({
    id: "ff-1", tabId: 3, independent: true,
    controller: new AbortController(),
    step: (fn) => fn(),
    page: async (type, fields) => { pageMessages.push({ type, ...fields }); return { ok: true }; }
  }, { ids: ["12"], outputAction: "both" }, { posts: [{ id: "12", text: "hello" }] });

  assert.deepEqual(clipboardWrites, [{ len: 4, fmt: "png" }]);
  assert.deepEqual(pageMessages, [{ type: "X_SHOT_DOWNLOAD", dataUrl: "data:image/png;base64,AQIDBA==", filename: "X-Post-Screenshot/x-ff-12.png" }]);
  // Page download fallback reports basename (no fake X-Post-Screenshot/ subfolder).
  assert.deepEqual(notices.map((m) => ({ ...m })), [{ wantsCopy: true, wantsDownload: true, filename: "x-ff-12.png", downloadConfirmed: false, formatLabel: "PNG" }]);
});

test("Firefox clipboard failure keeps the pending copy and delivers the requested file", async () => {
  for (const copyInPage of [false, true]) {
    const notices = [];
    const messages = [];
    const context = vm.createContext({
      browser: { clipboard: { setImageData() { throw Error("clipboard blocked"); } } },
      completePostSnapshot: async (_job, _selection, snapshot) => snapshot,
      xShotRenderPostSnapshot: async () => ({ ok: true, blob: new Blob(["pixels"], {type: "image/png"}) }),
      blobToDataUrl: async () => "data:image/png;base64,AQID",
      buildPngFilename: () => "x-post.png",
      ensureSelectedTab: async () => {},
      copyPngThroughPage: async () => {
        messages.push("X_SHOT_BACKGROUND_PNG_PART");
        return {ok: true, deferredCopy: true};
      },
      notifyPngReady: (_id, _result, meta) => notices.push(meta),
      installCaptureController: run => { context.run = run; }
    });
    vm.runInContext(source("firefox-background.js"), context);
    await context.run({
      id: "deferred", tabId: 7, independent: true, copyInPage,
      controller: new AbortController(), step: fn => fn(),
      async page(type) {
        messages.push(type);
        return {ok: true, deferredCopy: type === "X_SHOT_COPY"};
      }
    }, {outputAction: "both"}, {posts: [{id: "42", text: "published"}]});
    assert.deepEqual(messages, [copyInPage ? "X_SHOT_BACKGROUND_PNG_PART" : "X_SHOT_COPY", "X_SHOT_DOWNLOAD"]);
    assert.equal(notices.length, 1);
    assert.equal(notices[0].deferredJobId, "deferred");
    assert.equal(notices[0].downloadConfirmed, false);
  }
});

test("Chrome optional permissions gate MP4 and native downloads.download cleanly", async () => {
  const f = fixture({ mp4Enabled: true });
  const granted = new Set();
  f.chrome.runtime.getManifest = () => ({ permissions: ["storage"], optional_permissions: ["downloads", "tabCapture"] });
  f.chrome.permissions = { contains: async ({ permissions }) => permissions.every((p) => granted.has(p)) };

  assert.equal((await f.context.chromeSelectionOptions()).recordMp4, false);
  granted.add("tabCapture");
  assert.equal((await f.context.chromeSelectionOptions()).recordMp4, false);
  granted.add("downloads");
  assert.equal((await f.context.chromeSelectionOptions()).recordMp4, true);
  granted.delete("downloads");

  // Without downloads permission, deliverPngOutput falls back to X_SHOT_DOWNLOAD
  const dlCalls = [];
  f.chrome.downloads = { download: async () => { dlCalls.push(1); return 1; } };
  Object.assign(f.context, {
    btoa,
    fetch: async () => ({ blob: async () => new Blob([new Uint8Array([5, 6])], { type: "image/png" }) })
  });
  const send = f.chrome.runtime.sendMessage;
  f.chrome.runtime.sendMessage = async (m) => {
    const res = await send(m);
    if (m.type === "X_SHOT_RENDER_POSTS") return { ok: true, blobUrl: "blob://x", width: 10, height: 10 };
    return res;
  };
  const dlRes = await f.send("X_SHOT_SELECTION", "opt-dl", {
    selection: { ids: ["8"], outputAction: "download" },
    snapshot: { posts: [{ id: "8", text: "hi", needsLoad: false }] }
  }, { tab: { id: 3, windowId: 8, url: "https://x.com/u/status/8" } });
  assert.equal(dlRes.ok, true);
  assert.equal(dlCalls.length, 0);
  assert.ok(f.trace.some((m) => m.type === "X_SHOT_DOWNLOAD"));
});

test("non-background capture uses dataUrl fast path without worker clipboard, except download-only with downloads permission", async () => {
  for (const scenario of [
    { action: "copy", grantDownloads: false, expectAsBlob: false, expectDownloadMsg: false },
    { action: "both", grantDownloads: true, expectAsBlob: false, expectDownloadMsg: false },
    { action: "download", grantDownloads: false, expectAsBlob: false, expectDownloadMsg: true },
    { action: "download", grantDownloads: true, expectAsBlob: true, expectDownloadMsg: false }
  ]) {
    const f = fixture();
    let fetchCalls = 0;
    const nativeDownloads = [];
    const changed = event();
    f.context.fetch = async () => { fetchCalls += 1; throw new Error("unexpected fetch"); };
    f.chrome.runtime.getManifest = () => ({ permissions: ["storage"], optional_permissions: ["downloads", "tabCapture"] });
    f.chrome.permissions = {
      contains: async ({ permissions }) => scenario.grantDownloads && permissions.includes("downloads")
    };
    f.chrome.downloads = {
      onChanged: changed,
      search: async () => [{ state: "complete" }],
      download: async (opts) => { nativeDownloads.push(opts); return 101; }
    };
    const send = f.chrome.runtime.sendMessage;
    f.chrome.runtime.sendMessage = async (message) => {
      const res = await send(message);
      if (message.type === "X_SHOT_FINISH") {
        return message.asBlob
          ? { ok: true, blobUrl: "blob://stitched-dl", width: 100, height: 240 }
          : { ok: true, dataUrl: "data:image/png;base64,PURECPP", width: 100, height: 240 };
      }
      return res;
    };

    const res = await f.send("X_SHOT_SELECTION", `fast-${scenario.action}-${scenario.grantDownloads}`, {
      selection: { ids: ["42"], outputAction: scenario.action, filenameHint: { handle: "@alice", id: "42" } }
    });
    assert.equal(res.ok, true, res.error);
    assert.equal(fetchCalls, 0);
    assert.equal(f.trace.find((m) => m.type === "X_SHOT_FINISH").asBlob, scenario.expectAsBlob);
    assert.equal(f.trace.some((m) => m.type === "X_SHOT_COPY"), scenario.action !== "download");
    assert.equal(f.trace.some((m) => m.type === "X_SHOT_DOWNLOAD"), scenario.expectDownloadMsg);
    if (scenario.grantDownloads && scenario.action !== "copy") {
      assert.equal(nativeDownloads.length, 1);
      assert.equal(
        nativeDownloads[0].url,
        scenario.expectAsBlob ? "blob://stitched-dl" : "data:image/png;base64,PURECPP"
      );
    } else {
      assert.equal(nativeDownloads.length, 0);
    }
  }
});

test("post overhanging viewport by 0.25px scrolls to capture in 1 frame instead of 2", async () => {
  const f = fixture();
  let visibleCaptures = 0;
  f.chrome.tabs.captureVisibleTab = async () => { visibleCaptures += 1; return "frame"; };
  const page = f.chrome.tabs.sendMessage;
  f.chrome.tabs.sendMessage = async (id, message) => {
    if (message.type === "X_SHOT_PREPARE") {
      return {
        ok: true,
        capture: {
          top: 100, left: 0, width: 100, height: 800.25, topInset: 0, scrollY: 0,
          viewportWidth: 200, viewportHeight: 900, documentHeight: 2000
        }
      };
    }
    const res = await page(id, message);
    if (message.type === "X_SHOT_SCROLL") return { ...res, viewportWidth: 200, viewportHeight: 900 };
    return res;
  };
  const result = await f.start();
  assert.equal(result.ok, true, result.error);
  assert.equal(visibleCaptures, 1);
  assert.deepEqual(f.trace.filter((m) => m.type === "X_SHOT_SCROLL").map((m) => m.y), [96]);
  assert.deepEqual(
    f.trace.filter((m) => m.type === "X_SHOT_FRAME").map((m) => [m.frame.contentTop, m.frame.contentBottom]),
    [[100, 900.25]]
  );
});

test("long capture buffers only the first frame during offscreen startup", async () => {
  const f = fixture();
  const offscreenReady = Promise.withResolvers();
  f.chrome.offscreen.createDocument = async () => {
    await offscreenReady.promise;
    f.chrome.offscreen.open = true;
  };
  let captured = 0;
  f.chrome.tabs.captureVisibleTab = async () => {
    captured += 1;
    return "frame";
  };
  const page = f.chrome.tabs.sendMessage;
  f.chrome.tabs.sendMessage = async (id, message) => {
    const result = await page(id, message);
    if (message.type === "X_SHOT_PREPARE") {
      result.capture.height = 180;
      result.capture.topInset = 0;
    }
    return result;
  };

  const result = f.start();
  await new Promise(setImmediate);
  const earlyCaptures = captured;
  const scrolledEarly = f.trace.some(({ type }) => type === "X_SHOT_SCROLL");
  offscreenReady.resolve();

  assert.equal((await result).ok, true);
  assert.equal(earlyCaptures, 1);
  assert.equal(scrolledEarly, false);
  assert.equal(captured, 2);
  assert.deepEqual(
    f.trace.filter(({ type }) => type === "X_SHOT_BEGIN" || type === "X_SHOT_FRAME").map(({ type }) => type),
    ["X_SHOT_BEGIN", "X_SHOT_FRAME", "X_SHOT_FRAME"]
  );
});

test("cold offscreen startup overlaps Frame 1 captureVisibleTab and still initializes before X_SHOT_FRAME", async () => {
  const f = fixture();
  const events = [];
  let resolveOffscreen;
  let offscreenStarted;
  const offscreenStartedPromise = new Promise((resolve) => { offscreenStarted = resolve; });
  f.chrome.offscreen.createDocument = () => {
    events.push("offscreen-start");
    offscreenStarted();
    return new Promise((resolve) => {
      resolveOffscreen = () => {
        f.chrome.offscreen.open = true;
        events.push("offscreen-done");
        resolve();
      };
    });
  };
  const page = f.chrome.tabs.sendMessage;
  f.chrome.tabs.sendMessage = async (id, message) => {
    if (message.type === "X_SHOT_PREPARE") {
      await offscreenStartedPromise;
      return {
        ok: true,
        capture: {
          top: 100, left: 0, width: 100, height: 200, topInset: 0, scrollY: 0,
          viewportWidth: 200, viewportHeight: 600, documentHeight: 1200
        }
      };
    }
    return page(id, message);
  };
  f.chrome.tabs.captureVisibleTab = async () => {
    events.push("captureVisibleTab-start");
    resolveOffscreen();
    return "frame";
  };
  const send = f.chrome.runtime.sendMessage;
  f.chrome.runtime.sendMessage = async (message) => {
    if (message.type === "X_SHOT_BEGIN" || message.type === "X_SHOT_FRAME") events.push(message.type);
    return send(message);
  };
  const result = await f.start();
  assert.equal(result.ok, true, result.error);
  assert.equal(events.indexOf("offscreen-start") < events.indexOf("captureVisibleTab-start"), true, JSON.stringify(events));
  assert.equal(events.indexOf("captureVisibleTab-start") < events.indexOf("X_SHOT_BEGIN"), true, JSON.stringify(events));
  assert.equal(events.indexOf("X_SHOT_BEGIN") < events.indexOf("X_SHOT_FRAME"), true, JSON.stringify(events));
});

test("blobToDataUrl fallback encodes multi-chunk binary with and without Uint8Array.toBase64", async () => {
  const bytes = new Uint8Array(20_005);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = (i * 131 + 7) & 255;
  const expected = `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;
  const blob = new Blob([bytes], { type: "image/png" });

  const chunkedCtx = vm.createContext({ chrome: {}, btoa, Uint8Array });
  vm.runInContext(source("capture-controller.js"), chunkedCtx);
  assert.equal(await chunkedCtx.blobToDataUrl(blob), expected);

  let usedToBase64 = false;
  class FastUint8Array extends Uint8Array {
    toBase64() {
      usedToBase64 = true;
      return Buffer.from(this).toString("base64");
    }
  }
  const nativeCtx = vm.createContext({ chrome: {}, btoa, Uint8Array: FastUint8Array });
  vm.runInContext(source("capture-controller.js"), nativeCtx);
  assert.equal(await nativeCtx.blobToDataUrl(blob), expected);
  assert.equal(usedToBase64, true);
});

test("Offscreen document is reused across consecutive background PNGs and closes after idle TTL", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  let creates = 0;
  let closes = 0;
  f.chrome.offscreen.createDocument = async () => { creates += 1; f.chrome.offscreen.open = true; };
  f.chrome.offscreen.closeDocument = async () => { closes += 1; f.chrome.offscreen.open = false; };
  const send = f.chrome.runtime.sendMessage;
  f.chrome.runtime.sendMessage = async (m) => {
    const res = await send(m);
    if (m.type === "X_SHOT_RENDER_POSTS") return { ok: true, blobUrl: "blob://reuse", width: 100, height: 100 };
    return res;
  };
  Object.assign(f.context, {
    navigator: { clipboard: { write: async () => {} } },
    ClipboardItem: class {},
    fetch: async () => ({ blob: async () => new Blob([new Uint8Array([1, 2])], { type: "image/png" }) })
  });

  const runBg = (jobId) => f.send("X_SHOT_SELECTION", jobId, {
    selection: { ids: ["1"] },
    snapshot: { posts: [{ id: "1", text: "hi", needsLoad: false }] }
  }, { tab: { id: 3, windowId: 8, url: "https://x.com/home" } });

  assert.equal((await runBg("reuse-1")).ok, true);
  assert.equal(creates, 1);
  assert.equal(closes, 0);
  assert.equal(f.chrome.offscreen.open, true);

  // Second capture within idle window reuses the warm Offscreen document.
  t.mock.timers.tick(10_000);
  assert.equal((await runBg("reuse-2")).ok, true);
  assert.equal(creates, 1);
  assert.equal(closes, 0);

  // After idle TTL (45s), Offscreen closes automatically.
  t.mock.timers.tick(45_000);
  await new Promise(setImmediate);
  assert.equal(closes, 1);
  assert.equal(f.chrome.offscreen.open, false);
});

test("background PNG FIFO queue drains consecutive captures in order and cancels queued jobs on Esc", async () => {
  const f = fixture();
  const startedOrder = [];
  let releaseFirst;
  const send = f.chrome.runtime.sendMessage;
  f.chrome.runtime.sendMessage = async (m) => {
    f.trace.push(m);
    if (m.type === "X_SHOT_RENDER_POSTS") {
      startedOrder.push(m.jobId);
      if (m.jobId === "q-1") {
        await new Promise((resolve) => { releaseFirst = resolve; });
      }
      return { ok: true, blobUrl: `blob://${m.jobId}`, width: 100, height: 100 };
    }
    return send(m);
  };
  Object.assign(f.context, {
    navigator: { clipboard: { write: async () => {} } },
    ClipboardItem: class {},
    fetch: async () => ({ blob: async () => new Blob([new Uint8Array([1, 2])], { type: "image/png" }) })
  });

  const submit = (jobId) => f.send("X_SHOT_SELECTION", jobId, {
    selection: { ids: [jobId] },
    snapshot: { posts: [{ id: jobId, text: jobId, needsLoad: false }] }
  }, { tab: { id: 3, windowId: 8, url: "https://x.com/home" } });

  const p1 = submit("q-1");
  await new Promise(setImmediate);
  let clock = 100;
  f.context.performance = { now: () => clock };
  const p2 = submit("q-2");
  const p3 = submit("q-3");
  // Cancel q-3 while queued; q-2 should still run after q-1 finishes.
  const cancelQ3 = await f.send("X_SHOT_CANCEL", "q-3");
  assert.equal(cancelQ3.ok, true);
  const r3 = await p3;
  assert.equal(r3.ok, false);
  assert.match(r3.error, /取消/);

  clock += 37;
  releaseFirst();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(r1.timings.queueMs, 0);
  assert.equal(r2.timings.queueMs, 37);
  assert.deepEqual(startedOrder, ["q-1", "q-2"]);
});

test("on-demand content script injection covers both selection mode and background work tabs", async () => {
  const f = fixture();
  const executed = [];
  const insertedCss = [];
  const injectedTabs = new Set();
  f.chrome.scripting = {
    executeScript: async ({ target, files }) => { executed.push({ tabId: target.tabId, files }); injectedTabs.add(target.tabId); },
    insertCSS: async ({ target, files }) => { insertedCss.push({ tabId: target.tabId, files }); }
  };
  f.chrome.tabs.get = async () => ({ url: "https://x.com/owner/status/777" });
  f.chrome.tabs.create = async () => ({ id: 19 });
  f.chrome.tabs.remove = async () => {};
  f.chrome.tabs.sendMessage = async (id, msg) => {
    if (!injectedTabs.has(id)) throw new Error("Could not establish connection. Receiving end does not exist.");
    f.trace.push({ tabId: id, ...msg });
    if (msg.type === "X_SHOT_READ_WORK_POST") {
      return { ok: true, posts: [{ id: "777", text: "loaded", needsLoad: false }] };
    }
    return { ok: true };
  };

  await f.context.enterSelectionMode({ id: 3, url: "https://x.com/home" }, f.context.chromeSelectionOptions);
  assert.deepEqual(
    { tabId: executed[0].tabId, files: [...executed[0].files] },
    { tabId: 3, files: ["dom-shared.js", "post-snapshot.js", "content.js"] }
  );
  assert.deepEqual(
    { tabId: insertedCss[0].tabId, files: [...insertedCss[0].files] },
    { tabId: 3, files: ["content.css"] }
  );

  const workJob = { id: "w1", tabId: 3, windowId: 8, url: "https://x.com/home", step: (fn) => fn() };
  const posts = await f.context.readPostInWorkTab(workJob, "777", false, {});
  assert.equal(posts[0].id, "777");
  assert.deepEqual(
    { tabId: executed[1].tabId, files: [...executed[1].files] },
    { tabId: 19, files: ["dom-shared.js", "post-snapshot.js", "content.js"] }
  );
  // Work tab skips CSS injection.
  assert.equal(insertedCss.length, 1);
});

test("buildPngFilename supports downloadFormat extensions, optional timestamp, and accurate fallback display paths", async () => {
  const ctx = vm.createContext({ chrome: {} });
  vm.runInContext(source("capture-controller.js"), ctx);
  const fixedDate = new Date(2026, 11, 27, 22, 35, 9);

  assert.equal(
    ctx.buildPngFilename({ downloadFormat: "webp" }, { posts: [{ handle: "@alice", id: "42" }] }, fixedDate),
    "X-Post-Screenshot/x-alice-42.webp"
  );
  assert.equal(
    ctx.buildPngFilename({ downloadFormat: "jpeg", filenameTimestamp: true }, { posts: [{ handle: "@alice", id: "42" }] }, fixedDate),
    "X-Post-Screenshot/20261227-223509-x-alice-42.jpg"
  );
  assert.equal(ctx.downloadDisplayPath("X-Post-Screenshot/x-alice-42.png", true), "X-Post-Screenshot/x-alice-42.png");
  assert.equal(ctx.downloadDisplayPath("X-Post-Screenshot/x-alice-42.png", false), "x-alice-42.png");
});

test("Firefox native downloads permission saves to X-Post-Screenshot subfolder and reports full path", async () => {
  const notices = [];
  const downloads = [];
  const changed = event();
  const revoked = [];
  const ctx = vm.createContext({
    browser: {
      storage: { local: { get: async () => ({ outputAction: "download", downloadFormat: "webp" }) } },
      permissions: { contains: async ({ permissions }) => permissions.includes("downloads") },
      downloads: {
        onChanged: changed,
        search: async () => [{ state: "complete" }],
        download: async (opts) => { downloads.push(opts); return 55; }
      }
    },
    URL: { createObjectURL: () => "blob://ff-dl", revokeObjectURL(url) { revoked.push(url); } },
    Blob, setTimeout, clearTimeout,
    completePostSnapshot: async (_job, _sel, snap) => snap,
    xShotRenderPostSnapshot: async () => ({
      ok: true,
      blob: new Blob([new Uint8Array([1, 2, 3])], { type: "image/webp" }),
      width: 100,
      height: 100
    }),
    hasOptionalPermission: async () => true,
    startDownload: (_job, options) => ctx.browser.downloads.download(options),
    waitForDownload: async () => {},
    downloadDisplayPath: (fn, native) => native ? fn : fn.split("/").pop(),
    formatDownloadMeta: (f) => f === "webp" ? { format: "webp", mimeType: "image/webp", ext: "webp", label: "WebP", quality: 0.92 } : { format: "png", mimeType: "image/png", ext: "png", label: "PNG" },
    buildPngFilename: () => "X-Post-Screenshot/x-ff-88.webp",
    notifyPngReady: (_id, _res, meta) => notices.push(meta),
    installCaptureController: (run) => { ctx.run = run; }
  });
  vm.runInContext(source("firefox-background.js"), ctx);
  await ctx.run({
    id: "ff-dl", tabId: 3, independent: true,
    controller: new AbortController(),
    step: (fn) => fn(),
    page: async () => { throw new Error("should not fall back to page download"); }
  }, { ids: ["88"], outputAction: "download", downloadFormat: "webp" }, { posts: [{ id: "88", text: "hi" }] });

  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].filename, "X-Post-Screenshot/x-ff-88.webp");
  assert.deepEqual(revoked, ["blob://ff-dl"]);
  assert.deepEqual(notices.map((m) => ({ ...m })), [{
    wantsCopy: false, wantsDownload: true, filename: "X-Post-Screenshot/x-ff-88.webp", downloadConfirmed: true, formatLabel: "WebP"
  }]);
});

test("X_SHOT_START_CAPTURE launches selection mode from extension popup only and rejects content scripts", async () => {
  const f = fixture();
  const popupSender = { url: "chrome-extension://test/options.html" };
  const tabRes = await f.send("X_SHOT_START_CAPTURE", undefined, { tab: { id: 3, url: "https://x.com/home" } }, popupSender);
  assert.deepEqual({ ...tabRes }, { ok: true, started: true, tabId: 3 });
  assert.ok(f.trace.some((m) => m.type === "X_SHOT_ENTER"));

  const unsupportedRes = await f.send("X_SHOT_START_CAPTURE", undefined, { tab: { id: 9, url: "https://example.com/" } }, popupSender);
  assert.deepEqual({ ...unsupportedRes }, { ok: true, started: false, reason: "unsupported" });

  const forgedRes = await f.send("X_SHOT_START_CAPTURE", undefined, { tab: { id: 3, url: "https://x.com/home" } }, { tab: { id: 3 } });
  assert.equal(forgedRes.ok, false);
  assert.match(forgedRes.error, /仅支持从扩展弹窗启动/);
});

test("permissions.onAdded applies unexpired pending permission settings and clears expired or unsatisfied intents", async () => {
  const session = {};
  const localData = {};
  const f = fixture(localData, session);
  const added = event();
  const granted = new Set();
  f.chrome.runtime.getManifest = () => ({ permissions: ["storage"], optional_permissions: ["tabCapture", "downloads"] });
  f.chrome.permissions = {
    onAdded: added,
    contains: async ({ permissions }) => permissions.every((p) => granted.has(p))
  };
  f.chrome.storage.local.set = async (fields) => { Object.assign(localData, fields); };
  f.chrome.storage.local.remove = async (key) => { delete localData[key]; };

  // Re-run controller install with permissions.onAdded present (extensionApi is already loaded in fixture)
  vm.runInContext("installCaptureController(async () => {})", f.context);

  // Unsatisfied intent remains until all needed permissions are granted
  session.xShotPendingPermissionSetting = {
    key: "mp4Enabled",
    value: true,
    needed: ["tabCapture", "downloads"],
    expiresAt: Date.now() + 60_000
  };
  granted.add("tabCapture");
  added.fire({ permissions: ["tabCapture"] });
  await new Promise(setImmediate);
  assert.equal(localData.mp4Enabled, undefined);
  assert.ok(session.xShotPendingPermissionSetting);

  // Once both permissions are added, setting is persisted and intent cleared
  granted.add("downloads");
  added.fire({ permissions: ["downloads"] });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(localData.mp4Enabled, true);
  assert.equal(session.xShotPendingPermissionSetting, undefined);

  // Expired intent is dropped without writing setting
  localData.mp4Enabled = false;
  session.xShotPendingPermissionSetting = {
    key: "mp4Enabled",
    value: true,
    needed: ["tabCapture", "downloads"],
    expiresAt: Date.now() - 1
  };
  added.fire({ permissions: ["downloads"] });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(localData.mp4Enabled, false);
  assert.equal(session.xShotPendingPermissionSetting, undefined);
});

test("readPostInWorkTab re-injects after /i/web/status redirect and avoids reinjecting while SPA mounts", async () => {
  const f = fixture();
  const injections = [];
  let stage = 0;
  let injectedAfterRedirect = false;
  f.chrome.scripting = {
    executeScript: async ({ target, files }) => {
      injections.push({ tabId: target.tabId, stage, files: [...files] });
      if (stage === 2) injectedAfterRedirect = true;
    }
  };
  f.chrome.tabs.create = async () => ({ id: 29 });
  f.chrome.tabs.remove = async () => {};
  f.chrome.tabs.get = async () => ({
    id: 29,
    url: stage < 2 ? "https://x.com/i/web/status/777" : "https://x.com/author/status/777"
  });
  f.chrome.tabs.sendMessage = async (id, msg) => {
    assert.equal(id, 29);
    assert.equal(msg.type, "X_SHOT_READ_WORK_POST");
    if (stage === 0) {
      stage = 1;
      throw new Error("Could not establish connection. Receiving end does not exist.");
    }
    if (stage === 1) {
      // Simulate script alive on /i/web/status returning null before redirect happens.
      stage = 2;
      return null;
    }
    if (stage === 2 && !injectedAfterRedirect) {
      // After redirect, receiver is gone until re-injected!
      throw new Error("Could not establish connection. Receiving end does not exist.");
    }
    if (stage === 2) {
      // After re-injection, SPA still mounting once -> must NOT reinject on null.
      stage = 3;
      return null;
    }
    return { ok: true, posts: [{ id: "777", text: "after redirect", needsLoad: false }] };
  };

  const workJob = { id: "w-redir", tabId: 3, windowId: 8, url: "https://x.com/home", step: (fn) => fn() };
  const posts = await f.context.readPostInWorkTab(workJob, "777", false, {});
  assert.equal(posts[0].text, "after redirect");
  assert.equal(injections.length, 2);
});

test("deliverPngOutput preserves deferred copy prompt and keeps Offscreen warm when page lost focus", async () => {
  const f = fixture();
  f.chrome.tabs.sendMessage = async (id, message) => {
    assert.equal(id, 3);
    f.trace.push(message);
    if (message.type === "X_SHOT_BACKGROUND_PNG_PART") return { ok: true, deferredCopy: true };
    return { ok: true };
  };
  const send = f.chrome.runtime.sendMessage;
  f.chrome.runtime.sendMessage = async (message) => {
    const res = await send(message);
    if (message.type === "X_SHOT_RENDER_POSTS") return { ok: true, blobUrl: "blob://bg-def", width: 100, height: 100 };
    return res;
  };
  Object.assign(f.context, {
    btoa,
    fetch: async () => ({ blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }) })
  });

  const res = await f.send("X_SHOT_SELECTION", "def-1", {
    selection: { ids: ["1"], outputAction: "copy" },
    snapshot: { posts: [{ id: "1", text: "hi", needsLoad: false }] },
    copyInPage: true
  }, { tab: { id: 3, windowId: 8, url: "https://x.com/home" } });

  assert.equal(res.ok, true);
  assert.ok(!f.trace.some((m) => m.type === "X_SHOT_NOTICE" && m.kind === "success"));
  assert.equal(f.chrome.offscreen.open, true);
});

test("startOffscreenRender recovers from cold-start disconnect, stale reused offscreen, and concurrent idle close", async () => {
  const f = fixture();
  let creates = 0;
  let closes = 0;
  let renderAttempts = 0;
  let releaseClose;
  let createWhileClosing = false;
  let closingNow = false;
  const origClose = f.chrome.offscreen.closeDocument;
  const origCreate = f.chrome.offscreen.createDocument;
  f.chrome.offscreen.closeDocument = async () => {
    closes += 1;
    closingNow = true;
    if (releaseClose) {
      await new Promise((resolve) => { releaseClose = resolve; });
    }
    closingNow = false;
    return origClose();
  };
  f.chrome.offscreen.createDocument = async () => {
    if (closingNow) createWhileClosing = true;
    creates += 1;
    return origCreate();
  };
  const send = f.chrome.runtime.sendMessage;
  f.chrome.runtime.sendMessage = async (m) => {
    if (m.type === "X_SHOT_RENDER_POSTS") {
      renderAttempts += 1;
      if (renderAttempts === 1) throw new Error("Could not establish connection. Receiving end does not exist.");
      if (renderAttempts === 3) throw new Error("Receiving end does not exist.");
      return { ok: true, blobUrl: `blob://rec-${renderAttempts}`, width: 100, height: 100 };
    }
    return send(m);
  };
  Object.assign(f.context, {
    navigator: { clipboard: { write: async () => {} } },
    ClipboardItem: class {},
    fetch: async () => ({ blob: async () => new Blob([new Uint8Array([1, 2])], { type: "image/png" }) })
  });

  const runBg = (jobId) => f.send("X_SHOT_SELECTION", jobId, {
    selection: { ids: ["1"] },
    snapshot: { posts: [{ id: "1", text: "hi", needsLoad: false }] }
  }, { tab: { id: 3, windowId: 8, url: "https://x.com/home" } });

  // Case 1: cold start throws disconnect once, retries and succeeds without recreating.
  assert.equal((await runBg("rec-1")).ok, true);
  assert.equal(creates, 1);
  assert.equal(renderAttempts, 2);

  // Case 2: warm reused document throws disconnect, closes & recreates, and succeeds.
  assert.equal((await runBg("rec-2")).ok, true);
  assert.equal(creates, 2);
  assert.equal(closes, 1);
  assert.equal(renderAttempts, 4);

  // Case 3: concurrent idle close must finish before ensureOffscreenDocument creates a new one.
  releaseClose = true;
  const closePromise = f.context.closeOffscreenDocument();
  const startPromise = runBg("rec-3");
  await new Promise(setImmediate);
  assert.equal(createWhileClosing, false);
  releaseClose();
  await closePromise;
  assert.equal((await startPromise).ok, true);
  assert.equal(createWhileClosing, false);
  assert.equal(creates, 3);
});

test("readPostInWorkTab retries early-skeleton needsLoad replies and returns after limit", async () => {
  const f = fixture();
  let reads = 0;
  f.chrome.tabs.get = async () => ({ url: "https://x.com/owner/status/888" });
  f.chrome.tabs.create = async () => ({ id: 41 });
  f.chrome.tabs.remove = async () => {};
  f.chrome.tabs.sendMessage = async (_id, msg) => {
    if (msg.type !== "X_SHOT_READ_WORK_POST") return { ok: true };
    reads += 1;
    if (reads < 3) return { ok: true, posts: [{ id: "888", needsLoad: true }] };
    return { ok: true, posts: [{ id: "888", text: "hydrated", needsLoad: false }] };
  };
  const workJob = { id: "w-hyd", tabId: 3, windowId: 8, url: "https://x.com/home", step: (fn) => fn() };
  const posts = await f.context.readPostInWorkTab(workJob, "888", false, {});
  assert.equal(reads, 3);
  assert.equal(posts[0].text, "hydrated");
  assert.equal(posts[0].needsLoad, false);

  // If every attempt stays incomplete, stop after MAX_INCOMPLETE_RETRIES (4 retries = 5 reads).
  f.chrome.tabs.get = async () => ({ url: "https://x.com/owner/status/889" });
  let stuckReads = 0;
  f.chrome.tabs.sendMessage = async (_id, msg) => {
    if (msg.type !== "X_SHOT_READ_WORK_POST") return { ok: true };
    stuckReads += 1;
    return { ok: true, posts: [{ id: "889", text: "partial", needsLoad: true }] };
  };
  const stuck = await f.context.readPostInWorkTab({ ...workJob, id: "w-stuck" }, "889", false, {});
  assert.equal(stuckReads, 5);
  assert.equal(stuck[0].needsLoad, true);
});

test("stalled scans stop early, hydration progress earns another read, missing photos never succeed", async () => {
  const f = fixture();
  let clock = 0;
  f.context.performance = { now: () => clock };
  f.context.setTimeout = fn => setImmediate(fn);
  f.chrome.tabs.get = async () => ({ url: "https://x.com/owner/status/42" });
  f.chrome.tabs.create = async () => ({ id: 42 });
  let closed = 0;
  f.chrome.tabs.remove = async () => closed++;
  const job = { tabId: 3, windowId: 8, step: fn => fn() };
  const source = { id: "42", needsLoad: true, text: "hello", expectedPhotos: 2 };
  const complete = () => f.context.completePostSnapshot(job, {}, { posts: [source] });
  let reads = 0;
  let response;
  f.chrome.tabs.sendMessage = async (_, msg) => {
    if (msg.type !== "X_SHOT_READ_WORK_POST") return { ok: true };
    clock += 1800;
    return { ok: true, posts: [{ id: "42", ...response(++reads) }] };
  };
  for (const [issue, error] of [["text", /正文/], ["carousel", /横向图库/], ["media", /配图/]]) {
    reads = 0;
    response = () => ({ needsLoad: true, loadIssue: issue });
    await assert.rejects(complete(), error);
    assert.equal(reads, 3);
  }
  reads = 0;
  response = () => ({ text: "hello", images: [], needsLoad: false });
  await assert.rejects(complete(), /配图/);
  reads = 0;
  const photos = ["a", "b"].map(name => ({ src: "https://pbs.twimg.com/media/" + name }));
  response = n => ({ text: "hello", images: photos.slice(0, Math.floor(n / 2)), needsLoad: false });
  assert.equal((await complete()).posts[0].images.length, 2);
  assert.equal(reads, 4);
  assert.equal(closed, 5);
});

test("only completed downloads claim success, including when clipboard access is deferred", async () => {
  const { context, trace } = fixture();
  for (const downloadConfirmed of [false, true]) {
    for (const mode of ["download", "both", "deferred"]) {
      const deferredJobId = mode === "deferred" ? "pending" : undefined;
      await context.notifyPngReady(3, {}, {
        wantsCopy: mode !== "download", wantsDownload: true, filename: "x.png",
        downloadConfirmed, deferredJobId
      });
      const notice = trace.at(-1);
      assert.equal(notice.deferredJobId, deferredJobId);
      assert.equal(notice.kind, downloadConfirmed && !deferredJobId ? "success" : "info");
      assert.equal(notice.text.includes("已复制"), mode === "both");
      assert.equal(notice.text.includes("已保存"), downloadConfirmed);
      assert.equal(notice.text.includes("已发起下载"), !downloadConfirmed);
    }
  }
});

test("closed or reloaded tabs release queued snapshots and allow another capture", async () => {
  for (const event of ["removed", "loading", "discarded"]) {
    const f = fixture();
    const send = f.chrome.runtime.sendMessage;
    f.chrome.runtime.sendMessage = message => message.type === "X_SHOT_RENDER_POSTS"
      ? new Promise(() => {}) : send(message);
    const submit = id => f.send("X_SHOT_SELECTION", id, {
      selection: {}, snapshot: { posts: [{ id: "1", text: "post" }] }
    });
    const active = submit("first");
    await new Promise(setImmediate);
    const queued = submit("second");
    if (event === "removed") f.chrome.tabs.onRemoved.fire(3);
    else f.chrome.tabs.onUpdated.fire(3, event === "loading" ? { status: event } : { discarded: true });
    for (const result of await Promise.all([active, queued])) assert.match(result.error, /关闭或刷新/);
    assert.equal((await f.start("next")).ok, true);
  }
});

test("cancellation and synchronous search failure release download listeners", async () => {
  const f = fixture();
  const changed = event();
  const cancelled = [];
  f.chrome.downloads = { onChanged: changed, search() { throw Error("gone"); }, cancel(id) { cancelled.push(id); } };
  await assert.rejects(f.context.waitForDownload(6), /gone/);
  assert.equal(changed.listeners.size, 0);
  const controller = new AbortController();
  const pending = f.context.waitForDownload(7, "MP4", controller.signal);
  controller.abort(new Error("cancelled"));
  await assert.rejects(pending, /cancelled/);
  assert.deepEqual(cancelled, [7]);
  assert.equal(changed.listeners.size, 0);
});

test("removing a tracked download ends only its wait and clears both listeners", async () => {
  const f = fixture();
  const onChanged = event();
  const onErased = event();
  f.chrome.downloads = { onChanged, onErased, search: async () => [{ state: "in_progress" }] };
  const first = f.context.waitForDownload(41, "WebP");
  const second = f.context.waitForDownload(42);
  onErased.fire(41);
  onChanged.fire({ id: 42, state: { current: "complete" } });
  // A queued message for the old ID cannot turn an erased download into a success.
  onChanged.fire({ id: 41, state: { current: "complete" } });
  await assert.rejects(first, /WebP.*移除/);
  await second;
  assert.equal(onChanged.listeners.size, 0);
  assert.equal(onErased.listeners.size, 0);
});

test("revoking downloads while saving releases the queue without claiming success", async () => {
  const f = fixture();
  const cancelled = [];
  const changed = event();
  let searches = 0;
  f.chrome.downloads = {
    onChanged: changed,
    download: async () => 42,
    search: async () => { searches++; return [{ state: "in_progress" }]; },
    cancel: async id => cancelled.push(id)
  };
  f.context.fetch = async () => ({ blob: async () => new Blob(["fixture"], { type: "image/png" }) });
  f.chrome.runtime.sendMessage = async msg => msg.type === "X_SHOT_RENDER_POSTS"
    ? { ok: true, blobUrl: "blob:example", width: 50, height: 40 } : { ok: true };
  const send = id => f.send("X_SHOT_SELECTION", id, {
    selection: {outputAction: "download"}, snapshot: {posts: [{id: "42", text: "ready"}]}
  });
  const first = send("first");
  await new Promise(setImmediate);
  assert.equal(searches, 1);
  const next = send("second");
  f.chrome.permissions.onRemoved.fire({ permissions: ["downloads"] });
  f.chrome.permissions.contains = async () => false;
  f.context.blobToDataUrl = async () => "data:image/png;base64,YWJj";
  changed.fire({ id: 42, state: {current:"complete"} });
  const [interrupted, recovered] = await Promise.all([first, next]);
  assert.match(interrupted.error || "", /下载权限/);
  assert.equal(recovered.ok, true, recovered.error);
  assert.deepEqual(cancelled, [42]);
  assert.equal(changed.listeners.size, 0);
  assert.equal(f.trace.filter(m => m.type === "X_SHOT_DOWNLOAD").length, 1);
  assert.ok(!f.trace.some(m => m.type === "X_SHOT_NOTICE" && m.text?.includes("已保存")));
});

test("losing the download API during cleanup cannot strand the capture", async () => {
  const f = fixture();
  const changed = event();
  f.chrome.downloads = { onChanged: changed, search: async () => [{ state: "in_progress" }] };
  const waiting = f.context.waitForDownload(42);
  changed.removeListener = () => { throw Error("permission lost"); };
  changed.fire({ id: 42, state: {current:"interrupted"} });
  await assert.rejects(waiting, /下载中断/);
});

test("download ID arriving after a start timeout is cancelled", async () => {
  const f = fixture();
  const cancelled = [];
  let resolve;
  f.chrome.downloads = {
    download: () => new Promise(r => { resolve = r; }),
    cancel: id => cancelled.push(id)
  };
  const job = { step(fn) { fn(); throw Error("timeout"); } };
  await assert.rejects(f.context.startDownload(job, {}), /timeout/);
  resolve(42);
  await new Promise(setImmediate);
  assert.deepEqual(cancelled, [42]);
});

test("offscreen render recovers once from an unresponsive document", async () => {
  const f = fixture();
  let calls = 0;
  f.chrome.runtime.sendMessage = async () => ++calls === 1 ? new Promise(() => {}) : { ok: true };
  const job = { controller: new AbortController(), step: (fn, ms) => f.context.bounded(fn(), ms) };
  const result = await f.context.startOffscreenRender(job, {}, 30);
  assert.equal(result.ok, true);
  assert.equal(calls, 2);
});

test("background PNG selection returns staged timings and tracks cold vs warm offscreen reuse", async () => {
  const f = fixture();
  let renderCount = 0;
  const send = f.chrome.runtime.sendMessage;
  f.chrome.runtime.sendMessage = async (m) => {
    if (m.type === "X_SHOT_RENDER_POSTS") {
      renderCount += 1;
      return {
        ok: true,
        blobUrl: `blob://timing-${renderCount}`,
        width: 100,
        height: 100,
        timings: {
          assetsMs: 12,
          fontsMs: 3,
          measureMs: 4,
          svgMs: 5,
          encodeMs: 6,
          totalMs: 30,
          fontCount: 1,
          fontCached: renderCount === 1 ? 0 : 1,
          imageCount: 1,
          workerCold: renderCount === 1
        }
      };
    }
    return send(m);
  };
  Object.assign(f.context, {
    navigator: { clipboard: { write: async () => {} } },
    ClipboardItem: class {},
    fetch: async () => ({ blob: async () => new Blob([new Uint8Array([1, 2])], { type: "image/png" }) })
  });
  const runBg = (jobId) => f.send("X_SHOT_SELECTION", jobId, {
    selection: { ids: ["1"] },
    snapshot: { posts: [{ id: "1", text: "hi", needsLoad: false }] }
  }, { tab: { id: 3, windowId: 8, url: "https://x.com/home" } });

  const cold = await runBg("timings-1");
  assert.equal(cold.ok, true);
  assert.equal(cold.timings.offscreenCold, true);
  assert.equal(cold.timings.needsWorkTab, false);
  assert.equal(cold.timings.workTabCount, 0);
  assert.equal(cold.timings.render.workerCold, true);
  for (const key of ["completeMs", "offscreenMs", "renderIpcMs", "blobMs", "deliverMs", "workerTotalMs"]) {
    assert.equal(typeof cold.timings[key], "number");
    assert.ok(cold.timings[key] >= 0);
  }
  assert.deepEqual(
    JSON.parse(JSON.stringify(vm.runInContext("globalThis.__xShotLastTimings", f.context))),
    JSON.parse(JSON.stringify(cold.timings))
  );

  const warm = await runBg("timings-2");
  assert.equal(warm.ok, true);
  assert.equal(warm.timings.offscreenCold, false);
  assert.equal(warm.timings.render.fontCached, 1);
});

for (const browserName of ["chrome", "firefox"]) {
  test(`${browserName} viewport capture still downloads when clipboard needs a user gesture`, async () => {
    for (const action of ["copy", "both"]) {
      const f = fixture();
      const output = { dataUrl: "data:image/png;base64,AQID" };
      const job = {
        id: "await-copy", tabId: 3, controller: new AbortController(), step: fn => fn(),
        page: async (type) => {
          f.trace.push({ type });
          if (type === "X_SHOT_PREPARE") return { capture: {}, hasVideo: true };
          return { ok: true, deferredCopy: type === "X_SHOT_COPY" };
        }
      };
      const selection = { outputAction: action, ids: ["2"] };
      if (browserName === "chrome") {
        await f.context.deliverPngOutput(job, { ...output, result: {}, selection });
      } else {
        Object.assign(f.context, {
          browser: {}, captureFrames: async () => {},
          XShotPngStitcher: class { begin() {} finish() { return output; } abort() {} },
          installCaptureController: run => { f.context.run = run; }
        });
        vm.runInContext(source("firefox-background.js"), f.context);
        await f.context.run(job, selection);
      }
      assert.ok(f.trace.some(m => m.type === "X_SHOT_COPY"));
      assert.equal(f.trace.some(m => m.type === "X_SHOT_DOWNLOAD"), action === "both");
      const notices = f.trace.filter(m => m.type === "X_SHOT_NOTICE");
      assert.equal(notices.length, action === "both" ? 1 : 0);
      if (action === "both") {
        assert.equal(notices[0].deferredJobId, job.id);
        assert.doesNotMatch(notices[0].text, /已复制/);
      }
    }
  });
}

test("revocation wins over in-flight grant checks for a dismissed popup", async () => {
  const session = { xShotPendingPermissionSetting: {
    key: "mp4Enabled", value: true, needed: ["downloads", "tabCapture"], expiresAt: Date.now() + 60000
  } };
  const settings = { mp4Enabled: false };
  const f = fixture(settings, session);
  const resolveChecks = [];
  f.chrome.permissions.contains = () => new Promise(resolve => resolveChecks.push(resolve));
  const applying = f.context.applyPendingPermissionSetting();
  await new Promise(setImmediate);
  assert.equal(resolveChecks.length, 2);
  f.chrome.permissions.onRemoved.fire({ permissions: ["downloads"] });
  for (const resolve of resolveChecks) resolve(true);
  await applying;
  assert.equal(settings.mp4Enabled, false);
  assert.equal(session.xShotPendingPermissionSetting, undefined);
});

test("revoking a recording permission also clears the saved opt-in and pending request", async () => {
  for (const revoked of ["tabCapture", "downloads"]) {
    const pending = { key: "mp4Enabled", value: true, needed: ["tabCapture", "downloads"], expiresAt: Date.now() + 5_000 };
    const settings = { mp4Enabled: true, outputAction: "download", xShotPendingPermissionSetting: pending };
    const session = { xShotPendingPermissionSetting: pending };
    const f = fixture(settings, session);
    f.chrome.permissions.onRemoved.fire({ origins: ["https://x.com/*"] });
    await new Promise(setImmediate);
    assert.equal(settings.mp4Enabled, true);
    f.chrome.permissions.onRemoved.fire({ permissions: [revoked] });
    await new Promise(setImmediate);
    assert.equal(settings.mp4Enabled, false);
    assert.equal(settings.outputAction, "download");
    assert.equal(settings.xShotPendingPermissionSetting, undefined);
    assert.equal(session.xShotPendingPermissionSetting, undefined);
    // Granting downloads again to save a still image must not restart MP4 recording.
    f.chrome.permissions.contains = async () => true;
    await f.context.applyPendingPermissionSetting();
    assert.equal((await f.context.chromeSelectionOptions()).recordMp4, false);
  }
});

test("failed permission checks disable optional features without blocking selection", async () => {
  const f = fixture({ mp4Enabled: true, outputAction: "both" });
  f.chrome.permissions.contains = async () => { throw new Error("permissions unavailable"); };
  const options = await f.context.chromeSelectionOptions();
  assert.equal(options.recordMp4, false);
  assert.equal(options.outputAction, "both");
  assert.equal(await f.context.hasOptionalPermission("downloads"), false);
});

test("cancelling during a progress notice never opens another work tab", async () => {
  const f = fixture();
  const controller = new AbortController();
  let opened = 0;
  const job = { tabId: 3, windowId: 8, controller, step(fn) { controller.signal.throwIfAborted(); return fn(); } };
  f.chrome.tabs.sendMessage = async () => { controller.abort(Error("cancelled")); };
  f.chrome.tabs.create = async () => { opened++; return { id: 77 }; };
  f.chrome.tabs.get = async () => null;
  await assert.rejects(f.context.readPostInWorkTab(job, "42"), /cancelled/);
  assert.equal(opened, 0);
});

test("recovery leaves a previously navigated tab alone even if a pending URL matches the work post", async () => {
  const f = fixture({}, { "backgroundWorkTab:42": "12", "backgroundWorkTab:43": "12" });
  const closed = [];
  f.chrome.tabs.get = async id => ({
    active: false, pendingUrl: "https://x.com/author/status/12",
    url: id === 42 ? "https://x.com/home" : "about:blank"
  });
  f.chrome.tabs.remove = async id => closed.push(id);
  await vm.runInContext("staleWorkTabCleanup", f.context);
  assert.deepEqual(closed, [43]);
});
