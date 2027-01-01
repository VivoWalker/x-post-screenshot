let jobId = null;
let heartbeat = null;
let idleTimer = null;
let jobController = null;
let videoBase = null;
let outputJobId = null;
let renderedPostUrl = null;
let downloadPostUrl = null;
let encodeWorker = null;
let nextEncodeId = 1;
const pendingEncodes = new Map();
const OFFSCREEN_SELF_IDLE_MS = 60_000;
const pngStitcher = new XShotPngStitcher();
let recording = null;
const VIDEO_LIMITS = { width: 1440, height: 2560, fps: 24, videoBitsPerSecond: 8_000_000, audioBitsPerSecond: 96_000, maxBytes: 40_000_000 };

function downloadFormatSpec(format) {
  if (format === "webp") return { mimeType: "image/webp", quality: 0.92 };
  if (format === "jpeg") return { mimeType: "image/jpeg", quality: 0.92 };
  return { mimeType: "image/png" };
}

function createOutputUrls(blob, downloadBlob) {
  outputJobId = jobId;
  try {
    renderedPostUrl = URL.createObjectURL(blob);
    if (downloadBlob) downloadPostUrl = URL.createObjectURL(downloadBlob);
    return { blobUrl: renderedPostUrl, ...(downloadPostUrl ? { downloadBlobUrl: downloadPostUrl } : {}) };
  } catch (error) {
    revokeOutputUrls();
    throw error;
  }
}

function revokeOutputUrls() {
  outputJobId = null;
  if (renderedPostUrl) URL.revokeObjectURL(renderedPostUrl);
  renderedPostUrl = null;
  if (downloadPostUrl) URL.revokeObjectURL(downloadPostUrl);
  downloadPostUrl = null;
}

function resetEncodeWorker(error) {
  if (encodeWorker) {
    encodeWorker.onmessage = encodeWorker.onerror = encodeWorker.onmessageerror = null;
    encodeWorker.terminate();
    encodeWorker = null;
  }
  for (const [, pending] of pendingEncodes) {
    pending.reject(error || new Error("PNG 编码线程已重置"));
  }
  pendingEncodes.clear();
}

function getEncodeWorker() {
  if (encodeWorker) return encodeWorker;
  const worker = new Worker("png-encode-worker.js");
  worker.onmessage = ({ data }) => {
    const entry = data && typeof data === "object" && "id" in data
      ? pendingEncodes.get(data.id)
      : pendingEncodes.values().next().value;
    if (!entry) return;
    pendingEncodes.delete(entry.id);
    if (data.error) entry.reject(new Error(data.error));
    else entry.resolve(data.blob);
  };
  worker.onerror = (error) => resetEncodeWorker(new Error(error.message || "无法启动 PNG 编码线程"));
  worker.onmessageerror = () => resetEncodeWorker(new Error("无法读取 PNG 编码结果"));
  encodeWorker = worker;
  return worker;
}

function scheduleIdleClose() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (jobId || recording) return;
    dispose();
    window.close?.();
  }, OFFSCREEN_SELF_IDLE_MS);
  idleTimer?.unref?.();
}

function finishJobLifecycle() {
  clearInterval(heartbeat);
  heartbeat = null;
  jobId = null;
  jobController = null;
  scheduleIdleClose();
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== "offscreen") return;
  handleMessage(message).then(sendResponse).catch((error) => {
    sendResponse({ ok: false, error: error?.message || String(error) });
  });
  return true;
});

