const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const readSource = (file) => fs.readFileSync(path.join(root, file), "utf8");

function createToastEnv() {
  let nowMs = 0;
  let nextTimerId = 1;
  const timers = new Map();
  let messageHandler = null;

  class ClassList {
    constructor(el) {
      this.el = el;
      this.set = new Set();
    }
    add(...names) { names.forEach((n) => this.set.add(n)); }
    remove(...names) { names.forEach((n) => this.set.delete(n)); }
    contains(name) { return this.set.has(name); }
    toggle(name, force) {
      if (force === undefined) {
        if (this.set.has(name)) { this.set.delete(name); return false; }
        this.set.add(name); return true;
      }
      if (force) this.set.add(name); else this.set.delete(name);
      return force;
    }
  }

  class MockElement {
    constructor(tagName, namespaceURI = "http://www.w3.org/1999/xhtml") {
      this.tagName = tagName;
      this.namespaceURI = namespaceURI;
      this.classList = new ClassList(this);
      this.attributes = new Map();
      this.dataset = {};
      this.children = [];
      this.listeners = new Map();
      this.popover = "";
      this._popoverOpen = false;
      this._textContent = "";
      this._animations = [];
      this.style = {
        props: new Map(),
        setProperty(k, v) { this.props.set(k, String(v)); },
        getPropertyValue(k) { return this.props.get(k) || ""; },
        removeProperty(k) { this.props.delete(k); }
      };
    }
    set className(val) {
      this.classList.set = new Set(String(val).split(/\s+/).filter(Boolean));
    }
    get className() {
      return [...this.classList.set].join(" ");
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === "class") this.className = v;
    }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    appendChild(child) { this.children.push(child); return child; }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = [...nodes]; }
    set textContent(v) {
      this._textContent = String(v);
      this.children = [];
    }
    get textContent() {
      if (this.children.length) return this.children.map((c) => c.textContent).join("");
      return this._textContent;
    }
    querySelector(sel) {
      if (sel.startsWith(".")) {
        const cls = sel.slice(1);
        const queue = [...this.children];
        while (queue.length) {
          const item = queue.shift();
          if (item.classList?.contains(cls)) return item;
          if (item.children) queue.push(...item.children);
        }
      }
      return null;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    dispatchEvent(event) {
      for (const fn of this.listeners.get(event.type) || []) fn(event);
    }
    matches(sel) {
      if (sel === ":popover-open") return this._popoverOpen;
      return false;
    }
    showPopover() { this._popoverOpen = true; }
    hidePopover() { this._popoverOpen = false; }
    remove() {}
    getAnimations() { return this._animations; }
  }

  const docListeners = new Map();
  const doc = {
    hidden: false,
    documentElement: new MockElement("html"),
    createElement: (tag) => new MockElement(tag),
    createElementNS: (ns, tag) => new MockElement(tag, ns),
    getElementById(id) {
      return this.documentElement.children.find((el) => el.id === id) || null;
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      for (const fn of docListeners.get(event.type) || []) fn(event);
    }
  };

  function setTimer(fn, delay) {
    const id = nextTimerId++;
    timers.set(id, { fn, runAt: nowMs + Math.max(0, delay) });
    return id;
  }
  function clearTimer(id) { timers.delete(id); }
  function advanceTime(ms) {
    const target = nowMs + ms;
    while (true) {
      let nextId = null;
      let nextRun = Infinity;
      for (const [id, entry] of timers) {
        if (entry.runAt <= target && entry.runAt < nextRun) {
          nextId = id;
          nextRun = entry.runAt;
        }
      }
      if (nextId === null) break;
      const entry = timers.get(nextId);
      timers.delete(nextId);
      nowMs = entry.runAt;
      entry.fn();
    }
    nowMs = target;
  }

  const ctx = vm.createContext({
    document: doc,
    window: { addEventListener() {}, removeEventListener() {} },
    chrome: {
      runtime: {
        onMessage: { addListener: (fn) => { messageHandler = fn; } },
        sendMessage: async () => ({ ok: true })
      }
    },
    performance: { now: () => nowMs },
    setTimeout: setTimer,
    clearTimeout: clearTimer,
    setInterval: () => 1,
    clearInterval: () => {},
    crypto: { randomUUID: () => "job-1" },
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 }
  });
  vm.runInContext(readSource("content.js"), ctx);

  const sendNotice = (kind, text) => messageHandler({ type: "X_SHOT_NOTICE", kind, text }, {}, () => {});
  return { doc, sendNotice, advanceTime, getNow: () => nowMs };
}

