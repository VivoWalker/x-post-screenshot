// Shared background logic. Only the browser-specific controller owns the output.
const extensionApi = globalThis.browser ?? chrome;
let activeCapture = null;
const CAPTURE_WINDOW_MS = 1100;
const captureCallTimes = [];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function captureRateLimit() {
  const reported = extensionApi.tabs?.MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND;
  if (Number.isFinite(reported) && reported > 0) return reported;
  return globalThis.browser ? Infinity : 2;
}

function bounded(promise, ms, signal) {
  let timer;
  let abort;
  return new Promise((resolve, reject) => {
    abort = () => reject(signal.reason);
    timer = setTimeout(() => reject(new Error("任务等待超时，请重试")), ms);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    Promise.resolve(promise).then(resolve, reject);
  }).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  });
}

function installCaptureController(run, cleanup, selectionOptions) {
  const cancelViewportCapture = () => {
    if (!activeCapture?.independent) cancelCapture();
  };
  extensionApi.tabs.onActivated.addListener(({ tabId, windowId }) => {
    if (activeCapture?.windowId === windowId && activeCapture.tabId !== tabId) cancelViewportCapture();
  });
  extensionApi.tabs.onRemoved.addListener((id) => { if (activeCapture?.tabId === id) cancelViewportCapture(); });
  extensionApi.tabs.onDetached.addListener((id) => { if (activeCapture?.tabId === id) cancelViewportCapture(); });
  extensionApi.tabs.onUpdated.addListener((id, change) => {
    if (activeCapture?.tabId === id && (change.url || change.status === "loading" || change.discarded)) cancelViewportCapture();
  });
  extensionApi.windows.onRemoved.addListener((id) => { if (activeCapture?.windowId === id) cancelViewportCapture(); });
  extensionApi.windows.onFocusChanged.addListener((id) => {
    if (activeCapture && activeCapture.windowId !== id) cancelViewportCapture();
  });

  function activate(tab) {
    enterSelectionMode(tab, selectionOptions).catch((error) => {
      if (tab?.id != null) notify(tab.id, "error", readableError(error));
    });
  }
  extensionApi.action.onClicked.addListener(activate);
  extensionApi.commands.onCommand.addListener((command) => { if (command === "start-capture") activate(); });
  extensionApi.runtime.onMessage.addListener((message, sender, respond) => {
    const job = activeCapture;
    if (message?.type === "X_SHOT_ALIVE") {
      respond({ alive: Boolean(job && job.id === message.jobId && !job.controller.signal.aborted) });
      return;
    }
    if (message?.type === "X_SHOT_CANCEL" && sender.tab?.id === job?.tabId && job?.id === message.jobId) {
      cancelCapture("截图已取消");
      respond({ ok: true });
      return;
    }
    if (message?.type !== "X_SHOT_SELECTION" || sender.tab?.id == null || !message.jobId) return;
    captureSelection(sender.tab, message, run, cleanup)
      .then(() => respond({ ok: true }), (error) => respond({ ok: false, error: readableError(error) }));
    return true;
  });
}

function cancelCapture(reason = "标签页或窗口已变化，截图已取消") {
  if (activeCapture && !activeCapture.downloading) activeCapture.controller.abort(new Error(reason));
}

