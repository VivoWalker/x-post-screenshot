importScripts("capture-controller.js");

const OFFSCREEN_IDLE_MS = 45_000;
const offscreenPool = {
  reusable: false,
  hasUserMedia: false,
  idleTimer: null,
  closing: null
};

chrome.permissions?.onRemoved?.addListener(({ permissions = [] }) => {
  if (!permissions.includes("downloads") && !permissions.includes("tabCapture")) return;
  // A later download grant for static images must not re-enable recording.
  if (activeCapture?.usedMedia) cancelCapture("录制权限已撤销，视频录制已取消");
  void Promise.allSettled([
    chrome.storage.local.set({ mp4Enabled: false }),
    chrome.storage.local.remove(PENDING_PERMISSION_KEY),
    chrome.storage.session?.remove(PENDING_PERMISSION_KEY)
  ]);
});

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
  const action = ["copy", "download", "both"].includes(selection?.outputAction) ? selection.outputAction : "copy";
  const downloadFormat = ["png", "webp", "jpeg"].includes(selection?.downloadFormat) ? selection.downloadFormat : "png";

  if (snapshot) {
    const workerStart = nowMs();
    const completeStart = nowMs();
    const complete = await completePostSnapshot(job, selection, snapshot);
    const completeMs = roundMs(nowMs() - completeStart);
    const result = await startOffscreenRender(job, {
      snapshot: complete, outputAction: action, downloadFormat
    }, 90000);
    const blobStart = nowMs();
    const blob = await job.step(() => fetch(result.blobUrl).then((response) => response.blob()));
    if (!blob.size) throw new Error("后台截图未生成有效的图片");
    const blobMs = roundMs(nowMs() - blobStart);
    const deliverStart = nowMs();
    await deliverPngOutput(job, {
      blob,
      blobUrl: result.blobUrl,
      downloadBlobUrl: result.downloadBlobUrl,
      result,
      selection,
      snapshot: complete
    });
    const deliverMs = roundMs(nowMs() - deliverStart);
    job.timings = {
      completeMs,
      queueMs: job.queueMs || 0,
      needsWorkTab: job.workTabCount > 0,
      workTabCount: job.workTabCount || 0,
      offscreenMs: result.offscreenMs,
      offscreenCold: result.offscreenCold,
      renderIpcMs: result.renderIpcMs,
      render: result.timings || null,
      blobMs,
      deliverMs,
      workerTotalMs: roundMs(nowMs() - workerStart)
    };
    globalThis.__xShotLastTimings = job.timings;
    console.debug?.("[x-shot] background png", job.timings);
    return;
  }

  let offscreenReady = ensureOffscreenDocument(job, ["BLOBS"]);
  offscreenReady.catch(() => {});
  job.offscreenReady = offscreenReady;
  const stillOnly = Boolean(selection.multi) || !(await job.step(async () => {
    const { mp4Enabled } = await chrome.storage.local.get("mp4Enabled");
    return canRecordMp4(mp4Enabled);
  }));
  const prepared = await job.page("X_SHOT_PREPARE", { selection, stillOnly }, 90000);
  const { capture } = prepared;
  const forVideo = !stillOnly && prepared.hasVideo;
  job.usedMedia = forVideo;
  if (forVideo) {
    await offscreenReady;
    offscreenReady = ensureOffscreenDocument(job, ["BLOBS", "USER_MEDIA"]);
    offscreenReady.catch(() => {});
    job.offscreenReady = offscreenReady;
  }
  const stitchReady = offscreenReady.then(() => offscreen("X_SHOT_BEGIN", { capture }));
  const stitchFrame = (dataUrl, frame) => offscreen("X_SHOT_FRAME", { dataUrl, frame });
  if (forVideo) {
    await stitchReady;
    await captureFrames(job, capture, stitchFrame);
  } else {
    await Promise.all([stitchReady, captureFrames(job, capture, stitchFrame, stitchReady)]);
  }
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
  const result = await offscreen("X_SHOT_FINISH", {
    forVideo,
    asBlob,
    outputAction: action,
    downloadFormat
  });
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
    const downloadId = await startDownload(job, {
      url: recording.dataUrl, filename, saveAs: false, conflictAction: "uniquify"
    });
    recording.dataUrl = null;
    await waitForDownload(downloadId, "MP4", job.controller.signal);
    let shown = true;
    try { await chrome.downloads.show(downloadId); } catch { shown = false; }
    await notify(tabId, "success", recording.truncated
      ? `视频达到大小上限，已截短并保存至下载目录/${filename}；${shown ? "请在文件管理器按 Ctrl+C" : "请手动找到文件并复制"}`
      : `MP4 已保存至下载目录/${filename}；${shown ? "请在文件管理器按 Ctrl+C" : "请手动找到文件并复制"}`);
    return;
  }

  await deliverPngOutput(job, {
    blobUrl: result.blobUrl,
    downloadBlobUrl: result.downloadBlobUrl,
    dataUrl: result.dataUrl,
    downloadDataUrl: result.downloadDataUrl,
    result,
    selection
  });
}, async (job) => {
  await Promise.allSettled([
    job?.offscreenReady ? bounded(job.offscreenReady.catch(() => {}), 3000) : undefined,
    job?.offscreenCreating ? bounded(job.offscreenCreating.catch(() => {}), 3000) : undefined
  ]);
  const canReuse = Boolean(
    job?.succeeded &&
    !job.usedMedia &&
    !offscreenPool.hasUserMedia &&
    OFFSCREEN_IDLE_MS > 0
  );
  if (canReuse && await bounded(hasOffscreenDocument(), 3000)) {
    offscreenPool.reusable = true;
    await bounded(
      chrome.runtime.sendMessage({ target: "offscreen", type: "X_SHOT_RELEASE", jobId: job.id }).catch(() => {}),
      1500
    );
    scheduleOffscreenIdleClose();
    return;
  }
  await closeOffscreenDocument();
}, chromeSelectionOptions);

