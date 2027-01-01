// Shared background logic. Only the browser-specific controller owns the output.
const extensionApi = globalThis.browser ?? chrome;
const WORK_TAB_PREFIX = "backgroundWorkTab:";
const PENDING_PERMISSION_KEY = "xShotPendingPermissionSetting";
const X_SHOT_CONTENT_FILES = {
  js: ["dom-shared.js", "post-snapshot.js", "content.js"],
  css: ["content.css"]
};
const X_SHOT_OPTION_KEYS = [
  "backgroundPng",
  "outputAction",
  "hideMetrics",
  "cardPadding",
  "galleryLayout",
  "exportScale",
  "downloadFormat",
  "filenameTimestamp"
];
const MAX_QUEUED_BACKGROUND_JOBS = 10;
const staleWorkTabCleanup = removeInterruptedWorkTabs().catch(() => {});
let activeCapture = null;
let recordingGrantRevision = 0;
const pendingBackgroundJobs = [];
const CAPTURE_WINDOW_MS = 1100;
const captureCallTimes = [];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const nowMs = () => (typeof globalThis.performance?.now === "function" ? globalThis.performance.now() : Date.now());
const roundMs = (ms) => Math.round(Math.max(0, ms) * 10) / 10;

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

async function hasOptionalPermission(name) {
  const manifest = extensionApi.runtime?.getManifest?.();
  if (manifest?.permissions?.includes(name)) return true;
  if (typeof extensionApi.permissions?.contains !== "function") {
    return !manifest?.optional_permissions?.includes(name);
  }
  try {
    return Boolean(await extensionApi.permissions.contains({ permissions: [name] }));
  } catch {
    return false;
  }
}

async function readSelectionOptions(extraKeys = [], defaults = {}) {
  const storage = extensionApi.storage?.local;
  const keys = extraKeys.length ? [...X_SHOT_OPTION_KEYS, ...extraKeys] : X_SHOT_OPTION_KEYS;
  const settings = storage ? await storage.get(keys) : {};
  return {
    settings,
    options: {
      backgroundPng: settings.backgroundPng !== false,
      recordMp4: false,
      outputAction: ["copy", "download", "both"].includes(settings.outputAction) ? settings.outputAction : "copy",
      hideMetrics: settings.hideMetrics === true,
      galleryLayout: settings.galleryLayout === "original" ? "original" : "smart",
      cardPadding: settings.cardPadding === true,
      exportScale: ["auto", "1", "2", "3"].includes(settings.exportScale) ? settings.exportScale : "auto",
      downloadFormat: ["png", "webp", "jpeg"].includes(settings.downloadFormat) ? settings.downloadFormat : "png",
      filenameTimestamp: settings.filenameTimestamp === true,
      ...defaults
    }
  };
}

function formatDownloadMeta(format) {
  if (format === "webp") return { format: "webp", mimeType: "image/webp", ext: "webp", label: "WebP", quality: 0.92 };
  if (format === "jpeg") return { format: "jpeg", mimeType: "image/jpeg", ext: "jpg", label: "JPEG", quality: 0.92 };
  return { format: "png", mimeType: "image/png", ext: "png", label: "PNG" };
}

function downloadDisplayPath(filename, nativeDownload) {
  if (nativeDownload) return filename;
  return String(filename || "").split("/").pop() || filename;
}

async function startDownload(job, options) {
  const downloads = extensionApi.downloads;
  let opening;
  try {
    return await job.step(() => (opening = downloads.download(options)));
  } catch (error) {
    // The browser may assign an ID after cancellation or the start timeout.
    opening?.then(id => downloads.cancel?.(id)).catch(() => {});
    throw error;
  }
}

