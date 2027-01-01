const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");
const os = require("node:os");

const root = path.resolve(__dirname, "..");
const source = (file) => fs.readFileSync(path.join(root, file), "utf8");
function context(extra = {}) {
  const messages = [];
  const ctx = vm.createContext({ messages, AbortController, setTimeout, clearTimeout, setInterval, clearInterval,
    window: { addEventListener() {} }, chrome: { runtime: { onMessage: { addListener() {} },
      sendMessage: async (m) => messages.push(m) } }, ...extra });
  for (const file of ["png-stitch.js", "offscreen.js"]) vm.runInContext(source(file), ctx);
  return ctx;
}

test("late image decode cannot allocate into a replacement stitch job", async () => {
  const ctx = context();
  await vm.runInContext(`(async () => {
    const s = new XShotPngStitcher();
    let decoded;
    s.loadImage = () => new Promise(r => { decoded = r; });
    s.begin({});
    const adding = s.addFrame("old", {});
    s.abort(); s.abort(); s.begin({});
    decoded({});
    await adding;
  })()`, ctx).then(() => assert.fail("accepted stale frame"), (e) => assert.match(e.message, /取消/));
});

test("a late encoder cannot finish or discard a replacement stitch job", async () => {
  const ctx = context();
  const stitcher = new ctx.XShotPngStitcher();
  stitcher.begin({ width: 10, height: 10 });
  const original = stitcher.job.canvas = { width: 10, height: 10 };
  let complete;
  const pending = stitcher.finishBlob(() => new Promise(resolve => { complete = resolve; }));
  stitcher.begin({ width: 20, height: 20 });
  const next = stitcher.job;
  complete(new Blob(["old"], { type: "image/png" }));
  await assert.rejects(pending, /取消/);
  assert.equal(original.width, 0);
  assert.equal(stitcher.job, next);
});

test("a late offscreen release only revokes the output owned by its job", async () => {
  const revoked = [];
  let sequence = 0;
  const ctx = context({
    URL: { createObjectURL: () => "blob:" + ++sequence, revokeObjectURL: url => revoked.push(url) },
    xShotRenderPostSnapshot: async () => ({ ok: true, blob: {}, downloadBlob: {} })
  });
  try {
    for (const jobId of ["first", "second"]) {
      await ctx.handleMessage({ type: "X_SHOT_RENDER_POSTS", jobId, snapshot: {} });
    }
    await ctx.handleMessage({ type: "X_SHOT_RELEASE", jobId: "first" });
    assert.deepEqual(revoked, ["blob:1", "blob:2"]);
    await ctx.handleMessage({ type: "X_SHOT_RELEASE", jobId: "second" });
    assert.deepEqual(revoked, ["blob:1", "blob:2", "blob:3", "blob:4"]);
  } finally { ctx.dispose(); }
});

test("a disposed render cannot clear the next offscreen job on its way out", async () => {
  let complete;
  const ctx = context({ xShotRenderPostSnapshot: () => new Promise(resolve => { complete = resolve; }) });
  try {
    const stale = ctx.handleMessage({ type: "X_SHOT_RENDER_POSTS", jobId: "old", snapshot: {} });
    ctx.dispose();
    await ctx.handleMessage({ type: "X_SHOT_BEGIN", jobId: "next", capture: {} });
    complete({ ok: true, blob: {} });
    await assert.rejects(stale, { name: "AbortError" });
    assert.equal(vm.runInContext("jobId", ctx), "next");
  } finally { ctx.dispose(); }
});

