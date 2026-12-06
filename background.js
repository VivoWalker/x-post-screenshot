importScripts("capture-controller.js");

const WORK_TAB_PREFIX = "backgroundWorkTab:";
const staleWorkTabCleanup = removeInterruptedWorkTabs().catch(() => {});

chrome.runtime.onMessage.addListener((message, sender) => {
  if (sender.url !== chrome.runtime.getURL("offscreen.html") || !activeCapture ||
      message?.jobId !== activeCapture.id) return;
  if (message.type === "X_SHOT_RECORD_ERROR") cancelCapture(message.error);
  if (message.type === "X_SHOT_RECORD_LIMIT") activeCapture.reachedLimit?.();
});

installCaptureController(async (job, selection, snapshot) => {
  const { tabId } = job;
  const offscreen = (type, fields = {}, ms) => job.step(() =>
    chrome.runtime.sendMessage({ target: "offscreen", type, jobId: job.id, ...fields }), ms).then(requireSuccess);
  if (snapshot) {
    const complete = await completePostSnapshot(job, selection, snapshot);
    await ensureOffscreenDocument(job, ["BLOBS"]);
    const result = await offscreen("X_SHOT_RENDER_POSTS", { snapshot: complete }, 60000);
    const blob = await job.step(() => fetch(result.blobUrl).then((response) => response.blob()));
    if (!blob.size) throw new Error("后台截图未生成有效的 PNG");
    await deliverPngOutput(job, { blob, blobUrl: result.blobUrl, result, selection, snapshot: complete });
    return;
  }
  const offscreenReady = ensureOffscreenDocument(job);
  offscreenReady.catch(() => {});
  job.offscreenReady = offscreenReady;
  const settings = await job.step(() => chrome.storage.local.get("mp4Enabled"));
  const stillOnly = settings.mp4Enabled !== true;
  const prepared = await job.page("X_SHOT_PREPARE", { selection, stillOnly }, 90000);
  await offscreenReady;
  const capture = prepared.capture;
  await offscreen("X_SHOT_BEGIN", { capture });
  await captureFrames(job, capture, (dataUrl, frame) => offscreen("X_SHOT_FRAME", { dataUrl, frame }));
  const forVideo = !stillOnly && prepared.hasVideo;
  const result = await offscreen("X_SHOT_FINISH", { forVideo, asBlob: !forVideo });
  if (forVideo) {
    await notify(tabId, "progress", "正在准备 MP4 录制…");
    const layout = await job.page("X_SHOT_VIDEO_POSITION", { capture });
    const streamId = await job.step(() => chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }));
    await offscreen("X_SHOT_RECORD_BEGIN", { streamId, capture, layout }, 70000);
    const markers = await job.page("X_SHOT_VIDEO_MARKERS");
    await offscreen("X_SHOT_RECORD_CALIBRATE", { markers: markers.markers });
    const ready = await job.page("X_SHOT_VIDEO_READY");
    const limit = new Promise((resolve) => { job.reachedLimit = resolve; });
    await offscreen("X_SHOT_RECORD_START", { videoRect: ready.videoRect });
    await job.page("X_SHOT_VIDEO_PLAY");
    await notify(tabId, "progress", "正在录制视频，最长 30 秒…");
    await Promise.race([limit, job.page("X_SHOT_VIDEO_WAIT", { maxDurationMs: 30000 }, 35000)]);
    await job.page("X_SHOT_VIDEO_STOP");
    const recording = await offscreen("X_SHOT_RECORD_FINISH");
    if (!recording.dataUrl) throw new Error(recording?.error || "无法完成 MP4 编码");
    await job.page("X_SHOT_RESTORE");
    const filename = `X-Post-Video/x-post-${Date.now()}.mp4`;
    job.downloading = true;
    const downloadId = await job.step(() => chrome.downloads.download({
      url: recording.dataUrl, filename, saveAs: false, conflictAction: "uniquify"
    }));
    recording.dataUrl = null;
    await waitForDownload(downloadId);
    let shown = true;
    try { await chrome.downloads.show(downloadId); } catch { shown = false; }
    await notify(tabId, "success", recording.truncated
      ? `视频达到大小上限，已截短并保存至下载目录/${filename}；${shown ? "请在文件管理器按 Ctrl+C" : "请手动找到文件并复制"}`
      : `MP4 已保存至下载目录/${filename}；${shown ? "请在文件管理器按 Ctrl+C" : "请手动找到文件并复制"}`);
    return;
  }

  await deliverPngOutput(job, { blobUrl: result.blobUrl, dataUrl: result.dataUrl, result, selection });
}, async (job) => {
  await Promise.allSettled([
    job?.offscreenReady ? bounded(job.offscreenReady.catch(() => {}), 3000) : undefined,
    job?.offscreenCreating ? bounded(job.offscreenCreating.catch(() => {}), 3000) : undefined
  ]);
  if (await bounded(hasOffscreenDocument(), 3000)) await bounded(chrome.offscreen.closeDocument(), 3000);
}, chromeSelectionOptions);