async function handleMessage(message) {
  if (message.type === "X_SHOT_RELEASE") {
    // The service worker bounds its release wait and can start the next job first.
    if (!message.jobId || message.jobId !== outputJobId) return { ok: true };
    revokeOutputUrls();
    if (!jobId && !recording) scheduleIdleClose();
    return { ok: true };
  }
  if (message.type === "X_SHOT_BEGIN" || message.type === "X_SHOT_RENDER_POSTS") {
    if (jobId || !message.jobId) throw new Error("截图任务冲突");
    clearTimeout(idleTimer);
    idleTimer = null;
    revokeOutputUrls();
    jobId = message.jobId;
    const currentJobId = message.jobId;
    jobController = new AbortController();
    let checking = false;
    heartbeat = setInterval(async () => {
      if (checking || jobId !== currentJobId) return;
      checking = true;
      let deadline;
      try {
        const status = await Promise.race([
          chrome.runtime.sendMessage({ type: "X_SHOT_ALIVE", jobId: currentJobId }),
          new Promise(resolve => { deadline = setTimeout(() => resolve(null), 10000); })
        ]);
        if (jobId !== currentJobId || status?.alive) return;
      } catch {
        if (jobId !== currentJobId) return;
      } finally {
        checking = false;
        clearTimeout(deadline);
      }
      if (jobId !== currentJobId) return;
      dispose();
      window.close();
    }, 5000);
    if (message.type === "X_SHOT_BEGIN") return pngStitcher.begin(message.capture);
    const signal = jobController.signal;
    const outputAction = message.outputAction || "copy";
    const dlSpec = downloadFormatSpec(message.downloadFormat);
    const primarySpec = outputAction === "download" ? dlSpec : { mimeType: "image/png" };
    const extraSpec = outputAction === "both" && dlSpec.mimeType !== "image/png" ? dlSpec : null;
    try {
      const workerCold = !encodeWorker;
      const { blob, downloadBlob, ...result } = await xShotRenderPostSnapshot(
        message.snapshot,
        signal,
        (canvas, sig, opts) => encodePngInWorker(canvas, sig, opts),
        { mimeType: primarySpec.mimeType, quality: primarySpec.quality, extraFormat: extraSpec }
      );
      signal.throwIfAborted();
      if (result.timings && typeof result.timings === "object") {
        result.timings = { ...result.timings, workerCold };
      }
      const urls = createOutputUrls(blob, downloadBlob);
      finishJobLifecycle();
      return { ...result, ...urls };
    } catch (error) {
      if (jobController?.signal === signal) finishJobLifecycle();
      throw error;
    }
  }
  if (!jobId || jobId !== message.jobId) throw new Error("截图任务已结束");
  if (message.type === "X_SHOT_FRAME") return pngStitcher.addFrame(message.dataUrl, message.frame);
  if (message.type === "X_SHOT_FINISH") return finish(Boolean(message.forVideo), Boolean(message.asBlob), message.outputAction, message.downloadFormat);
  if (message.type === "X_SHOT_RECORD_BEGIN") return beginRecording(message);
  if (message.type === "X_SHOT_RECORD_CALIBRATE") return calibrateRecording(message.markers);
  if (message.type === "X_SHOT_RECORD_START") return startRecording(message.videoRect);
  if (message.type === "X_SHOT_RECORD_FINISH") return finishRecording();
  return { ok: false, error: "未知的图片处理请求" };
}

function dispose() {
  clearInterval(heartbeat);
  heartbeat = null;
  clearTimeout(idleTimer);
  idleTimer = null;
  jobId = null;
  jobController?.abort();
  jobController = null;
  resetEncodeWorker(new Error("截图任务已结束"));
  abortRecording();
  pngStitcher.abort();
  if (videoBase) videoBase.width = videoBase.height = 0;
  videoBase = null;
  revokeOutputUrls();
}
window.addEventListener("pagehide", dispose);