test("repeated crops decode once and never reuse another viewport or job", async () => {
  const draws = [];
  const ctx = context({ document: { createElement: () => ({
    getContext: () => ({ fillRect() {}, drawImage: (image, x, y) => draws.push([image.id, x, y]) })
  }) } });
  const stitch = new ctx.XShotPngStitcher();
  let decodes = 0;
  stitch.loadImage = async () => ({ id: ++decodes, naturalWidth: 120, naturalHeight: 400 });
  const regions = [10, 100, 430].map((top, i) => ({ left: i, top, width: 80, height: 50 }));
  const capture = { width: 80, height: 150, regions };
  const crop = (i, scrollY) => ({ regionIndex: i, scrollY, viewportWidth: 120, viewportHeight: 400,
    contentBottom: regions[i].top + 50, outputTop: i * 50 });
  stitch.begin(capture);
  await stitch.addFrame("first", crop(0, 0));
  await stitch.addFrame(null, crop(1, 0));
  await assert.rejects(stitch.addFrame(null, crop(2, 400)), /视口/);
  await stitch.addFrame("second", crop(2, 400));
  assert.deepEqual(draws, [[1, 0, 10], [1, 1, 100], [2, 2, 30]]);
  stitch.begin(capture);
  await assert.rejects(stitch.addFrame(null, crop(2, 400)), /视口/);
});

test("size threshold requests one stop; oversized final flush cannot produce a download", () => {
  const ctx = context();
  const threshold = 38_000_000;
  const limit = 40_000_000;
  const nearLimit = (size) => size >= threshold && size <= limit;
  for (const total of [0, 1, threshold - 1, threshold, threshold + 1, limit - 1, limit, limit + 1]) {
    for (const prefix of new Set([0, Math.floor(total / 2), Math.min(threshold, total), total])) {
      for (const finishing of [false, true]) {
        Object.assign(ctx, { chunkSizes: [prefix, 0, total - prefix], finishing });
        ctx.messages.length = 0;
        const result = vm.runInContext(`recording = { chunks: [], bytes: 0, finishing, recorder: {
          state: "recording", stops: 0, stop() { this.stops++; this.state = "inactive"; }
        } };
        for (const size of chunkSizes) appendChunk(recording, { size });
        ({
          accepted: recording.chunks.reduce((sum, chunk) => sum + chunk.size, 0),
          stopped: recording.recorder.stops,
          failed: Boolean(recording.error)
        });`, ctx);
        const oversized = total > limit;
        const shouldWarn = !finishing && (nearLimit(prefix) || nearLimit(total));
        const expected = [];
        if (shouldWarn) expected.push("X_SHOT_RECORD_LIMIT");
        if (oversized) expected.push("X_SHOT_RECORD_ERROR");
        assert.deepEqual(ctx.messages.map((message) => message.type), expected);
        assert.equal(result.failed, oversized);
        assert.equal(result.accepted, oversized ? 0 : total);
        assert.equal(result.stopped, Number(shouldWarn || oversized));
      }
    }
  }
});

test("encoder probe accepts delayed flush and rejects empty or failed encoders", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  for (const mode of ["slow flush", "no data", "error", "hung"]) {
    const ctx = context({ MediaRecorder: class {
      state = "inactive";
      start() { this.state = "recording"; if (mode === "error") throw Error("encoder"); }
      stop() {
        this.state = "inactive";
        if (mode === "hung") return;
        setTimeout(() => { this.ondataavailable?.({ data: { size: mode === "no data" ? 0 : 9 } }); this.onstop?.(); }, 1300);
      }
    } });
    const result = vm.runInContext('probeMp4Encoding({ getVideoTracks: () => [] }, {}, () => {})', ctx);
    t.mock.timers.tick(2500);
    t.mock.timers.tick(1300);
    if (mode === "slow flush") await result;
    else {
      t.mock.timers.tick(5000);
      await assert.rejects(result, /encoder|未产生|停止/);
    }
  }
});