async function captureSelection(tab, message, run, cleanup) {
  if (activeCapture) throw new Error("已有截取任务正在进行");
  const controller = new AbortController();
  const job = {
    id: message.jobId, tabId: tab.id, windowId: tab.windowId, url: tab.url, controller,
    independent: Boolean(message.snapshot),
    copyInPage: message.copyInPage === true,
    step(fn, ms = 15000) {
      controller.signal.throwIfAborted();
      return bounded(fn(), ms, controller.signal);
    },
    page(type, fields = {}, ms) {
      return this.step(() => extensionApi.tabs.sendMessage(tab.id, { type, jobId: this.id, ...fields }), ms)
        .then(requireSuccess);
    }
  };
  activeCapture = job;
  try {
    if (!job.independent) {
      const origin = await job.step(() => extensionApi.windows.get(tab.windowId));
      if (!origin.focused || origin.state === "minimized") throw new Error("请在当前窗口重新选择帖子");
      await ensureSelectedTab(job);
    }
    await run(job, message.selection, message.snapshot);
  } finally {
    controller.abort(new Error("截图任务已结束"));
    try {
      await Promise.allSettled([
        job.independent ? undefined :
          bounded(extensionApi.tabs.sendMessage(tab.id, { type: "X_SHOT_RESTORE", jobId: job.id }), 3000),
        cleanup?.(job)
      ]);
    } finally { activeCapture = null; }
  }
}

function requireSuccess(result) {
  if (!result?.ok) throw new Error(result?.error || "处理请求失败，请重试");
  return result;
}

async function ensureSelectedTab(job) {
  const [tab] = await job.step(() => extensionApi.tabs.query({ active: true, windowId: job.windowId }));
  if (tab?.id !== job.tabId) throw new Error("标签页已切换，截图已取消");
  job.controller.signal.throwIfAborted();
}

async function captureVisibleFrame(job) {
  const limit = captureRateLimit();
  const pruneExpired = (now) => {
    while (captureCallTimes.length && now - captureCallTimes[0] >= CAPTURE_WINDOW_MS) {
      captureCallTimes.shift();
    }
  };
  for (let attempt = 0; ; attempt++) {
    if (Number.isFinite(limit)) {
      while (captureCallTimes.length >= limit) {
        pruneExpired(performance.now());
        if (captureCallTimes.length < limit) break;
        const target = captureCallTimes[captureCallTimes.length - limit] + CAPTURE_WINDOW_MS;
        const wait = target - performance.now();
        if (wait > 0) await job.step(() => delay(Math.ceil(wait)));
        else break;
      }
    }
    await ensureSelectedTab(job);
    if (Number.isFinite(limit)) captureCallTimes.push(performance.now());
    try {
      const url = await job.step(() => extensionApi.tabs.captureVisibleTab(job.windowId, { format: "png" }));
      await ensureSelectedTab(job);
      return url;
    } catch (error) {
      if (attempt === 2 || !/MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND/i.test(readableError(error))) throw error;
      captureCallTimes.length = 0;
      await job.step(() => delay(CAPTURE_WINDOW_MS));
    }
  }
}