async function finish(forVideo, asBlob = false, outputAction = "copy", downloadFormat = "png") {
  const controller = jobController;
  try {
    if (!forVideo) {
      const dlSpec = downloadFormatSpec(downloadFormat);
      const primarySpec = outputAction === "download" ? dlSpec : { mimeType: "image/png" };
      const extraSpec = outputAction === "both" && dlSpec.mimeType !== "image/png" ? dlSpec : null;
      if (asBlob && typeof pngStitcher.finishBlob === "function" && typeof URL?.createObjectURL === "function") {
        const { signal } = controller;
        const { blob, downloadBlob, ...result } = await pngStitcher.finishBlob(
          (canvas, opts) => encodePngInWorker(canvas, signal, opts),
          { mimeType: primarySpec.mimeType, quality: primarySpec.quality, extraFormat: extraSpec }
        );
        signal.throwIfAborted();
        const urls = createOutputUrls(blob, downloadBlob);
        finishJobLifecycle();
        return { ...result, ...urls };
      }
      const res = pngStitcher.finish(primarySpec.mimeType, primarySpec.quality, extraSpec);
      finishJobLifecycle();
      return res;
    }
    const source = pngStitcher.job?.canvas;
    if (!source) throw new Error("没有可录制的截图内容");
    const ratio = Math.min(0.5, VIDEO_LIMITS.width / source.width, VIDEO_LIMITS.height / source.height);
    videoBase = document.createElement("canvas");
    videoBase.width = Math.max(2, Math.floor(source.width * ratio / 2) * 2);
    videoBase.height = Math.max(2, Math.floor(source.height * ratio / 2) * 2);
    videoBase.getContext("2d").drawImage(source, 0, 0, videoBase.width, videoBase.height);
    return { ok: true };
  } catch (error) {
    if (!forVideo && controller === jobController) finishJobLifecycle();
    throw error;
  } finally {
    // finish/finishBlob release their own canvas. Video transfers it here.
    if (forVideo) pngStitcher.abort();
  }
}

async function encodePngInWorker(canvas, signal, { mimeType = "image/png", quality } = {}) {
  signal.throwIfAborted();
  let bitmap;
  let abort;
  let watchdog;
  const id = nextEncodeId++;
  try {
    // Chrome can defer encoding on the offscreen document's main thread until its idle deadline.
    bitmap = await createImageBitmap(canvas);
    signal.throwIfAborted();
    const worker = getEncodeWorker();
    return await new Promise((resolve, reject) => {
      abort = () => {
        pendingEncodes.delete(id);
        resetEncodeWorker(signal.reason);
        reject(signal.reason);
      };
      pendingEncodes.set(id, { id, resolve, reject });
      signal.addEventListener("abort", abort, { once: true });
      watchdog = setTimeout(() => {
        if (worker === encodeWorker && pendingEncodes.has(id)) resetEncodeWorker(new Error("编码超时，切换到页面编码"));
      }, 15000);
      worker.postMessage({ id, bitmap, mimeType, quality }, [bitmap]);
    });
  } catch {
    pendingEncodes.delete(id);
    signal.throwIfAborted();
    return new Promise((resolve) => canvas.toBlob(resolve, mimeType, quality));
  } finally {
    clearTimeout(watchdog);
    if (abort) signal.removeEventListener("abort", abort);
    bitmap?.close();
  }
}