test("real profile selection falls back after failed probes and stops all tracks", async () => {
  const stopped = [];
  const optionsSeen = [];
  const track = (name) => ({ stop: () => stopped.push(name), addEventListener() {} });
  const audio = track("audio");
  const tab = track("tab");
  let profile = 0;
  const ctx = context({
    document: { createElement: (type) => type === "video" ? { play: async () => {} } : {
      getContext: () => ({ drawImage() {} }), captureStream: () => {
        const video = track(++profile);
        return { getVideoTracks: () => [video], getTracks: () => [video] };
      }
    } },
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [audio, tab], getAudioTracks: () => [audio] }) } },
    MediaStream: class { constructor(tracks) { this.tracks = tracks; } getVideoTracks() { return this.tracks.slice(0, 1); } },
    MediaRecorder: class {
      static isTypeSupported() { return true; }
      constructor(stream, opts) { this.opts = opts; this.state = "inactive"; optionsSeen.push(opts.videoBitsPerSecond); }
      addEventListener() {}
      start() {
        if (this.opts.videoBitsPerSecond > 4e6) throw Error("encoder");
        this.state = "recording";
        queueMicrotask(() => this.ondataavailable({ data: { size: 1 } }));
      }
      stop() { this.state = "inactive"; queueMicrotask(() => this.onstop?.()); }
    }
  });
  await vm.runInContext(`jobId = "j"; jobController = new AbortController(); videoBase = { width: 100, height: 100 };
    beginRecording({ capture: { width: 100, height: 100 }, layout: { preservePostLayout: true,
      documentVideoRect: { left: 0, top: 0, width: 80, height: 80 } } })`, ctx);
  vm.runInContext("abortRecording(); abortRecording()", ctx);
  assert.deepEqual(optionsSeen, [8e6, 8e6, 4e6, 4e6]);
  assert.deepEqual(stopped, [1, 2, "audio", "tab"]);
});

test("Firefox package is self-contained, includes worker & shared DOM scripts, and both manifests reference shipped files", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "x-shot-build-"));
  try {
    execFileSync(process.execPath, [path.join(root, "build-firefox.js"), dir]);
    const chrome = JSON.parse(source("manifest.json"));
    const firefox = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    const {
      background, permissions, optional_permissions, description,
      browser_specific_settings, host_permissions, ...common
    } = firefox;
    assert.deepEqual(common, Object.fromEntries(Object.keys(common).map((key) => [key, chrome[key]])));
    assert.deepEqual(chrome.optional_permissions, ["downloads", "tabCapture"]);
    const release = JSON.parse(source("package.json")).version;
    const rc = release === "1.0.0-rc.1";
    assert.equal(chrome.version, rc ? "0.9.8" : release);
    assert.equal(chrome.version_name, rc ? release : undefined);
    assert.equal(firefox.version, chrome.version);
    assert.ok(!("version_name" in firefox));
    assert.match(chrome.version, /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){0,3}$/);
    assert.ok(chrome.version.split(".").every(n => Number(n) <= 65535));
    assert.ok(chrome.version.split(".").some(Number));
    assert.equal(chrome.minimum_chrome_version, "116");
    assert.ok(!("content_scripts" in chrome));
    assert.ok(!("content_scripts" in firefox));
    assert.deepEqual(optional_permissions, ["downloads"]);
    assert.deepEqual(
      Object.keys(firefox).sort(),
      [...Object.keys(chrome).filter((key) => key !== "minimum_chrome_version" && key !== "version_name"), "browser_specific_settings"].sort()
    );
    assert.deepEqual(background.scripts, ["capture-controller.js", "png-stitch.js", "post-render.js", "firefox-background.js"]);
    assert.deepEqual(permissions, ["activeTab", "clipboardWrite", "scripting", "storage"]);
    assert.deepEqual(host_permissions, ["https://x.com/*", "https://twitter.com/*", "https://*.twimg.com/*"]);
    assert.match(description, /PNG/);
    assert.equal(browser_specific_settings.gecko.id, "x-post-screenshot@vivowalker.github.io");
    assert.equal(browser_specific_settings.gecko.strict_min_version, "126.0");
    assert.deepEqual(browser_specific_settings.gecko.data_collection_permissions.required, ["none"]);
    const iconSizes = ["16", "32", "48", "128"];
    const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.deepEqual(Object.keys(chrome.icons).sort((a, b) => Number(a) - Number(b)), iconSizes);
    assert.deepEqual(chrome.action.default_icon, chrome.icons);
    assert.equal(chrome.action.default_popup, "options.html");
    assert.equal(firefox.action.default_popup, "options.html");
    const dynamicContentFiles = ["dom-shared.js", "post-snapshot.js", "content.js", "content.css", "png-encode-worker.js"];
    for (const [where, config] of [[dir, firefox], [root, chrome]]) {
      const files = [
        ...(config.background.scripts || [config.background.service_worker]),
        config.options_ui.page,
        config.action.default_popup,
        ...dynamicContentFiles
      ];
      for (const file of files) assert.equal(fs.readFileSync(path.join(where, file), "utf8"), source(file));
      for (const iconMap of [config.icons, config.action.default_icon]) {
        assert.deepEqual(iconMap, chrome.icons);
        for (const [size, iconFile] of Object.entries(iconMap)) {
          const buf = fs.readFileSync(path.join(where, iconFile));
          assert.equal(Buffer.compare(buf, fs.readFileSync(path.join(root, iconFile))), 0);
          assert.equal(Buffer.compare(buf.subarray(0, 8), pngSignature), 0);
          assert.equal(buf.readUInt32BE(16), Number(size));
          assert.equal(buf.readUInt32BE(20), Number(size));
        }
      }
      assert.equal(config.manifest_version, 3);
    }
    assert.deepEqual(fs.readdirSync(dir).sort(), [
      "capture-controller.js", "content.css", "content.js", "dom-shared.js", "firefox-background.js",
      "icons", "manifest.json", "options.css", "options.html", "options.js",
      "png-encode-worker.js", "png-stitch.js", "post-render.js", "post-snapshot.js"
    ]);
    assert.deepEqual(fs.readdirSync(path.join(dir, "icons")).sort(), ["icon-128.png", "icon-16.png", "icon-32.png", "icon-48.png"]);
    assert.ok(!/chrome\.(offscreen|tabCapture|downloads)/.test(source("firefox-background.js") + source("capture-controller.js")));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("recorder duration deadline stops at 30 seconds even without page acknowledgement", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const ctx = context();
  vm.runInContext(`recording = {
    layout: {}, calibration: { scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0, width: 40, height: 40 },
    composition: { preservePostLayout: true, width: 40, height: 40, video: {x:0, y:0, width:40, height:40} },
    context: {fillRect() {}, drawImage() {}}, base: {width:40,height:40},
    tabVideo: { readyState: 4, videoWidth: 40, videoHeight: 40 },
    recorder: { state: 'inactive', start() { this.state='recording' }, stop() { this.state='inactive' } }
  };
  startRecording({left:0,top:0,width:40,height:40});`, ctx);
  t.mock.timers.tick(29999);
  assert.equal(vm.runInContext("recording.recorder.state", ctx), "recording");
  t.mock.timers.tick(1);
  assert.equal(vm.runInContext("recording.timeLimit", ctx), true);
  assert.equal(ctx.messages.at(-1).type, "X_SHOT_RECORD_LIMIT");
});

