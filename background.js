importScripts("capture-controller.js");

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
  const stillOnly = Boolean(selection.multi) || !(await job.step(async () => {
    const { mp4Enabled } = await chrome.storage.local.get("mp4Enabled");
    return canRecordMp4(mp4Enabled);
  }));
  const prepared = await job.page("X_SHOT_PREPARE", { selection, stillOnly }, 90000);
  const { capture } = prepared;
  const forVideo = !stillOnly && prepared.hasVideo;
  const stitchReady = offscreenReady.then(() => offscreen("X_SHOT_BEGIN", { capture }));
  const stitchFrame = (dataUrl, frame) => offscreen("X_SHOT_FRAME", { dataUrl, frame });
  if (forVideo) {
    await stitchReady;
    await captureFrames(job, capture, stitchFrame);
  } else {
    await Promise.all([stitchReady, captureFrames(job, capture, stitchFrame, stitchReady)]);
  }
  const action = ["copy", "download", "both"].includes(selection?.outputAction) ? selection.outputAction : "copy";
  const wantsCopy = action !== "download";
  const wantsDownload = action === "download" || action === "both";
  let asBlob = false;
  if (!forVideo) {
    if (wantsCopy) {
      asBlob = canUseWorkerClipboard();
    } else if (wantsDownload) {
      asBlob = typeof chrome.downloads?.download === "function" && await hasOptionalPermission("downloads");
    }
  }
  const result = await offscreen("X_SHOT_FINISH", { forVideo, asBlob });
  if (forVideo) {
    if (!(await hasOptionalPermission("tabCapture"))) {
      throw new Error("请在扩展选项中重新开启 MP4 录制以授予录屏权限");
    }
    if (!(await hasOptionalPermission("downloads"))) {
      throw new Error("请在扩展选项中重新开启 MP4 录制以授予下载权限");
    }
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

async function hasOptionalPermission(name) {
  if (typeof chrome.permissions?.contains !== "function") return true;
  if (chrome.runtime.getManifest?.()?.permissions?.includes(name)) return true;
  return Boolean(await chrome.permissions.contains({ permissions: [name] }));
}

async function canRecordMp4(mp4Enabled) {
  return mp4Enabled === true && await hasOptionalPermission("tabCapture") &&
    await hasOptionalPermission("downloads");
}

async function chromeSelectionOptions() {
  const settings = await chrome.storage.local.get([
    "backgroundPng", "mp4Enabled", "outputAction", "hideMetrics", "cardPadding", "galleryLayout", "exportScale"
  ]);
  return {
    backgroundPng: settings.backgroundPng !== false,
    recordMp4: await canRecordMp4(settings.mp4Enabled),
    outputAction: ["copy", "download", "both"].includes(settings.outputAction) ? settings.outputAction : "copy",
    hideMetrics: settings.hideMetrics === true,
    galleryLayout: settings.galleryLayout === "original" ? "original" : "smart",
    cardPadding: settings.cardPadding === true,
    exportScale: ["auto", "1", "2", "3"].includes(settings.exportScale) ? settings.exportScale : "auto"
  };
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
    if (typeof chrome.downloads?.download === "function" && await hasOptionalPermission("downloads")) {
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

function canUseWorkerClipboard() {
  return typeof globalThis.navigator?.clipboard?.write === "function" &&
    typeof ClipboardItem === "function";
}

async function tryWorkerClipboard(job, blob) {
  if (!canUseWorkerClipboard()) return false;
  const clipboard = globalThis.navigator.clipboard;
  return job.step(async () => {
    try {
      await clipboard.write([new ClipboardItem({ "image/png": blob })]);
      return true;
    } catch {
      return false;
    }
  });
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