test("content.css matches latest X toast tokens, squircle radius, animations, and hides Sonner toasters", () => {
  const css = readSource("content.css");
  assert.match(css, /--x-toast-bg,\s*rgba\(34,\s*34,\s*34,\s*0\.6\)/);
  assert.match(css, /backdrop-filter:\s*blur\(12px\)/);
  assert.match(css, /border-radius:\s*16px/);
  assert.match(css, /@supports\s*\(corner-shape:\s*squircle\)/);
  assert.match(css, /border-radius:\s*28\.8px;\s*corner-shape:\s*squircle/);
  assert.match(css, /animation:\s*x-shot-toast-arrive\s+400ms\s+ease\s+both/);
  assert.match(css, /animation:\s*x-shot-toast-leave\s+400ms\s+ease\s+both/);
  assert.match(css, /animation:\s*x-shot-toast-swipe-out\s+200ms\s+ease-out\s+forwards/);
  assert.match(css, /animation:\s*x-shot-toast-spin\s+0\.75s\s+linear\s+infinite/);
  assert.match(css, /--x-fg-success,\s*#00ba7c/);
  assert.match(css, /--x-fg-destructive,\s*#f4212e/);
  assert.match(css, /translate\(-50%,\s*100%\)/);
  assert.match(css, /html\.x-shot-capturing\s+\[data-sonner-toaster\]/);
  assert.match(readSource("post-snapshot.js"), /\[data-sonner-toaster\],\s*\[data-sonner-toast\]/);
});

test("toast renders X SVG icons without polluting textContent and auto-dismisses at 4000ms / 12000ms", () => {
  const { doc, sendNotice, advanceTime } = createToastEnv();

  sendNotice("success", "已复制到剪贴板");
  const toast = doc.getElementById("x-shot-toast");
  assert.ok(toast);
  assert.equal(toast.popover, "manual");
  assert.equal(toast._popoverOpen, true);
  assert.equal(toast.textContent, "已复制到剪贴板");
  assert.equal(toast.querySelector(".x-shot-toast-icon")?.children[0]?.tagName, "svg");
  assert.equal(toast.classList.contains("visible"), true);

  advanceTime(3999);
  assert.equal(toast.classList.contains("visible"), true);
  advanceTime(1);
  assert.equal(toast.classList.contains("visible"), false);
  assert.equal(toast.classList.contains("x-shot-toast-leaving"), true);

  // Error toast renders error icon and lasts 12000ms
  sendNotice("error", "截图失败");
  assert.equal(toast.textContent, "截图失败");
  assert.equal(toast.querySelector(".x-shot-toast-icon")?.children[0]?.children.length, 2);
  advanceTime(11999);
  assert.equal(toast.classList.contains("visible"), true);
  advanceTime(1);
  assert.equal(toast.classList.contains("visible"), false);

  // Info & selection have no icon; progress has spinner and stays persistent while updating text in place
  sendNotice("info", "已取消");
  assert.equal(toast.querySelector(".x-shot-toast-icon"), null);

  sendNotice("progress", "第 1 段");
  const iconNode = toast.querySelector(".x-shot-toast-icon");
  assert.ok(iconNode.children[0].classList.contains("x-shot-toast-spinner"));
  let playCalls = 0;
  toast._animations = [{ animationName: "x-shot-toast-arrive", play() { playCalls++; } }];
  sendNotice("progress", "第 2 段");
  assert.equal(toast.textContent, "第 2 段");
  assert.equal(toast.querySelector(".x-shot-toast-icon"), iconNode);
  assert.equal(playCalls, 0);
  advanceTime(20000);
  assert.equal(toast.classList.contains("visible"), true);
});

test("toast timer pauses on hover and hidden tab, and supports swipe-down to dismiss or snapback", () => {
  const { doc, sendNotice, advanceTime } = createToastEnv();

  sendNotice("success", "已复制到剪贴板");
  const toast = doc.getElementById("x-shot-toast");

  // Run 1500ms, then hover for 5000ms -> still visible, 2500ms remaining
  advanceTime(1500);
  toast.dispatchEvent({ type: "pointerenter" });
  advanceTime(5000);
  assert.equal(toast.classList.contains("visible"), true);
  toast.dispatchEvent({ type: "pointerleave" });
  advanceTime(2499);
  assert.equal(toast.classList.contains("visible"), true);

  // Hide document for 5000ms -> paused with 1ms left; resumes when visible
  doc.hidden = true;
  doc.dispatchEvent({ type: "visibilitychange" });
  advanceTime(5000);
  assert.equal(toast.classList.contains("visible"), true);
  doc.hidden = false;
  doc.dispatchEvent({ type: "visibilitychange" });
  advanceTime(1);
  assert.equal(toast.classList.contains("visible"), false);

  // Small slow drag snaps back without dismissing
  sendNotice("success", "再次成功");
  toast.dispatchEvent({ type: "pointerdown", button: 0, pointerId: 1, clientY: 500 });
  toast.dispatchEvent({ type: "pointermove", pointerId: 1, clientY: 515 });
  assert.equal(toast.classList.contains("x-shot-toast-swiping"), true);
  assert.equal(toast.style.getPropertyValue("--x-shot-swipe-y"), "15px");
  advanceTime(500);
  toast.dispatchEvent({ type: "pointerup", pointerId: 1, clientY: 515 });
  assert.equal(toast.classList.contains("visible"), true);
  assert.equal(toast.classList.contains("x-shot-toast-snapback"), true);
  assert.equal(toast.style.getPropertyValue("--x-shot-swipe-y"), "");

  // Downward swipe >= 45px dismisses with swipe-out class
  toast.dispatchEvent({ type: "pointerdown", button: 0, pointerId: 2, clientY: 500 });
  toast.dispatchEvent({ type: "pointermove", pointerId: 2, clientY: 550 });
  toast.dispatchEvent({ type: "pointerup", pointerId: 2, clientY: 550 });
  assert.equal(toast.classList.contains("visible"), false);
  assert.equal(toast.classList.contains("x-shot-toast-swipe-out"), true);
  assert.equal(toast.classList.contains("x-shot-toast-swiped"), true);
});

test("selection mode hotkeys B, D, M, P and clickable HUD chips toggle capture options in place", () => {
  const baseEnv = createToastEnv();
  const doc = baseEnv.doc;
  doc.body = { nodeType: 1 };
  const body = doc.body;
  let messageHandler = null;
  const docListeners = new Map();
  doc.addEventListener = (type, fn) => {
    if (!docListeners.has(type)) docListeners.set(type, new Set());
    docListeners.get(type).add(fn);
  };
  doc.removeEventListener = (type, fn) => { docListeners.get(type)?.delete(fn); };
  const fireDocKey = (key) => {
    const evt = { key, preventDefault() {}, stopImmediatePropagation() {} };
    for (const fn of docListeners.get("keydown") || []) fn(evt);
  };
  doc.body = body;
  const ctx = vm.createContext({
    document: doc,
    window: { addEventListener() {}, removeEventListener() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    xShotReadPost: () => ({}),
    chrome: {
      runtime: {
        onMessage: { addListener: (fn) => { messageHandler = fn; } },
        sendMessage: async () => ({ ok: true })
      }
    },
    performance: { now: () => 0 },
    AbortController,
    setTimeout, clearTimeout, setInterval: () => 1, clearInterval: () => {},
    crypto: { randomUUID: () => "sel-1" },
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 }
  });
  vm.runInContext(readSource("dom-shared.js"), ctx);
  vm.runInContext(readSource("content.js"), ctx);
  messageHandler({ type: "X_SHOT_ENTER", backgroundPng: true, outputAction: "copy" }, {}, () => {});
  const toast = doc.getElementById("x-shot-toast");
  assert.ok(toast.textContent.startsWith("单选模式"));
  assert.ok(toast.textContent.includes("后台 PNG"));

  fireDocKey("b");
  assert.ok(toast.textContent.includes("原样截图"));

  fireDocKey("d");
  assert.ok(toast.textContent.includes("复制+下载"));

  fireDocKey("d");
  assert.ok(toast.textContent.includes("仅下载"));

  // M and P toggle hideMetrics and cardPadding chips to active state
  const findChip = (label) => toast.children[0].children.find((el) => el.tagName === "button" && el.textContent.includes(label));
  assert.equal(findChip("隐藏互动").classList.contains("is-active"), false);
  fireDocKey("m");
  assert.equal(findChip("隐藏互动").classList.contains("is-active"), true);
  assert.equal(findChip("留白圆角").classList.contains("is-active"), false);
  fireDocKey("p");
  assert.equal(findChip("留白圆角").classList.contains("is-active"), true);

  // Clicking a HUD chip directly toggles state without keyboard
  findChip("原样截图").dispatchEvent({ type: "click", preventDefault() {}, stopPropagation() {} });
  assert.ok(toast.textContent.includes("后台 PNG"));

  fireDocKey("Escape");
  assert.equal(toast.textContent, "已取消");
});

test("startBackgroundCapture starts clipboard write before snapshotPosts and offers retry-as-original action on failure", async () => {
  const baseEnv = createToastEnv();
  const doc = baseEnv.doc;
  const order = [];
  const sentMessages = [];
  let messageHandler = null;
  const article = doc.createElement("article");
  article.isConnected = true;
  article.matches = (sel) => sel.includes("tweet");
  article.closest = (sel) => sel === "article" ? article : null;
  article.querySelector = () => null;
  article.querySelectorAll = () => [];
  article.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 200, right: 400, bottom: 200 });
  const column = { contains: (el) => el === article, querySelectorAll: () => [article] };
  doc.body = { nodeType: 1 };
  doc.querySelector = () => column;
  doc.querySelectorAll = () => [article];
  doc.elementFromPoint = () => article;
  const docListeners = new Map();
  doc.addEventListener = (type, fn) => {
    if (!docListeners.has(type)) docListeners.set(type, new Set());
    docListeners.get(type).add(fn);
  };
  doc.removeEventListener = (type, fn) => { docListeners.get(type)?.delete(fn); };

  const ctx = vm.createContext({
    document: doc,
    window: { addEventListener() {}, removeEventListener() {}, devicePixelRatio: 2 },
    location: { href: "https://x.com/home", pathname: "/home" },
    MutationObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    getComputedStyle: () => ({ visibility: "visible" }),
    navigator: {
      clipboard: {
        write: async () => { order.push("clipboard"); }
      }
    },
    ClipboardItem: class { constructor(d) { this.d = d; } },
    xShotReadPostTheme: () => "dark",
    xShotReadPostBackground: () => "rgb(0, 0, 0)",
    xShotReadPost: () => ({ id: "1" }),
    xShotReadPosts: () => { order.push("snapshot"); return [{ id: "1", render: { root: {} } }]; },
    chrome: {
      runtime: {
        onMessage: { addListener: (fn) => { messageHandler = fn; } },
        sendMessage: async (msg) => {
          sentMessages.push(msg);
          if (msg.type === "X_SHOT_SELECTION" && msg.snapshot) {
            return { ok: false, error: "模拟后台渲染失败" };
          }
          return { ok: true };
        }
      }
    },
    performance: { now: () => 0 },
    AbortController,
    setTimeout, clearTimeout, setInterval: () => 1, clearInterval: () => {},
    crypto: { randomUUID: () => "bg-retry-1" },
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 }
  });
  vm.runInContext(readSource("dom-shared.js"), ctx);
  vm.runInContext(readSource("content.js"), ctx);
  messageHandler({ type: "X_SHOT_ENTER", backgroundPng: true, outputAction: "copy" }, {}, () => {});

  const clickEvt = { clientX: 50, clientY: 50, altKey: false, target: article, preventDefault() {}, stopImmediatePropagation() {} };
  for (const fn of docListeners.get("click") || []) fn(clickEvt);
  await new Promise((resolve) => setTimeout(resolve, 10));

  // Clipboard activation must happen BEFORE synchronous DOM snapshot!
  assert.deepEqual(order, ["clipboard", "snapshot"]);

  // Error toast surfaces "原样截图重试" button
  const toast = doc.getElementById("x-shot-toast");
  assert.equal(toast.dataset.kind, "error");
  const retryBtn = toast.querySelector(".x-shot-toast-action");
  assert.ok(retryBtn);
  assert.equal(retryBtn.textContent, "原样截图重试");

  // Clicking retry starts original viewport capture without snapshot
  retryBtn.dispatchEvent({ type: "click", preventDefault() {}, stopPropagation() {} });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const originalReq = sentMessages.find((m) => m.type === "X_SHOT_SELECTION" && !m.snapshot);
  assert.ok(originalReq);
});