test("changed calibrated stream dimensions signal an immediate error", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const ctx = context();
  vm.runInContext(`recording = {
    layout: {}, calibration: { scaleX:1,scaleY:1,offsetX:0,offsetY:0,width:40,height:40 },
    composition: { preservePostLayout:true,width:40,height:40,video:{x:0,y:0,width:40,height:40} },
    context: {fillRect() {},drawImage() {}}, base:{width:40,height:40},
    tabVideo: {readyState:4,videoWidth:40,videoHeight:40},
    recorder: {state:'inactive',start(){this.state='recording'},stop(){this.state='inactive'}}
  };
  startRecording({left:0,top:0,width:40,height:40});
  recording.tabVideo.videoHeight=60`, ctx);
  t.mock.timers.tick(100);
  assert.equal(ctx.messages.at(-1).type, "X_SHOT_RECORD_ERROR");
  assert.match(ctx.messages.at(-1).error, /尺寸/);
});

test("PNG encoder failure frees the canvas even before the caller retries", () => {
  const ctx = context();
  vm.runInContext(`pngStitcher.begin({});
    globalThis.canvas = { width: 300, height: 200, toDataURL: () => "data:," };
    pngStitcher.job.canvas = canvas;`, ctx);
  assert.throws(() => vm.runInContext("pngStitcher.finish()", ctx), /PNG/);
  assert.equal(ctx.canvas.width, 0);
  assert.equal(vm.runInContext("pngStitcher.job", ctx), null);
});