function waitForDownload(id, label = "PNG", signal) {
  const downloads = extensionApi.downloads;
  return new Promise((resolve, reject) => {
    let settled = false;
    let timeout;
    const changed = downloads?.onChanged;
    const erased = downloads?.onErased;
    function cancel(error) {
      if (settled) return;
      finish(error);
      try { downloads.cancel?.(id)?.catch?.(() => {}); } catch { /* already removed */ }
    }
    const abort = () => cancel(signal.reason);
    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abort);
      // Revocation may invalidate the API while an event is being delivered.
      try { changed?.removeListener(onChanged); } catch { /* permission lost */ }
      try { erased?.removeListener(onErased); } catch { /* permission lost */ }
      if (error) reject(error); else resolve();
    }
    function onChanged(change) {
      if (change.id !== id || !change.state) return;
      if (change.state.current === "complete") finish();
      if (change.state.current === "interrupted") finish(new Error(`${label} 下载中断`));
    }
    function onErased(erasedId) {
      if (erasedId === id) finish(new Error(`${label} 下载记录已移除，无法确认下载结果`));
    }
    if (signal?.aborted) return abort();
    if (!changed?.addListener) return finish(new Error("下载权限不可用，请检查浏览器下载记录"));
    try {
      changed.addListener(onChanged);
      erased?.addListener(onErased);
    } catch (error) {
      return finish(error);
    }
    signal?.addEventListener("abort", abort, { once: true });
    timeout = setTimeout(() => cancel(new Error(`${label} 下载超时`)), 120000);
    Promise.resolve().then(() => downloads.search({ id })).then(([item]) => {
      if (!item) return finish(new Error(`找不到 ${label} 下载任务`));
      if (item.state === "complete") finish();
      if (item?.state === "interrupted") finish(new Error(`${label} 下载中断`));
    }).catch(finish);
  });
}

function installCaptureController(run, cleanup, selectionOptions) {
  const cancelViewportCapture = () => {
    if (!activeCapture?.independent) cancelCapture();
  };
  extensionApi.tabs.onActivated.addListener(({ tabId, windowId }) => {
    if (activeCapture?.windowId === windowId && activeCapture.tabId !== tabId) cancelViewportCapture();
  });
  // SPA route changes keep the same document. A reload or close invalidates
  // the content script and every queued clipboard promise belonging to it.
  function invalidateTab(id) {
    const error = "原标签页已关闭或刷新，截图已取消";
    for (let i = pendingBackgroundJobs.length - 1; i >= 0; i--) {
      if (pendingBackgroundJobs[i].tab.id !== id) continue;
      const [entry] = pendingBackgroundJobs.splice(i, 1);
      try { entry.respond({ ok: false, error }); } catch { /* disconnected */ }
    }
    if (activeCapture?.tabId === id) activeCapture.controller.abort(new Error(error));
  }
  extensionApi.tabs.onRemoved.addListener(invalidateTab);
  extensionApi.tabs.onDetached.addListener((id) => { if (activeCapture?.tabId === id) cancelViewportCapture(); });
  extensionApi.tabs.onUpdated.addListener((id, change) => {
    if (change.status === "loading" || change.discarded) invalidateTab(id);
    else if (activeCapture?.tabId === id && change.url) cancelViewportCapture();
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
  extensionApi.permissions?.onRemoved?.addListener(({ permissions = [] }) => {
    if (permissions.includes("tabCapture") || permissions.includes("downloads")) recordingGrantRevision++;
    if (activeCapture?.downloading && permissions.includes("downloads")) {
      activeCapture.controller.abort(new Error("下载权限已撤销，请检查浏览器下载记录"));
    }
  });
  extensionApi.permissions?.onAdded?.addListener(() => {
    void applyPendingPermissionSetting().catch(() => {});
  });
  extensionApi.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type === "X_SHOT_START_CAPTURE") {
      const extensionOrigin = extensionApi.runtime?.getURL?.("");
      if (sender?.tab != null || (extensionOrigin && sender?.url && !sender.url.startsWith(extensionOrigin))) {
        respond({ ok: false, error: "仅支持从扩展弹窗启动截图" });
        return;
      }
      enterSelectionMode(message.tab, selectionOptions).then(
        (result) => respond({ ok: true, ...result }),
        (error) => respond({ ok: false, error: readableError(error) })
      );
      return true;
    }
    const job = activeCapture;
    if (message?.type === "X_SHOT_ALIVE") {
      const queued = pendingBackgroundJobs.some((entry) => entry.message.jobId === message.jobId);
      respond({ alive: Boolean((job && job.id === message.jobId && !job.controller.signal.aborted) || queued) });
      return;
    }
    if (message?.type === "X_SHOT_CANCEL") {
      const queuedIndex = pendingBackgroundJobs.findIndex(
        (entry) => entry.message.jobId === message.jobId && entry.tab.id === sender.tab?.id
      );
      if (queuedIndex >= 0) {
        const [removed] = pendingBackgroundJobs.splice(queuedIndex, 1);
        removed.respond({ ok: false, error: "截图已取消" });
        respond({ ok: true });
        return;
      }
      if (sender.tab?.id === job?.tabId && job?.id === message.jobId) {
        if (message.cancelQueued) {
          for (let i = pendingBackgroundJobs.length - 1; i >= 0; i--) {
            if (pendingBackgroundJobs[i].tab.id === sender.tab.id) {
              const [removed] = pendingBackgroundJobs.splice(i, 1);
              removed.respond({ ok: false, error: "截图已取消" });
            }
          }
        }
        job.controller.abort(new Error("截图已取消"));
        respond({ ok: true });
      }
      return;
    }
    if (message?.type !== "X_SHOT_SELECTION" || sender.tab?.id == null || !message.jobId) return;
    if (activeCapture && message.snapshot && activeCapture.independent) {
      if (pendingBackgroundJobs.length >= MAX_QUEUED_BACKGROUND_JOBS) {
        respond({ ok: false, error: "后台截图队列已满，请稍候重试" });
        return;
      }
      const ahead = pendingBackgroundJobs.length + 1;
      pendingBackgroundJobs.push({ tab: sender.tab, message, run, cleanup, respond, queuedAt: nowMs() });
      void notify(sender.tab.id, "progress", `已加入后台队列（前方还有 ${ahead} 条）…`);
      return true;
    }
    captureSelection(sender.tab, message, run, cleanup)
      .then(
        (timings) => respond({ ok: true, ...(timings ? { timings } : {}) }),
        (error) => respond({ ok: false, error: readableError(error) })
      );
    return true;
  });
}

