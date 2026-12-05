(() => {
  const QUOTE_FRAME = '[data-testid="quoteTweet"], [data-slot="embedded-tweet-frame"]';
  const AUTHOR = '[data-testid="User-Name"], [data-slot="post-author"], [data-slot="user-name"]';
  const AVATAR = '[data-post-avatar], [data-testid="Tweet-User-Avatar"], [data-testid^="UserAvatar-Container"], [data-slot="post-avatar"]';
  const BODY = '[data-testid="tweetText"], [data-slot="post-text"], [dir="auto"].whitespace-pre-wrap';
  const TRANSLATION = '[data-testid="tweetTranslation"], [data-testid="translatedTweetText"], [data-testid="tweetTextTranslation"], [data-slot="translated-post-text"], [data-slot="post-translation"]';
  const MORE = '[data-testid="tweet-text-show-more-link"], [data-testid="tweetTextShowMore"], [data-slot="post-text-show-more"]';
  const MORE_LABEL = /^(?:show more|read more|显示更多|顯示更多|展开全文|展開全文|查看更多|もっと見る|続きを読む|더 보기|ver más|voir plus|mehr anzeigen)$/i;
  const PHOTO = '[data-testid="tweetPhoto"], [data-slot="post-media-item"]';
  const VIDEO = '[data-testid="videoPlayer"], [data-testid="videoComponent"], [data-slot="post-video"]';
  const MEDIA_LINK = 'a[href*="/photo/"], a[href*="/video/"]';
  const MEDIA_PATH = /^https:\/\/pbs\.twimg\.com\/(?:media|ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb)\//;
  const HIDDEN = '[hidden], [aria-hidden="true"], .sr-only, .visually-hidden';
  const REPLY_CONTEXT = '[data-testid="replyContext"], [data-testid="replyingTo"], [data-slot="reply-context"], [data-slot="post-reply-context"]';
  const REPLY_LABEL = /^(?:replying to|正在回复|回复给|回覆給|返信先[:：]?)\s*@/i;
  const METRICS = [
    ["reply", '[data-testid="reply"], [data-engagement-action="reply"]'],
    ["repost", '[data-testid="retweet"], [data-testid="unretweet"], [data-engagement-action="retweet"], [data-engagement-action="repost"]'],
    ["like", '[data-testid="like"], [data-testid="unlike"], [data-engagement-action="like"]'],
    ["view", '[data-testid="analytics"], [data-testid="viewCount"], [data-engagement-action="view"], a[href$="/analytics"]'],
    ["bookmark", '[data-testid="bookmark"], [data-testid="removeBookmark"], [data-engagement-action="bookmark"]']
  ];
  const COUNT = /\p{Nd}+(?:[.,'’\u00a0\u202f ]\p{Nd}+)*(?:[ \u00a0\u202f]?(?:[KMB](?![\p{L}\p{N}])|万|萬|億|亿|천|만))?/iu;
  const WORK_TIMEOUT = 8000;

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
    if (/^data:image\/(?:png|jpeg|gif|webp|avif);base64,[A-Za-z\d+/]+=*$/i.test(source)) return source;
    try {
      const url = new URL(source, location.href);
      if (url.protocol !== "https:" || !["pbs.twimg.com", "abs.twimg.com"].includes(url.hostname) || url.port || url.username || url.password) return "";
      url.hash = "";
      return url.href;
    } catch {
      return "";
    }
  }

  function imageUrl(image) {
    if (!image) return "";
    const srcset = image.getAttribute("srcset") || image.closest("picture")?.querySelector("source[srcset]")?.getAttribute("srcset");
    const srcsetUrl = srcset?.trim().split(/\s+/)[0].replace(/,$/, "");
    return [image.getAttribute("data-src"), image.currentSrc, image.getAttribute("src"), srcsetUrl]
      .map(assetUrl).find(Boolean) || "";
  }

  function quoteFrame(root) {
    const article = root.closest("article");
    const inCard = (node) => node.parentElement?.closest("article") === article;
    const marked = Array.from(root.querySelectorAll(QUOTE_FRAME)).find(inCard);
    if (marked) return marked;
    return Array.from(root.querySelectorAll('[role="link"]')).find((node) => inCard(node) &&
      node.querySelector(`${AUTHOR}, ${AVATAR}`) && node.querySelector(BODY) &&
      (xShotStatusId(framePermalink(node)) || node.querySelector('a[href*="/status/"] time, a[href*="/status/"][aria-hidden="true"]')));
  }

  function framePermalink(frame) {
    return frame?.getAttribute("data-href") || frame?.getAttribute("href");
  }

  function cardId(root, frame, links) {
    const id = xShotStatusId(framePermalink(frame)) || (root.matches("article") && getStatusId(root));
    if (id) return id;
    const ids = new Set(links.map((link) => xShotStatusId(link.getAttribute("href"))).filter(Boolean));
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
    const avatar = own(`${AVATAR}, img[src*="pbs.twimg.com/profile_images/"], img[src*="pbs.twimg.com/default_profile_images/"]`)[0];
    const avatarImage = avatar?.matches("img") ? avatar : avatar?.querySelector("img");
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
    const displayName = own('[data-testid="UserDisplayName"], [data-slot="display-name"], [data-slot="post-display-name"]')[0];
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

  function moreControl(own, body) {
    const buttons = own(MORE).filter((node) => !node.closest(HIDDEN) && node.getClientRects().length);
    if (buttons.length || !body) return buttons[0];
    return own('button, a, [role="button"]').find((node) => {
      const adjacent = body.contains(node) || body.nextElementSibling === node || node.parentElement?.previousElementSibling === body;
      return adjacent && !node.closest(HIDDEN) && node.getClientRects().length && MORE_LABEL.test(compactText(node));
    });
  }

  function mediaPermalink(link) {
    if (!link) return null;
    const href = link.getAttribute("href");
    const match = href.match(/^(.*\/status\/\d+)\/(photo|video)\/(\d+)(?:[/?#]|$)/);
    const id = match && xShotStatusId(match[1]);
    return id ? { id, slot: `${match[2]}/${match[3]}`, video: match[2] === "video" } : null;
  }

  function horizontalScroller(node, root) {
    for (let parent = node.parentElement; parent && parent !== root; parent = parent.parentElement) {
      if (parent.clientWidth && parent.scrollWidth > parent.clientWidth + 4 &&
          ["auto", "scroll", "hidden"].includes(getComputedStyle(parent).overflowX)) return parent;
    }
    return null;
  }

  function backgroundImage(node) {
    for (const element of [node, ...node.querySelectorAll('[style*="background-image"]')]) {
      const url = getComputedStyle(element).backgroundImage.match(/^url\(["']?(.*?)["']?\)$/)?.[1];
      const src = assetUrl(url);
      if (src) return src;
    }
    return "";
  }

  function readMedia(own, root, id) {
    const seen = new Set();
    const entries = [];
    for (const candidate of own(`${MEDIA_LINK}, ${PHOTO}, ${VIDEO}, img, video`)) {
      const link = candidate.closest(MEDIA_LINK);
      const permalink = mediaPermalink(link);
      if (permalink && id && permalink.id !== id) continue;
      const kind = candidate.closest(`${PHOTO}, ${VIDEO}`);
      const node = (permalink && root.contains(link) && link) || (kind && root.contains(kind) && kind) || candidate;
      if (seen.has(node) || node.closest(HIDDEN)) continue;
      const image = node.matches("img") ? node : node.querySelector("img");
      const imageSrc = imageUrl(image);
      const video = node.matches("video") ? node : node.querySelector("video");
      const videoMedia = Boolean(video || permalink?.video || node.matches(VIDEO) || node.querySelector(VIDEO));
      if (!permalink && !kind && !videoMedia && !MEDIA_PATH.test(imageSrc)) continue;
      if (node.closest(BODY)) continue;
      seen.add(node);
      const src = (videoMedia && assetUrl(video?.getAttribute("poster"))) || imageSrc || backgroundImage(node);
      const alt = image?.alt.trim() || video?.getAttribute("aria-label") || (videoMedia ? "视频封面" : "帖子图片");
      entries.push({ node, src, alt, slot: permalink?.slot, scroller: horizontalScroller(node, root) });
    }
    return entries;
  }

  function assetKey(src) {
    if (src.startsWith("data:")) return src;
    const url = new URL(src);
    url.searchParams.delete("name");
    url.searchParams.sort();
    return url.href;
  }

  function mediaImages(entries) {
    const seen = new Set();
    return entries.flatMap(({ src, alt }) => {
      if (!src) return [];
      const key = assetKey(src);
      if (seen.has(key)) return [];
      seen.add(key);
      return [{ src, alt }];
    });
  }

  function readCard(root, frame) {
    const article = root.closest("article");
    const embedded = quoteFrame(root);
    const own = (selector) => Array.from(root.querySelectorAll(selector)).filter((node) =>
      node.closest("article") === article && !embedded?.contains(node));
    const bodies = own(BODY).filter((node) => !node.closest(HIDDEN) && node.getClientRects().length);
    const body = bodies.find((node) => !node.closest(TRANSLATION));
    const translation = own(TRANSLATION).find((node) => !node.closest(HIDDEN) && node.getClientRects().length);
    const translationBody = translation?.querySelector(`${BODY}, [lang][dir="auto"]`) || translation ||
      bodies.find((node) => body?.lang && node.lang && node.lang !== body.lang && !body.contains(node));
    const links = own('a[href*="/status/"]').filter((link) => !link.closest(BODY));
    const id = cardId(root, frame, links);
    const statusLinks = links.filter((link) => id && xShotStatusId(link.getAttribute("href")) === id);
    const permalink = statusLinks[0]?.getAttribute("href") || framePermalink(frame) || root.parentElement?.getAttribute("data-href");
    const timestamp = own("time")[0];
    const time = compactText(timestamp) || timestamp?.getAttribute("datetime") || compactText(statusLinks.find((link) => !link.closest(HIDDEN)));
    const more = moreControl(own, body);
    const text = readText(body, more);
    const entries = readMedia(own, root, id);
    const images = mediaImages(entries);
    const quote = embedded && readCard(embedded.matches("article") ? embedded : embedded.querySelector("article") || embedded, embedded);
    const emptyBody = !text && !images.length && !quote;
    const reply = Boolean(own(REPLY_CONTEXT)[0]) || Boolean(body && own("div[dir]").some((node) =>
      !node.contains(body) && (node.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING) &&
      node.querySelector("a[href]") && REPLY_LABEL.test(compactText(node))));
    const post = {
      id, ...readAuthor(own, body, permalink), text, translation: readText(translationBody), time, metrics: readMetrics(own), images,
      quote: quote?.post || null,
      needsLoad: Boolean(more || emptyBody || entries.some((entry) => !entry.src || entry.scroller)),
      reply
    };
    return { root, post, more, quote, entries, readEntries: () => readMedia(own, root, id) };
  }

  function xShotReadPost(article) {
    return readCard(article).post;
  }

  function xShotReadPostTheme() {
    for (const element of [document.querySelector('[data-testid="primaryColumn"], main'), document.body, document.documentElement]) {
      if (!element) continue;
      const color = getComputedStyle(element).backgroundColor;
      if (!/^rgba?\(/.test(color)) continue;
      const [red, green, blue, alpha = 1] = color.match(/[\d.]+/g).map(Number);
      if (alpha >= 0.5) return red * 0.2126 + green * 0.7152 + blue * 0.0722 < 128 ? "dark" : "light";
    }
    return getComputedStyle(document.documentElement).colorScheme === "dark" ? "dark" : "light";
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

  async function scanCarousel(card, scroller, deadline, signal) {
    scroller.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    const slots = new Map();
    const direction = getComputedStyle(scroller).direction === "rtl" ? -1 : 1;
    function collect(entries) {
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
    collect(card.entries);

    let reachedEnd = false;
    const previousLeft = scroller.scrollLeft;
    const previousSnap = scroller.style.getPropertyValue("scroll-snap-type");
    const previousPriority = scroller.style.getPropertyPriority("scroll-snap-type");
    scroller.style.setProperty("scroll-snap-type", "none", "important");
    try {
      let position = 0;
      for (let pass = 0; pass < 30 && scroller.isConnected && performance.now() < deadline; pass++) {
        signal.throwIfAborted();
        scroller.scrollTo({ left: direction * position, behavior: "instant" });
        // A hidden tab can delay scroll and image callbacks. Wait for the current slide's
        // media to appear, with the timer covering a stalled or unsupported lazy loader.
        await waitForMediaChange(scroller, () => collect(card.readEntries()),
          Math.min(900, Math.max(0, deadline - performance.now())), signal);
        if (!scroller.isConnected) break;
        const maximum = scroller.scrollWidth - scroller.clientWidth;
        const actual = direction * scroller.scrollLeft;
        const visibleAsset = collect(card.readEntries());
        if (Math.abs(actual - position) > 2 || !scroller.clientWidth) break;
        if (actual >= maximum - 1) {
          // A virtualized last slide may have no element in the collected slots yet.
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
    const entries = Array.from(slots.values()).sort((a, b) => a.position - b.position);
    return { entries, incomplete: !reachedEnd || entries.some((entry) => !entry.src) };
  }

  async function completeMedia(card, initial, deadline, signal) {
    const entries = [];
    const visited = new Set();
    let incomplete = Boolean(card.more || !card.root.isConnected);
    for (const entry of card.entries) {
      if (!entry.scroller) {
        entries.push(entry);
        incomplete ||= !entry.src;
      } else if (!visited.has(entry.scroller)) {
        visited.add(entry.scroller);
        const scan = await scanCarousel(card, entry.scroller, deadline, signal);
        entries.push(...scan.entries);
        incomplete ||= scan.incomplete;
      }
    }
    const photos = mediaImages(entries);
    // Re-rendering the detail or a virtualized slide can remove media that was already visible.
    const images = mediaImages([...photos, ...(initial?.post.images || [])]);
    const quote = card.quote ? await completeMedia(card.quote, initial?.quote, deadline, signal) : initial?.post.quote || null;
    signal.throwIfAborted();
    return { ...card.post, images, quote, needsLoad: incomplete || (!card.post.text && !images.length && !quote) };
  }

  async function xShotLoadPost(article, signal) {
    signal.throwIfAborted();
    const deadline = performance.now() + WORK_TIMEOUT;
    const initial = readCard(article);
    let card = initial;
    function refresh() {
      if (!article.isConnected && initial.post.id) {
        const replacement = Array.from(document.querySelectorAll("article")).find((candidate) =>
          !candidate.parentElement?.closest("article, [data-slot=embedded-tweet-frame]") && getStatusId(candidate) === initial.post.id);
        if (replacement) article = replacement;
      }
      return article.isConnected ? readCard(article) : card;
    }
    const viewport = { top: window.scrollY, left: window.scrollX, behavior: "instant" };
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
        const missing = current.entries.find((entry) => !entry.src && !entry.scroller);
        if (!missing && (current.post.text || current.post.quote || current.post.images.length)) continue;
        (missing?.node || current.root).scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
        await waitForMediaChange(current.root, () => {
          card = refresh();
          const next = cardAtDepth(card, depth);
          return Boolean(next && (next.post.text || next.post.quote || next.post.images.length) &&
            !next.entries.some((entry) => !entry.src && !entry.scroller));
        }, Math.min(900, Math.max(0, deadline - performance.now())), signal);
        card = refresh();
      }
      return await completeMedia(card, initial, deadline, signal);
    } finally {
      if (window.scrollY !== viewport.top || window.scrollX !== viewport.left) window.scrollTo(viewport);
    }
  }

  Object.assign(globalThis, { xShotReadPost, xShotReadPostTheme, xShotLoadPost });
})();