test("extreme narrow tall card composition stays within encoder height limits", () => {
  const ctx = context();
  const comp = vm.runInContext(`createVideoComposition(
    { width: 400, height: 520000 },
    { preservePostLayout: true, documentVideoRect: { left: 10, top: 1000, width: 380, height: 400 } },
    { width: 1440, height: 2560 },
    2
  )`, ctx);
  assert.equal(comp.width, 2);
  assert.ok(comp.height <= 2560, `height ${comp.height} exceeded limit`);
  assert.ok(comp.video.y + comp.video.height <= comp.height);
});

test("calibrateTabStream ignores stray same-color artwork in quadrant and locks corner marker", () => {
  const ctx = context();
  const width = 200;
  const height = 200;
  const data = new Uint8ClampedArray(width * height * 4);
  const paint = (x0, y0, size, r, g, b) => {
    for (let y = y0; y < y0 + size; y++) {
      for (let x = x0; x < x0 + size; x++) {
        const i = (y * width + x) * 4;
        data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
      }
    }
  };
  paint(8, 8, 24, 255, 0, 255);
  paint(40, 40, 24, 255, 0, 255);
  paint(168, 168, 24, 0, 255, 255);
  ctx.testImageData = { data, width, height };
  const cal = vm.runInContext(
    "calibrateTabStream(testImageData, { first: { x: 20, y: 20 }, second: { x: 180, y: 180 } })",
    ctx
  );
  assert.equal(cal.scaleX, 1);
  assert.equal(cal.scaleY, 1);
  assert.equal(Math.round(cal.offsetX), 0);
  assert.equal(Math.round(cal.offsetY), 0);
});

test("XShotPngStitcher.finishBlob returns PNG blob and frees canvas on success and error", async () => {
  const ctx = context({ Blob });
  vm.runInContext(`pngStitcher.begin({ width: 100, height: 80 });
    globalThis.canvas = { width: 100, height: 80, toBlob: (cb) => cb(new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" })) };
    pngStitcher.job.sourceScale = 1;
    pngStitcher.job.outputScale = 1;
    pngStitcher.job.canvas = canvas;`, ctx);
  const res = await vm.runInContext("pngStitcher.finishBlob()", ctx);
  assert.equal(res.ok, true);
  assert.equal(res.blob.size, 3);
  assert.equal(ctx.canvas.width, 0);
  assert.equal(vm.runInContext("pngStitcher.job", ctx), null);

  vm.runInContext(`pngStitcher.begin({ width: 100, height: 80 });
    globalThis.badCanvas = { width: 100, height: 80, toBlob: (cb) => cb(null) };
    pngStitcher.job.canvas = badCanvas;`, ctx);
  await assert.rejects(() => vm.runInContext("pngStitcher.finishBlob()", ctx), /PNG/);
  assert.equal(ctx.badCanvas.width, 0);
});

test("a canvas PNG fallback is not saved with a WebP or JPEG extension", async () => {
  const ctx = context();
  const stitcher = new ctx.XShotPngStitcher();
  for (const extra of [false, true]) {
    for (const asBlob of [false, true]) {
      stitcher.begin({ width: 40, height: 40 });
      const canvas = stitcher.job.canvas = {
        width: 40, height: 40,
        toDataURL: () => "data:image/png;base64,abcd",
        toBlob: cb => cb(new Blob(["png"], { type: "image/png" }))
      };
      const mimeType = extra ? "image/png" : "image/jpeg";
      const extraFormat = extra ? { mimeType: "image/webp" } : null;
      if (asBlob) {
        await assert.rejects(stitcher.finishBlob(null, { mimeType, extraFormat }), /格式/);
      } else {
        assert.throws(() => stitcher.finish(mimeType, undefined, extraFormat), /格式/);
      }
      assert.equal(stitcher.job, null);
      assert.equal(canvas.width, 0);
    }
  }
});

