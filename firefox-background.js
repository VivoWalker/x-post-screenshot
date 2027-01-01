let firefoxEncodeWorker = null;
let firefoxEncodeId = 1;
let firefoxWorkerIdle;
const firefoxPendingEncodes = new Map();

function resetFirefoxEncodeWorker(error) {
  clearTimeout(firefoxWorkerIdle);
  if (firefoxEncodeWorker) {
    firefoxEncodeWorker.onmessage = firefoxEncodeWorker.onerror = firefoxEncodeWorker.onmessageerror = null;
    firefoxEncodeWorker.terminate();
    firefoxEncodeWorker = null;
  }
  for (const [, pending] of firefoxPendingEncodes) {
    pending.reject(error || new Error("PNG 编码线程已重置"));
  }
  firefoxPendingEncodes.clear();
}

function getFirefoxEncodeWorker() {
  clearTimeout(firefoxWorkerIdle);
  if (firefoxEncodeWorker) return firefoxEncodeWorker;
  const worker = new Worker("png-encode-worker.js");
  worker.onmessage = ({ data }) => {
    const entry = data && typeof data === "object" && "id" in data
      ? firefoxPendingEncodes.get(data.id)
      : firefoxPendingEncodes.values().next().value;
    if (!entry) return;
    firefoxPendingEncodes.delete(entry.id);
    if (data.error) entry.reject(new Error(data.error));
    else entry.resolve(data.blob);
  };
  worker.onerror = (error) => resetFirefoxEncodeWorker(new Error(error.message || "无法启动 PNG 编码线程"));
  worker.onmessageerror = () => resetFirefoxEncodeWorker(new Error("无法读取 PNG 编码结果"));
  firefoxEncodeWorker = worker;
  return worker;
}

async function encodeImageInFirefoxWorker(canvas, signal, { mimeType = "image/png", quality } = {}) {
  signal?.throwIfAborted();
  if (typeof Worker !== "function" || typeof createImageBitmap !== "function") {
    return new Promise((resolve) => canvas.toBlob(resolve, mimeType, quality));
  }
  let bitmap;
  let abort;
  let watchdog;
  const id = firefoxEncodeId++;
  try {
    bitmap = await createImageBitmap(canvas);
    signal?.throwIfAborted();
    const worker = getFirefoxEncodeWorker();
    return await new Promise((resolve, reject) => {
      abort = () => {
        firefoxPendingEncodes.delete(id);
        resetFirefoxEncodeWorker(signal.reason);
        reject(signal.reason);
      };
      firefoxPendingEncodes.set(id, { id, resolve, reject });
      signal?.addEventListener("abort", abort, { once: true });
      watchdog = setTimeout(() => {
        if (worker === firefoxEncodeWorker && firefoxPendingEncodes.has(id)) resetFirefoxEncodeWorker(new Error("编码超时，切换到页面编码"));
      }, 15000);
      worker.postMessage({ id, bitmap, mimeType, quality }, [bitmap]);
    });
  } catch {
    firefoxPendingEncodes.delete(id);
    signal?.throwIfAborted();
    return new Promise((resolve) => canvas.toBlob(resolve, mimeType, quality));
  } finally {
    clearTimeout(watchdog);
    if (abort) signal?.removeEventListener("abort", abort);
    bitmap?.close?.();
    if (!firefoxPendingEncodes.size && firefoxEncodeWorker) {
      clearTimeout(firefoxWorkerIdle);
      firefoxWorkerIdle = setTimeout(() => {
        if (!firefoxPendingEncodes.size) resetFirefoxEncodeWorker();
      }, 60000);
      firefoxWorkerIdle?.unref?.();
    }
  }
}

async function deliverFirefoxDownload(job, { blob, dataUrl, filename, formatMeta }) {
  const downloads = globalThis.browser?.downloads;
  const canNativeDownload = typeof downloads?.download === "function" &&
    (typeof hasOptionalPermission !== "function" || await hasOptionalPermission("downloads"));
  if (canNativeDownload && (blob || dataUrl)) {
    let objectUrl = null;
    try {
      const url = blob && typeof URL?.createObjectURL === "function"
        ? (objectUrl = URL.createObjectURL(blob))
        : dataUrl;
      job.downloading = true;
      const downloadId = await startDownload(job, {
        url, filename, saveAs: false, conflictAction: "uniquify"
      });
      await waitForDownload(downloadId, formatMeta.label, job.controller.signal);
      return { filename, downloadConfirmed: true };
    } finally {
      job.downloading = false;
      // The download has settled. Don't pin large PNGs across subsequent jobs.
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    }
  }
  const resolvedDataUrl = dataUrl || await job.step(() => blobToDataUrl(blob));
  await job.page("X_SHOT_DOWNLOAD", { dataUrl: resolvedDataUrl, filename });
  return { filename: filename.split("/").pop(), downloadConfirmed: false };
}

