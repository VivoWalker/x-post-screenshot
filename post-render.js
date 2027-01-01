globalThis.xShotRenderPostSnapshot = (() => {
  const MAX_SIDE = 16_000;
  const MAX_PIXELS = 100_000_000;
  const OUTPUT_SCALE = 2;
  const CARD_CONCURRENCY = 4;
  const MAX_IMAGE_CONCURRENCY = 4;
  const MAX_IMAGE_CACHE_ENTRIES = 96;
  const IMAGE_TIMEOUT = 15_000;
  const FONT_TIMEOUT = 5_000;
  const RETRY_DELAYS = [300, 800, 1600];
  let activeImageRequests = 0;
  const imageRequestQueue = [];
  const FONT_CACHE_NAME = "x-shot-fonts-v1";
  const MAX_FONT_CACHE_ENTRIES = 48;
  const fontRuleCache = new Map();
  const now = () => (typeof globalThis.performance?.now === "function" ? globalThis.performance.now() : Date.now());
  const roundMs = (ms) => Math.round(Math.max(0, ms) * 10) / 10;
  const MEDIA_PATH = /^https:\/\/pbs\.twimg\.com\/(?:media|ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb)\//;
  const METRIC_LABELS = new Map([
    ["reply", "回复"], ["repost", "转发"], ["like", "喜欢"], ["view", "浏览"], ["bookmark", "书签"]
  ]);
  const SVG_NS = "http://www.w3.org/2000/svg";
  const BLOCKED_TAGS = new Set([
    "script", "iframe", "object", "embed", "link", "meta", "base",
    "style", "noscript", "foreignobject", "animate", "animatetransform",
    "animatemotion", "set", "handler", "audio", "video"
  ]);
  const HTML_ATTRS = new Set(["alt", "dir", "lang", "title", "type", "value", "max", "checked", "disabled"]);
  const SVG_ATTRS = new Set([
    "viewBox", "preserveAspectRatio", "d", "cx", "cy", "r", "rx", "ry",
    "x", "y", "x1", "y1", "x2", "y2", "dx", "dy", "width", "height",
    "points", "transform", "gradientUnits", "gradientTransform",
    "patternUnits", "patternTransform", "clipPathUnits", "maskUnits",
    "maskContentUnits", "spreadMethod", "offset", "stop-color", "stop-opacity",
    "fill", "fill-rule", "fill-opacity", "stroke", "stroke-width",
    "stroke-linecap", "stroke-linejoin", "stroke-miterlimit",
    "stroke-dasharray", "stroke-dashoffset", "stroke-opacity",
    "opacity", "clip-path", "mask", "filter", "id"
  ]);
  const VALID_TAG = /^[a-zA-Z][a-zA-Z0-9-]*$/;
  const SAFE_DATA_IMAGE = /^data:image\/(?:png|apng|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)[;,]/i;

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

  function isAllowedHost(hostname) {
    const host = (hostname || "").toLowerCase();
    return host === "x.com" || host === "www.x.com" ||
      host === "twitter.com" || host === "www.twitter.com" ||
      host === "twimg.com" || host.endsWith(".twimg.com");
  }

  function isTwimgHost(hostname) {
    const host = (hostname || "").toLowerCase();
    return host === "twimg.com" || host.endsWith(".twimg.com");
  }

  function rasterUrl(source) {
    if (typeof source !== "string") throw new Error("配图地址不可用");
    const url = new URL(source);
    if (url.protocol === "data:" && SAFE_DATA_IMAGE.test(url.href)) {
      return url.href;
    }
    if (url.protocol === "https:" && isAllowedHost(url.hostname) && !url.username && !url.password && !url.port) {
      return url.href;
    }
    throw new Error("配图地址不可用");
  }

  function rasterMime(header, allowSvg = false) {
    if (header.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
    if (header.startsWith("\xff\xd8\xff")) return "image/jpeg";
    if (header.startsWith("GIF87a") || header.startsWith("GIF89a")) return "image/gif";
    if (header.startsWith("RIFF") && header.slice(8, 12) === "WEBP") return "image/webp";
    if (header.slice(4, 8) === "ftyp" && /avif|avis/.test(header.slice(8))) return "image/avif";
    if (header.startsWith("BM")) return "image/bmp";
    if (header.startsWith("\0\0\x01\0")) return "image/x-icon";
    if (allowSvg && /^\s*(?:<\?xml[\s\S]*?)?<svg\b/i.test(header)) return "image/svg+xml";
    throw new Error("配图不是可用的位图");
  }

  function fontMime(bytes) {
    const header = String.fromCharCode(...bytes.slice(0, 4));
    if (header === "wOF2") return "font/woff2";
    if (header === "wOFF") return "font/woff";
    if (header === "OTTO") return "font/otf";
    if (bytes[0] === 0 && bytes[1] === 1 && bytes[2] === 0 && bytes[3] === 0) return "font/ttf";
    return "";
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

  function loadImage(source, signal, image = new Image()) {
    signal.throwIfAborted();
    // Chrome offscreen documents can deliver load while decode() remains pending.
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        image.removeAttribute("src");
        reject(new Error("图片解码超时"));
      }, IMAGE_TIMEOUT);
      const cleanup = () => {
        clearTimeout(timer);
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
      if (source) image.src = source;
    });
  }

  function rasterizeSvgImage(image) {
    const natW = image.naturalWidth || 72;
    const natH = image.naturalHeight || 72;
    const targetMax = Math.max(72, Math.min(256, Math.max(natW, natH)));
    const scale = targetMax / Math.max(natW, natH);
    const width = Math.max(1, Math.round(natW * scale));
    const height = Math.max(1, Math.round(natH * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0, width, height);
    const dataUrl = canvas.toDataURL("image/png");
    canvas.width = canvas.height = 0;
    return { dataUrl, width: natW, height: natH };
  }

  function runWithImageConcurrency(fn, signal) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const start = () => {
        signal.removeEventListener("abort", onAbort);
        if (signal.aborted) {
          reject(signal.reason);
          drain();
          return;
        }
        activeImageRequests += 1;
        let task;
        try {
          task = Promise.resolve(fn());
        } catch (error) {
          task = Promise.reject(error);
        }
        task.then(resolve, reject).finally(() => {
          activeImageRequests -= 1;
          drain();
        });
      };
      const drain = () => {
        while (activeImageRequests < MAX_IMAGE_CONCURRENCY && imageRequestQueue.length) {
          const next = imageRequestQueue.shift();
          next();
        }
      };
      const onAbort = () => {
        const idx = imageRequestQueue.indexOf(start);
        if (idx >= 0) imageRequestQueue.splice(idx, 1);
        reject(signal.reason);
      };
      if (activeImageRequests < MAX_IMAGE_CONCURRENCY) {
        start();
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
        imageRequestQueue.push(start);
      }
    });
  }

  function sleepWithSignal(ms, signal) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  function formatMediaError(error) {
    const raw = String(error?.message || error || "").trim();
    if (!raw) return "无法加载帖子配图，请重试";
    if (raw.startsWith("无法加载帖子配图")) return raw;
    return `无法加载帖子配图（${raw}），请重试`;
  }

  function downgradeTwimgSize(url, step = 1) {
    try {
      const parsed = new URL(url);
      if (parsed.hostname !== "pbs.twimg.com") return "";
      const name = parsed.searchParams.get("name");
      if (!name) return "";
      if (["orig", "4096x4096", "large"].includes(name)) {
        parsed.searchParams.set("name", "medium");
        return parsed.href;
      }
      if (step >= 2 && name === "medium") {
        parsed.searchParams.set("name", "small");
        return parsed.href;
      }
      return "";
    } catch {
      return "";
    }
  }

  async function fetchRasterBlob(url, allowSvg, signal, { forceFresh = false } = {}) {
    const parsed = new URL(url);
    const isAllowed = isAllowedHost(parsed.hostname);
    const reusable = parsed.hostname === "pbs.twimg.com" && /^\/(media|profile_images)\//.test(parsed.pathname);
    let currentUrl = forceFresh ? (downgradeTwimgSize(url, 1) || url) : url;
    let credentials = "omit";
    let triedCredentials = false;
    let transientRetries = 0;
    let invalidCachedHeader = false;

    const advanceRetry = async () => {
      const waitMs = RETRY_DELAYS[transientRetries++];
      if (transientRetries === 2) {
        const smaller = downgradeTwimgSize(currentUrl, 1);
        if (smaller) currentUrl = smaller;
      } else if (transientRetries === RETRY_DELAYS.length) {
        const smaller = downgradeTwimgSize(currentUrl, 2);
        if (smaller) currentUrl = smaller;
      }
      await sleepWithSignal(waitMs, signal);
    };

    while (true) {
      signal.throwIfAborted();
      try {
        const result = await runWithImageConcurrency(async () => {
          const request = new AbortController();
          const abort = () => request.abort(signal.reason);
          signal.addEventListener("abort", abort, { once: true });
          const timer = setTimeout(() => request.abort(new DOMException("请求超时", "TimeoutError")), IMAGE_TIMEOUT);
          try {
            const fetchInit = {
              credentials,
              referrerPolicy: "no-referrer",
              redirect: "manual",
              signal: request.signal,
              cache: forceFresh || invalidCachedHeader || transientRetries > 0 || triedCredentials ? "no-store" :
                reusable ? "force-cache" : "default"
            };
            const response = await fetch(currentUrl, fetchInit);
            if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
              return { kind: "redirect" };
            }
            if (response.ok) {
              const blob = await response.blob();
              if (!blob.size) return { kind: "empty" };
              const svgAllowed = allowSvg && isTwimgHost(parsed.hostname);
              const bytes = new Uint8Array(await blob.slice(0, 256).arrayBuffer());
              let mime;
              try {
                mime = rasterMime(String.fromCharCode(...bytes), svgAllowed);
              } catch (error) {
                if (fetchInit.cache === "force-cache") return { kind: "invalidCachedHeader" };
                throw error;
              }
              return { kind: "ok", typedBlob: blob.slice(0, blob.size, mime), mime };
            }
            return { kind: "http", status: response.status };
          } catch (error) {
            signal.throwIfAborted();
            if (error?.name === "TimeoutError" || request.signal.aborted) {
              throw new DOMException("请求超时", "TimeoutError");
            }
            throw error;
          } finally {
            clearTimeout(timer);
            signal.removeEventListener("abort", abort);
          }
        }, signal);

        if (result.kind === "ok") {
          return { typedBlob: result.typedBlob, mime: result.mime };
        }
        if (result.kind === "invalidCachedHeader") {
          invalidCachedHeader = true;
          continue;
        }
        if (result.kind === "redirect") {
          throw new Error("已拒绝重定向");
        }
        if (result.kind === "empty") {
          if (transientRetries < RETRY_DELAYS.length) {
            await advanceRetry();
            continue;
          }
          throw new Error("空响应");
        }
        if ((result.status === 401 || result.status === 403) && isAllowed && !triedCredentials && credentials === "omit") {
          triedCredentials = true;
          credentials = "include";
          continue;
        }
        const retryableStatus = result.status === 408 || result.status === 429 || result.status >= 500;
        if (retryableStatus && transientRetries < RETRY_DELAYS.length) {
          await advanceRetry();
          continue;
        }
        throw new Error(`HTTP ${result.status}`);
      } catch (error) {
        signal.throwIfAborted();
        const isTimeout = error?.name === "TimeoutError";
        const isNetwork = error?.name === "TypeError";
        if ((isTimeout || isNetwork) && transientRetries < RETRY_DELAYS.length) {
          await advanceRetry();
          continue;
        }
        if (isTimeout) throw new Error("请求超时");
        if (isNetwork) throw new Error("网络中断");
        throw error;
      }
    }
  }

  async function decodeRasterBlob(typedBlob, mime, signal, needDimensions) {
    // In faithful mode we do not need intrinsic dimensions: validate decodability
    // off-main-thread via createImageBitmap concurrently with Base64 encoding, and
    // fall back to loadImage(dataUrl) if createImageBitmap rejects a valid format (.ico etc.).
    if (!needDimensions && mime !== "image/svg+xml" && typeof createImageBitmap === "function") {
      const [dataUrl, bitmapDim] = await Promise.all([
        blobDataUrl(typedBlob, signal),
        createImageBitmap(typedBlob).then(
          (bitmap) => {
            const dim = { width: bitmap.width, height: bitmap.height };
            bitmap.close();
            return dim;
          },
          () => null
        )
      ]);
      signal.throwIfAborted();
      if (bitmapDim) {
        return { dataUrl, width: bitmapDim.width, height: bitmapDim.height };
      }
      const fallbackImage = await loadImage(dataUrl, signal);
      return { dataUrl, width: fallbackImage.naturalWidth, height: fallbackImage.naturalHeight };
    }
    const dataUrl = await blobDataUrl(typedBlob, signal);
    const image = await loadImage(dataUrl, signal);
    if (mime === "image/svg+xml") return rasterizeSvgImage(image);
    return { dataUrl, width: image.naturalWidth, height: image.naturalHeight };
  }

  async function loadRaster(source, signal, allowSvg = false, needDimensions = true) {
    signal.throwIfAborted();
    // Already encoded screenshots and video stills need no fetch/blob/base64 round trip.
    // Only reuse canonical raster data with a matching signature. Image still validates the full file.
    const inline = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]{16})[A-Za-z0-9+/]*={0,2}$/.exec(source);
    if (inline && rasterMime(atob(inline[2])) === inline[1]) {
      const image = await loadImage(source, signal);
      return { dataUrl: source, width: image.naturalWidth, height: image.naturalHeight };
    }
    const url = rasterUrl(source);
    if (url.startsWith("https://")) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const { typedBlob, mime } = await fetchRasterBlob(url, allowSvg, signal, { forceFresh: attempt > 0 });
        try {
          return await decodeRasterBlob(typedBlob, mime, signal, needDimensions);
        } catch {
          signal.throwIfAborted();
          if (attempt === 0) continue;
          throw new Error("图片数据损坏");
        }
      }
    }
    const response = await fetch(url, {
      credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", signal
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = await response.blob();
    const bytes = new Uint8Array(await blob.slice(0, 256).arrayBuffer());
    const mime = rasterMime(String.fromCharCode(...bytes), false);
    const typedBlob = blob.slice(0, blob.size, mime);
    return decodeRasterBlob(typedBlob, mime, signal, needDimensions);
  }

  function sanitizeCssToken(value) {
    return String(value || "").replace(/[;{}<>\r\n]/g, "").trim();
  }

  function rememberFontRule(key, ruleText) {
    if (!ruleText) return;
    if (fontRuleCache.has(key)) fontRuleCache.delete(key);
    fontRuleCache.set(key, ruleText);
    if (fontRuleCache.size > MAX_FONT_CACHE_ENTRIES) {
      fontRuleCache.delete(fontRuleCache.keys().next().value);
    }
  }

  async function loadFontRule(font, signal, stats) {
    signal.throwIfAborted();
    let parsed;
    try {
      parsed = new URL(font?.src);
    } catch {
      return "";
    }
    if (parsed.protocol !== "https:" || !isAllowedHost(parsed.hostname) || parsed.port || parsed.username || parsed.password) {
      return "";
    }
    const family = sanitizeCssToken(font.family).replace(/["']/g, "");
    if (!family) return "";
    const weight = sanitizeCssToken(font.weight) || "normal";
    const style = sanitizeCssToken(font.style) || "normal";
    const unicodeRange = sanitizeCssToken(font.unicodeRange);
    const cacheKey = `${parsed.href}|${family}|${weight}|${style}|${unicodeRange}`;
    const memoryHit = fontRuleCache.get(cacheKey);
    if (memoryHit) {
      if (stats) stats.fontCached += 1;
      return memoryHit;
    }

    const request = new AbortController();
    const abort = () => request.abort(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => request.abort(new DOMException("字体加载超时", "TimeoutError")), FONT_TIMEOUT);
    try {
      let blob = null;
      let cache = null;
      if (typeof globalThis.caches?.open === "function") {
        try {
          cache = await globalThis.caches.open(FONT_CACHE_NAME);
          const cached = await cache?.match?.(parsed.href);
          if (cached) blob = await cached.blob();
        } catch {
          cache = null;
        }
      }
      // Validate before persisting. A transient HTML error page must not
      // poison the font cache for every subsequent capture.
      let mime = blob && fontMime(new Uint8Array(await blob.slice(0, 16).arrayBuffer()));
      if (mime) {
        if (stats) stats.fontCached += 1;
      } else {
        const response = await fetch(parsed.href, {
          credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", cache: "force-cache", signal: request.signal
        });
        if (!response.ok) return "";
        blob = await response.blob();
        mime = fontMime(new Uint8Array(await blob.slice(0, 16).arrayBuffer()));
        if (!mime) return "";
        if (cache && typeof Response === "function") {
          const entryCache = cache;
          const entryHref = parsed.href;
          const entryBlob = blob;
          const entryMime = mime;
          void (async () => {
            try {
              await entryCache.put(entryHref, new Response(entryBlob, { headers: { "Content-Type": entryMime } }));
              const keys = await entryCache.keys();
              const excess = keys.length - MAX_FONT_CACHE_ENTRIES;
              if (excess > 0) await Promise.all(keys.slice(0, excess).map(key => entryCache.delete(key)));
            } catch { /* Font rendering works even if persistent storage is unavailable. */ }
          })();
        }
      }
      const dataUrl = await blobDataUrl(blob.slice(0, blob.size, mime), request.signal);
      const formatHint = mime === "font/woff2" ? ' format("woff2")'
        : mime === "font/woff" ? ' format("woff")'
        : mime === "font/ttf" ? ' format("truetype")'
        : mime === "font/otf" ? ' format("opentype")' : "";
      const rule = `@font-face{font-family:"${family}";src:url("${dataUrl}")${formatHint};font-weight:${weight};font-style:${style};${unicodeRange ? `unicode-range:${unicodeRange};` : ""}}`;
      rememberFontRule(cacheKey, rule);
      return rule;
    } catch {
      signal.throwIfAborted();
      return "";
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

  async function buildPost(post, load, signal, quoted = false, options = {}) {
    const avatar = post.avatar && load(post.avatar).catch(() => {
      signal.throwIfAborted();
      return null;
    });
    const photos = Promise.all((post.images || []).map(async ({ src, alt }) => {
      try {
        return rasterNode(await load(src), "x-shot-share-photo", alt);
      } catch (error) {
        signal.throwIfAborted();
        throw new Error(formatMediaError(error));
      }
    }));
    const quote = post.quote && buildPost(post.quote, load, signal, true, options);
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

    const metricsList = !quoted && options.hideMetrics ? null : post.metrics;
    if (post.time || metricsList?.length) {
      const footer = node("footer", "x-shot-share-footer");
      if (post.time) footer.append(directionalText("div", "x-shot-share-time", post.time));
      if (metricsList?.length) {
        const metrics = node("div", "x-shot-share-metrics");
        for (const { label, value } of metricsList) {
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

  function sanitizeCssDeclarations(cssText) {
    return String(cssText || "")
      .replace(/<\/?style/gi, "")
      .replace(/@import\b[^;]*;?/gi, "")
      .replace(/expression\s*\([^)]*\)/gi, "none")
      .replace(/(?:behavior|-moz-binding)\s*:[^;]*(?:;|$)/gi, "");
  }

  async function rewriteCssText(cssText, load, signal, prefix) {
    const cleaned = sanitizeCssDeclarations(cssText);
    if (!cleaned.includes("url(")) return cleaned;
    const urlPattern = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s"']+))\s*\)/gi;
    const matches = Array.from(cleaned.matchAll(urlPattern));
    if (!matches.length) return cleaned;

    const replacements = await Promise.all(matches.map(async (match) => {
      const raw = (match[1] ?? match[2] ?? match[3] ?? "").trim();
      if (!raw) return "none";
      if (raw.startsWith("#")) {
        const frag = raw.slice(1).replace(/["<>]/g, "");
        return frag ? `url("#${prefix}_${frag}")` : "none";
      }
      if (raw.startsWith("data:")) {
        return SAFE_DATA_IMAGE.test(raw) ? `url("${raw}")` : "none";
      }
      try {
        const raster = await load(raw, true, false);
        return `url("${raster.dataUrl}")`;
      } catch (error) {
        signal.throwIfAborted();
        if (MEDIA_PATH.test(raw)) throw new Error(formatMediaError(error));
        return "none";
      }
    }));

    let result = "";
    let last = 0;
    matches.forEach((match, i) => {
      result += cleaned.slice(last, match.index) + replacements[i];
      last = match.index + match[0].length;
    });
    return result + cleaned.slice(last);
  }

  function isDarkColor(color) {
    const nums = String(color || "").match(/[\d.]+/g);
    if (!nums || nums.length < 3) return false;
    const [r, g, b] = nums.slice(0, 3).map(Number);
    return r * 0.2126 + g * 0.7152 + b * 0.0722 < 128;
  }

  function sanitizeSvgAttrValue(key, val, prefix) {
    if ((key === "fill" || key === "stroke" || key === "clip-path" || key === "mask" || key === "filter") &&
        /url\s*\(/i.test(val)) {
      return val.replace(/url\(\s*["']?([^"')\s]+)["']?\s*\)/gi, (_, ref) =>
        ref.startsWith("#") ? `url(#${prefix}_${ref.slice(1)})` : "none");
    }
    return val;
  }

  async function buildDomTree(spec, prefix, context, quoteNodeInfo, isCardRoot = false) {
    if (typeof spec === "string") return document.createTextNode(spec);
    if (!spec || typeof spec !== "object" || typeof spec.t !== "string") return null;
    const lowerTag = spec.t.toLowerCase();
    if (!VALID_TAG.test(spec.t) || BLOCKED_TAGS.has(lowerTag)) return null;

    const isSvg = spec.n === 1;
    const el = isSvg
      ? document.createElementNS(SVG_NS, spec.t)
      : document.createElement(lowerTag);

    const classes = [];
    if (spec.s !== undefined) classes.push(`${prefix}s${spec.s}`);
    if (isCardRoot && quoteNodeInfo?.extraClasses?.length) classes.push(...quoteNodeInfo.extraClasses);
    if (classes.length) el.setAttribute("class", classes.join(" "));
    if (spec.p !== undefined) el.setAttribute("data-xshot-p", `${prefix}_${spec.p}`);

    const attrs = spec.a && typeof spec.a === "object" ? spec.a : {};
    if (isSvg) {
      for (const [key, val] of Object.entries(attrs)) {
        if (typeof val !== "string") continue;
        if (key === "id") {
          el.setAttribute("id", `${prefix}_${val}`);
          continue;
        }
        if (key === "href") {
          if (val.startsWith("#")) {
            el.setAttribute("href", `#${prefix}_${val.slice(1)}`);
          } else if (lowerTag === "image") {
            try {
              const raster = await context.load(val, true, false);
              el.setAttribute("href", raster.dataUrl);
            } catch {
              context.signal.throwIfAborted();
            }
          }
          continue;
        }
        if (SVG_ATTRS.has(key)) el.setAttribute(key, sanitizeSvgAttrValue(key, val, prefix));
      }
    } else if (lowerTag === "img") {
      if (typeof attrs.src === "string" && attrs.src) {
        try {
          const raster = await context.load(attrs.src, true, false);
          el.setAttribute("src", raster.dataUrl);
        } catch (error) {
          context.signal.throwIfAborted();
          if (spec.m === 1) throw new Error(formatMediaError(error));
          if (typeof attrs.alt === "string" && attrs.alt && attrs.alt.length <= 8) {
            return document.createTextNode(attrs.alt);
          }
        }
      }
      for (const key of ["alt", "width", "height", "dir", "lang", "title"]) {
        if (typeof attrs[key] === "string") el.setAttribute(key, attrs[key]);
      }
    } else {
      for (const [key, val] of Object.entries(attrs)) {
        if (typeof val !== "string" || !HTML_ATTRS.has(key)) continue;
        el.setAttribute(key, val);
        if (lowerTag === "input" && key === "checked") el.checked = true;
      }
    }

    if (spec.q === 1 && quoteNodeInfo?.post?.quoteReplaced && quoteNodeInfo.post.quote?.render?.root) {
      const quoteRender = quoteNodeInfo.post.quote.render;
      const quotePrefix = `${prefix}q`;
      const quoteWrapper = await renderCardEntry(
        quoteNodeInfo.post.quote, quoteRender, quotePrefix, context, { fitParentWidth: true }
      );
      if (quoteWrapper) el.append(quoteWrapper);
      return el;
    }

    if (Array.isArray(spec.c)) {
      const childNodes = await Promise.all(spec.c.map((child) =>
        buildDomTree(child, prefix, context, quoteNodeInfo, false)
      ));
      for (const childEl of childNodes) {
        if (childEl) el.append(childEl);
      }
    }
    return el;
  }

  async function renderCardEntry(post, render, prefix, context, options = {}) {
    if (!render?.root) return null;
    const extraClasses = [];
    const overrides = [];
    if (options.fitParentWidth) {
      extraClasses.push(`${prefix}-fit`);
      overrides.push(`#xshot .${prefix}-fit{width:100%!important;max-width:100%!important;min-height:0!important;border:0!important;border-radius:0!important;}`);
    }
    if (options.addDivider) {
      const rootCss = render.styles?.[render.root.s] || "";
      if (!/border-bottom\s*:/.test(rootCss)) {
        const dark = isDarkColor(render.background || context.background);
        extraClasses.push(`${prefix}-divider`);
        overrides.push(`#xshot .${prefix}-divider{border-bottom:1px solid ${dark ? "rgb(47, 51, 54)" : "rgb(239, 243, 244)"};}`);
      }
    }

    // Start visible images before CSS decorations or font fetches occupy request slots.
    const rootJob = buildDomTree(render.root, prefix, context, { post, extraClasses }, true);
    const fonts = (render.fonts || []).map((font) => {
      const key = `${font.family}|${font.weight}|${font.style}|${font.src}`;
      if (!context.fontJobs.has(key)) {
        const started = now();
        const fontJob = loadFontRule(font, context.signal, context.stats).finally(() => {
          if (context.stats) context.stats.fontsMs = Math.max(context.stats.fontsMs, now() - started);
        });
        context.fontJobs.set(key, fontJob);
      }
      return context.fontJobs.get(key);
    });

    const [rootEl, rewrittenStyles, defs] = await Promise.all([
      rootJob,
      Promise.all((render.styles || []).map((css) => rewriteCssText(css, context.load, context.signal, prefix))),
      Promise.all((render.defs || []).map((spec) => buildDomTree(spec, prefix, context, null))),
      Promise.all(fonts)
    ]);
    context.defs.push(...defs.filter(Boolean));
    rewrittenStyles.forEach((cssText, idx) => {
      if (!cssText) return;
      context.cssRules.push(`#xshot .${prefix}s${idx}{${cssText}}`);
    });
    for (const [pseudoId, kind, styleIdx] of render.pseudos || []) {
      if (kind !== "before" && kind !== "after") continue;
      const cssText = rewrittenStyles[styleIdx];
      if (!cssText) continue;
      context.cssRules.push(`#xshot [data-xshot-p="${prefix}_${pseudoId}"]::${kind}{${cssText}}`);
    }
    context.cssRules.push(...overrides);
    if (!rootEl) return null;

    if (post.extraTranslation) {
      const dark = isDarkColor(render.background || context.background);
      const wrap = document.createElement("div");
      wrap.setAttribute("class", `${prefix}-extra-tr`);
      context.cssRules.push(
        `#xshot .${prefix}-extra-tr{padding:10px 16px 12px;border-top:1px solid ${dark ? "rgb(47,51,54)" : "rgb(239,243,244)"};background:${dark ? "rgba(255,255,255,0.03)" : "rgba(15,20,25,0.02)"};color:${dark ? "rgb(231,233,234)" : "rgb(15,20,25)"};font:15px/1.45 system-ui,sans-serif;}`,
        `#xshot .${prefix}-extra-tr-lbl{font-size:12px;margin-bottom:4px;color:${dark ? "rgb(113,118,123)" : "rgb(83,100,113)"};}`,
        `#xshot .${prefix}-extra-tr-txt{white-space:pre-wrap;overflow-wrap:anywhere;}`
      );
      const lbl = node("div", `${prefix}-extra-tr-lbl`, "译文");
      const txt = directionalText("div", `${prefix}-extra-tr-txt`, post.extraTranslation);
      wrap.append(lbl, txt);
      rootEl.append(wrap);
    }

    return rootEl;
  }

  async function renderFaithfulPosts(snapshot, load, signal) {
    const sheetWidth = Math.max(
      1,
      ...snapshot.posts.map((post) => Number(post.render?.width) || 0)
    );
    const background = snapshot.background ||
      snapshot.posts[0]?.render?.background ||
      (snapshot.theme === "dark" ? "rgb(0, 0, 0)" : "rgb(255, 255, 255)");
    const pad = snapshot.cardPadding ? 20 : 0;
    const sheetDark = snapshot.theme === "dark" || isDarkColor(background);
    const outerBg = snapshot.cardPadding
      ? (sheetDark ? "rgb(13, 17, 21)" : "rgb(238, 242, 245)")
      : background;
    const assetsStart = now();
    const stats = { fontsMs: 0, fontCached: 0 };
    const context = {
      load,
      signal,
      background,
      cssRules: [
        `#xshot{margin:0;padding:${pad}px;box-sizing:border-box;display:flex;flex-direction:column;width:${sheetWidth + pad * 2}px;background:${sanitizeCssDeclarations(outerBg)};color:rgb(0,0,0);direction:ltr;}`,
        "#xshot *::-webkit-scrollbar{display:none!important;}"
      ],
      defs: [],
      fontJobs: new Map(),
      stats
    };
    if (snapshot.cardPadding) {
      context.cssRules.push(
        `#xshot .x-shot-card-frame{display:flex;flex-direction:column;width:100%;border-radius:16px;overflow:hidden;box-shadow:0 0 0 1px ${sheetDark ? "rgb(47, 51, 54)" : "rgb(207, 217, 222)"};background:${sanitizeCssDeclarations(background)};}`
      );
    }

    // Limit simultaneous cards and preserve selection order, including CSS and SVG definitions.
    const cards = new Array(snapshot.posts.length);
    let next = 0;
    async function renderNext() {
      while (next < cards.length) {
        signal.throwIfAborted();
        const i = next++;
        const post = snapshot.posts[i];
        const local = { ...context, cssRules: [], defs: [] };
        const card = await renderCardEntry(post, post.render, `p${i}`, local, {
          addDivider: Boolean(snapshot.multi && i < cards.length - 1)
        });
        cards[i] = { card, cssRules: local.cssRules, defs: local.defs };
      }
    }
    await Promise.all(Array.from({ length: Math.min(CARD_CONCURRENCY, cards.length) }, renderNext));
    const cardNodes = [];
    for (const { card, cssRules, defs } of cards) {
      if (card) cardNodes.push(card);
      context.cssRules.push(...cssRules);
      context.defs.push(...defs);
    }
    if (!cardNodes.length) throw new Error("没有可截图的帖子内容");

    const loadedFonts = (await Promise.all(context.fontJobs.values())).filter(Boolean);
    const assetsMs = roundMs(now() - assetsStart);
    const sheet = document.createElement("main");
    sheet.id = "xshot";
    const styleEl = document.createElement("style");
    styleEl.textContent = [...loadedFonts, ...context.cssRules].join("\n");
    sheet.append(styleEl);

    if (context.defs.length) {
      const defSvg = document.createElementNS(SVG_NS, "svg");
      defSvg.setAttribute("width", "0");
      defSvg.setAttribute("height", "0");
      defSvg.setAttribute("aria-hidden", "true");
      defSvg.setAttribute("style", "position:absolute;width:0;height:0;overflow:hidden;");
      const defsEl = document.createElementNS(SVG_NS, "defs");
      defsEl.append(...context.defs);
      defSvg.append(defsEl);
      sheet.append(defSvg);
    }
    if (snapshot.cardPadding) {
      const frame = node("div", "x-shot-card-frame");
      frame.append(...cardNodes);
      sheet.append(frame);
    } else {
      sheet.append(...cardNodes);
    }

    const measureStart = now();
    let tempFontStyle = null;
    try {
      if (loadedFonts.length && document.head) {
        tempFontStyle = document.createElement("style");
        tempFontStyle.textContent = loadedFonts.join("\n");
        document.head.append(tempFontStyle);
        await Promise.race([
          document.fonts?.ready || Promise.resolve(),
          new Promise((resolve) => setTimeout(resolve, 500))
        ]);
      }
      signal.throwIfAborted();
      // Firefox can still report zero intrinsic height for the last detached
      // images after their data URLs have been decoded by createImageBitmap.
      const pending = Array.from(sheet.querySelectorAll?.("img[src]") || [])
        .filter(image => image.complete === false && !image.naturalWidth);
      if (pending.length) {
        await Promise.all(pending.map(image => loadImage(null, signal, image)));
      }
      const logical = measure(sheet);
      return {
        sheet,
        logical,
        background: outerBg,
        timings: {
          assetsMs,
          fontsMs: roundMs(stats.fontsMs),
          measureMs: roundMs(now() - measureStart),
          fontCount: context.fontJobs.size,
          fontCached: stats.fontCached
        }
      };
    } finally {
      tempFontStyle?.remove();
    }
  }

  function measure(sheet) {
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:-10000px;top:0;visibility:hidden;pointer-events:none";
    const shadow = host.attachShadow({ mode: "closed" });
    shadow.append(sheet);
    document.body.append(host);
    try {
      const bounds = sheet.getBoundingClientRect();
      return { width: Math.max(1, Math.ceil(bounds.width)), height: Math.max(1, Math.ceil(bounds.height)) };
    } finally {
      host.remove();
    }
  }

  function serializeSheetSvg(sheet, logical, width, height) {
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
    return new XMLSerializer().serializeToString(svg)
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff\uD800-\uDFFF]/gu, "\ufffd");
  }

  function encodeSvgDataUrl(xml, fullEncode = false) {
    // A blob URL containing foreignObject taints the canvas in Chrome.
    if (fullEncode) return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml);
    // Escape non-ASCII, control, whitespace, and URL-significant chars while keeping Base64 compact.
    // encodeURIComponent leaves "'" unescaped per RFC 3986, so encode it explicitly.
    const encoded = xml.replace(/[^\x20-\x7e]|[%#?<>"{}|\\^'\s]/g, (ch) =>
      ch === "'" ? "%27" : encodeURIComponent(ch)
    );
    return "data:image/svg+xml;charset=utf-8," + encoded;
  }

  async function loadSheetImage(sheet, logical, width, height, signal) {
    const xml = serializeSheetSvg(sheet, logical, width, height);
    try {
      return await loadImage(encodeSvgDataUrl(xml, false), signal);
    } catch {
      signal.throwIfAborted();
      try {
        return await loadImage(encodeSvgDataUrl(xml, true), signal);
      } catch {
        signal.throwIfAborted();
        throw new Error("无法渲染帖子画面（SVG 解码失败），请重试");
      }
    }
  }

  return async function xShotRenderPostSnapshot(snapshot, signal, encodeImage, formatOptions = {}) {
    signal?.throwIfAborted();
    if (!Array.isArray(snapshot?.posts) || !snapshot.posts.length) throw new Error("没有可截图的帖子内容");
    const work = new AbortController();
    const abort = () => work.abort(signal.reason);
    signal?.addEventListener("abort", abort, { once: true });
    const renderStart = now();
    let canvas;
    try {
      const images = new Map();
      let imageCount = 0;
      let slowestImageMs = 0;
      let reusedImages = 0;
      const readRaster = async (src, allowSvg, needDimensions) => {
        const cached = snapshot.pageImages?.[src];
        if (typeof cached === "string" && cached.startsWith("data:image/") &&
            /^https:\/\/pbs\.twimg\.com\/(?:media|profile_images)\//.test(src)) {
          try {
            const raster = await loadRaster(cached, work.signal, false, needDimensions);
            reusedImages++;
            return raster;
          } catch {
            work.signal.throwIfAborted();
          }
        }
        return loadRaster(src, work.signal, allowSvg, needDimensions);
      };
      const load = (src, allowSvg = false, needDimensions = true) => {
        const key = `${allowSvg ? "1" : "0"}:${src}`;
        if (!images.has(key)) {
          imageCount += 1;
          // Per-render deduplication must not retain an entire long thread.
          if (images.size >= MAX_IMAGE_CACHE_ENTRIES) images.delete(images.keys().next().value);
          // Requests overlap. Track the longest wait (including retries and decode)
          // without retaining URLs or adding concurrent durations together.
          const started = now();
          images.set(key, readRaster(src, allowSvg, needDimensions).finally(() => {
            slowestImageMs = Math.max(slowestImageMs, now() - started);
          }));
        }
        return images.get(key);
      };

      const useFaithful = snapshot.posts.every((post) => post?.render?.root);
      let sheet;
      let logical;
      let canvasBg = null;
      let stageTimings;

      if (useFaithful) {
        const rendered = await renderFaithfulPosts(snapshot, load, work.signal);
        sheet = rendered.sheet;
        logical = rendered.logical;
        canvasBg = rendered.background;
        stageTimings = rendered.timings;
      } else {
        const assetsStart = now();
        const posts = await Promise.all(snapshot.posts.map((post) =>
          buildPost(post, load, work.signal, false, { hideMetrics: Boolean(snapshot.hideMetrics) })
        ));
        const assetsMs = roundMs(now() - assetsStart);
        work.signal.throwIfAborted();
        const measureStart = now();
        sheet = node("main", "x-shot-share-sheet");
        sheet.dataset.theme = snapshot.theme === "dark" ? "dark" : "light";
        sheet.append(node("style", "", STYLE), ...posts);
        logical = measure(sheet);
        stageTimings = {
          assetsMs,
          fontsMs: 0,
          measureMs: roundMs(now() - measureStart),
          fontCount: 0,
          fontCached: 0
        };
      }

      const baseScale = Math.min(3, Math.max(1, Number(snapshot.dpr) || OUTPUT_SCALE));
      const scale = Math.min(
        baseScale, MAX_SIDE / logical.width, MAX_SIDE / logical.height,
        Math.sqrt(MAX_PIXELS / (logical.width * logical.height))
      );
      const width = Math.max(1, Math.floor(logical.width * scale));
      const height = Math.max(1, Math.floor(logical.height * scale));
      images.clear();
      const svgStart = now();
      const image = await loadSheetImage(sheet, logical, width, height, work.signal);

      canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d", { alpha: false });
      if (!context) throw new Error("无法创建 PNG 画布");
      if (canvasBg) {
        context.fillStyle = canvasBg;
        context.fillRect(0, 0, width, height);
      }
      context.drawImage(image, 0, 0);
      const svgMs = roundMs(now() - svgStart);
      const encodeStart = now();
      const mimeType = formatOptions.mimeType || "image/png";
      const quality = formatOptions.quality;
      const encode = async (type, q) => {
        const blob = await (encodeImage
          ? encodeImage(canvas, work.signal, { mimeType: type, quality: q })
          : new Promise((resolve) => canvas.toBlob(resolve, type, q)));
        work.signal.throwIfAborted();
        if (!blob?.size) throw new Error(type === "image/png" ? "PNG 编码失败" : "图片编码失败");
        // Canvas may silently substitute PNG for an unsupported output type.
        if (blob.type !== type) throw new Error("浏览器不支持所选图片格式，请改用 PNG");
        return blob;
      };
      const blob = await encode(mimeType, quality);
      const extraFormat = formatOptions.extraFormat;
      const downloadBlob = extraFormat?.mimeType && extraFormat.mimeType !== mimeType
        ? await encode(extraFormat.mimeType, extraFormat.quality) : null;
      const encodeMs = roundMs(now() - encodeStart);
      const timings = {
        ...stageTimings,
        svgMs,
        encodeMs,
        totalMs: roundMs(now() - renderStart),
        slowestImageMs: roundMs(slowestImageMs),
        imageCount, reusedImages
      };
      return { ok: true, blob, ...(downloadBlob ? { downloadBlob } : {}), width, height, scaled: scale < baseScale, timings };
    } finally {
      work.abort();
      signal?.removeEventListener("abort", abort);
      if (canvas) canvas.width = canvas.height = 0;
    }
  };
})();