test("XShotPngStitcher cardPadding wraps canvas in padded rounded frame", () => {
  const fills = [];
  const framedCtx = vm.createContext({
    document: {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({
          fillStyle: "",
          fillRect(x, y, w, h) { fills.push({ fill: this.fillStyle, x, y, w, h }); },
          beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, closePath() {},
          save() {}, clip() {}, drawImage() {}, restore() {}, stroke() {}
        }),
        toDataURL: () => "data:image/png;base64,FRAMED"
      })
    }
  });
  vm.runInContext(source("png-stitch.js"), framedCtx);
  vm.runInContext(`const s = new XShotPngStitcher();
    s.begin({ width: 100, height: 80, cardPadding: true, theme: "dark" });
    s.job.sourceScale = 1;
    s.job.outputScale = 1;
    s.job.canvas = { width: 100, height: 80 };
    globalThis.out = s.finish();`, framedCtx);
  assert.equal(framedCtx.out.width, 140);
  assert.equal(framedCtx.out.height, 120);
  assert.equal(fills[0].fill, "#0d1115");
});

test("offscreen reuses persistent PNG worker across captures and supports extra WebP/JPEG download format", async () => {
  let workerCreations = 0;
  let workerTerminations = 0;
  const postedTypes = [];
  class FakeWorker {
    constructor() { workerCreations += 1; }
    postMessage({ id, mimeType, bitmap }) {
      postedTypes.push(mimeType);
      bitmap.close?.();
      queueMicrotask(() => this.onmessage?.({ data: { id, blob: new Blob([new Uint8Array([1, 2])], { type: mimeType }) } }));
    }
    terminate() { workerTerminations += 1; }
  }
  const ctx = context({
    Blob,
    Worker: FakeWorker,
    createImageBitmap: async () => ({ width: 10, height: 10, close() {} })
  });
  const canvas = { width: 10, height: 10, toBlob: () => { throw new Error("should use worker"); } };
  const sig = new AbortController().signal;
  const pngBlob = await ctx.encodePngInWorker(canvas, sig, { mimeType: "image/png" });
  const webpBlob = await ctx.encodePngInWorker(canvas, sig, { mimeType: "image/webp", quality: 0.92 });
  assert.equal(pngBlob.type, "image/png");
  assert.equal(webpBlob.type, "image/webp");
  assert.equal(workerCreations, 1);
  assert.equal(workerTerminations, 0);
  assert.deepEqual(postedTypes, ["image/png", "image/webp"]);
  ctx.dispose();
  assert.equal(workerTerminations, 1);
});