installCaptureController(async (job, selection, snapshot) => {
  const action = ["copy", "download", "both"].includes(selection?.outputAction) ? selection.outputAction : "copy";
  const wantsCopy = action !== "download";
  const wantsDownload = action === "download" || action === "both";
  const formatMeta = typeof formatDownloadMeta === "function"
    ? formatDownloadMeta(selection?.downloadFormat)
    : { format: "png", mimeType: "image/png", ext: "png", label: "PNG" };
  const primarySpec = action === "download" ? formatMeta : { mimeType: "image/png" };
  const extraSpec = action === "both" && formatMeta.mimeType !== "image/png" ? formatMeta : null;

  if (snapshot) {
    const getNow = () => (typeof nowMs === "function" ? nowMs() : typeof globalThis.performance?.now === "function" ? globalThis.performance.now() : Date.now());
    const toRoundMs = (ms) => (typeof roundMs === "function" ? roundMs(ms) : Math.round(Math.max(0, ms) * 10) / 10);
    const workerStart = getNow();
    const completeStart = getNow();
    const complete = await completePostSnapshot(job, selection, snapshot);
    const completeMs = toRoundMs(getNow() - completeStart);
    const renderStart = getNow();
    const result = await job.step(() => xShotRenderPostSnapshot(
      complete,
      job.controller.signal,
      encodeImageInFirefoxWorker,
      { mimeType: primarySpec.mimeType, quality: primarySpec.quality, extraFormat: extraSpec }
    ), 90000);
    const renderMs = toRoundMs(getNow() - renderStart);
    if (!result?.blob?.size) throw new Error("后台截图未生成有效的图片");
    const deliverStart = getNow();
    let dataUrl = null;
    const getDataUrl = async () => dataUrl ||= await job.step(() => blobToDataUrl(result.blob));
    let copyResult;
    if (wantsCopy && !(await copyBlob(job, result.blob))) {
      if (job.copyInPage) {
        copyResult = await copyPngThroughPage(job, result.blob);
      } else {
        await ensureSelectedTab(job);
        copyResult = await job.page("X_SHOT_COPY", { dataUrl: await getDataUrl() });
      }
    }
    const deferredCopy = Boolean(copyResult?.deferredCopy);
    let download = {};
    if (wantsDownload) {
      const filename = buildPngFilename(selection, complete);
      const downloadBlob = result.downloadBlob || result.blob;
      download = await deliverFirefoxDownload(job, {
        blob: downloadBlob,
        dataUrl: downloadBlob === result.blob ? dataUrl : null,
        filename,
        formatMeta
      });
    }
    if (!(deferredCopy && !wantsDownload)) {
      await notifyPngReady(job.tabId, result, {
        ...(deferredCopy ? { deferredJobId: job.id } : {}),
        wantsCopy,
        wantsDownload,
        ...download,
        formatLabel: formatMeta.label
      });
    }
    const deliverMs = toRoundMs(getNow() - deliverStart);
    job.timings = {
      completeMs,
      queueMs: job.queueMs || 0,
      needsWorkTab: job.workTabCount > 0,
      workTabCount: job.workTabCount || 0,
      renderMs,
      render: result.timings || null,
      deliverMs,
      workerTotalMs: toRoundMs(getNow() - workerStart)
    };
    globalThis.__xShotLastTimings = job.timings;
    console.debug?.("[x-shot] background png", job.timings);
    return;
  }

  const prepared = await job.page("X_SHOT_PREPARE", { selection, stillOnly: true }, 90000);
  const stitcher = new XShotPngStitcher();
  try {
    stitcher.begin(prepared.capture);
    await captureFrames(job, prepared.capture, (url, frame) => stitcher.addFrame(url, frame));
    const useBlob = typeof stitcher.finishBlob === "function" &&
      (typeof Worker === "function" && typeof createImageBitmap === "function");
    const result = useBlob
      ? await stitcher.finishBlob(
        (canvas, opts) => encodeImageInFirefoxWorker(canvas, job.controller?.signal, opts),
        { mimeType: primarySpec.mimeType, quality: primarySpec.quality, extraFormat: extraSpec }
      )
      : stitcher.finish(primarySpec.mimeType, primarySpec.quality, extraSpec);
    let copyResult;
    if (wantsCopy) {
      if (result.blob) {
        const copied = await copyBlob(job, result.blob);
        if (!copied) {
          await ensureSelectedTab(job);
          copyResult = await job.page("X_SHOT_COPY", { dataUrl: await job.step(() => blobToDataUrl(result.blob)) });
        }
      } else {
        copyResult = await copyPng(job, result.dataUrl);
      }
    }
    let download = {};
    if (wantsDownload) {
      const filename = typeof buildPngFilename === "function"
        ? buildPngFilename(selection) : `X-Post-Screenshot/x-post-${Date.now()}.${formatMeta.ext}`;
      const downloadBlob = result.downloadBlob || result.blob || null;
      const downloadDataUrl = result.downloadDataUrl || (downloadBlob ? null : result.dataUrl);
      download = await deliverFirefoxDownload(job, {
        blob: downloadBlob,
        dataUrl: downloadDataUrl,
        filename,
        formatMeta
      });
    }
    if (copyResult?.deferredCopy && !wantsDownload) return;
    if (prepared.hasVideo && wantsCopy && !wantsDownload) {
      await notify(job.tabId, "success", "视频帖已复制静态截图（Firefox 版暂不录制视频）");
    } else if (typeof notifyPngReady === "function") {
      await notifyPngReady(job.tabId, result, {
        ...(copyResult?.deferredCopy ? { deferredJobId: job.id } : {}),
        wantsCopy,
        wantsDownload,
        ...download,
        formatLabel: formatMeta.label
      });
    } else {
      await notify(job.tabId, "success", result.scaled ? `已缩放至 ${result.width} × ${result.height} 并复制` : "已复制到剪贴板");
    }
  } finally {
    stitcher.abort();
  }
}, undefined, firefoxSelectionOptions);

