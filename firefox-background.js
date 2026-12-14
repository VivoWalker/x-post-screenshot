installCaptureController(async (job, selection, snapshot) => {
  if (snapshot) {
    const complete = await completePostSnapshot(job, selection, snapshot);
    const result = await xShotRenderPostSnapshot(complete, job.controller.signal);
    if (!result?.blob?.size) throw new Error("后台截图未生成有效的 PNG");
    const wantsCopy = selection?.outputAction !== "download";
    const wantsDownload = selection?.outputAction === "download" || selection?.outputAction === "both";
    let dataUrl = null;
    const getDataUrl = async () => dataUrl ||= await job.step(() => blobToDataUrl(result.blob));
    if (wantsCopy) {
      const copied = await copyBlob(job, result.blob);
      if (!copied) {
        if (job.copyInPage) {
          await copyPngThroughPage(job, result.blob);
        } else {
          await ensureSelectedTab(job);
          await job.page("X_SHOT_COPY", { dataUrl: await getDataUrl() });
        }
      }
    }
    let filename = "";
    if (wantsDownload) {
      filename = buildPngFilename(selection, complete);
      await job.page("X_SHOT_DOWNLOAD", { dataUrl: await getDataUrl(), filename });
    }
    await notifyPngReady(job.tabId, result, { wantsCopy, wantsDownload, filename });
    return;
  }

  const prepared = await job.page("X_SHOT_PREPARE", { selection, stillOnly: true }, 90000);
  const stitcher = new XShotPngStitcher();
  try {
    stitcher.begin(prepared.capture);
    await captureFrames(job, prepared.capture, (url, frame) => stitcher.addFrame(url, frame));
    const result = stitcher.finish();
    const wantsCopy = selection?.outputAction !== "download";
    const wantsDownload = selection?.outputAction === "download" || selection?.outputAction === "both";
    if (wantsCopy) await copyPng(job, result.dataUrl);
    let filename = "";
    if (wantsDownload) {
      filename = typeof buildPngFilename === "function"
        ? buildPngFilename(selection) : `X-Post-Screenshot/x-post-${Date.now()}.png`;
      await job.page("X_SHOT_DOWNLOAD", { dataUrl: result.dataUrl, filename });
    }
    if (prepared.hasVideo && wantsCopy && !wantsDownload) {
      await notify(job.tabId, "success", "视频帖已复制静态截图（Firefox 版暂不录制视频）");
    } else if (typeof notifyPngReady === "function") {
      await notifyPngReady(job.tabId, result, { wantsCopy, wantsDownload, filename });
    } else {
      await notify(job.tabId, "success", result.scaled ? `已缩放至 ${result.width} × ${result.height} 并复制` : "已复制到剪贴板");
    }
  } finally {
    stitcher.abort();
  }
}, undefined, firefoxSelectionOptions);

async function firefoxSelectionOptions() {
  const storage = (globalThis.browser ?? chrome).storage?.local;
  const settings = storage ? await storage.get([
    "backgroundPng", "outputAction", "hideMetrics", "cardPadding", "galleryLayout", "exportScale"
  ]) : {};
  return {
    backgroundPng: settings.backgroundPng !== false,
    recordMp4: false,
    outputAction: ["copy", "download", "both"].includes(settings.outputAction) ? settings.outputAction : "copy",
    hideMetrics: settings.hideMetrics === true,
    galleryLayout: settings.galleryLayout === "original" ? "original" : "smart",
    cardPadding: settings.cardPadding === true,
    exportScale: ["auto", "1", "2", "3"].includes(settings.exportScale) ? settings.exportScale : "auto"
  };
}

async function copyBlob(job, blob) {
  const clipboard = globalThis.browser?.clipboard;
  if (!clipboard?.setImageData) return false;
  const bytes = await job.step(() => blob.arrayBuffer());
  if (!job.independent) await ensureSelectedTab(job);
  return job.step(() => clipboard.setImageData(bytes, "png").then(() => true, () => false));
}

async function copyPng(job, dataUrl) {
  const clipboard = globalThis.browser?.clipboard;
  if (clipboard?.setImageData) {
    const bytes = await job.step(async () => (await fetch(dataUrl)).arrayBuffer());
    await ensureSelectedTab(job);
    const copied = await job.step(() => clipboard.setImageData(bytes, "png").then(() => true, () => false));
    if (copied) return;
  }
  await ensureSelectedTab(job);
  await job.page("X_SHOT_COPY", { dataUrl });
}