async function canRecordMp4(mp4Enabled) {
  return mp4Enabled === true && await hasOptionalPermission("tabCapture") &&
    await hasOptionalPermission("downloads");
}

async function chromeSelectionOptions() {
  const { settings, options } = await readSelectionOptions(["mp4Enabled"]);
  return {
    ...options,
    recordMp4: await canRecordMp4(settings.mp4Enabled)
  };
}

async function deliverPngOutput(job, {
  blob, blobUrl, downloadBlobUrl, dataUrl, downloadDataUrl, result, selection, snapshot
}) {
  const action = ["copy", "download", "both"].includes(selection?.outputAction) ? selection.outputAction : "copy";
  const wantsCopy = action !== "download";
  const wantsDownload = action === "download" || action === "both";
  const formatMeta = formatDownloadMeta(selection?.downloadFormat);
  let resolvedBlob = blob || null;
  const ensureBlob = async () => {
    if (resolvedBlob) return resolvedBlob;
    if (!blobUrl) return null;
    resolvedBlob = await job.step(() => fetch(blobUrl).then((response) => response.blob()));
    if (!resolvedBlob.size) throw new Error("原样截图未生成有效的图片");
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
  const ensureDownloadDataUrl = async () => {
    if (downloadDataUrl) return downloadDataUrl;
    if (downloadBlobUrl) {
      const dlBlob = await job.step(() => fetch(downloadBlobUrl).then((response) => response.blob()));
      if (!dlBlob.size) throw new Error("没有可导出的下载图片");
      return job.step(() => blobToDataUrl(dlBlob));
    }
    return ensureDataUrl();
  };

  let copyResult;
  if (wantsCopy) {
    if (blobUrl || resolvedBlob) {
      const copyBlob = await ensureBlob();
      if (!(await tryWorkerClipboard(job, copyBlob))) {
        if (!job.independent) await ensureSelectedTab(job);
        copyResult = job.copyInPage
          ? await copyPngThroughPage(job, copyBlob)
          : await job.page("X_SHOT_COPY", { dataUrl: await ensureDataUrl() });
      }
    } else {
      await ensureSelectedTab(job);
      copyResult = await job.page("X_SHOT_COPY", { dataUrl: await ensureDataUrl() });
    }
  }

  let filename = "";
  let savedPath = "";
  let downloadConfirmed = false;
  if (wantsDownload) {
    filename = buildPngFilename(selection, snapshot);
    if (typeof chrome.downloads?.download === "function" && await hasOptionalPermission("downloads")) {
      const downloadUrl = downloadBlobUrl || downloadDataUrl || blobUrl || await ensureDataUrl();
      job.downloading = true;
      try {
        const downloadId = await startDownload(job, {
          url: downloadUrl, filename, saveAs: false, conflictAction: "uniquify"
        });
        await waitForDownload(downloadId, formatMeta.label, job.controller.signal);
        downloadConfirmed = true;
        savedPath = downloadDisplayPath(filename, true);
      } finally {
        job.downloading = false;
      }
    } else {
      await job.page("X_SHOT_DOWNLOAD", { dataUrl: await ensureDownloadDataUrl(), filename });
      savedPath = downloadDisplayPath(filename, false);
    }
  }

  if (copyResult?.deferredCopy && !wantsDownload) return;
  await notifyPngReady(job.tabId, result, {
    ...(copyResult?.deferredCopy ? { deferredJobId: job.id } : {}),
    wantsCopy,
    wantsDownload,
    filename: savedPath,
    downloadConfirmed,
    formatLabel: formatMeta.label
  });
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

function clearOffscreenIdleTimer() {
  if (offscreenPool.idleTimer != null) {
    clearTimeout(offscreenPool.idleTimer);
    offscreenPool.idleTimer = null;
  }
}

function scheduleOffscreenIdleClose() {
  clearOffscreenIdleTimer();
  const timer = setTimeout(() => {
    offscreenPool.idleTimer = null;
    if (activeCapture) return;
    void closeOffscreenDocument().catch(() => {});
  }, OFFSCREEN_IDLE_MS);
  timer?.unref?.();
  offscreenPool.idleTimer = timer;
}

async function closeOffscreenDocument() {
  clearOffscreenIdleTimer();
  offscreenPool.reusable = false;
  offscreenPool.hasUserMedia = false;
  if (offscreenPool.closing) return offscreenPool.closing;
  const task = (async () => {
    if (await bounded(hasOffscreenDocument(), 3000)) {
      try {
        await bounded(chrome.offscreen.closeDocument(), 3000);
      } catch (error) {
        if (await bounded(hasOffscreenDocument(), 3000)) throw error;
      }
    }
  })().finally(() => {
    if (offscreenPool.closing === task) offscreenPool.closing = null;
  });
  offscreenPool.closing = task;
  return task;
}

function isOffscreenDisconnectError(error) {
  return /receiving end does not exist|could not establish connection|message (?:port|channel) closed/i.test(
    error?.message || String(error || "")
  );
}

async function startOffscreenRender(job, fields, ms) {
  const sendRender = () => job.step(() =>
    chrome.runtime.sendMessage({ target: "offscreen", type: "X_SHOT_RENDER_POSTS", jobId: job.id, ...fields }), ms
  ).then(result => {
    if (!result) throw new Error("Offscreen message channel closed without a response");
    return requireSuccess(result);
  });
  const ensureStart = nowMs();
  let { reused } = await ensureOffscreenDocument(job, ["BLOBS"]);
  let offscreenMs = nowMs() - ensureStart;
  let offscreenCold = !reused;
  const coldRetryDelays = [80, 200];
  let coldRetries = 0;
  let recreatedFromReuse = false;
  while (true) {
    const renderIpcStart = nowMs();
    try {
      const renderResult = await sendRender();
      const renderIpcMs = roundMs(nowMs() - renderIpcStart);
      return { ...renderResult, offscreenMs: roundMs(offscreenMs), offscreenCold, renderIpcMs };
    } catch (error) {
      job.controller.signal.throwIfAborted();
      const disconnected = isOffscreenDisconnectError(error);
      const message = error?.message || "";
      if (!recreatedFromReuse && ((reused && disconnected) || /截图任务冲突|任务等待超时/.test(message))) {
        recreatedFromReuse = true;
        offscreenCold = true;
        const recreateStart = nowMs();
        await closeOffscreenDocument();
        ({ reused } = await ensureOffscreenDocument(job, ["BLOBS"]));
        offscreenMs += nowMs() - recreateStart;
        continue;
      }
      if (!reused && disconnected && coldRetries < coldRetryDelays.length) {
        const waitMs = coldRetryDelays[coldRetries++];
        const retryStart = nowMs();
        await job.step(() => delay(waitMs));
        if (!(await job.step(() => hasOffscreenDocument()))) {
          ({ reused } = await ensureOffscreenDocument(job, ["BLOBS"]));
          offscreenCold = true;
        }
        offscreenMs += nowMs() - retryStart;
        continue;
      }
      throw error;
    }
  }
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
  clearOffscreenIdleTimer();
  if (offscreenPool.closing) {
    await job.step(() => offscreenPool.closing.catch(() => {}), 4000);
  }
  const needsUserMedia = reasons.includes("USER_MEDIA");
  if (offscreenPool.reusable && (!needsUserMedia || offscreenPool.hasUserMedia)) {
    const stillOpen = await job.step(() => hasOffscreenDocument());
    if (stillOpen) {
      offscreenPool.reusable = false;
      return { reused: true };
    }
  }
  offscreenPool.reusable = false;
  // A previous worker may have stopped while it owned this document.
  if (await job.step(() => hasOffscreenDocument())) {
    await job.step(() => closeOffscreenDocument(), 10000);
  }
  offscreenPool.hasUserMedia = needsUserMedia;
  const creating = chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons,
    justification: job.independent ? "在后台生成帖子 PNG" : "拼接帖子截图，并在用户选择视频时录制带音轨的 MP4"
  });
  job.offscreenCreating = creating;
  await job.step(() => creating);
  return { reused: false };
}