async function chromeSelectionOptions() {
  const settings = await chrome.storage.local.get([
    "backgroundPng", "mp4Enabled", "outputAction", "hideMetrics", "cardPadding", "exportScale"
  ]);
  return {
    backgroundPng: settings.backgroundPng !== false,
    recordMp4: settings.mp4Enabled === true,
    outputAction: ["copy", "download", "both"].includes(settings.outputAction) ? settings.outputAction : "copy",
    hideMetrics: settings.hideMetrics === true,
    cardPadding: settings.cardPadding === true,
    exportScale: ["auto", "1", "2", "3"].includes(settings.exportScale) ? settings.exportScale : "auto"
  };
}

function buildPngFilename(selection, snapshot) {
  const rawHandle = snapshot?.posts?.at(-1)?.handle || selection?.filenameHint?.handle || "";
  const handle = rawHandle.replace(/^@/, "").replace(/[^\w-]/g, "");
  const rawId = snapshot?.posts?.at(-1)?.id || selection?.filenameHint?.id ||
    selection?.selectedId || selection?.ids?.at(-1) || "";
  const id = /^\d+$/.test(String(rawId)) ? String(rawId) : String(Date.now());
  return `X-Post-Screenshot/x-${handle || "post"}-${id}.png`;
}

async function deliverPngOutput(job, { blob, blobUrl, dataUrl, result, selection, snapshot }) {
  const action = ["copy", "download", "both"].includes(selection?.outputAction) ? selection.outputAction : "copy";
  const wantsCopy = action !== "download";
  const wantsDownload = action === "download" || action === "both";
  let resolvedBlob = blob || null;
  const ensureBlob = async () => {
    if (resolvedBlob) return resolvedBlob;
    if (!blobUrl) return null;
    resolvedBlob = await job.step(() => fetch(blobUrl).then((response) => response.blob()));
    if (!resolvedBlob.size) throw new Error("原样截图未生成有效的 PNG");
    return resolvedBlob;
  };
  let resolvedDataUrl = dataUrl || null;
  const ensureDataUrl = async () => {
    if (resolvedDataUrl) return resolvedDataUrl;
    const sourceBlob = await ensureBlob();
    if (!sourceBlob) throw new Error("没有可导出的截图数据");
    resolvedDataUrl = await job.step(() => blobToDataUrl(sourceBlob));
    return resolvedDataUrl;
  };

  if (wantsCopy) {
    if (blobUrl || resolvedBlob) {
      const copyBlob = await ensureBlob();
      if (!(await tryWorkerClipboard(job, copyBlob))) {
        if (!job.independent) await ensureSelectedTab(job);
        if (job.copyInPage) {
          await copyPngThroughPage(job, copyBlob);
        } else {
          await job.page("X_SHOT_COPY", { dataUrl: await ensureDataUrl() });
        }
      }
    } else {
      await ensureSelectedTab(job);
      await job.page("X_SHOT_COPY", { dataUrl: await ensureDataUrl() });
    }
  }

  let filename = "";
  if (wantsDownload) {
    filename = buildPngFilename(selection, snapshot);
    if (typeof chrome.downloads?.download === "function") {
      const downloadUrl = blobUrl || await ensureDataUrl();
      job.downloading = true;
      try {
        const downloadId = await job.step(() => chrome.downloads.download({
          url: downloadUrl, filename, saveAs: false, conflictAction: "uniquify"
        }));
        await waitForDownload(downloadId);
      } finally {
        job.downloading = false;
      }
    } else {
      await job.page("X_SHOT_DOWNLOAD", { dataUrl: await ensureDataUrl(), filename });
    }
  }

  await notifyPngReady(job.tabId, result, { wantsCopy, wantsDownload, filename });
}

