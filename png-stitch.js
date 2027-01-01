class XShotPngStitcher {
  constructor() {
    this.job = null;
  }

  begin(capture) {
    this.abort();
    this.job = {
      capture,
      canvas: null,
      viewport: null,
      context: null,
      outputScale: null,
      sourceScale: null,
      lastDestinationBottom: 0
    };
    return { ok: true };
  }

  async addFrame(dataUrl, frame) {
    const job = this.job;
    if (!job) throw new Error("截图任务不存在");
    let image;
    if (dataUrl === null) {
      const previous = job.viewport;
      if (!previous || previous.scrollY !== frame.scrollY ||
          previous.viewportWidth !== frame.viewportWidth || previous.viewportHeight !== frame.viewportHeight) {
        throw new Error("截图视口已变化，请重试");
      }
      image = previous.image;
    } else {
      job.viewport = null;
      image = await this.loadImage(dataUrl);
      if (job !== this.job) throw new Error("截图任务已取消");
      if (job.capture.regions) job.viewport = { ...frame, image };
    }
    if (!job.canvas) this.initializeCanvas(image, frame);

    const sourceScaleX = image.naturalWidth / frame.viewportWidth;
    const sourceScaleY = image.naturalHeight / frame.viewportHeight;
    if (sourceScaleX !== job.sourceScale || sourceScaleY !== job.sourceScaleY) {
      throw new Error("截屏缩放比例变化，请重试");
    }
    // Each CSS boundary maps to exactly one output row for both neighbours.
    const region = job.capture.regions?.[frame.regionIndex] || job.capture;
    const outputTop = frame.outputTop || 0;
    const outputBottom = outputTop + (frame.contentBottom - region.top);
    const lastRegion = !job.capture.regions || frame.regionIndex === job.capture.regions.length - 1;
    const destinationTop = job.lastDestinationBottom;
    const destinationBottom = lastRegion && frame.contentBottom >= region.top + region.height
      ? job.canvas.height : Math.round(outputBottom * job.outputScale);
    const destinationHeight = destinationBottom - destinationTop;
    if (destinationHeight === 0) return { ok: true };
    // Map the rounded destination back into the source. Stretching an unrounded
    // source interval over integer rows otherwise blurs alternating pixel rows.
    const sourceY = (row) => (region.top - frame.scrollY + row / job.outputScale - outputTop) * sourceScaleY;
    const sourceTop = Math.max(0, (region.top - frame.scrollY) * sourceScaleY, sourceY(destinationTop));
    const sourceBottom = Math.min(image.naturalHeight, sourceY(destinationBottom),
      (region.top + region.height - frame.scrollY) * sourceScaleY);
    job.context.drawImage(
      image,
      region.left * sourceScaleX,
      sourceTop,
      region.width * sourceScaleX,
      sourceBottom - sourceTop,
      0,
      destinationTop,
      Math.min(job.canvas.width, Math.ceil(region.width * job.outputScale)),
      destinationHeight
    );
    job.lastDestinationBottom = destinationBottom;
    return { ok: true };
  }

  initializeCanvas(image, frame) {
    const job = this.job;
    const maxSide = 16_000;
    const maxPixels = 100_000_000;
    const sourceScale = image.naturalWidth / frame.viewportWidth;
    const rawWidth = job.capture.width * sourceScale;
    const rawHeight = job.capture.height * sourceScale;
    const limitScale = Math.min(
      1,
      maxSide / rawWidth,
      maxSide / rawHeight,
      Math.sqrt(maxPixels / (rawWidth * rawHeight))
    );
    job.sourceScale = sourceScale;
    job.sourceScaleY = image.naturalHeight / frame.viewportHeight;
    job.outputScale = sourceScale * limitScale;
    let width = Math.max(1, Math.ceil(job.capture.width * job.outputScale));
    let height = Math.max(1, Math.ceil(job.capture.height * job.outputScale));
    // Scaling the real-valued area is not enough after rounding up to whole pixels.
    if (width > maxSide || height > maxSide || width * height > maxPixels) {
      const widthLimit = Math.min(width, maxSide);
      const heightLimit = Math.min(height, maxSide, Math.floor(maxPixels / widthLimit));
      job.outputScale = Math.min(job.outputScale, widthLimit / job.capture.width, heightLimit / job.capture.height);
      width = Math.min(widthLimit, Math.max(1, Math.ceil(job.capture.width * job.outputScale)));
      height = Math.min(heightLimit, Math.max(1, Math.ceil(job.capture.height * job.outputScale)));
    }
    job.canvas = document.createElement("canvas");
    job.canvas.width = width;
    job.canvas.height = height;
    job.context = job.canvas.getContext("2d", { alpha: false });
    job.context.fillStyle = "#ffffff";
    job.context.fillRect(0, 0, job.canvas.width, job.canvas.height);
    job.context.imageSmoothingEnabled = true;
    job.context.imageSmoothingQuality = "high";
  }

  finalizeCanvas() {
    const job = this.job;
    if (!job?.canvas) throw new Error("没有可复制的截图内容");
    const scaled = job.outputScale < job.sourceScale - 0.001;
    if (!job.capture?.cardPadding) {
      return { canvas: job.canvas, width: job.canvas.width, height: job.canvas.height, scaled };
    }
    const maxSide = 16_000;
    const maxPixels = 100_000_000;
    const scale = job.outputScale || 1;
    const pad = Math.max(8, Math.round(20 * scale));
    const radius = Math.max(6, Math.round(16 * scale));
    const rawW = job.canvas.width + pad * 2;
    const rawH = job.canvas.height + pad * 2;
    const limitScale = Math.min(1, maxSide / rawW, maxSide / rawH, Math.sqrt(maxPixels / (rawW * rawH)));
    const outW = Math.min(maxSide, Math.max(1, Math.floor(rawW * limitScale)));
    const outH = Math.min(maxSide, Math.floor(maxPixels / outW), Math.max(1, Math.floor(rawH * limitScale)));
    const actualPadX = Math.max(1, Math.floor(pad * (outW / rawW)));
    const actualPadY = Math.max(1, Math.floor(pad * (outH / rawH)));
    const innerW = Math.max(1, outW - actualPadX * 2);
    const innerH = Math.max(1, outH - actualPadY * 2);
    const innerRadius = Math.max(1, Math.round(radius * Math.min(outW / rawW, outH / rawH)));
    const dark = job.capture.theme === "dark";

    const framed = document.createElement("canvas");
    framed.width = outW;
    framed.height = outH;
    const ctx = framed.getContext("2d", { alpha: false });
    ctx.fillStyle = dark ? "#0d1115" : "#eef2f5";
    ctx.fillRect(0, 0, outW, outH);
    const traceRoundRect = (x, y, w, h, r) => {
      const cr = Math.min(r, w / 2, h / 2);
      ctx.beginPath();
      ctx.moveTo(x + cr, y);
      ctx.lineTo(x + w - cr, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + cr);
      ctx.lineTo(x + w, y + h - cr);
      ctx.quadraticCurveTo(x + w, y + h, x + w - cr, y + h);
      ctx.lineTo(x + cr, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - cr);
      ctx.lineTo(x, y + cr);
      ctx.quadraticCurveTo(x, y, x + cr, y);
      ctx.closePath();
    };
    ctx.save();
    traceRoundRect(actualPadX, actualPadY, innerW, innerH, innerRadius);
    ctx.clip();
    ctx.drawImage(job.canvas, actualPadX, actualPadY, innerW, innerH);
    ctx.restore();
    traceRoundRect(actualPadX + 0.5, actualPadY + 0.5, innerW - 1, innerH - 1, innerRadius);
    ctx.strokeStyle = dark ? "rgb(47, 51, 54)" : "rgb(207, 217, 222)";
    ctx.lineWidth = Math.max(1, Math.round(scale));
    ctx.stroke();
    job.framedCanvas = framed;
    return { canvas: framed, width: outW, height: outH, scaled: scaled || limitScale < 0.999 };
  }

  finish(mimeType = "image/png", quality, extraFormat = null) {
    try {
      const { canvas, width, height, scaled } = this.finalizeCanvas();
      const encode = (type, q) => {
        const url = q !== undefined ? canvas.toDataURL(type, q) : canvas.toDataURL(type);
        if (!url || url === "data:,") throw new Error(type === "image/png" ? "PNG 编码失败" : "图片编码失败");
        if (!url.startsWith(`data:${type};`)) throw new Error("浏览器不支持所选图片格式，请改用 PNG");
        return url;
      };
      const dataUrl = encode(mimeType, quality);
      const downloadDataUrl = extraFormat?.mimeType && extraFormat.mimeType !== mimeType
        ? encode(extraFormat.mimeType, extraFormat.quality) : null;
      return { ok: true, dataUrl, ...(downloadDataUrl ? { downloadDataUrl } : {}), width, height, scaled };
    } finally {
      this.abort();
    }
  }

  async finishBlob(encodeImage, { mimeType = "image/png", quality, extraFormat = null } = {}) {
    const job = this.job;
    try {
      const { canvas, width, height, scaled } = this.finalizeCanvas();
      const encode = async (type, q) => {
        const blob = await (encodeImage
          ? encodeImage(canvas, { mimeType: type, quality: q })
          : new Promise((resolve) => canvas.toBlob(resolve, type, q)));
        if (this.job !== job) throw new Error("截图任务已取消");
        if (!blob?.size) throw new Error(type === "image/png" ? "PNG 编码失败" : "图片编码失败");
        if (blob.type !== type) throw new Error("浏览器不支持所选图片格式，请改用 PNG");
        return blob;
      };
      const blob = await encode(mimeType, quality);
      const downloadBlob = extraFormat?.mimeType && extraFormat.mimeType !== mimeType
        ? await encode(extraFormat.mimeType, extraFormat.quality) : null;
      return { ok: true, blob, ...(downloadBlob ? { downloadBlob } : {}), width, height, scaled };
    } finally {
      if (this.job === job) this.abort();
    }
  }

  abort() {
    if (this.job?.framedCanvas) this.job.framedCanvas.width = this.job.framedCanvas.height = 0;
    if (this.job?.canvas) this.job.canvas.width = this.job.canvas.height = 0;
    this.job = null;
  }

  loadImage(dataUrl) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("无法读取当前截图"));
      image.src = dataUrl;
    });
  }
}

globalThis.XShotPngStitcher = XShotPngStitcher;