async function beginRecording({ streamId, capture, layout }) {
  if (recording) throw new Error("已有视频录制任务");
  // Let Chrome select an AVC profile/level for the actual output dimensions.
  // isTypeSupported() does not guarantee that the device encoder can start.
  const mimeTypes = ["video/mp4", "video/mp4;codecs=avc1,mp4a.40.2"]
    .filter((type) => MediaRecorder.isTypeSupported(type));
  if (!mimeTypes.length) throw new Error("当前 Chrome 不支持 MP4 录制，请更新浏览器");
  const base = videoBase;
  const signal = jobController.signal;
  if (!base) throw new Error("缺少录制底图");
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { alpha: false });
  const tabStream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId } },
    video: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId } }
  });
  let drawingStream = null;
  const tabVideo = document.createElement("video");
  const releaseSetup = () => {
    drawingStream?.getTracks().forEach((track) => track.stop());
    tabStream.getTracks().forEach((track) => track.stop());
    tabVideo.srcObject = null;
    canvas.width = canvas.height = 0;
  };
  signal.addEventListener("abort", releaseSetup, { once: true });
  try {
    signal.throwIfAborted();
    tabVideo.muted = true;
    tabVideo.srcObject = tabStream;
    await tabVideo.play();
    if (!tabStream.getAudioTracks().length) throw new Error("无法取得标签页音轨，已取消录制");
    const profiles = [
      VIDEO_LIMITS,
      { ...VIDEO_LIMITS, width: 720, height: 1280, videoBitsPerSecond: 4_000_000 },
      { ...VIDEO_LIMITS, width: 480, height: 854, videoBitsPerSecond: 2_000_000 }
    ];
    let recorder = null;
    let composition = null;
    let encoderError = null;
    for (const limits of profiles) {
      composition = createVideoComposition(capture, layout, limits, base.width);
      canvas.width = composition.width;
      canvas.height = composition.height;
      const drawProbeFrame = () => context.drawImage(base, 0, 0, canvas.width, canvas.height);
      drawProbeFrame();
      drawingStream = canvas.captureStream(limits.fps);
      const combined = new MediaStream([...drawingStream.getVideoTracks(), ...tabStream.getAudioTracks()]);
      for (const mimeType of mimeTypes) {
        const options = {
          mimeType,
          videoBitsPerSecond: limits.videoBitsPerSecond,
          audioBitsPerSecond: limits.audioBitsPerSecond
        };
        try {
          // Discard the probe recording; the exported MP4 starts only after calibration.
          await probeMp4Encoding(combined, options, drawProbeFrame, signal);
          recorder = new MediaRecorder(combined, options);
          break;
        } catch (error) {
          signal.throwIfAborted();
          encoderError = error;
        }
      }
      if (recorder) break;
      drawingStream.getTracks().forEach((track) => track.stop());
      drawingStream = null;
    }
    if (!recorder) {
      throw new Error("当前浏览器无法启动 MP4 编码，已尝试降低分辨率和码率。请更新 Chrome 后重试。", { cause: encoderError });
    }
    signal.throwIfAborted();
    const chunks = [];
    const current = { base, canvas, context, tabStream, drawingStream, tabVideo, recorder, chunks, bytes: 0, capture, layout, composition, calibration: null, tooLarge: false, error: null, drawTimer: null, stopPromise: null };
    current.stopPromise = new Promise((resolve) => {
      recorder.addEventListener("stop", () => {
        if (recording === current && !current.finishing && !current.timeLimit && !current.tooLarge && !current.error) {
          failRecording(current, new Error("MP4 录制意外停止，请重试"));
        }
        resolve();
      }, { once: true });
    });
    recorder.ondataavailable = (event) => appendChunk(current, event.data);
    recorder.onerror = (event) => failRecording(current, event.error || new Error("MP4 编码失败，请重试"));
    current.onTrackEnd = () => failRecording(current, new Error("标签页录屏或音轨中断"));
    for (const track of tabStream.getTracks()) {
      track.addEventListener("ended", current.onTrackEnd, { once: true });
    }
    recording = current;
    return { ok: true, width: canvas.width, height: canvas.height, hasAudioTrack: tabStream.getAudioTracks().length > 0 };
  } catch (error) {
    releaseSetup();
    throw error;
  } finally {
    signal.removeEventListener("abort", releaseSetup);
  }
}

function failRecording(current, error) {
  if (current !== recording || current.error) return;
  current.error = error;
  clearInterval(current.drawTimer);
  chrome.runtime.sendMessage({ type: "X_SHOT_RECORD_ERROR", jobId,
    error: `MP4 录制失败：${error.message || error}` }).catch(() => {});
  if (current.recorder.state !== "inactive") current.recorder.stop();
}

function appendChunk(current, chunk) {
  if (current !== recording || current.error || !chunk?.size) return;
  current.bytes += chunk.size;
  if (current.bytes > VIDEO_LIMITS.maxBytes) {
    current.chunks.length = 0;
    failRecording(current, new Error("MP4 编码结果超过 40 MB，请缩短视频后重试"));
    return;
  }
  current.chunks.push(chunk);
  // Reserve room for one more timeslice and the MP4 muxer's final data.
  if (current.bytes >= VIDEO_LIMITS.maxBytes - 2_000_000 && !current.tooLarge && !current.finishing) {
    current.tooLarge = true;
    if (current.recorder.state !== "inactive") current.recorder.stop();
    chrome.runtime.sendMessage({ type: "X_SHOT_RECORD_LIMIT", jobId }).catch(() => {});
  }
}