async function tryWorkerClipboard(job, blob) {
  const clipboard = globalThis.navigator?.clipboard;
  if (typeof clipboard?.write !== "function" || typeof ClipboardItem !== "function") return false;
  return job.step(async () => {
    try {
      await clipboard.write([new ClipboardItem({ "image/png": blob })]);
      return true;
    } catch {
      return false;
    }
  });
}

async function blobToDataUrl(blob) {
  if (typeof FileReader === "function") {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error || new Error("无法读取 PNG 数据"));
      reader.readAsDataURL(blob);
    });
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return `data:${blob.type || "image/png"};base64,${btoa(binary)}`;
}

async function copyPngThroughPage(job, blob) {
  if (!job.copyInPage) throw new Error("浏览器无法复制后台 PNG，请刷新 X 页面后重试");
  // Bound each extension message even when the encoded PNG is very large.
  const partSize = 256 * 1024;
  for (let start = 0; start < blob.size; start += partSize) {
    const end = Math.min(start + partSize, blob.size);
    const part = await job.step(() => blob.slice(start, end).arrayBuffer());
    const bytes = new Uint8Array(part);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    try {
      await job.page("X_SHOT_BACKGROUND_PNG_PART", { data: btoa(binary), last: end === blob.size });
    } catch (error) {
      if (/receiving end does not exist|message (?:port|channel) closed/i.test(error?.message)) {
        throw new Error("原标签页已关闭或刷新，请保持它打开后重新截图");
      }
      throw error;
    }
  }
}

function notifyPngReady(tabId, result, { wantsCopy = true, wantsDownload = false, filename = "" } = {}) {
  let text;
  if (wantsCopy && wantsDownload) {
    text = `已复制到剪贴板并保存至下载目录/${filename}`;
  } else if (wantsDownload) {
    text = `PNG 已保存至下载目录/${filename}`;
  } else {
    text = result.scaled ? `已缩放至 ${result.width} × ${result.height} 并复制` : "已复制到剪贴板";
  }
  return notify(tabId, "success", text);
}

function mergePostSnapshot(original, loaded) {
  const images = new Map();
  for (const image of [...(loaded.images || []), ...(original.images || [])]) {
    const url = new URL(image.src);
    if (url.hostname === "pbs.twimg.com") url.searchParams.delete("name");
    if (!images.has(url.href)) images.set(url.href, image);
  }
  const keepOriginalRender = !original.needsLoad && Boolean(original.render);
  const extraTranslation = !keepOriginalRender && original.translation && !loaded.translation
    ? original.translation : original.extraTranslation;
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
    quote: original.quote && loaded.quote && original.quote.id === loaded.quote.id
      ? mergePostSnapshot(original.quote, loaded.quote) : loaded.quote || original.quote
  };
}