function drainBackgroundQueue() {
  if (activeCapture || !pendingBackgroundJobs.length) return;
  const next = pendingBackgroundJobs.shift();
  void notify(next.tab.id, "progress", "正在后台生成截图…");
  captureSelection(next.tab, next.message, next.run, next.cleanup, next.queuedAt)
    .then(
      (timings) => next.respond({ ok: true, ...(timings ? { timings } : {}) }),
      (error) => next.respond({ ok: false, error: readableError(error) })
    );
}

function cancelCapture(reason = "标签页或窗口已变化，截图已取消") {
  if (activeCapture && !activeCapture.downloading) activeCapture.controller.abort(new Error(reason));
}

async function captureSelection(tab, message, run, cleanup, queuedAt) {
  if (activeCapture) throw new Error("已有截取任务正在进行");
  const controller = new AbortController();
  const job = {
    id: message.jobId, tabId: tab.id, windowId: tab.windowId, url: tab.url, controller,
    independent: Boolean(message.snapshot),
    queueMs: queuedAt == null ? 0 : roundMs(nowMs() - queuedAt),
    workTabCount: 0,
    copyInPage: message.copyInPage === true,
    succeeded: false,
    usedMedia: false,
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
    job.succeeded = true;
    return job.timings;
  } finally {
    controller.abort(new Error("截图任务已结束"));
    try {
      await Promise.allSettled([
        job.independent ? undefined :
          bounded(extensionApi.tabs.sendMessage(tab.id, { type: "X_SHOT_RESTORE", jobId: job.id }), 3000),
        cleanup?.(job)
      ]);
    } finally {
      activeCapture = null;
      if (pendingBackgroundJobs.length) Promise.resolve().then(drainBackgroundQueue);
    }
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

async function captureFrames(job, capture, addFrame, stitchReady) {
  let scrollY = capture.scrollY;
  let outputTop = 0;
  let frameCount = 0;
  let lastPosition = null;
  let pendingStitch = stitchReady ?? null;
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
  const atDocBottom = (s) => s >= capture.documentHeight - capture.viewportHeight - 0.5;
  for (const [regionIndex, region] of regions.entries()) {
    const bottom = region.top + region.height;
    const snapBottom = (s, vh) =>
      bottom <= s + vh + 0.01 || (atDocBottom(s) && bottom <= s + vh + 0.5) ? bottom : s + vh;
    let next = region.top;
    while (next < bottom) {
      if (stitchError) throw stitchError;
      const stayEnd = snapBottom(scrollY, capture.viewportHeight);
      const canStay = next >= scrollY + visibleInset && (stayEnd >= bottom || stayEnd > next + 1);
      const moveY = Math.max(0, Math.min(next - scrollInset, capture.documentHeight - capture.viewportHeight));
      const moveEnd = snapBottom(moveY, capture.viewportHeight);
      const framesFrom = (end) => end >= bottom ? 1 : 1 + Math.max(1, Math.ceil((bottom - end - 0.01) / step));
      const framesIfStay = framesFrom(stayEnd);
      const framesIfMove = framesFrom(moveEnd);
      const y = canStay && framesIfStay <= framesIfMove ? scrollY : moveY;
      const unchangedViewport = Math.abs(y - scrollY) <= 0.5;

      let position;
      let url;
      if (unchangedViewport && lastPosition && Math.abs(lastPosition.scrollY - scrollY) <= 0.5) {
        // Ordered stitch jobs retain the last multi-selection viewport. Send only the next crop.
        position = lastPosition;
        url = null;
      } else {
        position = frameCount === 0 && unchangedViewport && hasExplicitInset
          ? { scrollY: capture.scrollY, viewportWidth: capture.viewportWidth, viewportHeight: capture.viewportHeight }
          : await job.page("X_SHOT_SCROLL", { y });
        scrollY = position.scrollY;
        const testEnd = snapBottom(scrollY, position.viewportHeight);
        if (scrollY > next + 0.5 || testEnd <= next || position.viewportWidth !== capture.viewportWidth ||
            position.viewportHeight !== capture.viewportHeight) throw new Error("页面尺寸或滚动位置变化，请重试");
        url = await captureVisibleFrame(job);
        await job.page("X_SHOT_VERIFY", { position });
        lastPosition = capture.regions ? position : null;
      }

      const end = snapBottom(position.scrollY, position.viewportHeight);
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
      if (hasMore) {
        void notify(job.tabId, "progress", `正在截取第 ${frameCount} 段…`);
        // Capture at most one viewport before the stitcher can consume frames.
        if (frameCount === 1 && stitchReady) await stitchReady;
      }
    }
    outputTop += region.height;
  }
  if (pendingStitch) await pendingStitch;
  if (stitchError) throw stitchError;
}

async function ensureContentInjected(tabId, { css = true } = {}) {
  const manifestScripts = extensionApi.runtime?.getManifest?.()?.content_scripts?.[0];
  const files = manifestScripts?.js?.length ? manifestScripts.js : X_SHOT_CONTENT_FILES.js;
  const cssFiles = manifestScripts?.css?.length ? manifestScripts.css : X_SHOT_CONTENT_FILES.css;
  await extensionApi.scripting.executeScript({ target: { tabId }, files });
  if (css && cssFiles?.length && typeof extensionApi.scripting.insertCSS === "function") {
    await extensionApi.scripting.insertCSS({ target: { tabId }, files: cssFiles });
  }
}

async function applyPendingPermissionSetting() {
  const revision = recordingGrantRevision;
  const stores = [extensionApi.storage?.session, extensionApi.storage?.local].filter(
    (store) => typeof store?.get === "function" && typeof store?.remove === "function"
  );
  for (const store of stores) {
    const record = await store.get(PENDING_PERMISSION_KEY);
    const intent = record?.[PENDING_PERMISSION_KEY];
    if (intent === undefined) continue;
    if (intent?.key !== "mp4Enabled" || intent.value !== true ||
        !Number.isFinite(intent.expiresAt) || Date.now() > intent.expiresAt) {
      await store.remove(PENDING_PERMISSION_KEY);
      continue;
    }
    const checks = await Promise.all(["tabCapture", "downloads"].map(hasOptionalPermission));
    // A permission removal may arrive while these asynchronous checks are in flight.
    if (revision !== recordingGrantRevision) return;
    if (!checks.every(Boolean) || Date.now() > intent.expiresAt) continue;
    await extensionApi.storage?.local?.set?.({ [intent.key]: intent.value });
    await store.remove(PENDING_PERMISSION_KEY);
  }
}

async function enterSelectionMode(tab, selectionOptions) {
  const [activeTab] = tab?.id
    ? [tab]
    : await extensionApi.tabs.query({ active: true, currentWindow: true });

  if (!activeTab?.id || !isSupportedUrl(activeTab.url)) {
    return { started: false, reason: "unsupported" };
  }
  const message = { type: "X_SHOT_ENTER", ...(await selectionOptions?.()) };

  try {
    await extensionApi.tabs.sendMessage(activeTab.id, message);
  } catch {
    await ensureContentInjected(activeTab.id, { css: true });
    await extensionApi.tabs.sendMessage(activeTab.id, message);
  }
  return { started: true, tabId: activeTab.id };
}

function notify(tabId, kind, text, extra = {}) {
  return bounded(extensionApi.tabs.sendMessage(tabId, { type: "X_SHOT_NOTICE", kind, text, ...extra }), 1500).catch(() => {});
}

function isSupportedUrl(url = "") {
  return /^https:\/\/(?:www\.)?(?:x\.com|twitter\.com)\//i.test(url);
}

function readableError(error) {
  return error?.message || String(error || "未知错误");
}

function bytesToBase64(bytes) {
  if (typeof bytes.toBase64 === "function") return bytes.toBase64();
  const chunks = [];
  for (let i = 0; i < bytes.length; i += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  }
  return btoa(chunks.join(""));
}

async function blobToDataUrl(blob) {
  if (typeof FileReader === "function") {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error || new Error("无法读取图片数据"));
      reader.readAsDataURL(blob);
    });
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return `data:${blob.type || "image/png"};base64,${bytesToBase64(bytes)}`;
}