async function probeMp4Encoding(stream, options, drawFrame, signal) {
  signal?.throwIfAborted();
  const recorder = new MediaRecorder(stream, options);
  await new Promise((resolve, reject) => {
    let bytes = 0;
    let flushTimer;
    const requestFrame = () => {
      try {
        drawFrame();
        stream.getVideoTracks().forEach((track) => track.requestFrame?.());
      } catch (error) { finish(error); }
    };
    const abort = () => finish(signal.reason);
    function finish(error) {
      signal?.removeEventListener("abort", abort);
      clearInterval(frameTimer);
      clearTimeout(sampleTimer);
      clearTimeout(flushTimer);
      recorder.ondataavailable = recorder.onerror = recorder.onstop = null;
      try {
        if (recorder.state !== "inactive") recorder.stop();
      } catch (stopError) { error ||= stopError; }
      if (error || !bytes) reject(error || new Error("MP4 编码测试未产生视频数据"));
      else resolve();
    }
    function requestStop() {
      if (flushTimer !== undefined) return;
      // Some encoders emit all data after stop(). Give that flush its own deadline.
      flushTimer = setTimeout(() => finish(new Error("MP4 编码器未能正常停止")), 5000);
      try { if (recorder.state !== "inactive") recorder.stop(); }
      catch (error) { finish(error); }
    }
    const frameTimer = setInterval(requestFrame, 40);
    const sampleTimer = setTimeout(requestStop, 2500);
    recorder.ondataavailable = (event) => {
      bytes += event.data?.size || 0;
      if (bytes) requestStop();
    };
    recorder.onerror = (event) => finish(event.error || new Error("MP4 编码测试失败"));
    recorder.onstop = () => finish();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      recorder.start(100);
      requestFrame();
    } catch (error) { finish(error); }
  });
}

async function calibrateRecording(markers) {
  if (!recording || recording.drawTimer) throw new Error("录制状态异常");
  recording.calibration = await waitForTabCalibration(recording.tabVideo, markers);
  return { ok: true };
}

async function waitForTabCalibration(tabVideo, markers) {
  if (!markers?.first || !markers?.second) throw new Error("缺少录屏校准点");
  const probe = document.createElement("canvas");
  const probeContext = probe.getContext("2d", { willReadFrequently: true });
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    if (tabVideo.videoWidth > 0 && tabVideo.videoHeight > 0 && tabVideo.readyState >= 2) {
      if (probe.width !== tabVideo.videoWidth) probe.width = tabVideo.videoWidth;
      if (probe.height !== tabVideo.videoHeight) probe.height = tabVideo.videoHeight;
      probeContext.drawImage(tabVideo, 0, 0);
      try {
        return calibrateTabStream(probeContext.getImageData(0, 0, probe.width, probe.height), markers);
      } catch { /* Wait until both calibration markers reach the tab stream. */ }
    }
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error("无法校准录屏位置，请重试");
}

