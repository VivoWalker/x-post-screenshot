globalThis.xShotRenderPostSnapshot = (() => {
  const MAX_SIDE = 16_000;
  const MAX_PIXELS = 100_000_000;
  const OUTPUT_SCALE = 2;
  const IMAGE_TIMEOUT = 12_000;
  const MEDIA_HOSTS = new Set(["pbs.twimg.com", "abs.twimg.com"]);
  const METRIC_LABELS = new Map([
    ["reply", "回复"], ["repost", "转发"], ["like", "喜欢"], ["view", "浏览"], ["bookmark", "书签"]
  ]);
  const SVG_NS = "http://www.w3.org/2000/svg";
  const STYLE = `
.x-shot-share-sheet {
  --surface: #f2f5f7;
  --paper: #ffffff;
  --ink: #101820;
  --muted: #516575;
  --line: #d9e2e8;
  --accent: #1876b6;
  width: 640px;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  background: var(--surface);
  color: var(--ink);
  font: 16px/1.5 system-ui, sans-serif;
  direction: ltr;
  color-scheme: light;
}
.x-shot-share-sheet[data-theme=dark] {
  --surface: #0d1115;
  --paper: #151c23;
  --ink: #f0f4f6;
  --muted: #a4b5c3;
  --line: #34414c;
  --accent: #65beff;
  color-scheme: dark;
}
.x-shot-share-sheet, .x-shot-share-sheet * { box-sizing: border-box; }
.x-shot-share-post {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 13px;
  padding: 20px;
  border: 1px solid var(--line);
  border-radius: 16px;
  background: var(--paper);
}
.x-shot-share-quote { gap: 10px; padding: 13px; border-radius: 12px; }
.x-shot-share-author { display: flex; gap: 12px; align-items: center; }
.x-shot-share-avatar {
  display: grid;
  place-items: center;
  flex: 0 0 44px;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  object-fit: cover;
  background: var(--surface);
  color: var(--muted);
  font-size: 18px;
  font-weight: 650;
}
.x-shot-share-quote > .x-shot-share-author .x-shot-share-avatar {
  flex-basis: 32px;
  width: 32px;
  height: 32px;
  font-size: 14px;
}
.x-shot-share-byline { display: flex; flex-direction: column; min-width: 0; line-height: 1.3; }
.x-shot-share-name, .x-shot-share-handle, .x-shot-share-metric { overflow-wrap: anywhere; }
.x-shot-share-name { font-size: 17px; font-weight: 700; }
.x-shot-share-handle, .x-shot-share-footer { font-size: 13px; color: var(--muted); }
.x-shot-share-text {
  font-size: 17px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  unicode-bidi: plaintext;
}
.x-shot-share-quote .x-shot-share-text { font-size: 15px; }
.x-shot-share-translation {
  padding: 10px 12px;
  border-inline-start: 2px solid var(--accent);
  border-radius: 0 8px 8px 0;
  background: var(--surface);
}
.x-shot-share-translation-label { margin-bottom: 4px; font-size: 12px; color: var(--accent); }
.x-shot-share-gallery { display: grid; gap: 8px; }
.x-shot-share-photo { display: block; width: 100%; height: auto; }
.x-shot-share-footer {
  display: grid;
  gap: 7px;
  padding-top: 10px;
  border-top: 1px solid var(--line);
  overflow-wrap: anywhere;
}
.x-shot-share-metrics { display: flex; flex-wrap: wrap; gap: 4px 16px; }
.x-shot-share-count { margin-inline-end: 4px; color: var(--ink); }
`;

  function node(tag, className, text) {
    const element = document.createElement(tag);
    element.className = className;
    if (text != null) element.textContent = text;
    return element;
  }

  function directionalText(tag, className, text) {
    const element = node(tag, className, text);
    element.dir = "auto";
    return element;
  }

  function rasterUrl(source) {
    if (typeof source !== "string") throw new Error("配图地址不可用");
    const url = new URL(source);
    if (url.protocol === "data:" && /^data:image\/(?:png|apng|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)[;,]/i.test(url.href)) {
      return url.href;
    }
    if (url.protocol === "https:" && MEDIA_HOSTS.has(url.hostname) && !url.username && !url.password && !url.port) {
      return url.href;
    }
    throw new Error("配图地址不可用");
  }

  async function rasterMime(blob) {
    const bytes = new Uint8Array(await blob.slice(0, 64).arrayBuffer());
    const header = String.fromCharCode(...bytes);
    if (header.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
    if (header.startsWith("\xff\xd8\xff")) return "image/jpeg";
    if (header.startsWith("GIF87a") || header.startsWith("GIF89a")) return "image/gif";
    if (header.startsWith("RIFF") && header.slice(8, 12) === "WEBP") return "image/webp";
    if (header.slice(4, 8) === "ftyp" && /avif|avis/.test(header.slice(8))) return "image/avif";
    if (header.startsWith("BM")) return "image/bmp";
    if (header.startsWith("\0\0\x01\0")) return "image/x-icon";
    throw new Error("配图不是可用的位图");
  }

  function blobDataUrl(blob, signal) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      const abort = () => reader.abort();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.onabort = () => reject(signal.reason);
      reader.onloadend = () => signal.removeEventListener("abort", abort);
      signal.addEventListener("abort", abort, { once: true });
      reader.readAsDataURL(blob);
    });
  }

  function loadImage(source, signal) {
    signal.throwIfAborted();
    // Chrome offscreen documents can deliver load while decode() remains pending.
    return new Promise((resolve, reject) => {
      const image = new Image();
      const cleanup = () => {
        image.onload = image.onerror = null;
        signal.removeEventListener("abort", abort);
      };
      const abort = () => {
        cleanup();
        image.removeAttribute("src");
        reject(signal.reason);
      };
      image.onload = () => {
        cleanup();
        resolve(image);
      };
      image.onerror = () => {
        cleanup();
        reject(new Error("无法读取图片"));
      };
      signal.addEventListener("abort", abort, { once: true });
      image.src = source;
    });
  }

  async function loadRaster(source, signal) {
    signal.throwIfAborted();
    const url = rasterUrl(source);
    const request = new AbortController();
    const abort = () => request.abort(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => request.abort(new DOMException("配图加载超时", "TimeoutError")), IMAGE_TIMEOUT);
    try {
      // Keep cookies, referrers, and redirects out of extension-origin image requests.
      const response = await fetch(url, {
        credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", signal: request.signal
      });
      if (!response.ok) throw new Error("配图请求失败");
      const blob = await response.blob();
      const mime = await rasterMime(blob);
      const dataUrl = await blobDataUrl(blob.slice(0, blob.size, mime), request.signal);
      const image = await loadImage(dataUrl, request.signal);
      return { dataUrl, width: image.naturalWidth, height: image.naturalHeight };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
  }

  function rasterNode(raster, className, alt) {
    const image = node("img", className);
    image.width = raster.width;
    image.height = raster.height;
    image.alt = alt || "";
    image.src = raster.dataUrl;
    return image;
  }

  async function buildPost(post, load, signal, quoted = false) {
    const avatar = post.avatar && load(post.avatar).catch(() => {
      signal.throwIfAborted();
      return null;
    });
    const photos = Promise.all((post.images || []).map(async ({ src, alt }) => {
      try {
        return rasterNode(await load(src), "x-shot-share-photo", alt);
      } catch {
        signal.throwIfAborted();
        throw new Error("无法加载帖子配图，请重试");
      }
    }));
    const quote = post.quote && buildPost(post.quote, load, signal, true);
    const [authorPhoto, photoNodes, quoteNode] = await Promise.all([avatar, photos, quote]);

    const card = node("article", quoted ? "x-shot-share-post x-shot-share-quote" : "x-shot-share-post");
    const header = node("header", "x-shot-share-author");
    if (authorPhoto) {
      header.append(rasterNode(authorPhoto, "x-shot-share-avatar", ""));
    } else {
      const author = (post.name || post.handle || "").trim().replace(/^@/, "");
      header.append(node("span", "x-shot-share-avatar", Array.from(author)[0]));
    }
    const byline = node("div", "x-shot-share-byline");
    if (post.name) byline.append(directionalText("strong", "x-shot-share-name", post.name));
    if (post.handle) byline.append(directionalText("span", "x-shot-share-handle", post.handle));
    header.append(byline);
    card.append(header);

    if (post.text) card.append(directionalText("div", "x-shot-share-text", post.text));
    if (post.translation) {
      const translation = node("section", "x-shot-share-translation");
      translation.append(
        node("div", "x-shot-share-translation-label", "译文"),
        directionalText("div", "x-shot-share-text", post.translation)
      );
      card.append(translation);
    }
    if (photoNodes.length) {
      const gallery = node("div", "x-shot-share-gallery");
      gallery.append(...photoNodes);
      card.append(gallery);
    }
    if (quoteNode) card.append(quoteNode);

    if (post.time || post.metrics?.length) {
      const footer = node("footer", "x-shot-share-footer");
      if (post.time) footer.append(directionalText("div", "x-shot-share-time", post.time));
      if (post.metrics?.length) {
        const metrics = node("div", "x-shot-share-metrics");
        for (const { label, value } of post.metrics) {
          const item = node("span", "x-shot-share-metric");
          item.append(node("strong", "x-shot-share-count", value), node("span", "", METRIC_LABELS.get(label) || label));
          metrics.append(item);
        }
        footer.append(metrics);
      }
      card.append(footer);
    }
    return card;
  }

  function measure(sheet) {
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:-10000px;top:0;visibility:hidden;pointer-events:none";
    const shadow = host.attachShadow({ mode: "closed" });
    shadow.append(sheet);
    document.body.append(host);
    try {
      const bounds = sheet.getBoundingClientRect();
      return { width: Math.ceil(bounds.width), height: Math.ceil(bounds.height) };
    } finally {
      host.remove();
    }
  }

  function svgImageUrl(sheet, logical, width, height) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("width", width);
    svg.setAttribute("height", height);
    svg.setAttribute("viewBox", [0, 0, logical.width, logical.height].join(" "));
    svg.setAttribute("preserveAspectRatio", "none");
    const object = document.createElementNS(SVG_NS, "foreignObject");
    object.setAttribute("width", logical.width);
    object.setAttribute("height", logical.height);
    sheet.style.minHeight = logical.height + "px";
    object.append(sheet);
    svg.append(object);
    // XML escapes markup, while these characters must be replaced for XML to parse.
    const xml = new XMLSerializer().serializeToString(svg)
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff\uD800-\uDFFF]/gu, "\ufffd");
    // A blob URL containing foreignObject taints the canvas in Chrome.
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml);
  }

  return async function xShotRenderPostSnapshot(snapshot, signal) {
    signal?.throwIfAborted();
    if (!Array.isArray(snapshot?.posts) || !snapshot.posts.length) throw new Error("没有可截图的帖子内容");
    const work = new AbortController();
    const abort = () => work.abort(signal.reason);
    signal?.addEventListener("abort", abort, { once: true });
    let canvas;
    try {
      const images = new Map();
      const load = (src) => {
        if (!images.has(src)) images.set(src, loadRaster(src, work.signal));
        return images.get(src);
      };
      const posts = await Promise.all(snapshot.posts.map((post) => buildPost(post, load, work.signal)));
      work.signal.throwIfAborted();
      const sheet = node("main", "x-shot-share-sheet");
      sheet.dataset.theme = snapshot.theme === "dark" ? "dark" : "light";
      sheet.append(node("style", "", STYLE), ...posts);
      const logical = measure(sheet);
      const scale = Math.min(
        OUTPUT_SCALE, MAX_SIDE / logical.width, MAX_SIDE / logical.height,
        Math.sqrt(MAX_PIXELS / (logical.width * logical.height))
      );
      const width = Math.max(1, Math.floor(logical.width * scale));
      const height = Math.max(1, Math.floor(logical.height * scale));
      const image = await loadImage(svgImageUrl(sheet, logical, width, height), work.signal);

      canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d", { alpha: false });
      if (!context) throw new Error("无法创建 PNG 画布");
      context.drawImage(image, 0, 0);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      work.signal.throwIfAborted();
      if (!blob?.size) throw new Error("PNG 编码失败");
      return { ok: true, blob, width, height, scaled: scale < OUTPUT_SCALE };
    } finally {
      work.abort();
      signal?.removeEventListener("abort", abort);
      if (canvas) canvas.width = canvas.height = 0;
    }
  };
})();
