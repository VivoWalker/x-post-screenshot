(() => {
  if (globalThis.__xShotSharedLoaded) return;
  globalThis.__xShotSharedLoaded = true;

  const QUOTE_FRAME_SELECTOR = '[data-testid="quoteTweet"], [data-slot="embedded-tweet-frame"]';
  const BODY_SELECTOR = '[data-testid="tweetText"], [data-slot="post-text"], div[dir="auto"].whitespace-pre-wrap';
  const PROTECTED_METRIC_ANCESTOR = 'article, time, img, video, [data-testid="tweetText"], [data-slot="post-text"], [data-testid="User-Name"], [data-slot="post-author"], [data-post-avatar], [data-testid="Tweet-User-Avatar"], [data-testid="tweetPhoto"], [data-testid="videoPlayer"], [data-testid="videoComponent"], [data-testid="quoteTweet"], [data-slot="embedded-tweet-frame"]';
  const STAT_LINK_SELECTOR = 'a[href*="/status/"][href$="/retweets"], a[href*="/status/"][href$="/reposts"], a[href*="/status/"][href$="/quotes"], a[href*="/status/"][href$="/likes"], a[href*="/status/"][href$="/bookmarks"]';
  const VIEW_METRIC_SELECTOR = 'a[href*="/status/"][href$="/analytics"], [data-testid="viewCount"], [data-engagement-action="view"]';

  function xShotStatusId(href) {
    if (!href) return null;
    try {
      const base = typeof location !== "undefined" && location.href ? location.href : "https://x.com";
      const url = new URL(href, base);
      if (!/^(?:www\.)?(?:x\.com|twitter\.com)$/.test(url.hostname)) return null;
      return url.pathname.match(/^\/(?:[^/]+|i\/web)\/status\/(\d+)\/?$/)?.[1] ?? null;
    } catch {
      return null;
    }
  }

  function xShotNormalizeMediaKey(src) {
    if (!src) return "";
    try {
      const base = typeof location !== "undefined" && location.href ? location.href : "https://x.com";
      const url = new URL(src, base);
      if (url.protocol === "data:") return src;
      url.searchParams.delete("name");
      url.searchParams.sort();
      return url.href;
    } catch {
      return src;
    }
  }

  function xShotFindPostWrapper(article, selector) {
    const wrapper = article?.parentElement?.closest?.(selector);
    if (!wrapper || wrapper.closest?.("article") || wrapper.matches?.("main")) return null;

    const row = article.closest?.('[data-testid="cellInnerDiv"], li, main');
    if (row && wrapper.contains && !row.contains(wrapper)) return null;
    // Quoted articles belong to this post. An adjacent article does not.
    for (const post of wrapper.querySelectorAll?.("article") || []) {
      if (!article.contains?.(post)) return null;
    }
    return wrapper;
  }

  function xShotPostLink(article) {
    const link = xShotFindPostWrapper(
      article,
      '[role="link"][data-href]:not([data-slot="embedded-tweet-frame"]):not([data-testid="quoteTweet"]), [role="article"][data-href]:not([data-slot="embedded-tweet-frame"]):not([data-testid="quoteTweet"])'
    );
    return xShotStatusId(link?.getAttribute("data-href")) ? link : null;
  }

  function xShotPostBox(article) {
    if (!article) return article;
    const link = xShotPostLink(article);
    const padded = xShotFindPostWrapper(article, ".px-horizontal.py-vertical");
    if (padded && (!link || padded.contains?.(link))) return padded;
    return link || article;
  }

  function xShotReplyComposers(article, box = article) {
    const content = xShotPostContent(article);
    const belongsToPost = (node) => {
      const owner = node.closest("article");
      return !owner || owner === article || owner === content;
    };
    const editors = box?.querySelectorAll?.(
      'textarea, [data-testid^="tweetTextarea_"], [contenteditable]:not([contenteditable="false" i])'
    );
    const ownEditors = Array.from(editors || []).filter((element) =>
      belongsToPost(element) &&
      !element.closest(`${QUOTE_FRAME_SELECTOR}, [role="dialog"]`) &&
      !element.closest(BODY_SELECTOR));
    // X can briefly mount two editors. Hidden drafts must stay out of media
    // scans too, but only a visible editor can define the selection boundary.
    const visible = [];
    const hidden = [];
    for (const editor of ownEditors) {
      (editor.getClientRects().length ? visible : hidden).push(editor);
    }
    // X can show a collapsed reply prompt before mounting the editable field.
    if (!visible.length) {
      const prompt = /^(?:发布你的回复|请输入回复|請輸入回覆|發佈你的回覆|發表你的回覆|post your reply|返信をポスト|返信を入力)[…。.]*$/i;
      for (const control of box?.querySelectorAll?.("button, [role=button]") || []) {
        if (!/^(回复|回覆|reply|返信)$/i.test(control.textContent.trim()) ||
            control.closest(`${QUOTE_FRAME_SELECTOR}, [role="dialog"], [role="group"]`) ||
            !belongsToPost(control)) continue;
        for (let row = control.parentElement; row && row !== box && row !== article && row !== content; row = row.parentElement) {
          if (row.querySelector('article, time, [role="group"], [data-testid="tweetText"], [data-slot="post-text"]')) break;
          if ([...row.querySelectorAll("span, div, [role=textbox]")].some((node) =>
            prompt.test(node.textContent.trim()) && (node.getClientRects().length || node.closest(".x-shot-transient-hidden")))) {
            visible.push(row);
            break;
          }
        }
      }
    }
    if (!visible.length && !hidden.length) return [];
    const rows = [...visible, ...hidden].map((editor) => replyContainer(editor, article, content, box));
    return [...new Set(rows)];
  }

  function replyContainer(editor, article, content, box) {
    const container = content.contains(editor) ? content : article.contains(editor) ? article : box;
    const row = editor.closest("form") || editor.closest(".cursor-text");
    let composer = row && row !== container && container.contains(row) ? row : editor;
    while (composer.parentElement && composer.parentElement !== container) {
      const parent = composer.parentElement;
      const divider = composer.previousElementSibling;
      // The detail view groups the editor with its own separator.
      const withDivider = parent.children.length === 2 && divider?.matches?.(".-mx-horizontal") &&
        divider.querySelector?.(".border-divider.border-t");
      if (parent.children.length !== 1 && !withDivider) break;
      composer = parent;
    }
    return composer;
  }

  function xShotComposedParent(node) {
    if (!node) return null;
    if (node.parentElement) return node.parentElement;
    const parent = node.parentNode;
    return (parent && (parent.host || parent._host)) || null;
  }

  function xShotComposedClosest(node, selector) {
    for (let cur = node; cur; cur = xShotComposedParent(cur)) {
      if (cur.nodeType === 1 && cur.matches?.(selector)) return cur;
    }
    return null;
  }

  function xShotComposedContains(ancestor, node) {
    if (!ancestor || !node) return false;
    if (ancestor.contains?.(node)) return true;
    for (let cur = node; cur; cur = xShotComposedParent(cur)) {
      if (cur === ancestor) return true;
    }
    return false;
  }

  function xShotDeepQueryAll(root, selector) {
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

  function xShotDeepQuery(root, selector) {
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

  function xShotPostMediaElements(article, selector) {
    const nodes = xShotDeepQueryAll(article, selector);
    if (!nodes.length) return nodes;
    const composers = xShotReplyComposers(article);
    return composers.length ? nodes.filter((node) =>
      !composers.some((row) => xShotComposedContains(row, node))) : nodes;
  }

  // XDS wraps a repost in a presentation-only article for the social row.
  // Read its sibling as the post, but keep the outer box for rendering.
  function xShotPostContent(article) {
    if (!article?.matches?.('article[role="none"]')) return article;
    const inner = article.querySelector(':scope > [id$="-social"] + article[role="none"]');
    if (!inner || inner.matches(QUOTE_FRAME_SELECTOR)) return article;
    const status = xShotPostLink(article);
    const time = inner.querySelector('a[id$="-time"][href*="/status/"]');
    return status && time?.closest("article") === inner &&
      xShotStatusId(time.getAttribute("href")) === xShotStatusId(status.getAttribute("data-href"))
      ? inner : article;
  }

  function xShotEngagementBars(article) {
    if (!article) return [];
    const box = xShotPostBox(article);
    const composers = xShotReplyComposers(article, box);
    const content = xShotPostContent(article);
    const isOwnOutsideContent = (node) =>
      (node.closest("article") || article) === content &&
      !node.closest(`${QUOTE_FRAME_SELECTOR}, [role="dialog"]`) &&
      !node.closest(BODY_SELECTOR) &&
      !composers.some((row) => row.contains(node));

    const results = [];
    const covered = (node) => results.some((existing) => existing === node || existing.contains?.(node));
    const addTarget = (node) => {
      if (!node || node === article || node === box || covered(node)) return;
      results.push(node);
    };

    // 1. Primary action bars (reply / repost / like / bookmark / share)
    for (const group of box.querySelectorAll?.('[role="group"]') || []) {
      if (isOwnOutsideContent(group) &&
          group.querySelector('[data-testid="reply"], [data-engagement-action="reply"], [data-testid="like"], [data-engagement-action="like"]')) {
        addTarget(group);
      }
    }

    // 2. Detail-page standalone stats rows (Reposts / Quotes / Likes / Bookmarks)
    for (const link of box.querySelectorAll?.(STAT_LINK_SELECTOR) || []) {
      if (!isOwnOutsideContent(link) || covered(link)) continue;
      let target = link;
      for (let parent = link.parentElement; parent && parent !== article && parent !== box; parent = parent.parentElement) {
        if (parent.querySelector(PROTECTED_METRIC_ANCESTOR)) break;
        const otherInteractive = Array.from(parent.querySelectorAll('a[href], button, [role="button"]'))
          .filter((el) => !el.matches(`${STAT_LINK_SELECTOR}, ${VIEW_METRIC_SELECTOR}`));
        if (otherInteractive.length) break;
        target = parent;
      }
      addTarget(target);
    }

    // 3. Detail-page inline or standalone Views counters (preserve <time>!)
    for (const viewNode of box.querySelectorAll?.(VIEW_METRIC_SELECTOR) || []) {
      if (!isOwnOutsideContent(viewNode) || covered(viewNode)) continue;
      let target = viewNode;
      for (let parent = viewNode.parentElement; parent && parent !== article && parent !== box; parent = parent.parentElement) {
        if (parent.querySelector(PROTECTED_METRIC_ANCESTOR)) break;
        const otherInteractive = Array.from(parent.querySelectorAll('a[href], button, [role="button"]'))
          .filter((el) => !el.matches(`${STAT_LINK_SELECTOR}, ${VIEW_METRIC_SELECTOR}`));
        if (otherInteractive.length) break;
        target = parent;
      }
      // Also hide an immediately preceding separator dot ("·") next to the timestamp.
      const prev = target.previousElementSibling;
      if (prev && !prev.querySelector("time") && /^[·•|]$/.test(prev.textContent.trim())) {
        addTarget(prev);
      }
      addTarget(target);
    }

    return results;
  }

  function getStatusId(article) {
    const postLink = xShotPostLink(article);
    if (postLink) return xShotStatusId(postLink.getAttribute("data-href"));

    const ids = new Set();
    const timestamps = new Set();
    const hiddenPermalinks = new Set();
    for (const link of article?.querySelectorAll?.('a[href*="/status/"]') || []) {
      const embedded = link.parentElement?.closest(`${QUOTE_FRAME_SELECTOR}, [role="link"]`);
      if (link.closest("article") !== article ||
          (embedded && article.contains(embedded)) ||
          link.closest('form, [contenteditable]:not([contenteditable="false" i]), [data-testid="tweetText"], [dir="auto"].whitespace-pre-wrap')) continue;
      const id = xShotStatusId(link.getAttribute("href"));
      if (!id) continue;
      if (link.querySelector("time")) {
        if (link.closest('[data-testid="User-Name"]')) return id;
        timestamps.add(id);
      }
      if (link.getAttribute("aria-hidden") === "true") hiddenPermalinks.add(id);
      ids.add(id);
    }
    if (timestamps.size === 1) return [...timestamps][0];
    if (hiddenPermalinks.size === 1) return [...hiddenPermalinks][0];
    return ids.size === 1 ? [...ids][0] : null;
  }

  function xShotHorizontalScroller(node, root) {
    for (let parent = xShotComposedParent(node); parent && parent !== root; parent = xShotComposedParent(parent)) {
      if (parent.clientWidth > 0 && parent.scrollWidth > parent.clientWidth + 4 &&
          ["auto", "scroll", "hidden"].includes(getComputedStyle(parent).overflowX)) return parent;
    }
    return null;
  }

  function xShotWaitForMediaChange(root, ready, timeout, signal) {
    signal?.throwIfAborted();
    if (ready()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      function finish() {
        observer.disconnect();
        clearTimeout(timer);
        signal?.removeEventListener("abort", finish);
        if (signal?.aborted) reject(signal.reason);
        else resolve();
      }
      const observer = new MutationObserver(() => {
        if (ready()) finish();
      });
      observer.observe(root, { subtree: true, childList: true, attributes: true });
      const timer = setTimeout(finish, timeout);
      signal?.addEventListener("abort", finish, { once: true });
    });
  }

  async function xShotWaitForImageElements(images, timeout, signal, { requireLoaded = false, ignoreHidden = false } = {}) {
    signal?.throwIfAborted();
    const pending = images.filter((image) => !image.complete);
    if (pending.length) {
      await new Promise((resolve, reject) => {
        const remaining = new Set(pending);
        const timer = setTimeout(done, timeout);
        function done() {
          clearTimeout(timer);
          signal?.removeEventListener("abort", done);
          for (const image of pending) {
            image.removeEventListener("load", loaded);
            image.removeEventListener("error", loaded);
          }
          if (signal?.aborted) reject(signal.reason);
          else resolve();
        }
        function loaded(event) {
          remaining.delete(event.target);
          if (!remaining.size) done();
        }
        signal?.addEventListener("abort", done, { once: true });
        for (const image of pending) {
          image.addEventListener("load", loaded);
          image.addEventListener("error", loaded);
        }
      });
    }
    // A photo can be transparent until its load handler runs. Only disregard
    // failed placeholders that are still hidden after the wait.
    if (requireLoaded && images.some((image) =>
      (!image.complete || !image.naturalWidth) &&
      (!ignoreHidden || image.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) !== false))) {
      throw new Error("帖子图片未完整加载，请等待图片显示后重试");
    }
    return pending.length > 0;
  }

  async function xShotScanCarouselTrack(scroller, collectStep, {
    deadline = performance.now() + 8000,
    stepRatio = 0.85,
    maxPasses = 30,
    stepWaitMs = 900,
    signal
  } = {}) {
    scroller.scrollIntoView?.({ block: "nearest", inline: "nearest", behavior: "instant" });
    const direction = getComputedStyle(scroller).direction === "rtl" ? -1 : 1;
    collectStep(direction);

    let reachedEnd = false;
    let passedLimit = false;
    const previousLeft = scroller.scrollLeft;
    const previousSnap = scroller.style?.getPropertyValue?.("scroll-snap-type") || "";
    const previousPriority = scroller.style?.getPropertyPriority?.("scroll-snap-type") || "";
    scroller.style?.setProperty?.("scroll-snap-type", "none", "important");
    try {
      let position = 0;
      for (let pass = 0; pass < maxPasses && scroller.isConnected && performance.now() < deadline; pass++) {
        signal?.throwIfAborted();
        scroller.scrollTo({ left: direction * position, behavior: "instant" });
        await xShotWaitForMediaChange(
          scroller,
          () => collectStep(direction),
          Math.min(stepWaitMs, Math.max(0, deadline - performance.now())),
          signal
        );
        if (!scroller.isConnected) break;
        const maximum = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
        const actual = direction * scroller.scrollLeft;
        const visibleAsset = collectStep(direction);
        const clampedTarget = Math.min(position, maximum);
        if (Math.abs(actual - clampedTarget) > 4 || !scroller.clientWidth) break;
        if (actual >= maximum - 2) {
          reachedEnd = visibleAsset;
          break;
        }
        position = Math.min(maximum, position + Math.max(1, Math.floor(scroller.clientWidth * stepRatio)));
        if (pass === maxPasses - 1) passedLimit = true;
      }
    } finally {
      scroller.scrollTo({ left: previousLeft, behavior: "instant" });
      if (previousSnap) scroller.style?.setProperty?.("scroll-snap-type", previousSnap, previousPriority);
      else scroller.style?.removeProperty?.("scroll-snap-type");
    }
    return { reachedEnd, passedLimit };
  }

  Object.assign(globalThis, {
    xShotStatusId,
    xShotNormalizeMediaKey,
    xShotComposedParent,
    xShotComposedClosest,
    xShotComposedContains,
    xShotDeepQueryAll,
    xShotDeepQuery,
    xShotFindPostWrapper,
    xShotPostLink,
    xShotPostBox,
    xShotReplyComposers,
    xShotPostMediaElements,
    xShotPostContent,
    xShotEngagementBars,
    getStatusId,
    xShotHorizontalScroller,
    xShotWaitForMediaChange,
    xShotWaitForImageElements,
    xShotScanCarouselTrack
  });
})();