function calibrateTabStream(imageData, markers) {
  const { data, width, height } = imageData;
  const matchesMarker = (offset, first) => {
    const red = data[offset];
    const green = data[offset + 1];
    const blue = data[offset + 2];
    return first ? red > 190 && green < 75 && blue > 190 : red < 75 && green > 190 && blue > 190;
  };
  function locate(kind) {
    const first = kind === "first";
    const fromX = first ? 0 : Math.floor(width * 0.65);
    const toX = first ? Math.ceil(width * 0.35) : width;
    const fromY = first ? 0 : Math.floor(height * 0.65);
    const toY = first ? Math.ceil(height * 0.35) : height;
    const qw = toX - fromX;
    const qh = toY - fromY;
    if (qw <= 0 || qh <= 0) throw new Error("无法校准录屏位置：校准点不可见");
    const visited = new Uint8Array(qw * qh);
    const targetX = first ? 0 : width;
    const targetY = first ? 0 : height;
    let totalMatched = 0;
    let best = null;

    for (let sy = fromY; sy < toY; sy += 1) {
      for (let sx = fromX; sx < toX; sx += 1) {
        const startIdx = (sy - fromY) * qw + (sx - fromX);
        if (visited[startIdx] || !matchesMarker((sy * width + sx) * 4, first)) continue;
        visited[startIdx] = 1;
        const stack = [sx, sy];
        let count = 0;
        let totalX = 0;
        let totalY = 0;
        let minX = sx;
        let minY = sy;
        let maxX = sx;
        let maxY = sy;
        while (stack.length) {
          const y = stack.pop();
          const x = stack.pop();
          count += 1;
          totalX += x + 0.5;
          totalY += y + 0.5;
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;

          const neighbors = [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]];
          for (const [nx, ny] of neighbors) {
            if (nx < fromX || nx >= toX || ny < fromY || ny >= toY) continue;
            const nIdx = (ny - fromY) * qw + (nx - fromX);
            if (visited[nIdx] || !matchesMarker((ny * width + nx) * 4, first)) continue;
            visited[nIdx] = 1;
            stack.push(nx, ny);
          }
        }
        totalMatched += count;
        const boxW = maxX - minX + 1;
        const boxH = maxY - minY + 1;
        const coverage = count / (boxW * boxH);
        const aspect = boxW / boxH;
        if (count >= 16 && coverage >= 0.8 && aspect >= 0.8 && aspect <= 1.2) {
          const cx = totalX / count;
          const cy = totalY / count;
          const dist = Math.hypot(cx - targetX, cy - targetY);
          if (!best || dist < best.dist) {
            best = { x: cx, y: cy, width: boxW, height: boxH, coverage, dist };
          }
        }
      }
    }
    if (totalMatched < 16) throw new Error("无法校准录屏位置：校准点不可见");
    if (!best) throw new Error("无法校准录屏位置：校准点被遮挡或混入页面颜色");
    return best;
  }
  const first = locate("first");
  const second = locate("second");
  const scaleX = (second.x - first.x) / (markers.second.x - markers.first.x);
  const scaleY = (second.y - first.y) / (markers.second.y - markers.first.y);
  if (!Number.isFinite(scaleX) || !Number.isFinite(scaleY) || scaleX <= 0 || scaleY <= 0) {
    throw new Error("无法校准录屏位置：坐标无效");
  }
  if (Math.abs(scaleX - scaleY) > 0.15 * Math.max(scaleX, scaleY)) {
    throw new Error("无法校准录屏位置：校准比例异常");
  }
  for (const marker of [first, second]) {
    const widthRatio = marker.width / (24 * scaleX);
    const heightRatio = marker.height / (24 * scaleY);
    if (widthRatio < 0.8 || widthRatio > 1.2 || heightRatio < 0.8 || heightRatio > 1.2 || marker.coverage < 0.8) {
      throw new Error("无法校准录屏位置：校准点被遮挡或混入页面颜色");
    }
  }
  return { scaleX, scaleY, offsetX: first.x - markers.first.x * scaleX, offsetY: first.y - markers.first.y * scaleY, width, height };
}

function mapVideoRectToStream(rect, calibration) {
  if (!rect || ![rect.left, rect.top, rect.width, rect.height].every(Number.isFinite) || rect.width <= 0 || rect.height <= 0) {
    throw new Error("录屏区域无效，请重新选择帖子");
  }
  const x = Math.round(calibration.offsetX + rect.left * calibration.scaleX);
  const y = Math.round(calibration.offsetY + rect.top * calibration.scaleY);
  const right = Math.round(calibration.offsetX + (rect.left + rect.width) * calibration.scaleX);
  const bottom = Math.round(calibration.offsetY + (rect.top + rect.height) * calibration.scaleY);
  if (x < 0 || y < 0 || right > calibration.width || bottom > calibration.height || right <= x || bottom <= y) {
    throw new Error("录屏区域超出画面，请重新选择帖子");
  }
  return { x, y, width: right - x, height: bottom - y };
}

function startRecording(videoRect) {
  const current = recording;
  if (!current || current.recorder.state !== "inactive" || current.drawTimer) throw new Error("录制状态异常");
  if (!current.calibration) throw new Error("录屏尚未校准");
  current.layout.videoRect = videoRect;
  current.liveCrop = mapVideoRectToStream(videoRect, current.calibration);
  drawRecordingFrame();
  current.drawTimer = setInterval(() => {
    try { drawRecordingFrame(); } catch (error) { failRecording(current, error); }
  }, 1000 / VIDEO_LIMITS.fps);
  current.recorder.start(1000);
  // Bound the encoder itself even when playback acknowledgement is delayed.
  current.durationTimer = setTimeout(() => {
    if (recording !== current || current.recorder.state === "inactive") return;
    current.timeLimit = true;
    current.recorder.stop();
    chrome.runtime.sendMessage({ type: "X_SHOT_RECORD_LIMIT", jobId }).catch(() => {});
  }, 30000);
  return { ok: true };
}

