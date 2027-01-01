(() => {
  if (globalThis.__xShotSnapshotLoaded) return;
  globalThis.__xShotSnapshotLoaded = true;
  const QUOTE_FRAME = '[data-testid="quoteTweet"], [data-slot="embedded-tweet-frame"]';
  const AUTHOR = '[data-testid="User-Name"], [data-slot="post-author"], [data-slot="user-name"]';
  const AVATAR = '[data-post-avatar], [data-testid="Tweet-User-Avatar"], [data-testid^="UserAvatar-Container"], [data-slot="post-avatar"]';
  const PROFILE_IMAGE = 'img[src*="pbs.twimg.com/profile_images/"], img[src*="pbs.twimg.com/default_profile_images/"]';
  const DISPLAY_NAME = '[data-testid="UserDisplayName"], [data-slot="display-name"], [data-slot="post-display-name"]';
  const BODY = '[data-testid="tweetText"], [data-slot="post-text"], [dir="auto"].whitespace-pre-wrap';
  const TRANSLATION = '[data-testid="tweetTranslation"], [data-testid="translatedTweetText"], [data-testid="tweetTextTranslation"], [data-slot="translated-post-text"], [data-slot="post-translation"]';
  const POST_CONTENT = `${AUTHOR}, ${AVATAR}, ${PROFILE_IMAGE}, ${DISPLAY_NAME}, ${BODY}, ${TRANSLATION}, ${QUOTE_FRAME}`;
  const GALLERY_BOUNDARY = `header, ${POST_CONTENT}, time, [role="group"]`;
  const MORE = '[data-testid="tweet-text-show-more-link"], [data-testid="tweetTextShowMore"], [data-slot="post-text-show-more"]';
  const MORE_LABEL = /^(?:show more|read more|显示更多|顯示更多|展开全文|展開全文|查看更多|もっと見る|続きを読む|더 보기|ver más|voir plus|mehr anzeigen)$/i;
  const PHOTO = '[data-testid="tweetPhoto"], [data-slot="post-media-item"]';
  const VIDEO = '[data-testid="videoPlayer"], [data-testid="videoComponent"], [data-slot="post-video"]';
  const LINK_PREVIEW = '[data-testid="card.wrapper"]';
  const RICH_CARD = `${LINK_PREVIEW}, [data-testid="cardPoll"], [role="radiogroup"], [data-testid="twitterArticleReadView"], [data-testid="article-cover-image"], [data-testid="spaces-card"]`;
  const MEDIA_LINK = 'a[href*="/photo/"], a[href*="/video/"]';
  const MEDIA_PATH = /^https:\/\/pbs\.twimg\.com\/(?:media|ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb)\//;
  const HIDDEN = '[hidden], [aria-hidden="true"], .sr-only, .visually-hidden';
  const REPLY_CONTEXT = '[data-testid="replyContext"], [data-testid="replyingTo"], [data-slot="reply-context"], [data-slot="post-reply-context"]';
  const REPLY_LABEL = /^(?:replying to|正在回复|回复给|回覆給|返信先[:：]?)\s*@/i;
  const TRANSIENT_EXCLUDE = '#x-shot-toast, .x-shot-selection-box, #immersive-translate-popup, [data-testid*="hovercard" i], [data-sonner-toaster], [data-sonner-toast], [role="tooltip"], [role="dialog"], .x-shot-transient-hidden, .x-shot-original-media-hidden';
  const SKIP_TAGS = new Set([
    "SCRIPT", "STYLE", "LINK", "META", "BASE", "NOSCRIPT",
    "IFRAME", "OBJECT", "EMBED", "TEMPLATE", "AUDIO", "TEXTAREA"
  ]);
  const SVG_DEF_TAGS = new Set([
    "defs", "linearGradient", "radialGradient", "stop", "clipPath", "mask", "pattern", "symbol", "filter"
  ]);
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
  const REPLACED_TAGS = new Set(["IMG", "SVG", "VIDEO", "CANVAS", "INPUT", "PROGRESS"]);
  const METRICS = [
    ["reply", '[data-testid="reply"], [data-engagement-action="reply"]'],
    ["repost", '[data-testid="retweet"], [data-testid="unretweet"], [data-engagement-action="retweet"], [data-engagement-action="repost"]'],
    ["like", '[data-testid="like"], [data-testid="unlike"], [data-engagement-action="like"]'],
    ["view", '[data-testid="analytics"], [data-testid="viewCount"], [data-engagement-action="view"], a[href$="/analytics"]'],
    ["bookmark", '[data-testid="bookmark"], [data-testid="removeBookmark"], [data-engagement-action="bookmark"]']
  ];
  const COUNT = /\p{Nd}+(?:[.,'’\u00a0\u202f ]\p{Nd}+)*(?:[ \u00a0\u202f]?(?:[KMB](?![\p{L}\p{N}])|万|萬|億|亿|천|만))?/iu;
  const WORK_TIMEOUT = 8000;
  const MAX_FONTS = 24;
  const MAX_DEFS = 50;

  const INHERITED_PROPS = new Set([
    "border-collapse", "border-spacing", "caption-side", "clip-rule", "color",
    "color-interpolation", "color-interpolation-filters", "color-scheme", "direction", "empty-cells",
    "fill", "fill-opacity", "fill-rule", "font-family", "font-feature-settings",
    "font-kerning", "font-optical-sizing", "font-palette", "font-size",
    "font-size-adjust", "font-stretch", "font-style", "font-synthesis-small-caps",
    "font-synthesis-style", "font-synthesis-weight", "font-variant-alternates",
    "font-variant-caps", "font-variant-east-asian", "font-variant-emoji",
    "font-variant-ligatures", "font-variant-numeric", "font-variant-position",
    "font-variation-settings", "font-weight", "hyphenate-character", "hyphens",
    "image-rendering", "letter-spacing", "line-break", "line-height",
    "list-style-image", "list-style-position", "list-style-type",
    "marker-end", "marker-mid", "marker-start", "overflow-wrap", "paint-order",
    "quotes", "shape-rendering", "stroke", "stroke-dasharray", "stroke-dashoffset",
    "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "stroke-opacity",
    "stroke-width", "tab-size", "text-align", "text-align-last", "text-anchor",
    "text-autospace", "text-emphasis-color", "text-emphasis-position",
    "text-emphasis-style", "text-indent", "text-justify", "text-orientation",
    "text-rendering", "text-shadow", "text-spacing-trim", "text-transform",
    "text-underline-position", "text-wrap-mode", "text-wrap-style", "visibility",
    "white-space-collapse", "word-break", "word-spacing", "writing-mode",
    "-webkit-font-smoothing", "-webkit-text-fill-color",
    "-webkit-text-stroke-color", "-webkit-text-stroke-width"
  ]);

  const SVG_ONLY_PROPS = new Set([
    "clip-rule", "color-interpolation", "color-interpolation-filters",
    "cx", "cy", "d", "fill", "fill-opacity", "fill-rule",
    "flood-color", "flood-opacity", "lighting-color",
    "marker-end", "marker-mid", "marker-start", "paint-order",
    "r", "rx", "ry", "shape-rendering", "stop-color", "stop-opacity",
    "stroke", "stroke-dasharray", "stroke-dashoffset", "stroke-linecap",
    "stroke-linejoin", "stroke-miterlimit", "stroke-opacity", "stroke-width",
    "text-anchor", "vector-effect", "x", "y"
  ]);

  const SKIP_PHYSICAL_LOGICAL = new Set([
    "all", "content", "src", "inline-size", "block-size",
    "min-inline-size", "max-inline-size", "min-block-size", "max-block-size",
    "margin-inline-start", "margin-inline-end", "margin-block-start", "margin-block-end",
    "padding-inline-start", "padding-inline-end", "padding-block-start", "padding-block-end",
    "inset-inline-start", "inset-inline-end", "inset-block-start", "inset-block-end",
    "border-inline-start-width", "border-inline-start-style", "border-inline-start-color",
    "border-inline-end-width", "border-inline-end-style", "border-inline-end-color",
    "border-block-start-width", "border-block-start-style", "border-block-start-color",
    "border-block-end-width", "border-block-end-style", "border-block-end-color",
    "border-start-start-radius", "border-start-end-radius",
    "border-end-start-radius", "border-end-end-radius",
    "contain-intrinsic-inline-size", "contain-intrinsic-block-size",
    "overflow-inline", "overflow-block", "scrollbar-color", "scrollbar-gutter",
    "page", "orphans", "widows", "speak",
    "cursor", "pointer-events", "user-select", "touch-action", "caret-color",
    "resize", "will-change", "content-visibility", "timeline-scope",
    "position-anchor", "position-area", "position-try-fallbacks", "position-try-order",
    "position-visibility", "interactivity", "reading-flow", "reading-order",
    "field-sizing", "interpolate-size"
  ]);

  const SKIP_PREFIXES = [
    "--", "animation-", "transition-", "scroll-", "overscroll-",
    "contain", "view-transition-", "anchor-", "break-", "math-", "ruby-",
    "font-synthesis-"
  ];

  const KEEP_WEBKIT = new Set([
    "-webkit-line-clamp", "-webkit-box-orient", "-webkit-text-fill-color",
    "-webkit-text-stroke-color", "-webkit-text-stroke-width",
    "-webkit-background-clip", "-webkit-font-smoothing"
  ]);

  const SKIP_EXPLICIT = new Set([
    "width", "height", "outline-style", "outline-width", "outline-color", "outline-offset"
  ]);
  const BORDER_EDGES = ["top", "right", "bottom", "left"];
  const BORDER_EDGE_PROPS = new Set(BORDER_EDGES.flatMap((edge) =>
    ["width", "style", "color"].map((part) => `border-${edge}-${part}`)));
  const TEXT_PAINT_PROPS = new Set(["color", "-webkit-text-fill-color"]);
  const GUARD_PROPS = [
    "position", "display", "transform", "perspective", "offset-path",
    "text-decoration-line", "background-image", "-webkit-text-stroke-width",
    "column-rule-style", "text-emphasis-style", "-webkit-line-clamp",
    "-webkit-box-orient", "overflow-y"
  ];
  const POS_PROPS = new Set(["top", "right", "bottom", "left"]);
  const TEXT_DEC_PROPS = new Set([
    "text-decoration-color", "text-decoration-style",
    "text-decoration-thickness", "text-underline-offset"
  ]);
  const BG_SUB_PROPS = new Set([
    "background-position", "background-position-x", "background-position-y",
    "background-size", "background-repeat", "background-origin", "background-attachment"
  ]);
  const OFFSET_SUB_PROPS = new Set(["offset-anchor", "offset-position"]);

  let cachedVisualProps = null;
  let cachedHtmlProps = null;

  function statusIdFromHref(href) {
    if (typeof xShotStatusId === "function") return xShotStatusId(href);
    if (!href) return null;
    try {
      const url = new URL(href, location.href);
      if (!/^(?:www\.)?(?:x\.com|twitter\.com)$/.test(url.hostname)) return null;
      return url.pathname.match(/^\/(?:[^/]+|i\/web)\/status\/(\d+)\/?$/)?.[1] ?? null;
    } catch {
      return null;
    }
  }

  function findStandaloneWrapper(article, selector) {
    const wrapper = article?.parentElement?.closest?.(selector);
    if (!wrapper || wrapper.closest?.("article") || wrapper.matches?.("main")) return null;
    const row = article.closest?.('[data-testid="cellInnerDiv"], li, main');
    if (row && wrapper.contains && !row.contains(wrapper)) return null;
    for (const post of wrapper.querySelectorAll?.("article") || []) {
      if (!article.contains?.(post)) return null;
    }
    return wrapper;
  }

  function postLinkWrapper(article) {
    if (typeof xShotPostLink === "function") return xShotPostLink(article);
    const link = findStandaloneWrapper(
      article,
      '[role="link"][data-href]:not([data-slot="embedded-tweet-frame"]):not([data-testid="quoteTweet"]), [role="article"][data-href]:not([data-slot="embedded-tweet-frame"]):not([data-testid="quoteTweet"])'
    );
    return statusIdFromHref(link?.getAttribute("data-href")) ? link : null;
  }

  function readArticleId(article) {
    if (typeof getStatusId === "function") return getStatusId(article);
    const link = postLinkWrapper(article);
    if (link) return statusIdFromHref(link.getAttribute("data-href"));
    for (const anchor of article.querySelectorAll('a[href*="/status/"]')) {
      const id = statusIdFromHref(anchor.getAttribute("href"));
      if (id) return id;
    }
    return null;
  }

  function resolvePostBox(article) {
    if (!article) return article;
    if (typeof xShotPostBox === "function") return xShotPostBox(article);
    const postLink = postLinkWrapper(article);
    const padded = findStandaloneWrapper(article, ".px-horizontal.py-vertical");
    if (padded && (!postLink || padded.contains?.(postLink))) return padded;
    return postLink || article;
  }

  function composedParent(node) {
    if (typeof xShotComposedParent === "function") return xShotComposedParent(node);
    if (!node) return null;
    if (node.parentElement) return node.parentElement;
    const parent = node.parentNode;
    return (parent && (parent.host || parent._host)) || null;
  }

  function composedClosest(node, selector) {
    if (typeof xShotComposedClosest === "function") return xShotComposedClosest(node, selector);
    for (let cur = node; cur; cur = composedParent(cur)) {
      if (cur.nodeType === 1 && cur.matches?.(selector)) return cur;
    }
    return null;
  }

  function composedContains(ancestor, node) {
    if (typeof xShotComposedContains === "function") return xShotComposedContains(ancestor, node);
    if (!ancestor || !node) return false;
    if (ancestor.contains?.(node)) return true;
    for (let cur = node; cur; cur = composedParent(cur)) {
      if (cur === ancestor) return true;
    }
    return false;
  }

  function deepQueryAll(root, selector) {
    if (typeof xShotDeepQueryAll === "function") return xShotDeepQueryAll(root, selector);
    if (!root) return [];
    if (!root.childNodes && !root.shadowRoot && typeof root.querySelectorAll === "function") {
      return Array.from(root.querySelectorAll(selector));
    }
    const results = [];
    const visit = (node) => {
      if (node.shadowRoot) visit(node.shadowRoot);
      for (const child of node.childNodes || []) {
        if (child.nodeType === 1) {
          if (child.matches?.(selector)) results.push(child);
          visit(child);
        }
      }
    };
    visit(root);
    return results;
  }

  function deepQuery(root, selector) {
    if (typeof xShotDeepQuery === "function") return xShotDeepQuery(root, selector);
    if (!root) return null;
    if (!root.childNodes && !root.shadowRoot && typeof root.querySelector === "function") {
      return root.querySelector(selector);
    }
    const visit = (node) => {
      if (node.shadowRoot) {
        const hit = visit(node.shadowRoot);
        if (hit) return hit;
      }
      for (const child of node.childNodes || []) {
        if (child.nodeType === 1) {
          if (child.matches?.(selector)) return child;
          const hit = visit(child);
          if (hit) return hit;
        }
      }
      return null;
    };
    return visit(root);
  }

  function isAllowedAssetHost(hostname) {
    const host = (hostname || "").toLowerCase();
    return host === "x.com" || host === "www.x.com" ||
      host === "twitter.com" || host === "www.twitter.com" ||
      host === "twimg.com" || host.endsWith(".twimg.com");
  }

  function readText(element, excluded) {
    if (!element) return "";
    let result = "";
    function visit(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        result += node.nodeValue;
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE || node === excluded || node.matches(`${HIDDEN}, ${MORE}, script, style, svg`)) return;
      if (node.localName === "br") result += "\n";
      else if (node.localName === "img") result += node.alt;
      else {
        const paragraph = node !== element && node.matches("div, p, li, h1, h2, h3, h4, h5, h6, blockquote, pre");
        if (paragraph && result && !result.endsWith("\n")) result += "\n";
        for (const child of node.childNodes) visit(child);
        if (paragraph && result && !result.endsWith("\n")) result += "\n";
      }
    }
    visit(element);
    return result.replace(/\r\n?/g, "\n").trim();
  }

  function compactText(element) {
    return readText(element).replace(/\s+/g, " ");
  }

  function assetUrl(source) {
    if (!source) return "";
    if (/^data:image\/(?:png|apng|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z\d+/]+=*$/i.test(source)) return source;
    try {
      const url = new URL(source, location.href);
      if (url.protocol !== "https:" || !isAllowedAssetHost(url.hostname) || url.port || url.username || url.password) return "";
      url.hash = "";
      return url.href;
    } catch {
      return "";
    }
  }

  function bestSrcsetUrl(srcset) {
    if (!srcset) return "";
    let bestUrl = "";
    let bestScore = -1;
    // Split on comma followed by whitespace so commas inside URL paths stay intact.
    for (const part of srcset.trim().split(/,\s+/)) {
      const tokens = part.trim().split(/\s+/);
      const rawUrl = tokens[0]?.replace(/,$/, "");
      const candidate = assetUrl(rawUrl);
      if (!candidate) continue;
      const descriptor = tokens[1] || "";
      const match = descriptor.match(/^(\d+(?:\.\d+)?)([wx])$/i);
      const score = match
        ? (match[2].toLowerCase() === "w" ? Number(match[1]) : Number(match[1]) * 1000)
        : 0;
      if (score >= bestScore) {
        bestScore = score;
        bestUrl = candidate;
      }
    }
    return bestUrl;
  }

  function imageUrl(image) {
    if (!image) return "";
    const src = assetUrl(image.getAttribute("data-src")) || assetUrl(image.currentSrc) || assetUrl(image.getAttribute("src"));
    if (src && !src.startsWith("data:")) return src;
    const srcset = image.getAttribute("data-srcset") || image.getAttribute("srcset") ||
      image.closest("picture")?.querySelector("source[srcset]")?.getAttribute("srcset");
    const candidate = bestSrcsetUrl(srcset);
    if (!src || MEDIA_PATH.test(candidate)) return candidate;
    // A lazy loader may install a tracking pixel before decoding the real photo.
    if ((image.naturalWidth === 1 && image.naturalHeight === 1 && image.currentSrc === src) ||
        /^data:image\/(?:gif;base64,R0lGOD[ld]hAQABAA|png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB)/i.test(src)) return "";
    return src;
  }

  function quoteFrame(root, composers) {
    const article = root.closest("article");
    const inCard = (node) => node.parentElement?.closest("article") === article &&
      !composers.some(row => row.contains(node));
    const marked = Array.from(root.querySelectorAll(QUOTE_FRAME)).find(inCard);
    if (marked) return marked;
    return Array.from(root.querySelectorAll('[role="link"]')).find((node) => inCard(node) &&
      node.querySelector(`${AUTHOR}, ${AVATAR}`) && node.querySelector(BODY) &&
      (statusIdFromHref(framePermalink(node)) || node.querySelector('a[href*="/status/"] time, a[href*="/status/"][aria-hidden="true"]')));
  }

  function framePermalink(frame) {
    return frame?.getAttribute("data-href") || frame?.getAttribute("href");
  }

  function cardId(root, frame, links) {
    const id = statusIdFromHref(framePermalink(frame)) || (root.matches("article") && readArticleId(root));
    if (id) return id;
    const ids = new Set(links.map((link) => statusIdFromHref(link.getAttribute("href"))).filter(Boolean));
    return ids.size === 1 ? ids.values().next().value : null;
  }

  function profileHandle(href, isPost) {
    if (!href) return "";
    try {
      const url = new URL(href, location.href);
      if (!/^(?:www\.)?(?:x\.com|twitter\.com)$/.test(url.hostname)) return "";
      const match = url.pathname.match(isPost ? /^\/([\w]{1,15})\/status\/\d+\/?$/ : /^\/([\w]{1,15})\/?$/);
      return match ? `@${match[1]}` : "";
    } catch {
      return "";
    }
  }

  function readAuthor(own, body, permalink) {
    const author = own(AUTHOR)[0];
    const avatarImage = own(`${AVATAR}, ${PROFILE_IMAGE}`)
      .map((el) => (el.matches("img") ? el : el.querySelector("img")))
      .find((img) => Boolean(imageUrl(img)));
    const statusHandle = profileHandle(permalink, true);
    const profileLinks = own("a[href]").filter((link) => {
      const handle = profileHandle(link.getAttribute("href"));
      if (!handle || link.closest(HIDDEN)) return false;
      if (author?.contains(link)) return true;
      return (!statusHandle || statusHandle.toLowerCase() === handle.toLowerCase()) &&
        (!body || Boolean(link.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING));
    });
    const authorParts = Array.from(author?.querySelectorAll("span") || []).map(compactText);
    const handle = [...profileLinks.map(compactText), ...authorParts].find((text) => /^@\w{1,15}$/.test(text)) ||
      statusHandle || profileHandle(profileLinks[0]?.getAttribute("href"));
    const displayName = own(DISPLAY_NAME)[0];
    const linkedName = profileLinks.map(compactText).find((text) => text && !/^@\w{1,15}$/.test(text));
    const authorName = handle && compactText(author).split(handle)[0].trim();
    const name = compactText(displayName) || linkedName || authorName || "";
    return { name, handle, avatar: imageUrl(avatarImage) };
  }

  function readMetrics(own) {
    return METRICS.flatMap(([label, selector]) => {
      for (const button of own(selector)) {
        if (button.closest(HIDDEN) || !button.getClientRects().length) continue;
        const value = [readText(button), button.getAttribute("aria-label"), button.getAttribute("title")]
          .map((text) => text?.match(COUNT)?.[0]).find(Boolean);
        if (value) return [{ label, value }];
      }
      return [];
    });
  }

  function moreControl(own, body, postId) {
    const buttons = own(MORE).filter((node) => !node.closest(HIDDEN) && node.getClientRects().length);
    if (buttons.length || !body) return buttons[0];
    return own('button, a, [role="button"]').find((node) => {
      const adjacent = body.contains(node) || body.nextElementSibling === node || node.parentElement?.previousElementSibling === body;
      if (!adjacent || node.closest(HIDDEN) || !node.getClientRects().length || !MORE_LABEL.test(compactText(node))) return false;
      // Ignore adjacent navigation links (e.g. a recommendation's "Show more").
      const href = node.closest("a[href]")?.getAttribute("href");
      return !href || href.startsWith("#") || Boolean(postId && statusIdFromHref(href) === postId);
    });
  }

  function mediaPermalink(link) {
    if (!link) return null;
    const href = link.getAttribute("href");
    const match = href?.match(/^(.*\/status\/\d+)\/(photo|video)\/(\d+)(?:[/?#]|$)/);
    const id = match && statusIdFromHref(match[1]);
    return id ? { id, slot: `${match[2]}/${match[3]}`, video: match[2] === "video" } : null;
  }

  function horizontalScroller(node, root) {
    if (typeof xShotHorizontalScroller === "function") return xShotHorizontalScroller(node, root);
    for (let parent = composedParent(node); parent && parent !== root; parent = composedParent(parent)) {
      if (parent.clientWidth && parent.scrollWidth > parent.clientWidth + 4 &&
          ["auto", "scroll", "hidden"].includes(getComputedStyle(parent).overflowX)) return parent;
    }
    return null;
  }

  function hasRenderableMedia(element) {
    if (!element) return false;
    const hasMediaEl = deepQueryAll(element, "img, video").some((m) =>
      m.localName === "video" || (!m.matches(PROFILE_IMAGE) && !composedClosest(m, AVATAR)));
    return hasMediaEl || Boolean(backgroundImage(element));
  }

  function mediaContainerForLink(link, root) {
    if (!link || hasRenderableMedia(link)) return link;
    let cur = link.parentElement;
    for (let depth = 0; depth < 3 && cur && cur !== root && composedContains(root, cur); depth++, cur = cur.parentElement) {
      if (cur.matches?.(GALLERY_BOUNDARY) || cur.querySelector?.(GALLERY_BOUNDARY)) break;
      if (cur.querySelectorAll?.(MEDIA_LINK).length !== 1) break;
      if (hasRenderableMedia(cur)) return cur;
    }
    return link;
  }

  function mediaElementIn(container) {
    if (!container) return { image: null, video: null };
    const video = container.matches?.("video") ? container : deepQuery(container, "video");
    const image = container.matches?.("img")
      ? container
      : (deepQueryAll(container, "img").find((img) => !img.matches(PROFILE_IMAGE) && !composedClosest(img, AVATAR)) || null);
    return { image, video };
  }

  function carouselSlideFor(container, scroller) {
    let slide = container;
    while (slide?.parentElement && slide.parentElement !== scroller &&
           slide.parentElement.querySelectorAll?.(MEDIA_LINK).length === 1 &&
           !slide.parentElement.matches?.(GALLERY_BOUNDARY) &&
           !slide.parentElement.querySelector?.(GALLERY_BOUNDARY)) {
      slide = slide.parentElement;
    }
    return slide;
  }

  function backgroundImage(node) {
    for (const element of [node, ...node.querySelectorAll('[style*="background-image"]')]) {
      const url = getComputedStyle(element).backgroundImage.match(/^url\(["']?(.*?)["']?\)$/)?.[1];
      const src = assetUrl(url);
      if (src) return src;
    }
    return "";
  }

  // A mounted slide can expose its CDN URL before X inserts the actual img.
  // Never treat a status link or an arbitrary data attribute as a raster URL.
  function lazyPhotoUrl(node) {
    const holder = deepQuery(node, "[data-src], [data-image-url], [data-srcset]");
    for (const el of [node, holder]) {
      if (!el) continue;
      const src = assetUrl(el.getAttribute("data-src")) || assetUrl(el.getAttribute("data-image-url")) ||
        bestSrcsetUrl(el.getAttribute("data-srcset"));
      if (MEDIA_PATH.test(src)) return src;
    }
    return "";
  }

  // Use only the detail page's own metadata, never a neighbouring post or quote.
  function detailPhotoSources(id, options) {
    if (!id || id !== options.workPostId || statusIdFromHref(location.href) !== id) return null;
    const photos = { ...options.photoSources };
    // A hidden page may not run the observer that mounts the photo. Read
    // structured data only for the exact status, preserving image indexes.
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      if (script.textContent.length > 256000) continue;
      let data;
      try { data = JSON.parse(script.textContent); } catch { continue; }
      const records = Array.isArray(data?.["@graph"]) ? data["@graph"] : [data];
      for (const record of records) {
        if (record?.["@type"] !== "SocialMediaPosting") continue;
        const url = record.url || record.mainEntityOfPage?.["@id"] || record["@id"];
        if (statusIdFromHref(url) !== id) continue;
        const images = Array.isArray(record.image) ? record.image : [record.image];
        images.forEach((item, i) => {
          const src = typeof item === "string" ? item : item?.contentUrl || item?.url;
          if (typeof src === "string" && MEDIA_PATH.test(src)) photos["photo/" + (i + 1)] ||= src;
        });
      }
    }
    const canonical = document.querySelector('meta[property="og:url"]')?.content;
    if (!photos["photo/1"] && statusIdFromHref(canonical) === id) {
      const src = document.querySelector('meta[property="og:image"]')?.content;
      if (MEDIA_PATH.test(src)) photos["photo/1"] = src;
    }
    return photos;
  }

  function readMedia(own, root, id, ownDeep = own, sources = null) {
    const seen = new Set();
    const entries = [];
    const linkMap = new Map();
    for (const link of ownDeep(MEDIA_LINK)) {
      const permalink = mediaPermalink(link);
      if (!permalink || (id && permalink.id !== id)) continue;
      if (composedClosest(link, HIDDEN) || composedClosest(link, BODY)) continue;
      const container = mediaContainerForLink(link, root);
      if (!linkMap.has(container)) linkMap.set(container, { link, permalink });
    }
    const findMappedContainer = (el) => {
      for (let cur = el; cur && cur !== root; cur = composedParent(cur)) {
        if (linkMap.has(cur)) return cur;
      }
      return linkMap.has(el) ? el : null;
    };
    for (const candidate of ownDeep(`${MEDIA_LINK}, ${PHOTO}, ${VIDEO}, img, video`)) {
      const mapped = findMappedContainer(candidate);
      let node;
      let permalink;
      let kind = null;
      if (mapped) {
        node = mapped;
        permalink = linkMap.get(mapped).permalink;
      } else {
        const link = composedClosest(candidate, MEDIA_LINK);
        permalink = mediaPermalink(link);
        if (permalink && id && permalink.id !== id) continue;
        kind = composedClosest(candidate, `${PHOTO}, ${VIDEO}`);
        node = (permalink && composedContains(root, link) && link) ||
          (kind && composedContains(root, kind) && kind) || candidate;
      }
      if (seen.has(node) || composedClosest(node, HIDDEN)) continue;
      let scroller = horizontalScroller(node, root);
      // A narrow player clips its wide control bar. It is not a separate
      // carousel when a surrounding track owns the actual slides.
      if (scroller && getComputedStyle(scroller).overflowX === "hidden" &&
          scroller.querySelectorAll("video").length === 1 && !scroller.querySelector(MEDIA_LINK)) {
        scroller = horizontalScroller(scroller, root) || scroller;
      }
      // XDS mounts both a <video poster> and a separate thumbnail in the
      // same slide. Group by slide, not URL (two slides may share a poster).
      if (scroller && !permalink && (node.localName === "video" || kind ||
          (node.localName === "img" && MEDIA_PATH.test(imageUrl(node))))) {
        let slide = node;
        while (slide.parentElement && slide.parentElement !== scroller) slide = slide.parentElement;
        if (slide.parentElement === scroller && slide.querySelectorAll("video").length === 1 &&
            !slide.querySelector(MEDIA_LINK)) node = slide;
        if (seen.has(node)) continue;
      }
      const { image, video } = mediaElementIn(node);
      const imageSrc = imageUrl(image);
      const videoMedia = Boolean(video || permalink?.video || node.matches(VIDEO) || deepQuery(node, VIDEO));
      if (!permalink && !kind && !videoMedia && !MEDIA_PATH.test(imageSrc)) continue;
      if (composedClosest(node, BODY)) continue;
      seen.add(node);
      const lazySrc = !videoMedia && (!imageSrc || imageSrc.startsWith("data:")) ? lazyPhotoUrl(node) : "";
      const src = (videoMedia && assetUrl(video?.getAttribute("poster"))) || lazySrc || imageSrc || backgroundImage(node);
      // X sometimes pairs an invisible img with a visible CSS background.
      // Replace the placeholder only when there is no actual painted photo.
      const style = !videoMedia && image && MEDIA_PATH.test(src) && getComputedStyle(image);
      const unpainted = style && style.display !== "none" &&
        (style.opacity === "0" || style.visibility === "hidden") && !MEDIA_PATH.test(backgroundImage(node));
      const hasVisualFrame = Boolean(video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0);
      const alt = image?.alt?.trim() || video?.getAttribute("aria-label") || (videoMedia ? "视频封面" : "帖子图片");
      entries.push({
        node, src, alt, videoMedia, hasVisualFrame, slot: permalink?.slot,
        replacePlaceholder: Boolean(unpainted || (lazySrc && lazySrc !== imageSrc)),
        width: image?.naturalWidth || video?.videoWidth, height: image?.naturalHeight || video?.videoHeight, scroller
      });
    }
    if (sources) applyPhotoSources(entries, sources);
    return entries;
  }

  function applyPhotoSources(entries, sources) {
    for (const entry of entries) {
      if (entry.src || entry.videoMedia) continue;
      const single = entries.length === 1 && !entry.scroller && Object.keys(sources).length === 1;
      const slot = entry.slot || (single ? "photo/1" : null);
      const src = slot && assetUrl(sources[slot]);
      if (!src?.startsWith("https://pbs.twimg.com/media/")) continue;
      entry.src = src;
      entry.replacePlaceholder = true;
    }
  }

  function assetKey(src) {
    if (typeof xShotNormalizeMediaKey === "function") return xShotNormalizeMediaKey(src);
    if (src.startsWith("data:")) return src;
    const url = new URL(src);
    url.searchParams.delete("name");
    url.searchParams.sort();
    return url.href;
  }

  function mediaImages(entries) {
    const seen = new Set();
    return entries.flatMap(({ src, alt, slot }) => {
      // Different slide positions can legitimately reference the same CDN asset.
      if (!src || (slot && seen.has(slot))) return [];
      if (slot) seen.add(slot);
      return [slot ? { src, alt, slot } : { src, alt }];
    });
  }

  function parseRgbaColor(color) {
    if (!color || color === "transparent") return null;
    const numbers = color.match(/[\d.]+/g);
    if (!numbers || numbers.length < 3) return null;
    const [r, g, b] = numbers.slice(0, 3).map(Number);
    let a = numbers.length >= 4 ? Number(numbers[3]) : 1;
    if (color.includes("%") && numbers[3] !== undefined && color.trim().endsWith("%)")) a /= 100;
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b) || !Number.isFinite(a) || a <= 0) return null;
    return [r, g, b, Math.min(1, a)];
  }

  function xShotReadPostBackground(element) {
    const layers = [];
    const seen = new Set();
    function collectFrom(start) {
      for (let cur = start; cur && cur.nodeType === Node.ELEMENT_NODE; cur = cur.parentElement) {
        if (seen.has(cur)) break;
        seen.add(cur);
        const parsed = parseRgbaColor(getComputedStyle(cur).backgroundColor);
        if (!parsed) continue;
        layers.push(parsed);
        if (parsed[3] >= 0.999) return true;
      }
      return false;
    }
    let opaque = false;
    if (element?.isConnected) opaque = collectFrom(element);
    if (!opaque) {
      for (const fallback of [document.querySelector('[data-testid="primaryColumn"], main'), document.body, document.documentElement]) {
        if (fallback && collectFrom(fallback)) {
          opaque = true;
          break;
        }
      }
    }
    const rootScheme = (document.documentElement ? getComputedStyle(document.documentElement).colorScheme : "") || "";
    const prefersDark = rootScheme.trim().startsWith("dark") || rootScheme.trim() === "dark";
    let [r, g, b] = prefersDark ? [0, 0, 0] : [255, 255, 255];
    for (let i = layers.length - 1; i >= 0; i--) {
      const [lr, lg, lb, la] = layers[i];
      if (la >= 0.999) {
        r = lr; g = lg; b = lb;
      } else {
        r = Math.round(lr * la + r * (1 - la));
        g = Math.round(lg * la + g * (1 - la));
        b = Math.round(lb * la + b * (1 - la));
      }
    }
    return `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;
  }

  function xShotReadPostTheme() {
    const bg = xShotReadPostBackground();
    const [r, g, b] = bg.match(/[\d.]+/g).map(Number);
    return r * 0.2126 + g * 0.7152 + b * 0.0722 < 128 ? "dark" : "light";
  }

  function resolveWrapperBorderBottom(cardBox) {
    const cardStyle = getComputedStyle(cardBox);
    if (parseFloat(cardStyle.borderBottomWidth) > 0 && cardStyle.borderBottomStyle !== "none") return "";
    const cardRect = cardBox.getBoundingClientRect();
    let ancestor = cardBox.parentElement;
    for (let depth = 0; ancestor && depth < 3; depth++, ancestor = ancestor.parentElement) {
      const rect = ancestor.getBoundingClientRect();
      if (rect.height <= cardRect.height + 4) {
        const s = getComputedStyle(ancestor);
        if (parseFloat(s.borderBottomWidth) > 0 && s.borderBottomStyle !== "none") {
          return `${s.borderBottomWidth} ${s.borderBottomStyle} ${s.borderBottomColor}`;
        }
      }
      if (ancestor.matches('[data-testid="cellInnerDiv"], li, main')) break;
    }
    return "";
  }

  function getVisualProps(sampleStyle) {
    if (cachedVisualProps) return cachedVisualProps;
    const props = [];
    for (let i = 0; i < sampleStyle.length; i++) {
      const prop = sampleStyle[i];
      if (SKIP_PHYSICAL_LOGICAL.has(prop) || SKIP_EXPLICIT.has(prop)) continue;
      if (SKIP_PREFIXES.some((prefix) => prop.startsWith(prefix))) continue;
      if (prop.startsWith("-webkit-")) {
        if (!KEEP_WEBKIT.has(prop) && !prop.startsWith("-webkit-mask-")) continue;
      } else if (prop.startsWith("-")) {
        continue;
      }
      props.push(prop);
    }
    // Firefox exposes these aliases via getPropertyValue but not style enumeration.
    for (const prop of ["-webkit-line-clamp", "-webkit-box-orient"]) {
      if (!props.includes(prop) && sampleStyle.getPropertyValue(prop)) props.push(prop);
    }
    cachedVisualProps = props;
    cachedHtmlProps = props.filter((prop) => !SVG_ONLY_PROPS.has(prop));
    return props;
  }

  function createDefaultStyleReader() {
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:-99999px;top:0;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none;all:initial;direction:ltr;unicode-bidi:normal;";
    let root = host;
    if (typeof host.attachShadow === "function") {
      root = host.attachShadow({ mode: "closed" });
    }
    const baseProbe = document.createElement("div");
    baseProbe.style.cssText = "all:initial;display:block;direction:ltr;unicode-bidi:normal;";
    const inheritProbe = document.createElement("div");
    inheritProbe.style.cssText = [
      "all:initial", "display:block", "direction:ltr", "unicode-bidi:normal",
      "color:rgb(1, 2, 3)", "-webkit-text-fill-color:rgb(1, 2, 3)",
      "font-family:__xshot_probe__", "font-size:23px", "font-weight:700", "font-style:italic",
      "line-height:37px", "letter-spacing:3px", "word-spacing:5px",
      "text-transform:uppercase", "text-indent:7px", "text-align:right",
      "text-shadow:1px 1px 0px rgb(1, 2, 3)", "white-space:pre"
    ].join(";");
    root.append(baseProbe, inheritProbe);
    const mount = document.body || document.documentElement;
    mount.append(host);

    const baseComputed = getComputedStyle(baseProbe);
    const visualProps = getVisualProps(baseComputed);
    const baseValues = Object.create(null);
    for (const prop of visualProps) {
      baseValues[prop] = baseComputed.getPropertyValue(prop);
    }

    const inheritSpan = document.createElement("span");
    inheritProbe.append(inheritSpan);
    const inheritBaseComputed = getComputedStyle(inheritSpan);
    const supportsCssInheritance = inheritBaseComputed.getPropertyValue("color") === "rgb(1, 2, 3)" &&
      inheritBaseComputed.getPropertyValue("line-height") === "37px";
    const inheritBaseValues = Object.create(null);
    if (supportsCssInheritance) {
      for (const prop of visualProps) {
        if (INHERITED_PROPS.has(prop)) inheritBaseValues[prop] = inheritBaseComputed.getPropertyValue(prop);
      }
    }
    inheritSpan.remove();

    const cache = new Map();
    const svgWrapper = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    root.append(svgWrapper);

    function getDefault(tag, isSvg) {
      const key = (isSvg ? "svg:" : "") + tag;
      if (cache.has(key)) return cache.get(key);
      let el;
      let inheritEl = null;
      if (isSvg) {
        el = document.createElementNS("http://www.w3.org/2000/svg", tag);
        if (tag === "svg") root.append(el);
        else svgWrapper.append(el);
      } else {
        el = document.createElement(tag);
        baseProbe.append(el);
        if (supportsCssInheritance) {
          inheritEl = document.createElement(tag);
          inheritProbe.append(inheritEl);
        }
      }
      const computed = getComputedStyle(el);
      const inheritComputed = inheritEl ? getComputedStyle(inheritEl) : null;
      const values = Object.create(null);
      const uaOverridden = new Set();
      for (const prop of visualProps) {
        const val = computed.getPropertyValue(prop);
        values[prop] = val;
        if (!isSvg && INHERITED_PROPS.has(prop) &&
            (val !== baseValues[prop] ||
             (inheritComputed && inheritComputed.getPropertyValue(prop) !== inheritBaseValues[prop]))) {
          uaOverridden.add(prop);
        }
      }
      const entry = {
        values,
        uaOverridden,
        width: computed.getPropertyValue("width"),
        height: computed.getPropertyValue("height")
      };
      cache.set(key, entry);
      return entry;
    }

    return {
      visualProps,
      htmlProps: cachedHtmlProps || visualProps,
      getDefault,
      dispose() { host.remove(); }
    };
  }

  function snapshotStyleValues(computed, props, isSvg = false) {
    const out = Object.create(null);
    for (const guard of GUARD_PROPS) {
      out[guard] = computed.getPropertyValue(guard);
    }
    const skipPos = out["position"] === "static";
    const skipTransformOrigin = out["transform"] === "none";
    const skipPerspectiveOrigin = out["perspective"] === "none";
    const skipOffsetSub = out["offset-path"] === "none";
    const skipTextDec = out["text-decoration-line"] === "none";
    const skipBgSub = out["background-image"] === "none";
    const skipStrokeColor = out["-webkit-text-stroke-width"] === "0px";
    const skipColRule = out["column-rule-style"] === "none";
    const skipTextEmp = out["text-emphasis-style"] === "none";

    // Read border widths first so style/color are skipped when width is 0px.
    const zeroBorderEdges = new Set();
    for (const edge of BORDER_EDGES) {
      const wProp = `border-${edge}-width`;
      const wVal = computed.getPropertyValue(wProp);
      out[wProp] = wVal;
      if (wVal === "0px") zeroBorderEdges.add(edge);
    }

    for (const prop of props) {
      if (prop in out) continue;
      if (!isSvg && SVG_ONLY_PROPS.has(prop)) continue;
      if (BORDER_EDGE_PROPS.has(prop)) {
        const edge = prop.slice(7, prop.indexOf("-", 7));
        if (zeroBorderEdges.has(edge)) continue;
      }
      if (skipPos && POS_PROPS.has(prop)) continue;
      if (skipTransformOrigin && prop === "transform-origin") continue;
      if (skipPerspectiveOrigin && prop === "perspective-origin") continue;
      if (skipOffsetSub && OFFSET_SUB_PROPS.has(prop)) continue;
      if (skipTextDec && TEXT_DEC_PROPS.has(prop)) continue;
      if (skipBgSub && BG_SUB_PROPS.has(prop)) continue;
      if (skipStrokeColor && prop === "-webkit-text-stroke-color") continue;
      if (skipColRule && prop === "column-rule-color") continue;
      if (skipTextEmp && prop === "text-emphasis-color") continue;
      out[prop] = computed.getPropertyValue(prop);
    }
    return out;
  }

  function normalizeFragmentUrls(text, into) {
    if (!text || !text.includes("url(")) return text;
    const docBase = (typeof location !== "undefined" && location.href ? location.href : "").split("#")[0];
    return text.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s"']+))\s*\)/gi, (full, q1, q2, bare) => {
      const raw = (q1 ?? q2 ?? bare ?? "").trim();
      const hashIdx = raw.indexOf("#");
      if (hashIdx < 0) return full;
      if (hashIdx === 0) {
        const id = raw.slice(1);
        if (id) into.add(id);
        return `url("#${id}")`;
      }
      const base = raw.slice(0, hashIdx);
      const id = raw.slice(hashIdx + 1);
      if (id && docBase && base === docBase) {
        into.add(id);
        return `url("#${id}")`;
      }
      return full;
    });
  }

  function trackFontFamily(familyText, usedFamilies) {
    if (!familyText) return;
    for (const part of familyText.split(",")) {
      const cleaned = part.trim().replace(/^["']|["']$/g, "").toLowerCase();
      if (cleaned) usedFamilies.add(cleaned);
    }
  }

  function hasVisibleFlowText(el) {
    for (const child of el.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        if (child.nodeValue && /\S/.test(child.nodeValue)) return true;
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const tag = child.tagName?.toUpperCase();
        if (SKIP_TAGS.has(tag) || tag === "SVG" || tag === "VIDEO" || tag === "CANVAS") continue;
        if (child.matches?.(TRANSIENT_EXCLUDE)) continue;
        const pos = getComputedStyle(child).position;
        if (pos === "absolute" || pos === "fixed") continue;
        if (child.textContent && /\S/.test(child.textContent)) return true;
      }
    }
    return false;
  }

  function contentBoxHeight(rect, values) {
    return Math.max(0, rect.height -
      (parseFloat(values["padding-top"] || 0) || 0) - (parseFloat(values["padding-bottom"] || 0) || 0) -
      (parseFloat(values["border-top-width"] || 0) || 0) - (parseFloat(values["border-bottom-width"] || 0) || 0));
  }

  function measureFlowChildren(el, rect, values) {
    const contentH = contentBoxHeight(rect, values);
    let maxChildH = 0;
    let hasFlowElementChild = false;
    let hasOverflowingChild = false;
    const visit = (nodes) => {
      for (const child of nodes || []) {
        if (child.nodeType !== Node.ELEMENT_NODE) continue;
        if (child.tagName?.toUpperCase() === "SLOT" && typeof child.assignedNodes === "function") {
          visit(child.assignedNodes({ flatten: true }));
          continue;
        }
        if (child.matches?.(TRANSIENT_EXCLUDE)) continue;
        const cs = getComputedStyle(child);
        if (cs.display === "none" || cs.position === "absolute" || cs.position === "fixed") continue;
        hasFlowElementChild = true;
        const cr = child.getBoundingClientRect();
        const mt = parseFloat(cs.getPropertyValue("margin-top") || 0) || 0;
        const mb = parseFloat(cs.getPropertyValue("margin-bottom") || 0) || 0;
        const spanH = cr.height + mt + mb;
        if (spanH > maxChildH) maxChildH = spanH;
        if (rect.height > 0 && spanH > contentH + 1) hasOverflowingChild = true;
      }
    };
    visit(el.shadowRoot ? el.shadowRoot.childNodes : el.childNodes);
    const lineH = parseFloat(values["line-height"]);
    const intrinsicH = hasFlowElementChild ? maxChildH : (Number.isFinite(lineH) ? lineH : 0);
    const hasVerticalSlack = rect.height > 0 && rect.height <= 64 && contentH > intrinsicH + 1;
    return { hasOverflowingChild, hasVerticalSlack };
  }

  function appendBorderCss(decls, values, defaults) {
    for (const edge of BORDER_EDGES) {
      const prop = `border-${edge}`;
      const width = values[`${prop}-width`];
      // A zero-width solid border would become medium-width if only its style were copied.
      if (width === "0px") {
        if (defaults[`${prop}-width`] !== "0px") decls.push(`${prop}:0px none`);
        continue;
      }
      const style = values[`${prop}-style`];
      const color = values[`${prop}-color`];
      if (width && style && color) decls.push(`${prop}:${width} ${style} ${color}`);
    }
  }

  function authorTimeLayout(cardBox) {
    const layout = new Map();
    const markSubtreeSibling = (node) => {
      if (!node || layout.has(node)) return;
      layout.set(node, "sibling");
      for (const child of node.children || []) markSubtreeSibling(child);
    };
    // XDS can put the label directly in a status link instead of a <time>.
    // Restrict that fallback to the timestamp in the author group.
    for (const time of cardBox.querySelectorAll('time, .x-middot-group a[id$="-time"][href*="/status/"]')) {
      if (time.localName === "a" && (time.querySelector("time") || !statusIdFromHref(time.getAttribute("href")))) continue;
      const author = time.closest?.(AUTHOR) || time.closest?.(".x-middot-group");
      const label = time.textContent?.trim();
      if (!author || !label || label.length > 16 || time.closest?.(HIDDEN)) continue;
      // The link, its wrapper and nested handle rows all clip independently
      // on X. Recompute intrinsic widths in the output font up to the author row.
      for (let el = time; el && el !== author; el = el.parentElement) {
        layout.set(el, el.textContent.trim() === label ? "time" : "metadata");
        // min-width:0 often matches the detached style probe but differs from
        // the automatic min-content width of a flex item in the final PNG.
        for (const sibling of el.parentElement?.children || []) {
          if (sibling !== el) markSubtreeSibling(sibling);
        }
      }
    }
    return layout;
  }

  function measureAuthorHeaderHeights(cardBox) {
    const heights = new Map();
    for (const body of cardBox.querySelectorAll(BODY)) {
      const header = body.previousElementSibling;
      if (!header || body.closest(HIDDEN)) continue;
      const links = header.querySelectorAll("a[href]");
      if (!links.length) continue;
      const headerBox = header.getBoundingClientRect();
      const bodyBox = body.getBoundingClientRect();
      let authorBottom = headerBox.bottom;
      for (const link of links) {
        if (!link.textContent.trim() || link.closest(HIDDEN) || !profileHandle(link.getAttribute("href"))) continue;
        const nameBox = link.getBoundingClientRect();
        if (nameBox.height > 0 && nameBox.bottom > bodyBox.top &&
            nameBox.left < bodyBox.right && nameBox.right > bodyBox.left) {
          authorBottom = Math.max(authorBottom, nameBox.bottom);
        }
      }
      if (authorBottom <= headerBox.bottom) continue;
      // X offsets the avatar row with a negative margin. A taller name can then
      // extend below the header, so reserve its full height in the copy.
      const height = parseFloat(getComputedStyle(header).height);
      if (Number.isFinite(height)) heights.set(header, Math.ceil(height + authorBottom - headerBox.bottom));
    }
    return heights;
  }

  function buildElementCss({
    el, computed, parentValues, parentMeta, defaultReader, isRoot, isSvg, wrapperBorderBottom,
    usedFamilies, referencedIds, headerMinHeight, reflowHeight, timeLayout
  }) {
    const tag = isSvg ? el.localName : el.tagName.toLowerCase();
    const def = defaultReader.getDefault(tag, isSvg);
    const activeProps = isSvg ? defaultReader.visualProps : defaultReader.htmlProps;
    const values = snapshotStyleValues(computed, activeProps, isSvg);
    const decls = [];
    let measuredRect = null;
    const getRect = () => (measuredRect ??= el.getBoundingClientRect());

    const pos = values["position"];
    const display = values["display"];
    const transform = values["transform"];
    const perspective = values["perspective"];
    const offsetPath = values["offset-path"];
    const outlineStyle = isRoot || el.matches(":focus-visible") ? "none" : computed.getPropertyValue("outline-style");
    const textDecLine = values["text-decoration-line"];
    const bgImage = values["background-image"];
    const strokeWidth = values["-webkit-text-stroke-width"];
    const colRuleStyle = values["column-rule-style"];
    const textEmpStyle = values["text-emphasis-style"];
    const lineClamp = values["-webkit-line-clamp"];
    const isLineClamped = !isSvg && Boolean(
      lineClamp && lineClamp !== "none" && lineClamp !== "0" &&
      values["-webkit-box-orient"] === "vertical" &&
      (values["overflow-y"] === "hidden" || values["overflow-y"] === "clip")
    );

    for (const prop of activeProps) {
      if (BORDER_EDGE_PROPS.has(prop)) continue;

      if (isRoot) {
        if (prop === "margin-top" || prop === "margin-right" || prop === "margin-bottom" || prop === "margin-left") continue;
        if (pos === "fixed" || pos === "sticky" || pos === "absolute") {
          if (prop === "position" || prop === "top" || prop === "right" || prop === "bottom" || prop === "left" || prop === "transform") continue;
        }
        if (prop === "min-height") continue;
      }

      if (prop === "transform-origin" && transform === "none") continue;
      if (prop === "perspective-origin" && perspective === "none") continue;
      if ((prop === "offset-anchor" || prop === "offset-position") && offsetPath === "none") continue;
      if (prop === "top" || prop === "right" || prop === "bottom" || prop === "left") {
        if (pos === "static") continue;
      }
      if ((prop === "text-decoration-color" || prop === "text-decoration-style" ||
          prop === "text-decoration-thickness" || prop === "text-underline-offset") &&
          textDecLine === "none") continue;
      if (prop === "-webkit-text-stroke-color" && strokeWidth === "0px") continue;
      if (prop === "column-rule-color" && colRuleStyle === "none") continue;
      if (prop === "text-emphasis-color" && textEmpStyle === "none") continue;
      if ((prop === "background-position" || prop === "background-position-x" ||
          prop === "background-position-y" || prop === "background-size" ||
          prop === "background-repeat" || prop === "background-origin" ||
          prop === "background-attachment") && bgImage === "none") continue;

      let val = values[prop];
      if (!val) continue;

      if (prop === "display" && isLineClamped) {
        // Chromium reports computed display:"flow-root" for display:-webkit-box; restore -webkit-box so -webkit-line-clamp stays active.
        val = (display === "inline-block" || display === "inline-flex" || display === "-webkit-inline-box")
          ? "-webkit-inline-box" : "-webkit-box";
        decls.push(`display:${val}`);
        continue;
      }

      let baseline;
      if (isRoot || !parentValues || !INHERITED_PROPS.has(prop) || def.uaOverridden.has(prop)) {
        baseline = def.values[prop];
      } else {
        baseline = parentValues[prop];
      }
      // The SVG's UA colors and inherited text fill can differ from the source page.
      if (val === baseline && !TEXT_PAINT_PROPS.has(prop)) continue;

      if (prop === "font-family") trackFontFamily(val, usedFamilies);
      if (val.includes("url(")) val = normalizeFragmentUrls(val, referencedIds);
      decls.push(`${prop}:${val}`);
    }

    appendBorderCss(decls, values, def.values);
    if (isRoot) {
      decls.push("margin:0", "outline:none");
      if (pos === "fixed" || pos === "sticky" || pos === "absolute") {
        decls.push("position:relative", "top:auto", "right:auto", "bottom:auto", "left:auto", "transform:none");
      }
      const w = computed.getPropertyValue("width");
      const h = reflowHeight ? "auto" : computed.getPropertyValue("height");
      if (w && w !== "auto") decls.push(`width:${w}`);
      decls.push("height:auto");
      if (h && h !== "auto" && parseFloat(h) > 0) decls.push(`min-height:${h}`);
      if (wrapperBorderBottom) decls.push(`border-bottom:${wrapperBorderBottom}`);
    } else {
      if (outlineStyle !== "none" && outlineStyle !== "") {
        decls.push(
          `outline-style:${outlineStyle}`,
          `outline-width:${computed.getPropertyValue("outline-width")}`,
          `outline-color:${computed.getPropertyValue("outline-color")}`,
          `outline-offset:${computed.getPropertyValue("outline-offset")}`
        );
      }

      const upperTag = el.tagName.toUpperCase();
      const isReplaced = !isSvg && REPLACED_TAGS.has(upperTag);
      if (!isSvg && (display !== "inline" || isReplaced)) {
        const hasText = !isReplaced && hasVisibleFlowText(el);
        const hasBg = bgImage && bgImage !== "none";
        const hasAspect = values["aspect-ratio"] && values["aspect-ratio"] !== "auto";
        const overflowY = values["overflow-y"];
        const w = computed.getPropertyValue("width");
        // The timeline avatar rail stretches to the height of the adjacent post.
        // Freezing its old height would hold the row open after a gallery shrinks.
        const stretchRail = !reflowHeight && parentMeta?.reflowHeight && parentMeta.flexRow &&
          (values["align-self"] === "stretch" || (values["align-self"] === "auto" &&
            ["normal", "stretch"].includes(parentValues["align-items"]))) &&
          el.querySelector(AVATAR);
        const h = reflowHeight || stretchRail ? "auto" : computed.getPropertyValue("height");
        const rect = getRect();
        const isAbs = pos === "absolute" || pos === "fixed";

        let emitWidth = false;
        if (isReplaced || !hasText || hasBg || hasAspect) {
          if (!isAbs || values["left"] === "auto" || values["right"] === "auto" || isReplaced) {
            emitWidth = true;
          }
        } else if (isAbs) {
          emitWidth = values["left"] === "auto" || values["right"] === "auto";
        } else if (parentMeta?.flexRow) {
          if (values["flex-grow"] === "0" && rect.width >= parentMeta.contentWidth - 2) {
            emitWidth = true;
          }
        } else if (parentMeta && !parentMeta.isGrid) {
          const isNarrowColumnBox = (display === "block" || (display === "flex" && values["flex-direction"] === "column")) &&
            parentMeta.contentWidth > 0 && rect.width < parentMeta.contentWidth - 2 &&
            values["text-wrap-mode"] !== "nowrap" &&
            (Boolean(el.querySelector("img, video, canvas, svg")) || values["max-width"] !== "none");
          if (isNarrowColumnBox) emitWidth = true;
        }
        if (emitWidth && w && w !== "auto" && w !== def.width) decls.push(`width:${w}`);

        if (isReplaced || !hasText || hasBg || hasAspect) {
          if (!hasText && parseFloat(values["flex-grow"]) > 0 && parentMeta?.flexCol) {
            if (h && h !== "auto" && parseFloat(h) > 0) decls.push(`min-height:${h}`);
          } else if (!isAbs || values["top"] === "auto" || values["bottom"] === "auto" || isReplaced) {
            if (h && h !== "auto" && h !== def.height) decls.push(`height:${h}`);
          }
        } else if (!reflowHeight && !headerMinHeight && !isLineClamped && h && h !== "auto" && h !== def.height) {
          const { hasOverflowingChild, hasVerticalSlack } = measureFlowChildren(el, rect, values);
          const isFixedHeightControl = upperTag === "BUTTON" || display === "inline-flex" ||
            (display === "flex" &&
              (values["flex-direction"] === "row" || values["flex-direction"] === "row-reverse") &&
              values["flex-wrap"] === "nowrap" &&
              (values["align-items"] === "center" || values["align-items"] === "flex-end"));
          if (hasOverflowingChild || (isFixedHeightControl && hasVerticalSlack)) {
            decls.push(`height:${h}`);
          } else if (isAbs && (values["top"] === "auto" || values["bottom"] === "auto")) {
            decls.push(`height:${h}`);
          } else if ((overflowY === "hidden" || overflowY === "clip") && parseFloat(h) > 0) {
            if (values["white-space-collapse"] === "collapse" && values["text-wrap-mode"] === "nowrap") {
              decls.push(`height:${h}`);
            } else if (values["min-height"] === "0px" || values["min-height"] === "auto") {
              decls.push(`min-height:${h}`);
            }
          }
        }
      } else if (isSvg && el.localName === "svg") {
        const w = computed.getPropertyValue("width");
        const h = computed.getPropertyValue("height");
        if (w && w !== "auto") decls.push(`width:${w}`);
        if (h && h !== "auto") decls.push(`height:${h}`);
      }
    }

    if (headerMinHeight) decls.push(`min-height:${headerMinHeight}px`);

    if (timeLayout === "sibling") {
      if (values["min-width"] === "0px") decls.push("min-width:0");
    } else if (timeLayout) {
      // Keep the timestamp intact. Cap the handle group so a very narrow card
      // can still elide the handle without expanding the post or hiding actions.
      decls.push("white-space:nowrap", "width:max-content", "flex-shrink:0");
      if (timeLayout === "time") decls.push("min-width:max-content", "max-width:none");
      else decls.push("min-width:0", "max-width:100%");
      if (values["font-weight"]) decls.push("font-weight:" + values["font-weight"]);
    }

    const parentContentWidth = Math.max(0, getRect().width -
      parseFloat(values["padding-left"] || 0) - parseFloat(values["padding-right"] || 0) -
      parseFloat(values["border-left-width"] || 0) - parseFloat(values["border-right-width"] || 0));
    const isFlex = display === "flex" || display === "inline-flex";
    const flexDir = values["flex-direction"];
    const meta = {
      reflowHeight,
      contentWidth: parentContentWidth,
      flexRow: isFlex && (flexDir === "row" || flexDir === "row-reverse"),
      flexCol: isFlex && (flexDir === "column" || flexDir === "column-reverse"),
      isGrid: display === "grid" || display === "inline-grid"
    };

    return { cssText: decls.join(";"), values, meta };
  }

  function buildPseudoCss(pseudoStyle, parentValues, defaultReader, usedFamilies, referencedIds) {
    const content = pseudoStyle.getPropertyValue("content");
    if (!content || content === "none" || content === "normal") return "";
    const display = pseudoStyle.getPropertyValue("display");
    if (display === "none") return "";

    const def = defaultReader.getDefault("span", false);
    const values = snapshotStyleValues(pseudoStyle, defaultReader.htmlProps, false);
    const decls = [`content:${content}`];
    const pos = values["position"];
    const transform = values["transform"];
    const bgImage = values["background-image"];
    const textDecLine = values["text-decoration-line"];

    for (const prop of defaultReader.htmlProps) {
      if (BORDER_EDGE_PROPS.has(prop)) continue;
      if (prop === "transform-origin" && transform === "none") continue;
      if ((prop === "top" || prop === "right" || prop === "bottom" || prop === "left") && pos === "static") continue;
      if ((prop === "text-decoration-color" || prop === "text-decoration-style" ||
          prop === "text-decoration-thickness" || prop === "text-underline-offset") && textDecLine === "none") continue;
      if ((prop === "background-position" || prop === "background-position-x" ||
          prop === "background-position-y" || prop === "background-size" ||
          prop === "background-repeat" || prop === "background-origin" ||
          prop === "background-attachment") && bgImage === "none") continue;
      let val = values[prop];
      if (!val) continue;
      const baseline = parentValues && INHERITED_PROPS.has(prop) ? parentValues[prop] : def.values[prop];
      if (val === baseline && !TEXT_PAINT_PROPS.has(prop)) continue;
      if (prop === "font-family") trackFontFamily(val, usedFamilies);
      if (val.includes("url(")) val = normalizeFragmentUrls(val, referencedIds);
      decls.push(`${prop}:${val}`);
    }

    appendBorderCss(decls, values, def.values);
    const w = pseudoStyle.getPropertyValue("width");
    const h = pseudoStyle.getPropertyValue("height");
    if (w && w !== "auto" && (display !== "inline" || content === '""' || content === "''")) decls.push(`width:${w}`);
    if (h && h !== "auto" && (display !== "inline" || content === '""' || content === "''")) decls.push(`height:${h}`);
    return decls.join(";");
  }

  function captureVideoFrame(video) {
    if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return "";
    try {
      const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
      const width = Math.max(1, Math.round(video.videoWidth * scale));
      const height = Math.max(1, Math.round(video.videoHeight * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      canvas.getContext("2d").drawImage(video, 0, 0, width, height);
      const url = canvas.toDataURL("image/jpeg", 0.92);
      canvas.width = canvas.height = 0;
      return /^data:image\/jpeg;base64,/.test(url) ? url : "";
    } catch {
      return "";
    }
  }

  function captureCanvasImage(sourceEl, mime = "image/png", quality) {
    const width = sourceEl.naturalWidth || sourceEl.width;
    const height = sourceEl.naturalHeight || sourceEl.height;
    if (!width || !height) return "";
    try {
      const scale = Math.min(1, 1600 / Math.max(width, height));
      const w = Math.max(1, Math.round(width * scale));
      const h = Math.max(1, Math.round(height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      canvas.getContext("2d").drawImage(sourceEl, 0, 0, w, h);
      const url = canvas.toDataURL(mime, quality);
      canvas.width = canvas.height = 0;
      return url.startsWith("data:image/") ? url : "";
    } catch {
      return "";
    }
  }

  function normalizeFontWeight(weight) {
    const raw = String(weight || "400").trim().toLowerCase();
    if (!raw || raw === "normal") return "400";
    if (raw === "bold") return "700";
    return raw;
  }

  function normalizeUnicodeRange(range) {
    return String(range || "")
      .toUpperCase()
      .replace(/\s+/g, "")
      .replace(/([+-])0+([0-9A-F])/g, "$1$2");
  }

  function fontWeightMatches(faceWeight, ruleWeight) {
    if (faceWeight === ruleWeight) return true;
    const parts = ruleWeight.split(/\s+/).map(Number);
    const fw = Number(faceWeight);
    return parts.length === 2 && Number.isFinite(fw) && Number.isFinite(parts[0]) &&
      Number.isFinite(parts[1]) && fw >= parts[0] && fw <= parts[1];
  }

  function collectUsedFonts(usedFamilies) {
    if (!usedFamilies.size) return [];
    const loadedFamilies = new Set();
    const loadedFaces = new Map();
    try {
      for (const face of document.fonts || []) {
        if (face.status !== "loaded" || !face.family) continue;
        const lower = face.family.trim().replace(/^["']|["']$/g, "").toLowerCase();
        if (!lower) continue;
        loadedFamilies.add(lower);
        const list = loadedFaces.get(lower) || [];
        list.push({
          hasWeight: Boolean(face.weight),
          weight: normalizeFontWeight(face.weight),
          style: String(face.style || "normal").trim().toLowerCase(),
          hasRange: Boolean(face.unicodeRange),
          unicodeRange: normalizeUnicodeRange(face.unicodeRange)
        });
        loadedFaces.set(lower, list);
      }
    } catch { /* document.fonts unavailable */ }

    const tier1 = [];
    const tier2 = [];
    const tier3 = [];
    const seen = new Set();
    const urlPattern = /url\(\s*["']?([^"')\s]+)["']?\s*\)(?:\s*format\(\s*["']?([^"')\s]+)["']?\s*\))?/gi;
    try {
      function visitRules(rules, base) {
        if (!rules) return;
        for (const rule of rules) {
          if (rule.type === 5) {
            const family = rule.style?.getPropertyValue("font-family")?.trim().replace(/^["']|["']$/g, "");
            if (!family) continue;
            const lower = family.toLowerCase();
            if (!usedFamilies.has(lower)) continue;
            if (loadedFamilies.size && !loadedFamilies.has(lower)) continue;

            const srcText = rule.style.getPropertyValue("src") || "";
            let pickedUrl = "";
            let pickedFormat = "";
            urlPattern.lastIndex = 0;
            let match;
            while ((match = urlPattern.exec(srcText))) {
              const candidate = match[1];
              const format = (match[2] || "").toLowerCase();
              if (format && !["woff2", "woff", "truetype", "opentype"].includes(format)) continue;
              let resolved = "";
              try {
                const parsed = new URL(candidate, base);
                if (parsed.protocol === "https:" && isAllowedAssetHost(parsed.hostname) &&
                    !parsed.port && !parsed.username && !parsed.password) {
                  parsed.hash = "";
                  resolved = parsed.href;
                }
              } catch { /* ignore invalid font url */ }
              if (!resolved) continue;
              pickedUrl = resolved;
              pickedFormat = format || (resolved.includes(".woff2") ? "woff2" : resolved.includes(".woff") ? "woff" : "");
              if (pickedFormat === "woff2") break;
            }
            if (!pickedUrl) continue;
            const weight = rule.style.getPropertyValue("font-weight") || "normal";
            const style = rule.style.getPropertyValue("font-style") || "normal";
            const unicodeRange = rule.style.getPropertyValue("unicode-range") || "";
            const key = `${lower}|${weight}|${style}|${pickedUrl}`;
            if (seen.has(key)) continue;
            seen.add(key);

            const fontEntry = { family, src: pickedUrl, format: pickedFormat, weight, style, unicodeRange };
            if (!loadedFamilies.size) {
              tier2.push(fontEntry);
              continue;
            }
            const faces = loadedFaces.get(lower) || [];
            const normW = normalizeFontWeight(weight);
            const normS = String(style).trim().toLowerCase();
            const normR = normalizeUnicodeRange(unicodeRange);
            const matchedStyleWeight = faces.filter((f) =>
              (!f.hasWeight || fontWeightMatches(f.weight, normW)) && f.style === normS);
            if (matchedStyleWeight.some((f) =>
              !normR || !f.hasRange || f.unicodeRange === "U+0-10FFFF" || f.unicodeRange === normR)) {
              tier1.push(fontEntry);
            } else if (matchedStyleWeight.length) {
              tier2.push(fontEntry);
            } else if (faces.every((f) => !f.hasWeight)) {
              tier3.push(fontEntry);
            }
          } else if (rule.cssRules) {
            visitRules(rule.cssRules, base);
          }
        }
      }

      for (const sheet of document.styleSheets || []) {
        let rules;
        try { rules = sheet.cssRules; } catch { continue; }
        visitRules(rules, sheet.href || location.href);
      }
    } catch { /* stylesheet enumeration failed */ }
    if (tier1.length || tier2.length) return [...tier1, ...tier2].slice(0, MAX_FONTS);
    return tier3.slice(0, MAX_FONTS);
  }

  // The reply avatar and separator can live outside the form, even before
  // X mounts the editor. Drop the whole branch below the detail footer.
  function replyBranches(article, box, composers) {
    const excluded = new Set(composers);
    const [composer] = composers;
    const outsidePost = `${QUOTE_FRAME}, ${BODY}, ${TRANSLATION}, [role="dialog"]`;
    const own = node => (node.closest("article") || article) === article && !node.closest(outsidePost);
    const avatars = [...box.querySelectorAll(`${AVATAR}, ${PROFILE_IMAGE}`)].filter(own);
    if (!avatars.length && !composer) return excluded;

    const after = (a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING;
    const bar = [...article.querySelectorAll('[role="group"]')].find(node =>
      own(node) && node.querySelector('[data-testid="reply"], [data-engagement-action="reply"], [data-testid="like"], [data-engagement-action="like"]'));
    const avatar = bar && avatars.find(node => after(bar, node) && !bar.contains(node));
    if (bar && !avatar && !composer) return excluded;

    const footer = [...box.querySelectorAll('a, button, [role="link"], [role="button"], span')].find(node =>
      (node.matches('[href*="/status/"][href$="/quotes"]') ||
       /^(查看引用帖?|查看引用貼文|view quotes|引用を表示)$/i.test(node.textContent.trim())) &&
      own(node) && (!bar || after(bar, node)));
    const marker = composer || avatar || (footer && avatars.find(node => after(footer, node)));
    if (footer && marker && after(footer, marker) && !footer.contains(marker)) {
      // Keep the complete quotes row, including its icons. Walk back over
      // sibling branches to include any standalone divider and avatar.
      let branch = marker;
      while (!branch.parentElement.contains(footer)) branch = branch.parentElement;
      for (; branch && !branch.contains(footer); branch = branch.previousElementSibling) {
        excluded.add(branch);
      }
    } else if (avatar) {
      for (let row = avatar; row !== box && !row.contains(bar); row = row.parentElement) {
        if (row.querySelector(".border-divider.border-t") || (composer && row.contains(composer))) {
          excluded.add(row);
          break;
        }
      }
    }
    return excluded;
  }

  function captureCardRender(article, embeddedQuoteFrame, composers = findReplyComposers(article), options = {}, galleries = null) {
    const cardBox = resolvePostBox(article);
    if (!cardBox) return null;
    const background = xShotReadPostBackground(cardBox);
    const wrapperBorderBottom = resolveWrapperBorderBottom(cardBox);
    const cardRect = cardBox.getBoundingClientRect();
    const headerHeights = measureAuthorHeaderHeights(cardBox);
    const timeLayout = authorTimeLayout(cardBox);
    const engagementBars = options.hideMetrics && typeof xShotEngagementBars === "function"
      ? new Set(xShotEngagementBars(article)) : null;
    if (options.galleryLayout !== "original") {
      for (const link of article.querySelectorAll('a[href*="/photo/1"]')) {
        if (composers.some(row => row.contains(link)) || link.closest(HIDDEN) || horizontalScroller(link, article)) continue;
        const items = xShotLargePhotoGrid(link);
        if (items) (galleries ??= new Map()).set(largePhotoGridTarget(link), items);
      }
    }
    const reflowTargets = galleries ? [...galleries.keys()] : [];
    const replies = replyBranches(article, cardBox, composers);
    reflowTargets.push(...replies);
    if (engagementBars) {
      for (const bar of engagementBars) {
        if (bar.getClientRects().length) reflowTargets.push(bar);
      }
    }
    const reflowAncestors = new Set();
    for (const target of reflowTargets) {
      for (let cur = target; cur; cur = cur.parentElement) {
        reflowAncestors.add(cur);
        if (cur === cardBox) break;
      }
    }

    const styleIndex = new Map();
    const styles = [];
    const pseudos = [];
    const usedFamilies = new Set();
    const definedIds = new Set();
    const referencedIds = new Set();
    let nextPseudoId = 1;

    function internStyle(cssText) {
      if (!cssText) return undefined;
      let idx = styleIndex.get(cssText);
      if (idx === undefined) {
        idx = styles.length;
        styles.push(cssText);
        styleIndex.set(cssText, idx);
      }
      return idx;
    }

    const defaultReader = options.batch?.reader || createDefaultStyleReader();
    let rootNode = null;
    const defs = [];
    try {
      function serializeNode(node, parentValues, parentMeta, inSvg, isRoot, forceInclude = false) {
        if (node.nodeType === Node.TEXT_NODE) {
          return node.nodeValue || "";
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return null;

        const upperTag = node.tagName.toUpperCase();
        if (replies.has(node) || SKIP_TAGS.has(upperTag) || engagementBars?.has(node)) return null;
        // Editable values are never part of a published post. Keep poll controls.
        if (node.isContentEditable ||
            (upperTag === "INPUT" && node.type !== "radio" && node.type !== "checkbox")) return null;
        if (!forceInclude && node.matches?.(TRANSIENT_EXCLUDE)) return null;
        const gallery = galleries?.get(node);
        if (gallery) return carouselGallerySpec(gallery, internStyle, options.galleryLayout);

        const isSvg = inSvg || node.namespaceURI === "http://www.w3.org/2000/svg" || upperTag === "SVG";
        const tag = isSvg ? node.localName : node.tagName.toLowerCase();
        const computed = getComputedStyle(node);
        const computedDisplay = computed.display || computed.getPropertyValue("display");
        const computedPos = computed.position || computed.getPropertyValue("position");
        if (!forceInclude && computedDisplay === "none" && !(isSvg && SVG_DEF_TAGS.has(tag))) return null;
        if (!isRoot && !forceInclude && !isSvg && computedPos === "fixed") return null;

        const elId = node.getAttribute?.("id");
        if (elId) definedIds.add(elId);

        const { cssText, values, meta } = buildElementCss({
          el: node, computed, parentValues, parentMeta, defaultReader,
          isRoot, isSvg, wrapperBorderBottom: isRoot ? wrapperBorderBottom : "",
          usedFamilies, referencedIds, headerMinHeight: headerHeights.get(node), timeLayout: timeLayout.get(node),
          // Drop the source height of excluded ancestors so the copy can shrink.
          reflowHeight: reflowAncestors.has(node)
        });
        const sIdx = internStyle(cssText);

        let pseudoId;
        if (!isSvg && typeof getComputedStyle === "function") {
          for (const kind of ["before", "after"]) {
            let pStyle = null;
            try { pStyle = getComputedStyle(node, `::${kind}`); } catch { /* ignore */ }
            if (!pStyle) continue;
            const pCss = buildPseudoCss(pStyle, values, defaultReader, usedFamilies, referencedIds);
            if (!pCss) continue;
            if (!pseudoId) pseudoId = nextPseudoId++;
            pseudos.push([pseudoId, kind, internStyle(pCss)]);
          }
        }

        if (upperTag === "VIDEO") {
          const poster = assetUrl(node.getAttribute("poster"));
          const frame = captureVideoFrame(node);
          const src = frame || poster;
          if (src) {
            const out = { t: "img", a: { src, alt: node.getAttribute("aria-label") || "视频画面" } };
            if (sIdx !== undefined) out.s = sIdx;
            if (pseudoId !== undefined) out.p = pseudoId;
            if (poster && MEDIA_PATH.test(poster)) out.m = 1;
            return out;
          }
          const fallback = { t: "div" };
          if (sIdx !== undefined) fallback.s = sIdx;
          if (pseudoId !== undefined) fallback.p = pseudoId;
          return fallback;
        }

        if (upperTag === "CANVAS") {
          const src = captureCanvasImage(node);
          if (src) {
            const out = { t: "img", a: { src, alt: node.getAttribute("aria-label") || "" } };
            if (sIdx !== undefined) out.s = sIdx;
            if (pseudoId !== undefined) out.p = pseudoId;
            return out;
          }
          const fallback = { t: "div" };
          if (sIdx !== undefined) fallback.s = sIdx;
          return fallback;
        }

        const out = { t: tag };
        if (isSvg) out.n = 1;
        if (sIdx !== undefined) out.s = sIdx;
        if (pseudoId !== undefined) out.p = pseudoId;
        if (node === embeddedQuoteFrame) out.q = 1;

        const attrs = {};
        if (isSvg) {
          for (const attrName of SVG_ATTRS) {
            let attrVal = node.getAttribute(attrName);
            if (attrVal == null) continue;
            if (attrVal.includes("url(")) attrVal = normalizeFragmentUrls(attrVal, referencedIds);
            attrs[attrName] = attrVal;
          }
          const hrefVal = node.getAttribute("href") ?? node.getAttribute("xlink:href");
          if (hrefVal != null) {
            if (hrefVal.startsWith("#")) {
              referencedIds.add(hrefVal.slice(1));
              attrs.href = hrefVal;
            } else if (tag === "image") {
              const safeHref = assetUrl(hrefVal);
              if (safeHref) attrs.href = safeHref;
            }
          }
          if (tag === "svg") {
            const svgRect = node.getBoundingClientRect();
            if (!attrs.width && svgRect.width > 0) attrs.width = String(Math.round(svgRect.width * 100) / 100);
            if (!attrs.height && svgRect.height > 0) attrs.height = String(Math.round(svgRect.height * 100) / 100);
          }
        } else if (upperTag === "IMG") {
          const computedOpacity = computed.getPropertyValue("opacity") || computed.opacity;
          const computedVisibility = computed.getPropertyValue("visibility") || computed.visibility;
          const isOpaque = computedOpacity !== "0" && computedVisibility !== "hidden";
          let src = isOpaque ? imageUrl(node) : "";
          if (isOpaque && !src && node.complete && node.naturalWidth > 0) src = captureCanvasImage(node);
          if (src) attrs.src = src;
          const alt = node.getAttribute("alt");
          if (alt) attrs.alt = alt;
          if (node.naturalWidth > 0) attrs.width = String(node.naturalWidth);
          if (node.naturalHeight > 0) attrs.height = String(node.naturalHeight);
          const hasVisibleBox = typeof node.getClientRects !== "function" || node.getClientRects().length > 0;
          if (isOpaque && hasVisibleBox && src && (composedClosest(node, PHOTO) || MEDIA_PATH.test(src)) && !composedClosest(node, AVATAR)) out.m = 1;
        } else {
          for (const attrName of ["alt", "dir", "lang", "title", "type"]) {
            const attrVal = node.getAttribute(attrName);
            if (attrVal) attrs[attrName] = attrVal;
          }
          if (upperTag === "PROGRESS") {
            if (node.hasAttribute("value")) attrs.value = String(node.value);
            if (node.hasAttribute("max")) attrs.max = String(node.max);
          } else if (upperTag === "INPUT") {
            if (node.checked) attrs.checked = "";
            if (node.disabled) attrs.disabled = "";
          }
        }
        if (Object.keys(attrs).length) out.a = attrs;

        if (upperTag !== "IMG" && upperTag !== "INPUT" && upperTag !== "BR" && upperTag !== "HR") {
          const children = [];
          function appendChildrenFrom(nodeList) {
            for (const child of nodeList) {
              if (child.nodeType === Node.ELEMENT_NODE && child.tagName.toUpperCase() === "SLOT" &&
                  typeof child.assignedNodes === "function") {
                appendChildrenFrom(child.assignedNodes({ flatten: true }));
                continue;
              }
              const serialized = serializeNode(child, values, meta, isSvg, false, forceInclude);
              if (serialized !== null && serialized !== "") children.push(serialized);
            }
          }
          if (node.shadowRoot) {
            appendChildrenFrom(node.shadowRoot.childNodes);
          } else {
            appendChildrenFrom(node.childNodes);
          }
          if (children.length) out.c = children;
        }

        return out;
      }

      rootNode = serializeNode(cardBox, null, null, false, true, false);

      const processedDefs = new Set();
      const pendingDefs = Array.from(referencedIds).filter((id) => !definedIds.has(id));
      while (pendingDefs.length && defs.length < MAX_DEFS) {
        const refId = pendingDefs.shift();
        if (!refId || processedDefs.has(refId)) continue;
        processedDefs.add(refId);
        const target = document.getElementById(refId);
        if (!target || cardBox.contains(target)) continue;
        if (target.namespaceURI !== "http://www.w3.org/2000/svg" && !target.closest("svg")) continue;
        const beforeRefs = new Set(referencedIds);
        const serializedDef = serializeNode(target, null, null, true, false, true);
        if (serializedDef && typeof serializedDef === "object") {
          defs.push(serializedDef);
          for (const extra of referencedIds) {
            if (!definedIds.has(extra) && !processedDefs.has(extra) && !beforeRefs.has(extra)) {
              pendingDefs.push(extra);
            }
          }
        }
      }
    } finally {
      if (!options.batch) defaultReader.dispose();
    }

    if (!rootNode) return null;
    const computedWidth = (cardRect.width > 0 ? Math.round(cardRect.width * 100) / 100 : 0) ||
      Math.ceil(parseFloat(getComputedStyle(cardBox).width) || 0) || 600;
    return {
      width: computedWidth,
      background,
      root: rootNode,
      styles,
      pseudos,
      defs,
      fonts: options.batch ? options.batch.fonts(usedFamilies) : collectUsedFonts(usedFamilies)
    };
  }

  function findReplyComposers(article) {
    return typeof xShotReplyComposers === "function" ? xShotReplyComposers(article, resolvePostBox(article)) : [];
  }

  function hasPostContent(post, hasLinkPreview) {
    return Boolean(post.text || post.images.length || post.quote || hasLinkPreview);
  }

  function readCard(root, frame, withRender = !frame, options = {}) {
    const article = root.closest("article");
    const content = !frame && typeof xShotPostContent === "function" ? xShotPostContent(root) : root;
    const owner = content.closest("article");
    const composers = frame ? [] : findReplyComposers(article);
    const embedded = quoteFrame(content, composers);
    const own = (selector) => Array.from(content.querySelectorAll(selector)).filter((node) =>
      node.closest("article") === owner && !embedded?.contains(node) && !composers.some(row => row.contains(node)));
    const ownDeep = (selector) => deepQueryAll(content, selector).filter((node) =>
      composedClosest(node, "article") === owner && !composedContains(embedded, node) && !composers.some(row => composedContains(row, node)));
    const bodies = own(BODY).filter((node) => !node.closest(HIDDEN) && node.getClientRects().length);
    const body = bodies.find((node) => !node.closest(TRANSLATION));
    const translation = own(TRANSLATION).find((node) => !node.closest(HIDDEN) && node.getClientRects().length);
    const translationBody = translation?.querySelector(`${BODY}, [lang][dir="auto"]`) || translation ||
      bodies.find((node) => body?.lang && node.lang && node.lang !== body.lang && !body.contains(node));
    const links = own('a[href*="/status/"]').filter((link) => !link.closest(BODY));
    const id = cardId(root, frame, links);
    const statusLinks = links.filter((link) => id && statusIdFromHref(link.getAttribute("href")) === id);
    const permalink = statusLinks[0]?.getAttribute("href") || framePermalink(frame) || postLinkWrapper(root)?.getAttribute("data-href");
    const timestamp = own("time")[0];
    const time = compactText(timestamp) || timestamp?.getAttribute("datetime") || compactText(statusLinks.find((link) => !link.closest(HIDDEN)));
    const more = moreControl(own, body, id);
    const text = readText(body, more);
    const entries = readMedia(own, root, id, ownDeep);
    const sources = entries.some(entry => !entry.src && !entry.videoMedia)
      ? detailPhotoSources(id, options) : null;
    if (sources) applyPhotoSources(entries, sources);
    const images = mediaImages(entries);
    if (entries.length === 1 && !entries[0].scroller && !entries[0].videoMedia &&
        images[0]?.src.startsWith("https://pbs.twimg.com/media/")) images[0].slot ||= "photo/1";
    const quote = embedded && readCard(embedded.matches("article") ? embedded : embedded.querySelector("article") || embedded, embedded, false);
    const hasLinkPreview = !text && !images.length && !quote && own(RICH_CARD).some((node) =>
      node.getClientRects().length && !node.closest(`${HIDDEN}, [aria-busy="true"]`) &&
      (compactText(node) || backgroundImage(node) || Array.from(node.querySelectorAll("img")).some(imageUrl)));
    const reply = Boolean(own(REPLY_CONTEXT)[0]) || Boolean(body && own("div[dir]").some((node) =>
      !node.contains(body) && (node.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING) &&
      node.querySelector("a[href]") && REPLY_LABEL.test(compactText(node))));
    const post = {
      id, ...readAuthor(own, body, permalink), text, translation: readText(translationBody), time,
      metrics: !frame && options.hideMetrics ? [] : readMetrics(own), images,
      quote: quote?.post || null,
      reply
    };
    post.needsLoad = Boolean(
      more ||
      (!hasPostContent(post, hasLinkPreview) && !entries.some((entry) => entry.hasVisualFrame)) ||
      entries.some((entry) => (!entry.src && !entry.hasVisualFrame) || entry.scroller)
    );
    if (post.needsLoad) {
      // A work tab can briefly expose the body before any of the photo nodes.
      post.expectedPhotos = photoCount(entries);
    }
    const card = { root, embedded, post, more, quote, entries, hasLinkPreview, readEntries: () => readMedia(own, root, id, ownDeep, sources) };
    if (!frame && withRender) {
      const replacements = mountedGalleryReplacements(card);
      // Incomplete work-tab trees are discarded and re-read by xShotLoadPost.
      if (!options.workPostId || !post.needsLoad) {
        post.render = captureCardRender(article || root, embedded, composers, options, replacements);
      }
    }
    return card;
  }

  function xShotReadPost(article, options = {}) {
    return readCard(article, undefined, true, options).post;
  }

  // A photo can mount on the original timeline while the detail tab is opening.
  // Re-read only the selected DOM nodes, without rendering, expanding or scrolling.
  function xShotReadPhotoSources(articles, postId) {
    for (const article of articles) {
      if (!article.isConnected) continue;
      for (let card = readCard(article, undefined, false); card; card = card.quote) {
        if (card.post.id === postId) return card.post.images.filter(item => item.slot && MEDIA_PATH.test(item.src));
      }
    }
    return [];
  }

  function xShotCreateSnapshotBatch() {
    const byFamily = new Map();
    const reader = createDefaultStyleReader();
    return {
      reader,
      fonts(families) {
        const key = JSON.stringify([...families].sort());
        if (!byFamily.has(key)) byFamily.set(key, collectUsedFonts(families));
        return byFamily.get(key);
      },
      dispose() {
        reader.dispose();
      }
    };
  }

  // One selection only. Keep the exact size variant and never alter the page's
  // img.src/crossOrigin (doing that would reload the user's timeline).
  function xShotPreparePageImages(article) {
    const candidates = new Map();
    const composers = findReplyComposers(article);
    for (const img of article.querySelectorAll("img")) {
      if (composers.some(row => row.contains(img)) || img.closest(TRANSIENT_EXCLUDE)) continue;
      const src = img.currentSrc;
      if (!img.complete || img.naturalWidth < 2 || img.naturalHeight < 2 ||
          !/^https:\/\/pbs\.twimg\.com\/(?:media|profile_images)\//.test(src) ||
          img.closest(HIDDEN) || !img.getClientRects().length ||
          img.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false) continue;
      const rect = img.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      candidates.set(src, img);
      if (candidates.size === 5) break;
    }
    if (!candidates.size) return null;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => controller.abort(), 2500);
    const images = {};
    let direct = 0;
    const reads = Array.from(candidates, async ([src, img]) => {
      // Only CORS-readable pixels can be exported. Avoid scaling, lossy
      // recompression, and synchronous encoding of large bitmaps on the page.
      // Responsive images expose density-corrected CSS dimensions. Reuse
      // the encoded file instead of shrinking a 2x source on the canvas.
      if (img.crossOrigin != null && !img.srcset && !img.closest("picture") &&
          img.naturalWidth * img.naturalHeight <= 400000 &&
          Math.max(img.naturalWidth, img.naturalHeight) <= 1600) {
        const png = captureCanvasImage(img);
        if (png && png.length <= 1400000) {
          images[src] = png;
          direct++;
          return;
        }
      }
      // Non-CORS images can have a separate Vary: Origin cache entry. Share
      // one anonymous, cache-first request between hover and click.
      const response = await fetch(src, {
        credentials: "omit", referrerPolicy: "no-referrer", redirect: "error",
        mode: "cors", cache: "force-cache", signal
      });
      const limit = 1024 * 1024;
      if (!response.ok || Number(response.headers.get("content-length")) > limit) {
        await response.body?.cancel();
        return;
      }
      // Content-Length may be missing or describe compressed bytes.
      if (!response.body) return;
      const stream = response.body.getReader();
      const chunks = [];
      let size = 0;
      try {
        while (true) {
          const { done, value } = await stream.read();
          if (done) break;
          size += value.byteLength;
          if (size > limit) {
            await stream.cancel();
            return;
          }
          chunks.push(value);
        }
      } finally {
        stream.releaseLock();
      }
      const blob = new Blob(chunks, { type: response.headers.get("content-type") || "" });
      if (!blob.size || !/^image\/(png|jpeg|webp|gif)$/.test(blob.type)) return;
      signal.throwIfAborted();
      const reader = new FileReader();
      const abort = () => reader.abort();
      signal.addEventListener("abort", abort, { once: true });
      try {
        await new Promise(resolve => {
          reader.onloadend = resolve;
          reader.readAsDataURL(blob);
        });
        if (!signal.aborted && reader.result) images[src] = reader.result;
      } finally {
        signal.removeEventListener("abort", abort);
      }
    });
    // Do not let stream cleanup hold up a click or the next queued capture.
    const ready = new Promise(resolve => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        resolve({ images, direct });
      };
      signal.addEventListener("abort", finish, { once: true });
      Promise.allSettled(reads).then(finish);
    });
    return {
      controller,
      ready,
      take() {
        // On click allow a short cache hit. The renderer still has every
        // source URL and can fetch the rest without waiting on this page.
        const deadline = setTimeout(() => controller.abort(), 200);
        return ready.finally(() => clearTimeout(deadline));
      }
    };
  }

  // Share UA style probes and stylesheet scans only within one synchronous selection.
  function xShotReadPosts(articles, options = {}) {
    if (articles.length < 2) return articles.map((article) => xShotReadPost(article, options));
    const batch = xShotCreateSnapshotBatch();
    try {
      const shared = { ...options, batch };
      return articles.map((article) => xShotReadPost(article, shared));
    } finally {
      batch.dispose();
    }
  }

  function pause(milliseconds, signal) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      function abort() {
        clearTimeout(timer);
        reject(signal.reason);
      }
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", abort);
        resolve();
      }, milliseconds);
      signal.addEventListener("abort", abort, { once: true });
    });
  }

  function canExpandInline(control) {
    if (!control || control.matches(':disabled, [aria-disabled="true"]')) return false;
    const href = control.closest("a[href]")?.getAttribute("href");
    return href == null || href.startsWith("#");
  }

  function cardAtDepth(card, depth) {
    for (let level = 0; card && level < depth; level++) card = card.quote;
    return card;
  }

  function waitForMediaChange(root, ready, timeout, signal) {
    if (typeof xShotWaitForMediaChange === "function") {
      return xShotWaitForMediaChange(root, ready, timeout, signal);
    }
    signal.throwIfAborted();
    if (ready()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      function finish() {
        observer.disconnect();
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        if (signal.aborted) reject(signal.reason);
        else resolve();
      }
      const observer = new MutationObserver(() => {
        if (ready()) finish();
      });
      observer.observe(root, { subtree: true, childList: true, attributes: true });
      const timer = setTimeout(finish, timeout);
      signal.addEventListener("abort", finish, { once: true });
    });
  }

  function xShotWaitForCardImages(article, signal, timeout = 1500, workTab = false) {
    signal?.throwIfAborted();
    if (!article) return Promise.resolve();
    const pending = deepQueryAll(article, "img")
      .filter((img) => {
        if (img.complete || !img.getClientRects().length) return false;
        if (workTab && img.loading === "lazy") img.loading = "eager";
        // A sized media box can be serialized immediately. The PNG renderer
        // fetches and validates its image independently of the hidden page.
        if (workTab && MEDIA_PATH.test(imageUrl(img))) {
          const rect = img.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) return false;
        }
        return true;
      });
    if (!pending.length) return Promise.resolve();
    if (typeof xShotWaitForImageElements === "function") {
      return xShotWaitForImageElements(pending, timeout, signal, { requireLoaded: false });
    }
    return new Promise((resolve, reject) => {
      const remaining = new Set(pending);
      let timer;
      function done() {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        for (const img of pending) {
          img.removeEventListener("load", settled);
          img.removeEventListener("error", settled);
        }
        if (signal?.aborted) reject(signal.reason);
        else resolve();
      }
      function abort() { done(); }
      function settled(event) {
        remaining.delete(event.target);
        if (!remaining.size) done();
      }
      timer = setTimeout(done, timeout);
      signal?.addEventListener("abort", abort, { once: true });
      for (const img of pending) {
        img.addEventListener("load", settled);
        img.addEventListener("error", settled);
      }
    });
  }

  async function scanCarousel(card, scroller, deadline, signal) {
    const slots = new Map();
    function collect(direction, entries) {
      const bounds = scroller.getBoundingClientRect();
      let bestOverlap = 0;
      let visibleAsset = false;
      for (const item of entries) {
        if (item.scroller !== scroller) continue;
        const rect = item.node.getBoundingClientRect();
        const offset = direction > 0 ? rect.left - bounds.left : bounds.right - rect.right;
        const position = Math.round(direction * scroller.scrollLeft + offset);
        const key = item.slot || position;
        if (item.src || !slots.has(key)) slots.set(key, { ...item, position });
        const overlap = Math.min(rect.right, bounds.right) - Math.max(rect.left, bounds.left);
        if (overlap > bestOverlap) {
          bestOverlap = overlap;
          visibleAsset = Boolean(slots.get(key).src);
        }
      }
      return visibleAsset;
    }

    let reachedEnd = false;
    if (typeof xShotScanCarouselTrack === "function") {
      let initial = true;
      const result = await xShotScanCarouselTrack(
        scroller,
        (direction) => {
          const list = initial ? (initial = false, card.entries) : card.readEntries();
          return collect(direction, list);
        },
        { deadline, stepRatio: 0.85, maxPasses: 30, stepWaitMs: 900, signal }
      );
      reachedEnd = result.reachedEnd;
    } else {
      scroller.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      const direction = getComputedStyle(scroller).direction === "rtl" ? -1 : 1;
      collect(direction, card.entries);
      const previousLeft = scroller.scrollLeft;
      const previousSnap = scroller.style.getPropertyValue("scroll-snap-type");
      const previousPriority = scroller.style.getPropertyPriority("scroll-snap-type");
      scroller.style.setProperty("scroll-snap-type", "none", "important");
      try {
        let position = 0;
        for (let pass = 0; pass < 30 && scroller.isConnected && performance.now() < deadline; pass++) {
          signal.throwIfAborted();
          scroller.scrollTo({ left: direction * position, behavior: "instant" });
          await waitForMediaChange(scroller, () => collect(direction, card.readEntries()),
            Math.min(900, Math.max(0, deadline - performance.now())), signal);
          if (!scroller.isConnected) break;
          const maximum = scroller.scrollWidth - scroller.clientWidth;
          const actual = direction * scroller.scrollLeft;
          const visibleAsset = collect(direction, card.readEntries());
          const clampedTarget = Math.min(position, Math.max(0, maximum));
          if (Math.abs(actual - clampedTarget) > 4 || !scroller.clientWidth) break;
          if (actual >= maximum - 2) {
            reachedEnd = visibleAsset;
            break;
          }
          position = Math.min(maximum, position + Math.max(1, Math.floor(scroller.clientWidth * 0.85)));
        }
      } finally {
        scroller.scrollTo({ left: previousLeft, behavior: "instant" });
        if (previousSnap) scroller.style.setProperty("scroll-snap-type", previousSnap, previousPriority);
        else scroller.style.removeProperty("scroll-snap-type");
      }
    }
    const entries = Array.from(slots.values()).sort((a, b) => a.position - b.position);
    return { entries, incomplete: !reachedEnd || entries.some((entry) => !entry.src) };
  }

  function xShotCarouselMediaBlock(scroller, article) {
    const matchesOrContains = (element, selector) =>
      element.matches(selector) || Boolean(element.querySelector(selector));
    if (scroller === article || !article.contains(scroller) || matchesOrContains(scroller, POST_CONTENT)) return null;

    let block = scroller;
    // Player controls inside the track also use role=group. Only boundaries
    // outside the track should stop us before the author, time or action bar.
    while (block.parentElement !== article) {
      const parent = block.parentElement;
      if (parent.matches(GALLERY_BOUNDARY) || Array.from(parent.children).some(sibling =>
          sibling !== block && matchesOrContains(sibling, GALLERY_BOUNDARY + ', a[href*="/status/"], video, img'))) break;
      block = parent;
    }
    return block;
  }

  function xShotReadMountedCarousel(scroller, postId, entries) {
    if (!postId || !scroller.clientWidth) return null;
    const mixed = Boolean(deepQuery(scroller, `video, ${VIDEO}`));
    // Only the static renderer can replace a playable track with its posters.
    if (mixed && !entries) return null;
    const slides = mixed ? entries.filter(item => item.scroller === scroller) : null;
    if (mixed && slides.length !== scroller.children.length) return null;
    const links = mixed ? slides.map(item => item.node) : deepQueryAll(scroller, MEDIA_LINK);
    if (links.length < 2) return null;

    const bounds = scroller.getBoundingClientRect();
    if (Math.abs(bounds.width - scroller.offsetWidth) > 1) return null;
    const style = getComputedStyle(scroller);
    const rtl = style.direction === "rtl";
    const gap = Math.min(16, parseFloat(style.getPropertyValue?.("column-gap") || style.columnGap) || 0) + 2;
    const padStart = parseFloat(rtl
      ? (style.getPropertyValue?.("padding-right") || style.paddingRight)
      : (style.getPropertyValue?.("padding-left") || style.paddingLeft)) || 0;
    const padEnd = parseFloat(rtl
      ? (style.getPropertyValue?.("padding-left") || style.paddingLeft)
      : (style.getPropertyValue?.("padding-right") || style.paddingRight)) || 0;
    const viewportLeft = bounds.left + scroller.clientLeft;
    const viewportRight = viewportLeft + scroller.clientWidth;
    const scrollLeft = Math.abs(scroller.scrollLeft);
    const items = [];
    let end = padStart;

    // Any hole in the track may be a slide X will mount only after scrolling.
    for (const [index, link] of links.entries()) {
      const entry = slides?.[index];
      if (entry?.videoMedia) {
        const slide = scroller.children[index];
        if (!entry.src || !slide.contains(entry.node)) return null;
        const rect = slide.getBoundingClientRect();
        const start = scrollLeft + (rtl ? viewportRight - rect.right : rect.left - viewportLeft);
        if (Math.abs(start - end) > gap || rect.width <= 0) return null;
        end = start + rect.width;
        items.push({ ...entry, width: entry.width || rect.width, height: entry.height || rect.height });
        continue;
      }
      const permalink = mediaPermalink(entry && !link.matches(MEDIA_LINK) ? link.querySelector(MEDIA_LINK) : link);
      const container = entry ? link : mediaContainerForLink(link, scroller);
      const { image } = mediaElementIn(container);
      const declared = imageUrl(image);
      const lazy = !declared || declared.startsWith("data:") ? lazyPhotoUrl(container) : "";
      const src = lazy || declared;
      const loadedSrc = assetUrl(image?.currentSrc || image?.getAttribute("src"));
      if (permalink?.id !== postId || permalink.slot !== `photo/${index + 1}` || !src) return null;
      if (src !== loadedSrc && (!MEDIA_PATH.test(src) ||
          (MEDIA_PATH.test(loadedSrc) && assetKey(src) !== assetKey(loadedSrc)))) return null;
      const slide = carouselSlideFor(container, scroller);
      const rect = slide.getBoundingClientRect();
      const start = scrollLeft + (rtl ? viewportRight - rect.right : rect.left - viewportLeft);
      if (Math.abs(start - end) > gap || rect.width <= 0) return null;
      let width;
      let height;
      if (src === loadedSrc && image?.complete && image.naturalWidth && image.naturalHeight) {
        width = image.naturalWidth;
        height = image.naturalHeight;
      } else if (MEDIA_PATH.test(src) && rect.height > 0) {
        width = rect.width;
        height = rect.height;
      } else {
        return null;
      }
      end = start + rect.width;
      items.push({ node: slide, src, alt: image?.alt?.trim() || "帖子图片", width, height });
    }
    const endMatches = Math.abs(end + padEnd - scroller.scrollWidth) <= gap ||
      (padEnd > 0 && Math.abs(end - scroller.scrollWidth) <= gap);
    return endMatches ? items : null;
  }

  const PHOTO_BADGE_LABEL = /^(?:alt|gif|4k|hd|live|\d+:\d+)$/i;

  function isHarmlessPhotoOverlayText(link) {
    const raw = (link.textContent || "").trim();
    if (!raw) return true;
    const tokens = raw.split(/\s+/).filter(Boolean);
    return tokens.length <= 2 && tokens.every((token) => PHOTO_BADGE_LABEL.test(token));
  }

  function largePhotoGridTarget(link) {
    let cur = link?.parentElement;
    for (let depth = 0; depth < 4 && cur; depth++, cur = cur.parentElement) {
      if (getComputedStyle(cur).display === "grid") return cur;
      if (cur.matches?.(GALLERY_BOUNDARY) || cur.querySelector?.(GALLERY_BOUNDARY)) break;
      if (cur.querySelectorAll?.(MEDIA_LINK).length !== 1) break;
    }
    return link?.parentElement || null;
  }

  // Only replace a complete, photo-only grid. Never absorb an author, quote or controls.
  // Tolerate harmless photo overlay badges such as ALT pills inside each photo link.
  function xShotLargePhotoGrid(link) {
    const grid = largePhotoGridTarget(link);
    if (!grid || grid.children.length < 5 || getComputedStyle(grid).display !== "grid" ||
        grid.scrollWidth > grid.clientWidth + 4 || deepQuery(grid, "video") || grid.querySelector("time, article")) return null;
    const id = mediaPermalink(link)?.id;
    if (!id) return null;
    const items = [];
    for (const child of grid.children) {
      const childLink = child.matches(MEDIA_LINK) ? child : child.querySelector(MEDIA_LINK);
      if (!childLink || (!child.matches(MEDIA_LINK) && child.querySelectorAll(MEDIA_LINK).length !== 1)) return null;
      if (!isHarmlessPhotoOverlayText(child)) return null;
      for (const btn of child.querySelectorAll("button")) {
        const label = (btn.textContent || "").trim();
        if (label && !PHOTO_BADGE_LABEL.test(label)) return null;
      }
      const ref = mediaPermalink(childLink);
      const { image } = mediaElementIn(child);
      const src = imageUrl(image);
      if (ref?.id !== id || ref.slot !== "photo/" + (items.length + 1) || !src) return null;
      let width = image.naturalWidth;
      let height = image.naturalHeight;
      if (!image.complete || !width || !height) {
        const rect = child.getBoundingClientRect();
        if (MEDIA_PATH.test(src) && rect.width > 0 && rect.height > 0) {
          width = rect.width;
          height = rect.height;
        } else {
          return null;
        }
      }
      items.push({ src, alt: image.alt, width, height });
    }
    return items;
  }

  function mountedGalleryReplacements(card) {
    const replacements = new Map();
    for (let current = card; current; current = current.quote) {
      for (const entry of current.entries) {
        if (!entry.scroller && entry.replacePlaceholder) replacements.set(entry.node, [entry]);
      }
      if (!current.post.needsLoad || current.more || current.entries.some((entry) => !entry.src)) continue;
      const counts = new Map();
      for (const { scroller } of current.entries) {
        if (scroller) counts.set(scroller, (counts.get(scroller) || 0) + 1);
      }
      if (!counts.size) continue;

      const galleries = new Map();
      for (const [scroller, count] of counts) {
        const items = xShotReadMountedCarousel(scroller, current.post.id, current.entries);
        if (items?.length !== count) break;
        const block = xShotCarouselMediaBlock(scroller, current.root);
        if (!block || galleries.has(block)) break;
        galleries.set(block, items);
      }
      if (galleries.size === counts.size) {
        for (const [block, items] of galleries) replacements.set(block, items);
        current.post.needsLoad = false;
      }
    }
    return replacements;
  }

  function smartGallerySpec(items, styleIndex) {
    const ratios = items.map((item) => {
      const image = item.width && item.height ? null : item.node?.querySelector?.("img");
      const width = item.width || image?.naturalWidth;
      const height = item.height || image?.naturalHeight;
      return width > 0 && height > 0 ? width / height : 1;
    });

    // A justified row's height is its available width divided by the sum of
    // aspect ratios. Choose breaks and row count together, preserving order.
    const costs = [0];
    const breaks = [];
    for (let end = 1; end <= items.length; end++) {
      let sum = 0;
      let narrowest = Infinity;
      for (let start = end - 1; start >= Math.max(0, end - 3); start--) {
        sum += ratios[start];
        narrowest = Math.min(narrowest, ratios[start]);
        // Prefer rows about 45% as tall as the gallery is wide. Discourage
        // extra rows and thumbnails narrower than a quarter of the gallery.
        const heightError = Math.log(sum / 2.2);
        const widthDeficit = Math.max(0, 1 - 4 * narrowest / sum);
        const cost = costs[start] + 1 + 4 * heightError ** 2 + 12 * widthDeficit ** 2;
        if (cost < (costs[end] ?? Infinity)) {
          breaks[end] = start;
          costs[end] = cost;
        }
      }
    }

    const groups = [];
    let end = items.length;
    while (end > 0) {
      const start = breaks[end];
      const row = ratios.slice(start, end);
      // CSS Grid leaves unused space when the flex factors sum to less than one.
      const unit = Math.min(...row);
      const tracks = row.map((r) => `minmax(0,${r / unit}fr)`).join(" ");
      groups.push({
        t: "div", s: styleIndex(`display:grid;grid-template-columns:${tracks};gap:2px;width:100%`),
        c: items.slice(start, end).map((item, i) => ({
          t: "img", m: 1, a: { src: item.src, alt: item.alt || "帖子图片" },
          s: styleIndex("display:block;min-width:0;width:100%;height:auto;max-height:none;object-fit:contain;aspect-ratio:" + ratios[start + i])
        }))
      });
      end = start;
    }
    return {
      t: "div", c: groups.reverse(),
      s: styleIndex("display:flex;flex-direction:column;gap:2px;width:100%;margin-top:12px;overflow:hidden;border-radius:16px;direction:ltr")
    };
  }

  function carouselGallerySpec(items, styleIndex, layout) {
    if (layout !== "original" && items.length >= 2) return smartGallerySpec(items, styleIndex);
    const galleryStyle = [
      "display:grid",
      `grid-template-columns:${items.length === 1 ? "minmax(0,1fr)" : "repeat(2,minmax(0,1fr))"}`,
      "gap:2px",
      "width:100%",
      "margin-top:12px",
      "overflow:hidden",
      "border-radius:16px",
      "background:#000"
    ].join(";");
    return { t: "div", s: styleIndex(galleryStyle), c: items.map((item, index) => {
      const span = items.length === 3 && index === 0 ? ";grid-column:1 / -1" : "";
      // A lazy wrapper can be only one line high. Let the fetched photo size itself.
      const rect = !item.replacePlaceholder && item.node?.getBoundingClientRect?.();
      const aspect = rect?.width > 0 && rect?.height > 0 ? `;aspect-ratio:${rect.width} / ${rect.height}` : "";
      return {
        t: "div",
        s: styleIndex("display:flex;align-items:center;justify-content:center;min-width:0;background:#000" + span),
        c: [{
          t: "img", m: 1, a: { src: item.src, alt: item.alt || "帖子图片" },
          s: styleIndex("display:block;width:100%;height:auto;max-width:100%;object-fit:contain" + aspect)
        }]
      };
    }) };
  }

  // Lazy slides may have only a placeholder size when first collected.
  function xShotMeasuredGalleryItems(gallery, items) {
    const images = gallery.querySelectorAll("img");
    return items.map((item, index) => {
      const image = images[index];
      return image?.naturalWidth && image.naturalHeight
        ? { ...item, width: image.naturalWidth, height: image.naturalHeight } : item;
    });
  }

  function buildTemporaryGallery(items, layout) {
    function create(spec) {
      const element = document.createElement(spec.t);
      element.style.cssText = spec.s;
      if (spec.a) {
        element.src = spec.a.src;
        element.alt = spec.a.alt;
      }
      if (spec.c) element.append(...spec.c.map(create));
      return element;
    }
    return create(carouselGallerySpec(items, (css) => css, layout));
  }

  function photoCount(entries) {
    return new Set(entries.filter(item => !item.videoMedia).map(item => item.slot || item.node)).size;
  }

  async function completeMedia(card, initial, deadline, signal, expansions) {
    const entries = [];
    const visited = new Set();
    let issue = card.more ? "text" : !card.root.isConnected ? "pending" : null;
    for (const entry of card.entries) {
      if (!entry.scroller) {
        entries.push(entry);
        if (!entry.src && !entry.hasVisualFrame) issue ||= "media";
      } else if (!visited.has(entry.scroller)) {
        visited.add(entry.scroller);
        const scan = await scanCarousel(card, entry.scroller, deadline, signal);
        entries.push(...scan.entries);
        if (scan.incomplete) issue ||= "carousel";
        const validItems = scan.entries.filter((item) => item.src);
        if (!scan.incomplete && (validItems.length >= 2 || (validItems.length >= 1 && entry.scroller.querySelector("video")))) {
          expansions.push({ root: card.root, scroller: entry.scroller, items: validItems });
        }
      }
    }
    // The PNG is drawn from the current tree. Stale URLs from before an
    // expansion cannot fill a hole where the corresponding node disappeared.
    const images = mediaImages(entries);
    const expectedPhotos = photoCount(initial?.entries || []);
    if (photoCount(entries) < expectedPhotos) issue ||= "media";
    const quote = card.quote ? await completeMedia(card.quote, initial?.quote, deadline, signal, expansions) : initial?.post.quote || null;
    signal.throwIfAborted();
    const post = { ...card.post, images, quote };
    if (!hasPostContent(post, card.hasLinkPreview) && !entries.some(entry => entry.hasVisualFrame)) issue ||= "pending";
    post.needsLoad = Boolean(issue);
    if (issue) {
      post.loadIssue = issue;
      post.expectedPhotos = Math.max(expectedPhotos, photoCount(entries));
    }
    return post;
  }

  async function xShotLoadPost(article, signal, options = {}) {
    signal.throwIfAborted();
    const deadline = performance.now() + WORK_TIMEOUT;
    const initial = readCard(article, undefined, false, options);
    let card = initial;
    // Reuse an indexed source only if that exact post and photo slot remount.
    if (initial.more && initial.post.id === options.workPostId) {
      const photoSources = { ...options.photoSources };
      for (const { slot, src } of initial.post.images) {
        if (slot?.startsWith("photo/") && MEDIA_PATH.test(src)) photoSources[slot] ||= src;
      }
      options = { ...options, photoSources };
    }
    function refresh() {
      if (!article.isConnected && initial.post.id) {
        const replacement = Array.from(document.querySelectorAll("article")).find((candidate) =>
          !candidate.parentElement?.closest("article, [data-slot=embedded-tweet-frame]") && readArticleId(candidate) === initial.post.id);
        if (replacement) article = replacement;
      }
      return article.isConnected ? readCard(article, undefined, false, options) : card;
    }
    const viewport = { top: window.scrollY, left: window.scrollX, behavior: "instant" };
    const expandedTemporarily = [];
    const posterGalleries = new Map();
    try {
      for (let depth = 0; cardAtDepth(card, depth) && performance.now() < deadline; depth++) {
        const control = cardAtDepth(card, depth).more;
        if (!canExpandInline(control)) continue;
        const expandDeadline = Math.min(deadline, performance.now() + 2200);
        control.click();
        card = refresh();
        while (cardAtDepth(card, depth)?.more && performance.now() < expandDeadline) {
          await pause(Math.min(160, Math.max(0, expandDeadline - performance.now())), signal);
          card = refresh();
        }
      }
      for (let depth = 0; cardAtDepth(card, depth) && performance.now() < deadline; depth++) {
        const current = cardAtDepth(card, depth);
        const missing = current.entries.find((entry) => !entry.src && !entry.hasVisualFrame && !entry.scroller);
        const expected = photoCount(cardAtDepth(initial, depth)?.entries || []);
        if (!missing && photoCount(current.entries) >= expected && hasPostContent(current.post, current.hasLinkPreview)) continue;
        (missing?.node || current.root).scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
        await waitForMediaChange(current.root, () => {
          card = refresh();
          const next = cardAtDepth(card, depth);
          return Boolean(next && photoCount(next.entries) >= expected && hasPostContent(next.post, next.hasLinkPreview) &&
            !next.entries.some((entry) => !entry.src && !entry.hasVisualFrame && !entry.scroller));
        }, Math.min(900, Math.max(0, deadline - performance.now())), signal);
        card = refresh();
      }
      const expansions = [];
      const post = await completeMedia(card, initial, deadline, signal, expansions);
      if (options.workPostId && post.needsLoad) return post;
      for (const { root, scroller, items } of expansions) {
        if (!scroller.isConnected || !card.root.contains(root)) continue;
        const mediaBlock = xShotCarouselMediaBlock(scroller, root);
        if (!mediaBlock) continue;
        if (items.some(item => item.videoMedia) || mediaBlock.querySelector("video")) {
          // Replace the entire aspect-ratio wrapper only in the serialized PNG.
          // Inserting a second gallery beside a live player duplicates and clips it.
          posterGalleries.set(mediaBlock, items);
          continue;
        }
        const gallery = buildTemporaryGallery(items, options.galleryLayout);
        const prevDisplay = mediaBlock.style.display;
        mediaBlock.style.display = "none";
        mediaBlock.insertAdjacentElement("afterend", gallery);
        expandedTemporarily.push({ mediaBlock, gallery, items, prevDisplay });
      }
      if (card.root.isConnected) {
        await xShotWaitForCardImages(card.root, signal, Math.min(1500, Math.max(200, deadline - performance.now())), Boolean(options.workPostId));
      }
      signal.throwIfAborted();
      if (!card.root.isConnected || card.entries.some(item => !item.scroller && !item.node.isConnected)) {
        post.needsLoad = true;
        post.loadIssue = "media";
        post.expectedPhotos = photoCount(card.entries);
        return post;
      }
      if (options.hideMetrics) post.metrics = [];
      const galleries = mountedGalleryReplacements(card);
      for (const [block, items] of posterGalleries) galleries.set(block, items);
      if (options.galleryLayout !== "original") {
        for (const { gallery, items } of expandedTemporarily) {
          if (items.length >= 2) galleries.set(gallery, xShotMeasuredGalleryItems(gallery, items));
        }
      }
      post.render = card.root.isConnected ? captureCardRender(card.root, card.embedded, undefined, options, galleries) : null;
      return post;
    } finally {
      for (const { mediaBlock, gallery, prevDisplay } of expandedTemporarily) {
        gallery.remove();
        mediaBlock.style.display = prevDisplay;
      }
      if (!signal.aborted && (window.scrollY !== viewport.top || window.scrollX !== viewport.left)) window.scrollTo(viewport);
    }
  }

  Object.assign(globalThis, {
    xShotPreparePageImages, xShotReadPost, xShotReadPosts, xShotReadPhotoSources, xShotCreateSnapshotBatch, xShotReadPostTheme, xShotReadPostBackground, xShotLoadPost,
    xShotMeasuredGalleryItems, xShotLargePhotoGridTarget: largePhotoGridTarget, xShotLargePhotoGrid, xShotBuildGallery: buildTemporaryGallery, xShotWaitForCardImages, xShotCarouselMediaBlock, xShotReadMountedCarousel
  });
})();