async function captureFrames(job, capture, addFrame) {
  let scrollY = capture.scrollY;
  let outputTop = 0;
  let frameCount = 0;
  let lastSnapshot = null;
  let pendingStitch = null;
  let stitchError = null;
  const enqueueFrame = (url, frame) => {
    const startStitch = async () => addFrame(url, frame);
    const task = pendingStitch ? pendingStitch.then(startStitch) : startStitch();
    pendingStitch = task.catch((error) => {
      stitchError ||= error;
      job.controller.abort(error);
    });
  };
  const hasExplicitInset = Number.isFinite(capture.topInset);
  const visibleInset = hasExplicitInset
    ? Math.max(0, capture.topInset)
    : Math.min(96, capture.viewportHeight * 0.15);
  const scrollInset = hasExplicitInset
    ? Math.min(Math.max(4, visibleInset), capture.viewportHeight * 0.25)
    : Math.min(96, capture.viewportHeight * 0.15);
  const step = Math.max(1, capture.viewportHeight - scrollInset);

  const regions = capture.regions || [capture];
  for (const [regionIndex, region] of regions.entries()) {
    const bottom = region.top + region.height;
    let next = region.top;
    while (next < bottom) {
      if (stitchError) throw stitchError;
      const stayEnd = bottom <= scrollY + capture.viewportHeight + 0.5 ? bottom : scrollY + capture.viewportHeight;
      const canStay = next >= scrollY + visibleInset && (stayEnd >= bottom || stayEnd > next + 1);
      const moveY = Math.max(0, Math.min(next - scrollInset, capture.documentHeight - capture.viewportHeight));
      const moveEnd = bottom <= moveY + capture.viewportHeight + 0.5 ? bottom : moveY + capture.viewportHeight;
      const framesIfStay = 1 + Math.ceil(Math.max(0, bottom - stayEnd - 0.5) / step);
      const framesIfMove = 1 + Math.ceil(Math.max(0, bottom - moveEnd - 0.5) / step);
      const y = canStay && framesIfStay <= framesIfMove ? scrollY : moveY;
      const unchangedViewport = Math.abs(y - scrollY) <= 0.5;

      let position;
      let url;
      if (unchangedViewport && lastSnapshot && Math.abs(lastSnapshot.position.scrollY - scrollY) <= 0.5) {
        ({ position, url } = lastSnapshot);
      } else {
        position = frameCount === 0 && unchangedViewport && hasExplicitInset
          ? { scrollY: capture.scrollY, viewportWidth: capture.viewportWidth, viewportHeight: capture.viewportHeight }
          : await job.page("X_SHOT_SCROLL", { y });
        scrollY = position.scrollY;
        const viewportBottom = scrollY + position.viewportHeight;
        const testEnd = bottom <= viewportBottom + 0.5 ? bottom : viewportBottom;
        if (scrollY > next + 0.5 || testEnd <= next || position.viewportWidth !== capture.viewportWidth ||
            position.viewportHeight !== capture.viewportHeight) throw new Error("页面尺寸或滚动位置变化，请重试");
        url = await captureVisibleFrame(job);
        await job.page("X_SHOT_VERIFY", { position });
        lastSnapshot = { position, url };
      }

      const viewportBottom = position.scrollY + position.viewportHeight;
      const end = bottom <= viewportBottom + 0.5 ? bottom : viewportBottom;
      if (end <= next) throw new Error("页面尺寸或滚动位置变化，请重试");
      enqueueFrame(url, {
        viewportWidth: position.viewportWidth,
        viewportHeight: position.viewportHeight,
        scrollY,
        contentTop: next,
        contentBottom: end,
        regionIndex,
        outputTop
      });
      next = end;
      frameCount += 1;
      const hasMore = next < bottom || regionIndex < regions.length - 1;
      if (hasMore) void notify(job.tabId, "progress", `正在截取第 ${frameCount} 段…`);
    }
    outputTop += region.height;
  }
  if (pendingStitch) await pendingStitch;
  if (stitchError) throw stitchError;
}

async function enterSelectionMode(tab, selectionOptions) {
  const [activeTab] = tab?.id
    ? [tab]
    : await extensionApi.tabs.query({ active: true, currentWindow: true });

  if (!activeTab?.id || !isSupportedUrl(activeTab.url)) return;
  const message = { type: "X_SHOT_ENTER", ...(await selectionOptions?.()) };

  try {
    await extensionApi.tabs.sendMessage(activeTab.id, message);
  } catch {
    const scripts = extensionApi.runtime.getManifest().content_scripts[0];
    await extensionApi.scripting.executeScript({
      target: { tabId: activeTab.id },
      files: scripts.js
    });
    await extensionApi.scripting.insertCSS({
      target: { tabId: activeTab.id },
      files: scripts.css
    });
    await extensionApi.tabs.sendMessage(activeTab.id, message);
  }
}

function notify(tabId, kind, text) {
  return bounded(extensionApi.tabs.sendMessage(tabId, { type: "X_SHOT_NOTICE", kind, text }), 1500).catch(() => {});
}

function isSupportedUrl(url = "") {
  return /^https:\/\/(?:www\.)?(?:x\.com|twitter\.com)\//i.test(url);
}

function readableError(error) {
  return error?.message || String(error || "未知错误");
}