function createVideoComposition(capture, layout, limits, sourceWidth = capture.width) {
  const maxEvenHeight = Math.max(2, Math.floor(limits.height / 2) * 2);
  if (layout.preservePostLayout) {
    const scale = Math.min(sourceWidth / capture.width, limits.width / capture.width, limits.height / capture.height);
    const width = Math.max(2, Math.floor(capture.width * scale / 2) * 2);
    const height = Math.min(maxEvenHeight, Math.max(2, Math.floor(capture.height * width / capture.width / 2) * 2));
    const actualScaleX = width / capture.width;
    const actualScaleY = height / capture.height;
    const source = layout.documentVideoRect;
    const x = Math.min(width - 1, Math.max(0, Math.round(source.left * actualScaleX)));
    const y = Math.min(height - 1, Math.max(0, Math.round(source.top * actualScaleY)));
    return {
      preservePostLayout: true,
      width,
      height,
      video: {
        x, y,
        width: Math.max(1, Math.min(width - x, Math.round(source.width * actualScaleX))),
        height: Math.max(1, Math.min(height - y, Math.round(source.height * actualScaleY)))
      }
    };
  }
  const mediaTop = Math.max(0, Math.min(capture.height, layout.mediaTop ?? layout.documentVideoRect.top));
  const footerTop = Math.max(mediaTop, Math.min(capture.height, layout.footerTop ?? capture.height));
  const contentLeft = Math.max(0, Math.min(capture.width, layout.contentArea?.left ?? 0));
  const contentWidth = Math.max(1, Math.min(capture.width - contentLeft, layout.contentArea?.width ?? capture.width));
  const videoHeight = contentWidth * layout.videoRect.height / layout.videoRect.width;
  const rowHeight = contentWidth * 0.22;
  const rowCount = Math.ceil(layout.photoRects.length / 2);
  const photoHeight = rowCount ? rowCount * rowHeight + (rowCount - 1) * 4 : 0;
  const totalHeight = mediaTop + videoHeight + photoHeight + capture.height - footerTop;
  const scale = Math.min(sourceWidth / capture.width, limits.width / capture.width, limits.height / totalHeight);
  const width = Math.max(2, Math.floor(capture.width * scale / 2) * 2);
  const actualScale = width / capture.width;
  const rawHeight = Math.max(2, Math.floor(totalHeight * actualScale / 2) * 2);
  const height = Math.min(maxEvenHeight, rawHeight);
  const actualScaleY = rawHeight > maxEvenHeight ? height / totalHeight : actualScale;
  const topHeight = Math.round(mediaTop * actualScaleY);
  const videoBottom = Math.round((mediaTop + videoHeight) * actualScaleY);
  const videoX = Math.round(contentLeft * actualScale);
  const videoWidth = Math.min(width - videoX, Math.round(contentWidth * actualScale));
  const video = { x: videoX, y: topHeight, width: videoWidth, height: Math.max(1, Math.min(height - topHeight, videoBottom - topHeight)) };
  const gap = Math.max(1, Math.round(4 * actualScaleY));
  const thumbHeight = Math.round(rowHeight * actualScaleY);
  const thumbWidth = Math.floor((videoWidth - gap) / 2);
  const thumbnails = layout.photoRects.map((source, index) => ({
    source,
    x: index % 2 ? videoX + videoWidth - thumbWidth : videoX,
    y: videoBottom + Math.floor(index / 2) * (thumbHeight + gap),
    width: thumbWidth,
    height: thumbHeight
  }));
  const footerY = Math.min(height, rowCount ? thumbnails.at(-1).y + thumbHeight : videoBottom);
  return {
    width,
    height,
    top: { y: 0, height: topHeight, sourceHeight: mediaTop },
    video,
    thumbnails,
    footer: { y: footerY, height: Math.max(0, height - footerY), sourceTop: footerTop, sourceHeight: capture.height - footerTop }
  };
}