test("deferred clipboard fallback surfaces persistent click-to-copy button on focus loss and avoids concurrent writes for queued jobs", async () => {
  const baseEnv = createToastEnv();
  const doc = baseEnv.doc;
  let messageHandler = null;
  let focused = false;
  let clipboardCalls = 0;
  let failClipboard = true;
  let expireCopy;
  const article = doc.createElement("article");
  article.isConnected = true;
  article.matches = (sel) => sel.includes("tweet");
  article.closest = (sel) => sel === "article" ? article : null;
  article.querySelector = () => null;
  article.querySelectorAll = () => [];
  article.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 200, right: 400, bottom: 200 });
  const column = { contains: (el) => el === article, querySelectorAll: () => [article] };
  doc.body = { nodeType: 1 };
  doc.querySelector = () => column;
  doc.querySelectorAll = () => [article];
  doc.elementFromPoint = () => article;
  doc.hasFocus = () => focused;
  const docListeners = new Map();
  doc.addEventListener = (type, fn) => {
    if (!docListeners.has(type)) docListeners.set(type, new Set());
    docListeners.get(type).add(fn);
  };
  doc.removeEventListener = (type, fn) => { docListeners.get(type)?.delete(fn); };

  const sentIds = [], completions = [], cancellations = [];
  let uuidCount = 0;
  const ctx = vm.createContext({
    document: doc,
    window: { addEventListener() {}, removeEventListener() {}, devicePixelRatio: 2 },
    location: { href: "https://x.com/home", pathname: "/home" },
    MutationObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    getComputedStyle: () => ({ visibility: "visible" }),
    atob: (s) => Buffer.from(s, "base64").toString("binary"),
    Blob,
    Uint8Array,
    navigator: {
      clipboard: {
        write: async (items) => {
          clipboardCalls += 1;
          const item = items[0];
          const val = item.d["image/png"];
          if (val && typeof val.then === "function") await val;
          if (failClipboard) throw new Error("Document is not focused.");
        }
      }
    },
    ClipboardItem: class { constructor(d) { this.d = d; } },
    xShotReadPostTheme: () => "dark",
    xShotReadPostBackground: () => "rgb(0, 0, 0)",
    xShotReadPost: () => ({ id: "1" }),
    xShotReadPosts: () => [{ id: "1", images: [], render: { root: {} } }],
    chrome: {
      runtime: {
        onMessage: { addListener: (fn) => { messageHandler = fn; } },
        sendMessage: (msg) => {
          if (msg.type === "X_SHOT_CANCEL") cancellations.push(msg.jobId);
          if (msg.type === "X_SHOT_SELECTION") {
            sentIds.push(msg.jobId);
            return new Promise(resolve => completions.push(resolve));
          }
          return Promise.resolve({ ok: true });
        }
      }
    },
    performance: { now: () => 0 },
    AbortController,
    setTimeout: (fn, ms) => { if (ms === 120_000) expireCopy = fn; return 1; },
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    crypto: { randomUUID: () => `bg-q-${++uuidCount}` },
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 }
  });
  vm.runInContext(readSource("dom-shared.js"), ctx);
  vm.runInContext(readSource("content.js"), ctx);

  const clickEvt = { clientX: 50, clientY: 50, altKey: false, target: article, preventDefault() {}, stopImmediatePropagation() {} };
  // First selection click starts job 1 and pre-arms clipboard once
  messageHandler({ type: "X_SHOT_ENTER", backgroundPng: true, outputAction: "copy" }, {}, () => {});
  for (const fn of [...(docListeners.get("click") || [])]) fn(clickEvt);
  await Promise.resolve();
  assert.equal(clipboardCalls, 1, `toast=${doc.getElementById("x-shot-toast")?.textContent} sentIds=${JSON.stringify(sentIds)}`);
  assert.equal(sentIds.length, 1, `toast=${doc.getElementById("x-shot-toast")?.textContent}`);

  // Queue job 2 while job 1 is still active -> must NOT fire a second concurrent clipboard.write!
  messageHandler({ type: "X_SHOT_ENTER", backgroundPng: true, outputAction: "copy" }, {}, () => {});
  // A late notice from job 1 must leave job 2's selection controls usable.
  messageHandler({ type: "X_SHOT_NOTICE", kind: "progress", text: "正在生成上一张截图" }, {}, () => {});
  const hud = doc.getElementById("x-shot-toast");
  assert.equal(hud.dataset.kind, "selection");
  assert.ok(hud.querySelector(".x-shot-hud-chip"));
  assert.match(hud.textContent, /正在生成上一张截图/);
  for (const fn of [...(docListeners.get("click") || [])]) fn(clickEvt);
  assert.equal(sentIds.length, 2, `sentIds=${JSON.stringify(sentIds)} toast=${doc.getElementById("x-shot-toast")?.textContent}`);
  assert.equal(clipboardCalls, 1);

  // Deliver PNG part for job 1 while unfocused -> returns deferredCopy: true and shows persistent copy button
  const res = await new Promise((resolve) => {
    messageHandler({
      type: "X_SHOT_BACKGROUND_PNG_PART",
      jobId: sentIds[0],
      data: Buffer.from([1, 2, 3, 4]).toString("base64"),
      last: true
    }, {}, resolve);
  });
  assert.equal(res.ok, true);
  assert.equal(res.deferredCopy, true);

  const toast = doc.getElementById("x-shot-toast");
  messageHandler({ type: "X_SHOT_NOTICE", kind: "info", deferredJobId: sentIds[0], text: "已保存至下载目录/x.png" }, {}, () => {});
  const copyBtn = toast.querySelector(".x-shot-toast-action");
  assert.ok(copyBtn);
  assert.equal(copyBtn.textContent, "点此复制");

  // User returns and clicks "点此复制" -> writes cached blob and succeeds
  focused = true;
  failClipboard = false;
  await copyBtn.dispatchEvent({ type: "click", preventDefault() {}, stopPropagation() {} });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(clipboardCalls, 2);
  expireCopy();
  assert.equal(toast.dataset.kind, "success");
  assert.equal(toast.textContent, "已复制到剪贴板");

  focused = false;
  await new Promise(resolve => messageHandler({
    type: "X_SHOT_BACKGROUND_PNG_PART", jobId: sentIds[1], data: "AQID", last: true
  }, {}, resolve));
  assert.ok(toast.querySelector(".x-shot-toast-action"));
  expireCopy();
  assert.match(toast.textContent, /已过期/);
  for (const fn of [...docListeners.get("keydown")]) {
    fn({ key: "Escape", preventDefault() {}, stopImmediatePropagation() {} });
  }
  assert.deepEqual(cancellations, sentIds);
  for (const resolve of completions) resolve({ ok: true });
  await new Promise(setImmediate);
  assert.equal(docListeners.get("keydown").size, 0);
  assert.ok(!toast.querySelector(".x-shot-toast-action"));
});