test("pack script creates clean Chrome ZIP/CRX3 and Firefox ZIP archives with verifiable RSA-SHA256 signature", () => {
  const crypto = require("node:crypto");
  const { packAll } = require(path.join(root, "scripts", "pack.js"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "x-shot-pack-"));
  try {
    const res = packAll(dir, { writeFiles: true });
    const release = JSON.parse(source("package.json")).version;
    assert.equal(path.basename(res.chromeZip), 'x-post-screenshot-chrome-v' + release + '.zip');
    assert.equal(path.basename(res.chromeCrx), 'x-post-screenshot-chrome-v' + release + '.crx');
    assert.equal(path.basename(res.firefoxZip), 'x-post-screenshot-firefox-v' + release + '.zip');
    assert.ok(fs.existsSync(res.chromeZip));
    assert.ok(fs.existsSync(res.chromeCrx));
    assert.ok(fs.existsSync(res.firefoxZip));
    assert.equal(res.chromeZipBuf.readUInt32LE(0), 0x04034b50);
    assert.equal(res.firefoxZipBuf.readUInt32LE(0), 0x04034b50);

    // Verify CRX3 container structure & cryptographic signature
    assert.equal(res.chromeCrxBuf.subarray(0, 4).toString("ascii"), "Cr24");
    assert.equal(res.chromeCrxBuf.readUInt32LE(4), 3);
    const headerLen = res.chromeCrxBuf.readUInt32LE(8);
    const header = res.chromeCrxBuf.subarray(12, 12 + headerLen);
    const payload = res.chromeCrxBuf.subarray(12 + headerLen);
    assert.equal(Buffer.compare(payload, res.chromeZipBuf), 0);
    assert.match(res.extensionId, /^[a-p]{32}$/);

    // Parse protobuf fields inside CrxFileHeader and verify RSA signature
    const readVarint = (buf, pos) => {
      let val = 0; let shift = 0;
      while (true) {
        const b = buf[pos++];
        val |= (b & 0x7f) << shift;
        if ((b & 0x80) === 0) return [val >>> 0, pos];
        shift += 7;
      }
    };
    let pos = 0; let proofBuf; let signedHeaderData;
    while (pos < header.length) {
      const [tag, p1] = readVarint(header, pos);
      const [len, p2] = readVarint(header, p1);
      const val = header.subarray(p2, p2 + len);
      pos = p2 + len;
      if ((tag >>> 3) === 2) proofBuf = val;
      if ((tag >>> 3) === 10000) signedHeaderData = val;
    }
    let pPos = 0; let pubKeyDer; let sig;
    while (pPos < proofBuf.length) {
      const [tag, p1] = readVarint(proofBuf, pPos);
      const [len, p2] = readVarint(proofBuf, p1);
      const val = proofBuf.subarray(p2, p2 + len);
      pPos = p2 + len;
      if ((tag >>> 3) === 1) pubKeyDer = val;
      if ((tag >>> 3) === 2) sig = val;
    }
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32LE(signedHeaderData.length, 0);
    const signedInput = Buffer.concat([Buffer.from("CRX3 SignedData\0", "ascii"), lenBuf, signedHeaderData, payload]);
    const pubKey = crypto.createPublicKey({ key: pubKeyDer, format: "der", type: "spki" });
    assert.equal(crypto.verify("sha256", signedInput, pubKey, sig), true);

    // Re-running packAll reuses the generated PEM key to preserve extensionId
    const res2 = packAll(dir, { writeFiles: true });
    assert.equal(res2.extensionId, res.extensionId);

    const chromeNames = res.chromeEntries.map((e) => e.name);
    const firefoxNames = res.firefoxEntries.map((e) => e.name);
    assert.ok(chromeNames.includes("dom-shared.js"));
    assert.ok(chromeNames.includes("png-encode-worker.js"));
    assert.ok(firefoxNames.includes("dom-shared.js"));
    assert.ok(firefoxNames.includes("png-encode-worker.js"));
    for (const names of [chromeNames, firefoxNames]) {
      assert.ok(!names.some((n) => n.startsWith("tests/") || n.startsWith("scripts/") || n.endsWith(".svg")));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

for (const firefox of [false, true]) {
  test(`${firefox ? "Firefox" : "Chrome"} recovers from a silent encoder and reuses its replacement`, async () => {
    let created = 0, closed = 0, bitmaps = 0;
    const timers = new Map();
    class Encoder {
      constructor() { this.id = ++created; }
      terminate() { closed++; }
      postMessage({ id }) {
        if (this.id > 1) queueMicrotask(() => this.onmessage({ data: { id, blob: "worker" } }));
      }
    }
    const ctx = context({
      Worker: Encoder, installCaptureController() {},
      createImageBitmap: async () => ({ close() { bitmaps++; } }),
      setTimeout(fn, ms) { timers.set(ms, fn); return ms; },
      clearTimeout(ms) { timers.delete(ms); }
    });
    if (firefox) vm.runInContext(source("firefox-background.js"), ctx);
    const encode = firefox ? ctx.encodeImageInFirefoxWorker : ctx.encodePngInWorker;
    const run = () => encode({ toBlob: cb => cb("fallback") }, new AbortController().signal);
    const first = run();
    await new Promise(setImmediate);
    timers.get(15000)();
    assert.equal(await first, "fallback");
    for (let i = 0; i < 40; i++) assert.equal(await run(), "worker");
    assert.equal(created, 2);
    assert.equal(bitmaps, 41);
    if (firefox) timers.get(60000)();
    else ctx.dispose();
    assert.equal(closed, 2);
    assert.equal(timers.size, 0);
  });
}