function drawRecordingFrame() {
  const current = recording;
  if (!current) return;
  if (current.calibration && current.tabVideo.readyState >= 2 &&
      (current.tabVideo.videoWidth !== current.calibration.width || current.tabVideo.videoHeight !== current.calibration.height)) {
    throw new Error("录屏尺寸在录制中发生变化，请重试");
  }
  const { base, context, capture, layout, composition } = current;
  context.fillStyle = layout.backgroundColor || "#000";
  context.fillRect(0, 0, composition.width, composition.height);
  if (composition.preservePostLayout) {
    context.drawImage(base, 0, 0, base.width, base.height,
      0, 0, composition.width, composition.height);
  } else if (composition.top.height > 0) {
    context.drawImage(base, 0, 0, base.width, composition.top.sourceHeight / capture.height * base.height,
      0, 0, composition.width, composition.top.height);
  }
  const destination = composition.video;
  if (current.tabVideo.readyState >= 2) {
    const source = current.liveCrop;
    context.drawImage(current.tabVideo, source.x, source.y, source.width, source.height,
      destination.x, destination.y, destination.width, destination.height);
  } else {
    const source = layout.documentVideoRect;
    context.drawImage(base, source.left / capture.width * base.width, source.top / capture.height * base.height,
      source.width / capture.width * base.width, source.height / capture.height * base.height,
      destination.x, destination.y, destination.width, destination.height);
  }
  if (composition.preservePostLayout) return;
  for (const thumb of composition.thumbnails) {
    const photo = thumb.source;
    const sx = photo.left / capture.width * base.width;
    const sy = photo.top / capture.height * base.height;
    const sw = photo.width / capture.width * base.width;
    const sh = photo.height / capture.height * base.height;
    const fitted = Math.min(thumb.width / sw, thumb.height / sh);
    context.fillStyle = "#000";
    context.fillRect(thumb.x, thumb.y, thumb.width, thumb.height);
    context.drawImage(base, sx, sy, sw, sh,
      thumb.x + (thumb.width - sw * fitted) / 2, thumb.y + (thumb.height - sh * fitted) / 2,
      sw * fitted, sh * fitted);
  }
  if (composition.footer.height > 0 && composition.footer.sourceHeight > 0) {
    context.drawImage(base, 0, composition.footer.sourceTop / capture.height * base.height,
      base.width, composition.footer.sourceHeight / capture.height * base.height,
      0, composition.footer.y, composition.width, composition.footer.height);
  }
}

async function finishRecording() {
  const current = recording;
  if (!current) throw new Error("视频录制任务不存在");
  if (!current.drawTimer) throw new Error("视频录制尚未开始");
  try {
    current.finishing = true;
    if (current.recorder.state !== "inactive") current.recorder.stop();
    let stopTimer;
    try {
      await Promise.race([current.stopPromise, new Promise((_, reject) => {
        stopTimer = setTimeout(() => reject(new Error("MP4 编码器未能正常停止")), 8000);
      })]);
    } finally {
      clearTimeout(stopTimer);
    }
    if (current.error) throw current.error;
    const blob = new Blob(current.chunks, { type: "video/mp4" });
    abortRecording();
    if (!blob.size) throw new Error("录制结果为空");
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("无法读取录制结果"));
      reader.readAsDataURL(blob);
    });
    return { ok: true, dataUrl, bytes: blob.size, truncated: current.tooLarge };
  } finally {
    if (recording === current) abortRecording();
  }
}

function abortRecording() {
  if (!recording) return;
  const current = recording;
  recording = null;
  clearTimeout(current.durationTimer);
  clearInterval(current.drawTimer);
  current.recorder.ondataavailable = current.recorder.onerror = null;
  try {
    if (current.recorder.state !== "inactive") current.recorder.stop();
  } catch { /* The recorder may already have been disconnected. */ }
  finally {
    current.drawingStream.getTracks().forEach((track) => track.stop());
    for (const track of current.tabStream.getTracks()) {
      if (current.onTrackEnd) track.removeEventListener?.("ended", current.onTrackEnd);
      track.stop();
    }
    current.tabVideo.srcObject = null;
    current.chunks.length = 0;
    current.canvas.width = current.canvas.height = 0;
    current.base.width = current.base.height = 0;
    videoBase = null;
  }
}