async function copyPngThroughPage(job, blob) {
  if (!job.copyInPage) throw new Error("浏览器无法复制后台 PNG，请刷新 X 页面后重试");
  // Bound each extension message even when the encoded PNG is very large.
  const partSize = 256 * 1024;
  let lastResult = { ok: true };
  for (let start = 0; start < blob.size; start += partSize) {
    const end = Math.min(start + partSize, blob.size);
    const part = await job.step(() => blob.slice(start, end).arrayBuffer());
    try {
      lastResult = await job.page("X_SHOT_BACKGROUND_PNG_PART", { data: bytesToBase64(new Uint8Array(part)), last: end === blob.size });
    } catch (error) {
      if (/receiving end does not exist|message (?:port|channel) closed/i.test(error?.message)) {
        throw new Error("原标签页已关闭或刷新，请保持它打开后重新截图");
      }
      throw error;
    }
  }
  return lastResult;
}

function formatLocalTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function buildPngFilename(selection, snapshot, now) {
  const rawHandle = snapshot?.posts?.at(-1)?.handle || selection?.filenameHint?.handle || "";
  const handle = rawHandle.replace(/^@/, "").replace(/[^\w-]/g, "");
  const rawId = snapshot?.posts?.at(-1)?.id || selection?.filenameHint?.id ||
    selection?.selectedId || selection?.ids?.at(-1) || "";
  const id = /^\d+$/.test(String(rawId)) ? String(rawId) : String(Date.now());
  const { ext } = formatDownloadMeta(selection?.downloadFormat);
  const prefix = selection?.filenameTimestamp ? `${formatLocalTimestamp(now)}-` : "";
  return `X-Post-Screenshot/${prefix}x-${handle || "post"}-${id}.${ext}`;
}