async function completePostSnapshot(job, selection, snapshot) {
  const posts = [...snapshot.posts];
  if (!posts.length) throw new Error("没有读到所选帖子，请重新选择");
  if (!selection.multi && posts[0].reply) {
    const ancestors = await readPostInWorkTab(job, posts[0].id, true, selection.hideMetrics);
    if (ancestors.length < 2) throw new Error("X 尚未加载完整的上游回复，请打开回复详情后重试");
    posts.splice(0, 1, ...ancestors.slice(0, -1), mergePostSnapshot(posts[0], ancestors.at(-1)));
  }

  async function complete(original) {
    let post = original;
    if (post.needsLoad) {
      const [loaded] = await readPostInWorkTab(job, post.id, false, selection.hideMetrics);
      if (loaded.needsLoad) throw new Error("帖子正文或配图尚未加载完整，请重试或使用原样截图");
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

async function readPostInWorkTab(job, postId, includeParents = false, hideMetrics = false) {
  if (!/^\d+$/.test(postId || "")) throw new Error("找不到未加载帖子的链接，请打开帖子详情后重试");
  await job.step(() => staleWorkTabCleanup);
  await notify(job.tabId, "progress", "正在后台加载帖子内容…");
  const origin = isSupportedUrl(job.url) ? new URL(job.url).origin : "https://x.com";
  const opening = chrome.tabs.create({ url: `${origin}/i/web/status/${postId}`, active: false, windowId: job.windowId });
  try {
    const { id } = await job.step(() => opening);
    await job.step(() => chrome.storage.session.set({ [WORK_TAB_PREFIX + id]: postId }));
    // The initial message may race document_idle, or X may still be loading the post.
    const deadline = performance.now() + 16000;
    do {
      const result = await job.step(() => chrome.tabs.sendMessage(id, {
        type: "X_SHOT_READ_WORK_POST", postId, includeParents, hideMetrics: Boolean(hideMetrics)
      }).catch(() => null), 45000);
      if (result) {
        requireSuccess(result);
        if (result.posts?.length && result.posts.at(-1).id === postId) return result.posts;
      }
      await job.step(() => delay(350));
    } while (performance.now() < deadline);
    throw new Error("X 未能在后台加载所选帖子，请打开帖子详情后重试");
  } finally {
    await bounded(opening.then(async ({ id }) => {
      try { await chrome.tabs.remove(id); }
      finally { await chrome.storage.session.remove(WORK_TAB_PREFIX + id); }
    }), 3000).catch(() => {});
  }
}

async function removeInterruptedWorkTabs() {
  const records = await chrome.storage.session.get();
  const workTabs = Object.entries(records).filter(([key]) => key.startsWith(WORK_TAB_PREFIX));
  await Promise.all(workTabs.map(async ([key, postId]) => {
    const id = Number(key.slice(WORK_TAB_PREFIX.length));
    const tab = await chrome.tabs.get(id).catch(() => null);
    const url = tab?.pendingUrl || tab?.url;
    if (isSupportedUrl(url) && new URL(url).pathname.match(/\/status\/(\d+)\/?$/)?.[1] === postId) {
      await chrome.tabs.remove(id).catch(() => {});
    }
    await chrome.storage.session.remove(key);
  }));
}

function waitForDownload(id) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timeout = setTimeout(() => {
      chrome.downloads.cancel(id).catch(() => {});
      finish(new Error("MP4 下载超时"));
    }, 120000);
    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      chrome.downloads.onChanged.removeListener(onChanged);
      if (error) reject(error); else resolve();
    }
    function onChanged(change) {
      if (change.id !== id || !change.state) return;
      if (change.state.current === "complete") finish();
      if (change.state.current === "interrupted") finish(new Error("MP4 下载中断"));
    }
    chrome.downloads.onChanged.addListener(onChanged);
    chrome.downloads.search({ id }).then(([item]) => {
      if (!item) return finish(new Error("找不到 MP4 下载任务"));
      if (item.state === "complete") finish();
      if (item?.state === "interrupted") finish(new Error("MP4 下载中断"));
    }).catch(finish);
  });
}

async function hasOffscreenDocument() {
  const url = chrome.runtime.getURL("offscreen.html");
  if (chrome.runtime.getContexts) {
    const contexts = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [url] });
    return contexts.length > 0;
  }
  const windows = await clients.matchAll({ type: "window", includeUncontrolled: true });
  return windows.some((client) => client.url === url);
}

async function ensureOffscreenDocument(job, reasons = ["BLOBS", "USER_MEDIA"]) {
  // A previous worker may have stopped while it owned this document.
  if (await job.step(() => hasOffscreenDocument())) {
    await job.step(() => chrome.offscreen.closeDocument());
  }
  const creating = chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons,
    justification: job.independent ? "在后台生成帖子 PNG" : "拼接帖子截图，并在用户选择视频时录制带音轨的 MP4"
  });
  job.offscreenCreating = creating;
  await job.step(() => creating);
}