async function firefoxSelectionOptions() {
  if (typeof readSelectionOptions === "function") {
    const { options } = await readSelectionOptions();
    return { ...options, recordMp4: false };
  }
  const storage = (globalThis.browser ?? chrome).storage?.local;
  const settings = storage ? await storage.get([
    "backgroundPng", "outputAction", "hideMetrics", "cardPadding", "galleryLayout",
    "exportScale", "downloadFormat", "filenameTimestamp"
  ]) : {};
  return {
    backgroundPng: settings.backgroundPng !== false,
    recordMp4: false,
    outputAction: ["copy", "download", "both"].includes(settings.outputAction) ? settings.outputAction : "copy",
    hideMetrics: settings.hideMetrics === true,
    galleryLayout: settings.galleryLayout === "original" ? "original" : "smart",
    cardPadding: settings.cardPadding === true,
    exportScale: ["auto", "1", "2", "3"].includes(settings.exportScale) ? settings.exportScale : "auto",
    downloadFormat: ["png", "webp", "jpeg"].includes(settings.downloadFormat) ? settings.downloadFormat : "png",
    filenameTimestamp: settings.filenameTimestamp === true
  };
}

function writeClipboardBytes(job, clipboard, bytes) {
  // Only handle errors from the native API. Job cancellation must still propagate.
  return job.step(async () => {
    try {
      await clipboard.setImageData(bytes, "png");
      return true;
    } catch {
      return false;
    }
  });
}

async function copyBlob(job, blob) {
  const clipboard = globalThis.browser?.clipboard;
  if (!clipboard?.setImageData) return false;
  const bytes = await job.step(() => blob.arrayBuffer());
  if (!job.independent) await ensureSelectedTab(job);
  return writeClipboardBytes(job, clipboard, bytes);
}

async function copyPng(job, dataUrl) {
  const clipboard = globalThis.browser?.clipboard;
  if (clipboard?.setImageData) {
    const bytes = await job.step(async () => (await fetch(dataUrl)).arrayBuffer());
    await ensureSelectedTab(job);
    const copied = await writeClipboardBytes(job, clipboard, bytes);
    if (copied) return;
  }
  await ensureSelectedTab(job);
  return job.page("X_SHOT_COPY", { dataUrl });
}