function notifyPngReady(tabId, result, {
  wantsCopy = true, wantsDownload = false, filename = "", formatLabel = "PNG",
  downloadConfirmed = false, deferredJobId
} = {}) {
  if (!wantsDownload) {
    const text = result.scaled ? `已缩放至 ${result.width} × ${result.height} 并复制` : "已复制到剪贴板";
    return notify(tabId, "success", text);
  }
  // A page link can request a download but cannot observe cancellation or completion.
  const status = downloadConfirmed ? `已保存至下载目录/${filename}` : `已发起下载（${filename}）`;
  if (deferredJobId) return notify(tabId, "info", `${formatLabel} ${status}`, { deferredJobId });
  const prefix = wantsCopy ? "已复制到剪贴板，" : `${formatLabel} `;
  return notify(tabId, downloadConfirmed ? "success" : "info", prefix + status);
}

function mergePostSnapshot(original, loaded) {
  const images = new Map();
  for (const list of [loaded.images, original.images]) {
    const occurrences = new Map();
    for (const image of list || []) {
      let key = image.slot;
      if (!key) {
        const url = new URL(image.src);
        if (url.hostname === "pbs.twimg.com") url.searchParams.delete("name");
        const index = occurrences.get(url.href) || 0;
        occurrences.set(url.href, index + 1);
        key = index + ":" + url.href;
      }
      if (!images.has(key)) images.set(key, image);
    }
  }
  const keepOriginalRender = !original.needsLoad && Boolean(original.render);
  const extraTranslation = !keepOriginalRender && original.translation && !loaded.translation
    ? original.translation : original.extraTranslation;
  let quote = loaded.quote || original.quote;
  if (keepOriginalRender && original.quote) {
    // The original render still contains its original quote. Keep its load state too.
    quote = original.quote;
  } else if (original.quote && loaded.quote && original.quote.id === loaded.quote.id) {
    quote = mergePostSnapshot(original.quote, loaded.quote);
  }
  return {
    ...original,
    ...loaded,
    images: [...images.values()],
    avatar: loaded.avatar || original.avatar,
    text: loaded.text || original.text,
    metrics: loaded.metrics?.length ? loaded.metrics : original.metrics,
    translation: original.translation || loaded.translation,
    ...(extraTranslation ? { extraTranslation } : {}),
    render: keepOriginalRender ? original.render : (loaded.render || original.render),
    quote
  };
}

async function completePostSnapshot(job, selection, snapshot) {
  const posts = [...snapshot.posts];
  if (!posts.length) throw new Error("没有读到所选帖子，请重新选择");
  if (!selection.multi && posts[0].reply) {
    const ancestors = await readPostInWorkTab(job, posts[0].id, true, selection, posts[0]);
    if (ancestors.length < 2) throw new Error("X 尚未加载完整的上游回复，请打开回复详情后重试");
    posts.splice(0, 1, ...ancestors.slice(0, -1), mergePostSnapshot(posts[0], ancestors.at(-1)));
  }

  async function complete(original) {
    let post = original;
    if (post.needsLoad) {
      const [loaded] = await readPostInWorkTab(job, post.id, false, selection, post);
      if (loaded.needsLoad) {
        const reason = {
          text: "帖子正文未能展开",
          media: "帖子配图未加载完整",
          carousel: "横向图库未加载完整"
        }[loaded.loadIssue] || "帖子内容尚未加载完整";
        throw new Error(reason + "，请重试或使用原样截图");
      }
      post = mergePostSnapshot(original, loaded);
    }
    if (!post.quote) return post;
    const completedQuote = await complete(post.quote);
    if (completedQuote !== post.quote) {
      return { ...post, quote: completedQuote, quoteReplaced: true };
    }
    return post;
  }

  const completed = new Array(posts.length);
  let nextIndex = 0;
  const workerCount = Math.min(2, posts.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (nextIndex < posts.length) {
      const idx = nextIndex++;
      completed[idx] = await complete(posts[idx]);
    }
  }));
  return { ...snapshot, posts: completed };
}

function workPostUrl(url, postId) {
  return isSupportedUrl(url) && new URL(url).pathname.match(/^\/(?:i\/web|[^/]+)\/status\/(\d+)\/?$/)?.[1] === postId;
}

function ownsWorkTab(tab, postId) {
  return tab && !tab.active && workPostUrl(tab.pendingUrl || tab.url, postId) &&
    (!tab.url || tab.url === "about:blank" || workPostUrl(tab.url, postId));
}

async function readPostInWorkTab(job, postId, includeParents = false, { hideMetrics, galleryLayout } = {}, source) {
  if (!/^\d+$/.test(postId || "")) throw new Error("找不到未加载帖子的链接，请打开帖子详情后重试");
  // Supply only the selected post's indexed CDN photos. A detail page may still
  // have placeholders for images which were already visible on the timeline.
  const photoSources = {};
  function rememberPhotos(images) {
    for (const { slot, src } of images || []) {
      if (/^photo\/[1-9]\d*$/.test(slot) && /^https:\/\/pbs\.twimg\.com\/media\//.test(src)) {
        photoSources[slot] ||= src;
      }
    }
  }
  rememberPhotos(source?.images);
  await job.step(() => staleWorkTabCleanup);
  await notify(job.tabId, "progress", "正在后台加载帖子内容…");
  job.controller?.signal.throwIfAborted();
  const origin = isSupportedUrl(job.url) ? new URL(job.url).origin : "https://x.com";
  const tabs = extensionApi.tabs;
  let workId;
  let taken = false;
  const takeover = new Error("后台标签页已被接管或离开原帖，截图已取消");
  function release(id) {
    if (id !== workId || taken) return;
    taken = true;
    job.controller?.abort(takeover);
  }
  const activated = ({ tabId }) => release(tabId);
  const updated = (id, change) => {
    if (id === workId && change.url && !workPostUrl(change.url, postId)) release(id);
  };
  const opening = tabs.create({ url: `${origin}/i/web/status/${postId}`, active: false, windowId: job.windowId });
  try {
    const { id } = await job.step(() => opening);
    workId = id;
    job.workTabCount = (job.workTabCount || 0) + 1;
    // Once handed to the user, a tab never becomes ours again even if they
    // immediately switch back to the timeline or return to the same URL.
    tabs.onActivated.addListener(activated);
    tabs.onUpdated.addListener(updated);
    tabs.onDetached.addListener(release);
    async function checkTab() {
      const tab = await job.step(() => tabs.get(id).catch(() => null), 3000);
      if (taken || !tab || tab.active || (tab.pendingUrl && !workPostUrl(tab.pendingUrl, postId)) ||
          (tab.url && tab.url !== "about:blank" && !workPostUrl(tab.url, postId))) {
        taken = true;
        throw takeover;
      }
      // The URL may be unavailable until the initial navigation commits.
      return workPostUrl(tab.url, postId);
    }
    if (extensionApi.storage?.session?.set) {
      await job.step(() => extensionApi.storage.session.set({ [WORK_TAB_PREFIX + id]: postId }));
    }
    const sendRead = async () => {
      if (!await checkTab()) return { disconnected: false, result: null };
      try {
        return {
          disconnected: false,
          result: await job.step(() => extensionApi.tabs.sendMessage(id, {
            type: "X_SHOT_READ_WORK_POST", postId, includeParents, photoSources, galleryLayout, hideMetrics: Boolean(hideMetrics)
          }), 45000)
        };
      } catch (error) {
        job.controller?.signal?.throwIfAborted?.();
        return { disconnected: true, result: null, error };
      }
    };
    const MAX_INCOMPLETE_RETRIES = 4;
    let expectedPhotos = source?.expectedPhotos || 0;
    let lastIncompletePosts = null;
    let incompleteRetries = 0;
    let lastProgress = "";
    let progressAt = 0;
    let unchanged = 0;
    const deadline = performance.now() + 20000;
    do {
      let { disconnected, result } = await sendRead();
      if (disconnected && typeof extensionApi.scripting?.executeScript === "function") {
        // Re-inject whenever the tab has no receiver (including after /i/web/status/<id> redirects).
        if (await checkTab()) {
          const ok = await job.step(
            () => ensureContentInjected(id, { css: false }).then(() => true, () => false),
            5000
          );
          if (ok) {
            ({ disconnected, result } = await sendRead());
          }
        }
      }
      if (taken) throw takeover;
      if (result) {
        requireSuccess(result);
        if (result.posts?.length && result.posts.at(-1).id === postId) {
          const focal = result.posts.at(-1);
          expectedPhotos = Math.max(expectedPhotos, focal.expectedPhotos || 0);
          if (!focal.needsLoad && (source?.needsLoad || expectedPhotos)) {
            const photos = (focal.images || []).filter(item => !item.slot?.startsWith("video/"));
            if (expectedPhotos > photos.length) {
              focal.needsLoad = true;
              focal.loadIssue = "media";
            } else if (source?.text && !focal.text) {
              focal.needsLoad = true;
              focal.loadIssue = "text";
            }
          }
          if (includeParents || !focal.needsLoad) return result.posts;
          if (!lastIncompletePosts && job.page && focal.loadIssue !== "text") {
            // The user may have navigated away. This optional read must not
            // redirect, focus, inject into or wait indefinitely on that page.
            const latest = await job.page("X_SHOT_READ_PHOTO_SOURCES", { postId }, 500).catch(() => null);
            job.controller?.signal?.throwIfAborted?.();
            rememberPhotos(latest?.images);
          }
          lastIncompletePosts = result.posts;
          incompleteRetries += 1;
          // Each full media scan can itself take seconds. Don't repeat an
          // identical stalled scan five times, but allow slow hydration to progress.
          const progress = JSON.stringify([focal.loadIssue, focal.text?.length,
            focal.images?.map(image => image.slot || image.src), Object.keys(photoSources)]);
          if (progress !== lastProgress) {
            lastProgress = progress;
            progressAt = performance.now();
            unchanged = 0;
          } else {
            unchanged++;
          }
          const stalled = unchanged >= 2 && performance.now() - progressAt >= 2500;
          if (incompleteRetries > MAX_INCOMPLETE_RETRIES || stalled) return lastIncompletePosts;
        }
      }
      await job.step(() => delay(350));
    } while (performance.now() < deadline);
    if (lastIncompletePosts) return lastIncompletePosts;
    throw new Error("X 未能在后台加载所选帖子，请打开帖子详情后重试");
  } finally {
    await bounded(opening.then(async ({ id }) => {
      try {
        const tab = await tabs.get(id).catch(() => null);
        if (!taken && ownsWorkTab(tab, postId)) await tabs.remove(id);
      } finally {
        if (extensionApi.storage?.session?.remove) await extensionApi.storage.session.remove(WORK_TAB_PREFIX + id);
      }
    }), 3000).catch(() => {});
    tabs.onActivated.removeListener?.(activated);
    tabs.onUpdated.removeListener?.(updated);
    tabs.onDetached.removeListener?.(release);
  }
}

async function removeInterruptedWorkTabs() {
  if (!extensionApi.storage?.session?.get) return;
  const records = await extensionApi.storage.session.get();
  const workTabs = Object.entries(records).filter(([key]) => key.startsWith(WORK_TAB_PREFIX));
  await Promise.all(workTabs.map(async ([key, postId]) => {
    const id = Number(key.slice(WORK_TAB_PREFIX.length));
    const tab = await extensionApi.tabs.get(id).catch(() => null);
    if (ownsWorkTab(tab, postId)) {
      await extensionApi.tabs.remove(id).catch(() => {});
    }
    await extensionApi.storage.session.remove(key);
  }));
}
